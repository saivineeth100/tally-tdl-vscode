import * as path from 'path';
import { URI } from 'vscode-uri';
import {
    DefinitionSymbol,
    ProjectSummaryDTO,
    SymbolInfo,
    SymbolKind
} from 'tally-tdl-shared';
import {
    DefinitionScope,
    ExternalLibraryLayer,
    FunctionScope,
    GlobalScopeStore,
    ScopeKind,
    ScopeManager
} from '../semantics/scopeManager/index';
import { normalizeTypeName } from '../utils/normalizeUtils';
import { normalizeUri } from '../utils/uri';

export type ProjectKind = 'tpj' | 'folder' | 'standalone' | 'untitled';

export interface WorkspaceFolderEntry {
    uri: string;
    fsPath: string;
    normPath: string;
}

export interface ProjectContext {
    id: string;
    name: string;
    kind: ProjectKind;
    tpjUri?: string;
    workspaceFolderUri?: string;
    workspaceFolderPath?: string;
    rootUris: Set<string>;
    includedUris: Set<string>;
    scopeManager: ScopeManager;
}

export interface NonIncludedSymbolMatch {
    symbol: SymbolInfo;
    uri: string;
    relativePath: string;
    name: string;
    kind: SymbolKind | string;
    definitionType?: string;
}

