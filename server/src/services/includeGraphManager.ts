import { URI } from 'vscode-uri';
import { SourceFile } from '../core/ast/ast';
import { normalizeUri } from '../utils/uri';
import { isIncludeDefinitionType } from '../utils/normalizeUtils';
import { DocumentStateStore } from './documentStateStore';
import { ClientGateway } from '../ports/clientGateway';
import { CustomNotifications } from '../protocol/customProtocol';

/**
 * Manages the include relationships between files in the workspace.
 * Builds a directed graph to track which files include which other files,
 * while keeping project-level closures strictly isolated per ProjectContext.
 */
export class IncludeGraphManager {
    /** Directed graph: URI -> Set of URIs it explicitly includes via [Include: ...] */
    public includeGraph = new Map<string, Set<string>>();

    /** Reverse directed graph: URI -> Set of URIs that include it */
    public parentGraph = new Map<string, Set<string>>();

    /** Cache keyed by `${projectId || ''}::${normUri}` -> Set of URIs reachable in that project */
    public projectNodesCache = new Map<string, Set<string>>();

    /** Set of root entry URIs discovered during workspace scan from .tpj files */
    public tpjFiles = new Set<string>();

    /** Mapping from normalized .tpj file URI -> Set of its root entry file URIs */
    public tpjToRoots = new Map<string, Set<string>>();

    private activeUris = new Set<string>();
    private isActiveUrisCacheDirty = true;
    private scopeChangeTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingScopeChangeUris = new Set<string>();
    private pendingScopeChangeProjects = new Set<string>();

    public invalidateCache(): void {
        this.isActiveUrisCacheDirty = true;
        this.projectNodesCache.clear();
    }

    public scheduleScopeDidChange(uri?: string, projectId?: string): void {
        if (uri) this.pendingScopeChangeUris.add(normalizeUri(uri));
        if (projectId) this.pendingScopeChangeProjects.add(projectId);
        if (this.scopeChangeTimer) {
            clearTimeout(this.scopeChangeTimer);
        }
        this.scopeChangeTimer = setTimeout(() => {
            this.scopeChangeTimer = null;
            const uris = Array.from(this.pendingScopeChangeUris);
            const projectIds = Array.from(this.pendingScopeChangeProjects);
            this.pendingScopeChangeUris.clear();
            this.pendingScopeChangeProjects.clear();
            this.client.notify(CustomNotifications.ScopeDidChange, { uris, projectIds });
        }, 300);
        if (typeof (this.scopeChangeTimer as any).unref === 'function') {
            (this.scopeChangeTimer as any).unref();
        }
    }

    public dispose(): void {
        if (this.scopeChangeTimer) {
            clearTimeout(this.scopeChangeTimer);
            this.scopeChangeTimer = null;
        }
        this.pendingScopeChangeUris.clear();
        this.pendingScopeChangeProjects.clear();
    }

    constructor(
        private stateStore: DocumentStateStore,
        private client: ClientGateway,
        public resolveIncludePath: (currentPath: string, includeName: string) => string | null = () => null
    ) {}

    public registerTpjRoots(tpjUri: string, rootUris: Iterable<string>): void {
        const normTpj = normalizeUri(tpjUri);
        const set = new Set<string>();
        for (const r of rootUris) {
            const normRoot = normalizeUri(r);
            set.add(normRoot);
            this.tpjFiles.add(normRoot);
        }
        this.tpjToRoots.set(normTpj, set);
        this.invalidateCache();
    }

    public removeTpjRoots(tpjUri: string): void {
        const normTpj = normalizeUri(tpjUri);
        this.tpjToRoots.delete(normTpj);
        this.tpjFiles.clear();
        for (const roots of this.tpjToRoots.values()) {
            for (const r of roots) {
                this.tpjFiles.add(r);
            }
        }
        this.invalidateCache();
    }

    public getReachableFromRoots(roots: Iterable<string>): Set<string> {
        const visited = new Set<string>();
        const queue: string[] = [];
        for (const r of roots) {
            const norm = normalizeUri(r);
            if (!visited.has(norm)) {
                visited.add(norm);
                queue.push(norm);
            }
        }
        while (queue.length > 0) {
            const curr = queue.pop()!;
            const children = this.includeGraph.get(curr);
            if (children) {
                for (const child of children) {
                    const normChild = normalizeUri(child);
                    if (!visited.has(normChild)) {
                        visited.add(normChild);
                        queue.push(normChild);
                    }
                }
            }
        }
        return visited;
    }

    public updateIncludeGraph(uri: string, sourceFile: SourceFile): Set<string> {
        const normUri = normalizeUri(uri);
        const includes = new Set<string>();
        const currentFsPath = URI.parse(normUri).fsPath;

        for (const def of sourceFile.definitions) {
            if (isIncludeDefinitionType(def.type?.text || '') && def.name) {
                let includeName = def.name.text.replace(/^["']|["']$/g, '').trim();

                if (this.resolveIncludePath) {
                    const targetPath = this.resolveIncludePath(currentFsPath, includeName);
                    if (targetPath) {
                        includes.add(normalizeUri(URI.file(targetPath).toString()));
                    }
                }
            }
        }

        const oldIncludes = this.includeGraph.get(normUri) || new Set<string>();
        for (const inc of oldIncludes) {
            const parents = this.parentGraph.get(inc);
            if (parents) {
                parents.delete(normUri);
                if (parents.size === 0) this.parentGraph.delete(inc);
            }
        }

        this.includeGraph.set(normUri, includes);

        for (const inc of includes) {
            const parents = this.parentGraph.get(inc) || new Set<string>();
            parents.add(normUri);
            this.parentGraph.set(inc, parents);
        }

        this.invalidateCache();
        return includes;
    }

    public hasCircularIncludes(startUri: string): boolean {
        const normStart = normalizeUri(startUri);
        const visited = new Set<string>();
        const recursionStack = new Set<string>();

        const dfs = (currentUri: string): boolean => {
            if (recursionStack.has(currentUri)) return true;
            if (visited.has(currentUri)) return false;

            visited.add(currentUri);
            recursionStack.add(currentUri);

            const includes = this.includeGraph.get(currentUri) || new Set<string>();
            for (const nextUri of includes) {
                if (dfs(nextUri)) return true;
            }

            recursionStack.delete(currentUri);
            return false;
        };

        return dfs(normStart);
    }

    private rebuildActiveUrisCache(): void {
        if (!this.isActiveUrisCacheDirty) return;
        this.activeUris.clear();

        // 1. All .tpj project closures
        if (this.tpjToRoots.size > 0) {
            for (const roots of this.tpjToRoots.values()) {
                for (const u of this.getReachableFromRoots(roots)) {
                    this.activeUris.add(u);
                }
            }
        } else if (this.tpjFiles.size > 0) {
            for (const u of this.getReachableFromRoots(this.tpjFiles)) {
                this.activeUris.add(u);
            }
        }

        // 2. Open documents (in non-.tpj folders, standalone untitled docs, or workspaces without .tpj)
        const hasGlobalTpj = this.tpjToRoots.size > 0 || this.tpjFiles.size > 0;
        const nonTpjRoots = new Set<string>();
        const visitedParents = new Set<string>();

        for (const [openUri] of this.stateStore.getAllDocs()) {
            const norm = normalizeUri(openUri);

            // If this open file belongs to a .tpj project, ensure its reachable closure is active
            const projOwners = this.stateStore.projectRegistry.getOwningProjects(norm);
            const hasTpjOwner = projOwners.some(p => p.kind === 'tpj');
            if (hasTpjOwner || this.activeUris.has(norm)) {
                this.activeUris.add(norm);
                for (const u of this.getReachableFromRoots([norm])) {
                    this.activeUris.add(u);
                }
                continue;
            }

            if (!norm.startsWith('untitled:')) {
                const folderEntry = this.stateStore.projectRegistry.findContainingWorkspaceFolder(norm);
                const folderHasTpj = folderEntry
                    ? this.stateStore.projectRegistry.folderHasTpj(folderEntry.uri)
                    : hasGlobalTpj;
                if (folderHasTpj) {
                    // Loose open file in a .tpj workspace that is not included by any .tpj remains inactive
                    continue;
                }
            }

            this.activeUris.add(norm);

            const queueParents = [norm];
            while (queueParents.length > 0) {
                const curr = queueParents.pop()!;
                if (!visitedParents.has(curr)) {
                    visitedParents.add(curr);
                    const parents = this.parentGraph.get(curr);
                    if (!parents || parents.size === 0) {
                        nonTpjRoots.add(curr);
                    } else {
                        for (const p of parents) {
                            const pOwners = this.stateStore.projectRegistry.getOwningProjects(p);
                            if (pOwners.some(po => po.kind === 'tpj')) {
                                // Stop climbing into .tpj roots from an unrelated open file
                                nonTpjRoots.add(curr);
                            } else {
                                queueParents.push(p);
                            }
                        }
                    }
                }
            }
        }

        for (const u of this.getReachableFromRoots(nonTpjRoots)) {
            this.activeUris.add(u);
        }

        this.isActiveUrisCacheDirty = false;
    }

    public isUriActive(targetUri: string): boolean {
        this.rebuildActiveUrisCache();
        return this.activeUris.has(normalizeUri(targetUri));
    }

    /**
     * Returns only the URIs reachable within the requested `.tpj` project (if `projectId` or active owner is `.tpj`),
     * or within the connected `[Include]` component of `targetUri` for no-`.tpj` / standalone files.
     * Crucially: never merges two separate `.tpj` projects through a shared `common.tdl`.
     */
    public getProjectNodes(targetUri: string, projectId?: string): Set<string> {
        const normUri = normalizeUri(targetUri);
        const explicitProj = projectId
            ? this.stateStore.projectRegistry.getProject(projectId)
            : this.stateStore.projectRegistry.getOwningProjects(normUri).find(p => p.kind === 'tpj')
                ? this.stateStore.projectRegistry.getActiveProject(normUri)
                : undefined;

        const cacheKey = `${explicitProj?.id || ''}::${normUri}`;
        if (this.projectNodesCache.has(cacheKey)) {
            return this.projectNodesCache.get(cacheKey)!;
        }

        if (explicitProj && explicitProj.kind === 'tpj') {
            const roots = (explicitProj.tpjUri && this.tpjToRoots.get(explicitProj.tpjUri)) || explicitProj.rootUris;
            const reachable = this.getReachableFromRoots(roots);
            // If a shared or opened file isn't connected yet via resolveIncludePath in unit tests, ensure targetUri itself is in set
            if (explicitProj.includedUris.has(normUri)) {
                reachable.add(normUri);
            }
            this.projectNodesCache.set(cacheKey, reachable);
            return reachable;
        }

        // For folder-scoped (no-.tpj) or standalone files, isolate strictly to connected [Include] component of normUri
        const roots = new Set<string>();
        const visitedParents = new Set<string>();
        const queueParents = [normUri];

        while (queueParents.length > 0) {
            const curr = queueParents.pop()!;
            if (!visitedParents.has(curr)) {
                visitedParents.add(curr);
                const parents = this.parentGraph.get(curr);
                if (!parents || parents.size === 0) {
                    roots.add(curr);
                } else {
                    for (const p of parents) {
                        const pOwners = this.stateStore.projectRegistry.getOwningProjects(p);
                        if (!pOwners.some(po => po.kind === 'tpj')) {
                            queueParents.push(p);
                        } else {
                            roots.add(curr);
                        }
                    }
                }
            }
        }

        if (roots.size === 0) {
            roots.add(normUri);
        }

        const projectNodes = this.getReachableFromRoots(roots);
        this.projectNodesCache.set(cacheKey, projectNodes);
        return projectNodes;
    }

    public notifyActiveUrisChanged(): void {
        this.rebuildActiveUrisCache();
        const activeSet = new Set<string>();

        for (const proj of this.stateStore.projectRegistry.getAllProjects()) {
            for (const [uri, scope] of proj.scopeManager.fileMap.entries()) {
                const isActive = proj.kind === 'tpj' || this.activeUris.has(uri);
                scope.parent = isActive ? proj.scopeManager.projectScope : proj.scopeManager.workspaceScope;
                if (isActive) {
                    activeSet.add(uri);
                }
            }
        }

        for (const mgr of this.stateStore.projectRegistry.getAllNonIncludedManagers()) {
            for (const [uri, scope] of mgr.fileMap.entries()) {
                scope.parent = mgr.workspaceScope;
                if (this.activeUris.has(uri)) {
                    activeSet.add(uri);
                }
            }
        }

        for (const uri of this.activeUris) {
            activeSet.add(uri);
        }

        this.client.notify(CustomNotifications.ActiveUrisChanged, { activeUris: Array.from(activeSet) });
    }
}