function normalizePathForCompare(p: string): string {
    const resolved = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function makeFolderEntry(folderPathOrUri: string): WorkspaceFolderEntry {
    const isFileUri = folderPathOrUri.startsWith('file://');
    const fsPath = isFileUri ? URI.parse(folderPathOrUri).fsPath : path.resolve(folderPathOrUri);
    const uri = normalizeUri(URI.file(fsPath).toString());
    return {
        uri,
        fsPath,
        normPath: normalizePathForCompare(fsPath)
    };
}

/**
 * Tier 2 Coordinator: Manages all isolated ProjectContexts inside the single shared Language Server.
 * Supports multiple concurrent `.tpj` projects, folder-scoped no-`.tpj` projects, standalone/untitled files,
 * shared-file multi-project ownership with user-selectable active context, and per-workspaceFolder
 * non-included symbol indexing for Auto-Include resolution.
 */
export class ProjectRegistry {
    public readonly globalStore: GlobalScopeStore;

    private projects = new Map<string, ProjectContext>();
    private uriToProjectIds = new Map<string, Set<string>>();
    private activeProjectByUri = new Map<string, string>();
    private nonIncludedManagers = new Map<string, ScopeManager>(); // workspaceFolderUri -> ScopeManager
    private workspaceFolders: WorkspaceFolderEntry[] = [];
    private tpjFolders = new Set<string>(); // normalized workspaceFolderUri
    private folderExternalLayers = new Map<string, ExternalLibraryLayer[]>(); // normalized workspaceFolderUri -> layers

    constructor(globalStore: GlobalScopeStore) {
        this.globalStore = globalStore;
    }

    public setWorkspaceFolders(folderPathsOrUris: string[]): void {
        const dedup = new Map<string, WorkspaceFolderEntry>();
        for (const item of folderPathsOrUris) {
            if (!item) continue;
            const entry = makeFolderEntry(item);
            dedup.set(entry.uri, entry);
        }
        this.workspaceFolders = Array.from(dedup.values()).sort((a, b) => b.normPath.length - a.normPath.length);
    }

    public addWorkspaceFolder(folderPathOrUri: string): WorkspaceFolderEntry {
        const entry = makeFolderEntry(folderPathOrUri);
        if (!this.workspaceFolders.some(f => f.uri === entry.uri)) {
            this.workspaceFolders.push(entry);
            this.workspaceFolders.sort((a, b) => b.normPath.length - a.normPath.length);
        }
        return entry;
    }

    public getWorkspaceFolders(): WorkspaceFolderEntry[] {
        return this.workspaceFolders;
    }

    public findContainingWorkspaceFolder(uriOrPath: string): WorkspaceFolderEntry | undefined {
        if (!uriOrPath) return undefined;
        if (uriOrPath.startsWith('untitled:') || uriOrPath.startsWith('basetdl:')) {
            return undefined;
        }
        let fsPath: string;
        try {
            fsPath = uriOrPath.includes('://') ? URI.parse(uriOrPath).fsPath : path.resolve(uriOrPath);
        } catch {
            return undefined;
        }
        const normTarget = normalizePathForCompare(fsPath);
        for (const folder of this.workspaceFolders) {
            if (normTarget === folder.normPath || normTarget.startsWith(folder.normPath + '/')) {
                return folder;
            }
        }
        return undefined;
    }

    public folderHasTpj(folderUri: string): boolean {
        const norm = normalizeUri(folderUri);
        if (this.tpjFolders.has(norm)) return true;
        for (const proj of this.projects.values()) {
            if (proj.kind === 'tpj' && proj.workspaceFolderUri === norm) {
                return true;
            }
        }
        return false;
    }

    public markFolderHasTpj(folderUri: string): void {
        const norm = normalizeUri(folderUri);
        this.tpjFolders.add(norm);
        const folderProjId = `folder:${norm}`;
        if (this.projects.has(folderProjId)) {
            this.removeProject(folderProjId);
        }
    }

    public clearFolderTpjMarks(folderUri: string): void {
        const norm = normalizeUri(folderUri);
        this.tpjFolders.delete(norm);
    }

    public setFolderExternalLibraries(folderPathOrUri: string, layers: ExternalLibraryLayer[]): void {
        const entry = makeFolderEntry(folderPathOrUri);
        this.folderExternalLayers.set(entry.uri, layers);
        for (const proj of this.projects.values()) {
            if (proj.workspaceFolderUri === entry.uri) {
                proj.scopeManager.setProjectExternalLayers(layers);
            }
        }
        const nonInc = this.nonIncludedManagers.get(entry.uri);
        if (nonInc) {
            nonInc.setProjectExternalLayers(layers);
        }
    }

    public getFolderExternalLibraries(folderUri?: string): ExternalLibraryLayer[] {
        if (!folderUri) return [];
        return this.folderExternalLayers.get(normalizeUri(folderUri)) || [];
    }

    public getNonIncludedScopeManager(folderUri?: string): ScopeManager {
        const key = folderUri ? normalizeUri(folderUri) : '__global__';
        let mgr = this.nonIncludedManagers.get(key);
        if (!mgr) {
            mgr = new ScopeManager(this.globalStore, `nonIncluded:${key}`);
            const extLayers = this.folderExternalLayers.get(key);
            if (extLayers && extLayers.length > 0) {
                mgr.setProjectExternalLayers(extLayers);
            }
            this.nonIncludedManagers.set(key, mgr);
        }
        return mgr;
    }

    public removeUriFromNonIncluded(uri: string): void {
        const normUri = normalizeUri(uri);
        for (const mgr of this.nonIncludedManagers.values()) {
            if (mgr.fileMap.has(normUri)) {
                mgr.removeFileScope(normUri);
            }
        }
    }

    public getAllNonIncludedManagers(): ScopeManager[] {
        return Array.from(this.nonIncludedManagers.values());
    }

    public getProject(projectId: string): ProjectContext | undefined {
        return this.projects.get(projectId);
    }

    public getAllProjects(): ProjectContext[] {
        return Array.from(this.projects.values());
    }

    public getProjectsInFolder(folderUri: string): ProjectContext[] {
        const normFolder = normalizeUri(folderUri);
        const result: ProjectContext[] = [];
        for (const proj of this.projects.values()) {
            if (proj.workspaceFolderUri === normFolder) {
                result.push(proj);
            }
        }
        return result.sort((a, b) => a.name.localeCompare(b.name));
    }

    public registerTpjProject(
        tpjUri: string,
        rootUris: Iterable<string>,
        workspaceFolderPathOrUri?: string
    ): ProjectContext {
        const normTpj = normalizeUri(tpjUri);
        const id = `tpj:${normTpj}`;

        let folderEntry = workspaceFolderPathOrUri
            ? this.findContainingWorkspaceFolder(workspaceFolderPathOrUri) || makeFolderEntry(workspaceFolderPathOrUri)
            : this.findContainingWorkspaceFolder(normTpj);

        if (!folderEntry && normTpj.startsWith('file://')) {
            const parentDir = path.dirname(URI.parse(normTpj).fsPath);
            folderEntry = makeFolderEntry(parentDir);
        }

        if (folderEntry) {
            this.markFolderHasTpj(folderEntry.uri);
        }

        let ctx = this.projects.get(id);
        const tpjName = path.basename(URI.parse(normTpj).fsPath) || normTpj;

        if (!ctx) {
            const scopeManager = new ScopeManager(this.globalStore, id);
            if (folderEntry) {
                const layers = this.folderExternalLayers.get(folderEntry.uri);
                if (layers && layers.length > 0) {
                    scopeManager.setProjectExternalLayers(layers);
                }
            }
            ctx = {
                id,
                name: tpjName,
                kind: 'tpj',
                tpjUri: normTpj,
                workspaceFolderUri: folderEntry?.uri,
                workspaceFolderPath: folderEntry?.fsPath,
                rootUris: new Set(),
                includedUris: new Set(),
                scopeManager
            };
            this.projects.set(id, ctx);
        } else {
            ctx.name = tpjName;
            if (folderEntry) {
                ctx.workspaceFolderUri = folderEntry.uri;
                ctx.workspaceFolderPath = folderEntry.fsPath;
            }
        }

        ctx.rootUris.clear();
        for (const r of rootUris) {
            const normRoot = normalizeUri(r);
            ctx.rootUris.add(normRoot);
            this.addUriToProject(normRoot, id);
        }

        return ctx;
    }

    public setProjectIncludedUris(projectId: string, includedUris: Iterable<string>): { added: string[]; removed: string[] } {
        const ctx = this.projects.get(projectId);
        if (!ctx) return { added: [], removed: [] };

        const nextSet = new Set<string>();
        for (const u of includedUris) {
            nextSet.add(normalizeUri(u));
        }

        const added: string[] = [];
        const removed: string[] = [];

        for (const prev of ctx.includedUris) {
            if (!nextSet.has(prev)) {
                removed.push(prev);
                ctx.scopeManager.removeFileScope(prev);
                this.removeUriFromProject(prev, projectId);
            }
        }

        for (const next of nextSet) {
            if (!ctx.includedUris.has(next)) {
                added.push(next);
            }
            this.addUriToProject(next, projectId);
        }

        ctx.includedUris = nextSet;
        return { added, removed };
    }

    public getOrCreateFolderProject(folderEntryOrPath: WorkspaceFolderEntry | string): ProjectContext {
        const folderEntry = typeof folderEntryOrPath === 'string'
            ? (this.findContainingWorkspaceFolder(folderEntryOrPath) || makeFolderEntry(folderEntryOrPath))
            : folderEntryOrPath;

        const id = `folder:${folderEntry.uri}`;
        let ctx = this.projects.get(id);
        if (!ctx) {
            const scopeManager = new ScopeManager(this.globalStore, id);
            const layers = this.folderExternalLayers.get(folderEntry.uri);
            if (layers && layers.length > 0) {
                scopeManager.setProjectExternalLayers(layers);
            }
            ctx = {
                id,
                name: path.basename(folderEntry.fsPath) || folderEntry.uri,
                kind: 'folder',
                workspaceFolderUri: folderEntry.uri,
                workspaceFolderPath: folderEntry.fsPath,
                rootUris: new Set(),
                includedUris: new Set(),
                scopeManager
            };
            this.projects.set(id, ctx);
        }
        return ctx;
    }

    public getOrCreateStandaloneProject(uri: string): ProjectContext {
        const normUri = normalizeUri(uri);
        const isUntitled = normUri.startsWith('untitled:');
        const id = isUntitled ? `untitled:${normUri}` : `standalone:${normUri}`;

        let ctx = this.projects.get(id);
        if (!ctx) {
            const folderEntry = this.findContainingWorkspaceFolder(normUri);
            const scopeManager = new ScopeManager(this.globalStore, id);
            if (folderEntry) {
                const layers = this.folderExternalLayers.get(folderEntry.uri);
                if (layers && layers.length > 0) {
                    scopeManager.setProjectExternalLayers(layers);
                }
            }
            let displayName = normUri;
            if (isUntitled) {
                displayName = normUri.replace(/^untitled:/, '');
            } else {
                try {
                    displayName = path.basename(URI.parse(normUri).fsPath) || normUri;
                } catch {
                    displayName = normUri;
                }
            }

            ctx = {
                id,
                name: displayName,
                kind: isUntitled ? 'untitled' : 'standalone',
                workspaceFolderUri: folderEntry?.uri,
                workspaceFolderPath: folderEntry?.fsPath,
                rootUris: new Set([normUri]),
                includedUris: new Set([normUri]),
                scopeManager
            };
            this.projects.set(id, ctx);
        }

        this.addUriToProject(normUri, id);
        return ctx;
    }

    public addUriToProject(uri: string, projectId: string): void {
        const normUri = normalizeUri(uri);
        const ctx = this.projects.get(projectId);
        if (!ctx) return;

        ctx.includedUris.add(normUri);

        let projectIds = this.uriToProjectIds.get(normUri);
        if (!projectIds) {
            projectIds = new Set<string>();
            this.uriToProjectIds.set(normUri, projectIds);
        }
        projectIds.add(projectId);

        // If a URI is promoted into a tpj or folder project, drop any leftover standalone project for that URI
        if (ctx.kind === 'tpj' || ctx.kind === 'folder') {
            const standaloneId = `standalone:${normUri}`;
            if (standaloneId !== projectId && this.projects.has(standaloneId)) {
                this.removeProject(standaloneId);
            }
        }
    }

    public removeUriFromProject(uri: string, projectId: string): void {
        const normUri = normalizeUri(uri);
        const ctx = this.projects.get(projectId);
        if (ctx) {
            ctx.rootUris.delete(normUri);
            ctx.includedUris.delete(normUri);
        }

        const projectIds = this.uriToProjectIds.get(normUri);
        if (projectIds) {
            projectIds.delete(projectId);
            if (projectIds.size === 0) {
                this.uriToProjectIds.delete(normUri);
            }
        }

        if (this.activeProjectByUri.get(normUri) === projectId) {
            this.activeProjectByUri.delete(normUri);
        }
    }

    public removeProject(projectId: string): Set<string> {
        const ctx = this.projects.get(projectId);
        if (!ctx) return new Set();

        const affectedUris = new Set<string>(ctx.includedUris);
        for (const r of ctx.rootUris) affectedUris.add(r);
        if (ctx.tpjUri) affectedUris.add(ctx.tpjUri);

        for (const u of affectedUris) {
            const ids = this.uriToProjectIds.get(u);
            if (ids) {
                ids.delete(projectId);
                if (ids.size === 0) {
                    this.uriToProjectIds.delete(u);
                }
            }
            if (this.activeProjectByUri.get(u) === projectId) {
                this.activeProjectByUri.delete(u);
            }
        }

        this.projects.delete(projectId);
        return affectedUris;
    }

    public removeFolder(folderPathOrUri: string): Set<string> {
        const folderEntry = makeFolderEntry(folderPathOrUri);
        const normFolderUri = folderEntry.uri;
        const removedUris = new Set<string>();

        for (const [id, ctx] of Array.from(this.projects.entries())) {
            const inFolder =
                ctx.workspaceFolderUri === normFolderUri ||
                (ctx.tpjUri && normalizePathForCompare(URI.parse(ctx.tpjUri).fsPath).startsWith(folderEntry.normPath));
            if (inFolder) {
                for (const u of this.removeProject(id)) {
                    removedUris.add(u);
                }
            }
        }

        const nonInc = this.nonIncludedManagers.get(normFolderUri);
        if (nonInc) {
            for (const u of nonInc.fileMap.keys()) {
                removedUris.add(u);
            }
            this.nonIncludedManagers.delete(normFolderUri);
        }

        this.tpjFolders.delete(normFolderUri);
        this.folderExternalLayers.delete(normFolderUri);
        this.workspaceFolders = this.workspaceFolders.filter(f => f.uri !== normFolderUri);

        return removedUris;
    }

    private isXmlDocument(uri: string, languageId?: string): boolean {
        if (languageId === 'xml') return true;
        if (languageId === 'tdl') return false;
        const lower = uri.toLowerCase();
        return lower.endsWith('.xml') || lower.endsWith('.tdlxml');
    }

    /**
     * Returns all ProjectContexts that own `uri`.
     * Note: `.tpj`-included files return all including `.tpj` projects.
     * Standalone `.xml` files inside a workspace folder borrow owning folder/tpj projects (read-only schema access)
     * when any exist, or get an isolated standalone context when outside workspace projects.
     */
    public getOwningProjects(uri: string, languageId?: string): ProjectContext[] {
        const normUri = normalizeUri(uri);
        const isXml = this.isXmlDocument(normUri, languageId);

        const mappedIds = this.uriToProjectIds.get(normUri);
        if (mappedIds && mappedIds.size > 0) {
            const results: ProjectContext[] = [];
            for (const id of mappedIds) {
                const p = this.projects.get(id);
                if (p) results.push(p);
            }
            if (results.length > 0) {
                const nonStandalone = results.filter(p => p.kind === 'tpj' || p.kind === 'folder');
                const finalList = nonStandalone.length > 0 ? nonStandalone : results;
                return finalList.sort((a, b) => a.name.localeCompare(b.name));
            }
        }

        const folderEntry = this.findContainingWorkspaceFolder(normUri);
        if (folderEntry) {
            if (!this.folderHasTpj(folderEntry.uri)) {
                if (isXml) {
                    const folderProj = this.projects.get(`folder:${folderEntry.uri}`);
                    if (folderProj) return [folderProj];
                } else {
                    const folderProj = this.getOrCreateFolderProject(folderEntry);
                    return [folderProj];
                }
            } else if (isXml) {
                // XML file in a workspace folder with .tpj projects gets read access to active/first tpj project
                const tpjs = this.getProjectsInFolder(folderEntry.uri).filter(p => p.kind === 'tpj');
                if (tpjs.length > 0) {
                    return tpjs;
                }
            }
        }

        return [];
    }

    /**
     * Returns the active ProjectContext for `uri` (respecting Project Picker selection),
     * creating a `folder` or `standalone`/`untitled` context if none owns it yet.
     */
    public getActiveProject(uri: string, languageId?: string): ProjectContext {
        const normUri = normalizeUri(uri);
        const owners = this.getOwningProjects(normUri, languageId);

        if (owners.length === 0) {
            const folderEntry = this.findContainingWorkspaceFolder(normUri);
            if (folderEntry && !this.folderHasTpj(folderEntry.uri) && !this.isXmlDocument(normUri, languageId)) {
                const folderProj = this.getOrCreateFolderProject(folderEntry);
                folderProj.rootUris.add(normUri);
                this.addUriToProject(normUri, folderProj.id);
                return folderProj;
            }
            return this.getOrCreateStandaloneProject(normUri);
        }

        const explicitId = this.activeProjectByUri.get(normUri);
        if (explicitId) {
            const match = owners.find(p => p.id === explicitId);
            if (match) return match;
        }

        return owners[0];
    }

    public setActiveProjectForUri(uri: string, projectId: string): boolean {
        const normUri = normalizeUri(uri);
        const project = this.projects.get(projectId);
        if (!project) return false;

        this.activeProjectByUri.set(normUri, projectId);
        return true;
    }

    public getProjectSummariesForUri(uri: string, languageId?: string): { projects: ProjectSummaryDTO[]; activeProjectId?: string } {
        const normUri = normalizeUri(uri);
        const owners = this.getOwningProjects(normUri, languageId);
        const active = this.getActiveProject(normUri, languageId);
        const list = owners.length > 0 ? owners : [active];

        return {
            projects: list.map(p => ({
                id: p.id,
                name: p.name,
                kind: p.kind,
                tpjUri: p.tpjUri,
                workspaceFolderUri: p.workspaceFolderUri
            })),
            activeProjectId: active.id
        };
    }

    public getAllActiveUris(): string[] {
        const active = new Set<string>();
        for (const proj of this.projects.values()) {
            if (proj.kind === 'tpj' || proj.kind === 'folder' || proj.kind === 'standalone' || proj.kind === 'untitled') {
                for (const u of proj.includedUris) {
                    active.add(normalizeUri(u));
                }
            }
        }
        return Array.from(active);
    }

    /**
     * Searches non-included files (and files from other non-active projects in the SAME workspace folder)
     * for definitions, variables, formulas, functions, or UDFs that could satisfy a missing symbol via `[Include: <relPath>]`.
     */
    public findNonIncludedSymbols(
        activeUri: string,
        name: string,
        expectedType: string
    ): NonIncludedSymbolMatch[] {
        const normActiveUri = normalizeUri(activeUri);
        const folderEntry = this.findContainingWorkspaceFolder(normActiveUri);
        if (!folderEntry) return [];

        const activeProject = this.getActiveProject(normActiveUri);
        const activeIncluded = activeProject.includedUris;
        const activeFsPath = URI.parse(normActiveUri).fsPath;
        const normTargetName = normalizeTypeName(name);
        const normExpectedType = normalizeTypeName(expectedType);

        const candidateManagers: ScopeManager[] = [];
        const nonIncMgr = this.nonIncludedManagers.get(folderEntry.uri);
        if (nonIncMgr) {
            candidateManagers.push(nonIncMgr);
        }
        for (const proj of this.projects.values()) {
            if (proj.workspaceFolderUri === folderEntry.uri && proj.id !== activeProject.id) {
                candidateManagers.push(proj.scopeManager);
            }
        }

        const results: NonIncludedSymbolMatch[] = [];
        const seen = new Set<string>();

        const addMatch = (sym: SymbolInfo, defType?: string) => {
            if (!sym.uri) return;
            const normSymUri = normalizeUri(sym.uri);
            if (normSymUri === normActiveUri || activeIncluded.has(normSymUri)) return;
            if (!this.isUriInsideFolder(normSymUri, folderEntry)) return;

            const dedupKey = `${normSymUri}::${normalizeTypeName(sym.name)}::${normalizeTypeName(defType || String(sym.kind))}`;
            if (seen.has(dedupKey)) return;
            seen.add(dedupKey);

            let relPath = path.relative(path.dirname(activeFsPath), URI.parse(normSymUri).fsPath).replace(/\\/g, '/');
            if (!relPath) relPath = path.basename(URI.parse(normSymUri).fsPath);

            results.push({
                symbol: sym,
                uri: sym.uri,
                relativePath: relPath,
                name: sym.name,
                kind: sym.kind,
                definitionType: defType || sym.definitionType
            });
        };

        for (const mgr of candidateManagers) {
            if (!normExpectedType || normExpectedType === 'variable') {
                const v = mgr.projectScope.variables.get(normTargetName);
                if (v) addMatch(v, 'Variable');
            }
            if (!normExpectedType || normExpectedType === 'formula') {
                const f = mgr.projectScope.formulas.get(normTargetName);
                if (f) addMatch(f, 'Formula');
            }
            if (!normExpectedType || normExpectedType === 'function') {
                const fn = mgr.projectScope.functions.get(normTargetName);
                if (fn) addMatch(fn, 'Function');
            }
            if (!normExpectedType || normExpectedType === 'udf') {
                const udf = mgr.projectScope.udfs.get(normTargetName);
                if (udf) addMatch(udf, 'UDF');
            }

            // Definition lookup honoring interchangeable type aliases across active & workspace indices
            const canonicalType = normExpectedType ? mgr.getCanonicalTypeName(normExpectedType) : '';
            const typeAliases = canonicalType
                ? (this.globalStore.globalScope.interchangeableTypesAliasesMap.get(canonicalType) || [canonicalType])
                : [];

            if (typeAliases.length > 0 && normExpectedType !== 'definition') {
                for (const indexMap of [mgr.scopeIndex, mgr.workspaceIndex]) {
                    for (const t of typeAliases) {
                        const typeMap = indexMap.get(t);
                        if (!typeMap) continue;
                        const scopes = typeMap.get(normTargetName);
                        if (!scopes) continue;
                        for (const sc of scopes) {
                            if ((sc.kind === ScopeKind.Definition || sc.kind === ScopeKind.Function) && (sc as DefinitionScope).definition) {
                                const def = (sc as DefinitionScope).definition as DefinitionSymbol;
                                addMatch(def, def.definitionType);
                            }
                        }
                    }
                }
            } else {
                const nameMatches = mgr.nameIndex.get(normTargetName) || [];
                for (const def of nameMatches) {
                    addMatch(def, def.definitionType);
                }
            }
        }

        return results;
    }

    /**
     * Lists non-included symbols in the same workspace folder for secondary Auto-Include completions.
     */
    public getNonIncludedCompletionCandidates(
        activeUri: string,
        expectedType?: string,
        maxResults: number = 100
    ): NonIncludedSymbolMatch[] {
        const normActiveUri = normalizeUri(activeUri);
        const folderEntry = this.findContainingWorkspaceFolder(normActiveUri);
        if (!folderEntry) return [];

        const activeProject = this.getActiveProject(normActiveUri);
        const activeIncluded = activeProject.includedUris;
        const activeFsPath = URI.parse(normActiveUri).fsPath;
        const normExpectedType = expectedType ? normalizeTypeName(expectedType) : '';

        const candidateManagers: ScopeManager[] = [];
        const nonIncMgr = this.nonIncludedManagers.get(folderEntry.uri);
        if (nonIncMgr) candidateManagers.push(nonIncMgr);
        for (const proj of this.projects.values()) {
            if (proj.workspaceFolderUri === folderEntry.uri && proj.id !== activeProject.id) {
                candidateManagers.push(proj.scopeManager);
            }
        }

        const results: NonIncludedSymbolMatch[] = [];
        const seen = new Set<string>();

        const addCandidate = (sym: SymbolInfo, defType?: string) => {
            if (results.length >= maxResults) return;
            if (!sym.uri) return;
            const normSymUri = normalizeUri(sym.uri);
            if (normSymUri === normActiveUri || activeIncluded.has(normSymUri)) return;
            if (!this.isUriInsideFolder(normSymUri, folderEntry)) return;

            const dedupKey = `${normSymUri}::${normalizeTypeName(sym.name)}::${normalizeTypeName(defType || String(sym.kind))}`;
            if (seen.has(dedupKey)) return;
            seen.add(dedupKey);

            let relPath = path.relative(path.dirname(activeFsPath), URI.parse(normSymUri).fsPath).replace(/\\/g, '/');
            if (!relPath) relPath = path.basename(URI.parse(normSymUri).fsPath);

            results.push({
                symbol: sym,
                uri: sym.uri,
                relativePath: relPath,
                name: sym.name,
                kind: sym.kind,
                definitionType: defType || sym.definitionType
            });
        };

        for (const mgr of candidateManagers) {
            if (results.length >= maxResults) break;

            if (!normExpectedType || normExpectedType === 'variable') {
                for (const v of mgr.projectScope.variables.values()) {
                    addCandidate(v, 'Variable');
                    if (results.length >= maxResults) break;
                }
            }
            if (normExpectedType === 'formula') {
                for (const f of mgr.projectScope.formulas.values()) {
                    addCandidate(f, 'Formula');
                    if (results.length >= maxResults) break;
                }
            }
            if (normExpectedType === 'function') {
                for (const fn of mgr.projectScope.functions.values()) {
                    addCandidate(fn, 'Function');
                    if (results.length >= maxResults) break;
                }
            }
            if (normExpectedType === 'udf') {
                for (const udf of mgr.projectScope.udfs.values()) {
                    addCandidate(udf, 'UDF');
                    if (results.length >= maxResults) break;
                }
            }

            const indexMaps = [mgr.scopeIndex, mgr.workspaceIndex];
            if (normExpectedType && normExpectedType !== 'variable' && normExpectedType !== 'formula' && normExpectedType !== 'udf') {
                const canonicalType = mgr.getCanonicalTypeName(normExpectedType);
                const aliases = this.globalStore.globalScope.interchangeableTypesAliasesMap.get(canonicalType) || [canonicalType];
                for (const indexMap of indexMaps) {
                    for (const alias of aliases) {
                        const typeMap = indexMap.get(alias);
                        if (!typeMap) continue;
                        for (const scopes of typeMap.values()) {
                            for (const sc of scopes) {
                                if ((sc.kind === ScopeKind.Definition || sc.kind === ScopeKind.Function) && (sc as DefinitionScope).definition) {
                                    const def = (sc as DefinitionScope).definition as DefinitionSymbol;
                                    addCandidate(def, def.definitionType);
                                    if (results.length >= maxResults) break;
                                }
                            }
                            if (results.length >= maxResults) break;
                        }
                        if (results.length >= maxResults) break;
                    }
                    if (results.length >= maxResults) break;
                }
            } else if (!normExpectedType) {
                for (const indexMap of indexMaps) {
                    for (const typeMap of indexMap.values()) {
                        for (const scopes of typeMap.values()) {
                            for (const sc of scopes) {
                                if ((sc.kind === ScopeKind.Definition || sc.kind === ScopeKind.Function) && (sc as FunctionScope).definition) {
                                    const def = (sc as FunctionScope).definition as DefinitionSymbol;
                                    addCandidate(def, def.definitionType);
                                    if (results.length >= maxResults) break;
                                }
                            }
                            if (results.length >= maxResults) break;
                        }
                        if (results.length >= maxResults) break;
                    }
                    if (results.length >= maxResults) break;
                }
            }
        }

        return results;
    }

    private isUriInsideFolder(uri: string, folder: WorkspaceFolderEntry): boolean {
        if (!uri.startsWith('file://')) return false;
        try {
            const normTarget = normalizePathForCompare(URI.parse(uri).fsPath);
            return normTarget === folder.normPath || normTarget.startsWith(folder.normPath + '/');
        } catch {
            return false;
        }
    }
}
