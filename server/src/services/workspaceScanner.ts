import * as path from 'path';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { SourceFile } from '../core/ast/ast';
import { Parser } from '../core/parser/parser';
import { parseXmlToAst } from '../core/xml/xmlAdapter';
import { normalizeUri } from '../utils/uri';
import { logger } from '../logger';
import { validateSourceFileForProjects } from '../validation';
import { DocumentStateStore } from './documentStateStore';
import { IncludeGraphManager } from './includeGraphManager';
import { FileAccess } from '../ports/fileAccess';
import { DiagnosticPublisher } from '../ports/diagnosticPublisher';
import { filterDiagnostics } from '../utils/settingsManager';
import { ScopeManager } from '../semantics/scopeManager';

/**
 * Handles workspace-wide file scanning, parsing, and multi-project bulk validations.
 *
 * - Folders WITH `.tpj` files: each `.tpj` builds its own isolated `ProjectContext`
 *   using a per-project `visited` set (so shared files like `common.tdl` are scoped into
 *   all including projects without re-parsing), while remaining non-included files are
 *   indexed into the folder's `nonIncludedScopeManager` for Auto-Include & decorations.
 * - Folders WITHOUT `.tpj` files: files are scoped strictly to that `workspaceFolder`.
 */
export class WorkspaceScanner {
    public scanningInProgress = false;
    public hasInitialScanStarted = false;
    private scanQueue: string[][] = [];
    public workspaceFolders: string[] = [];

    public excludePaths: string[] = [];
    private excludeRegexes: { regex: RegExp | null; pattern: string }[] = [];
    public fileTimestamps = new Map<string, number>();
    public onScanComplete?: () => void;

    private revalidateTimeout: NodeJS.Timeout | null = null;
    private disposed = false;
    public documentLifecycle?: import('./documentLifecycleService').DocumentLifecycleService;

    constructor(
        private stateStore: DocumentStateStore,
        private graphManager: IncludeGraphManager,
        private fileAccess: FileAccess,
        private diagnosticPublisher: DiagnosticPublisher,
        private resolveIncludePath?: (currentPath: string, name: string) => string | null,
        private documentLoader?: import('./documentLoader').DocumentLoader
    ) {}

    public setExcludePaths(paths: string[]): void {
        this.excludePaths = paths;
        this.excludeRegexes = [];
        for (const pattern of paths) {
            try {
                this.excludeRegexes.push({ regex: new RegExp(pattern.replace(/\\/g, '\\\\'), 'i'), pattern });
            } catch {
                this.excludeRegexes.push({ regex: null, pattern });
            }
        }
        this.pruneExcludedFiles();
    }

    private pruneExcludedFiles(): void {
        if (this.excludeRegexes.length === 0) return;

        const excludedUris: string[] = [];
        const checkAndCollect = (uri: string) => {
            try {
                const fsPath = URI.parse(uri).fsPath;
                if (this.isExcluded(fsPath)) {
                    excludedUris.push(uri);
                }
            } catch {
                // Ignore invalid URIs
            }
        };

        for (const mgr of this.stateStore.getAllScopeManagers()) {
            for (const uri of mgr.fileMap.keys()) checkAndCollect(uri);
        }
        for (const [uri] of this.stateStore.getAllDocs()) checkAndCollect(uri);
        for (const uri of this.stateStore.getAllIndexedUris()) checkAndCollect(uri);

        const uniqueUris = Array.from(new Set(excludedUris));
        if (uniqueUris.length === 0) return;

        logger.info(`[Exclude Cleanup] Removing ${uniqueUris.length} excluded files from state and diagnostics.`);

        for (const uri of uniqueUris) {
            for (const mgr of this.stateStore.getAllScopeManagers()) {
                mgr.removeFileScope(uri);
                mgr.projectScope.referenceIndex.clearFile(uri);
            }
            for (const proj of this.stateStore.getAllProjectContexts()) {
                this.stateStore.projectRegistry.removeUriFromProject(uri, proj.id);
            }

            this.diagnosticPublisher.publish(uri, []);
            this.stateStore.deleteOpen(uri);
            this.stateStore.deleteIndexed(uri);
            this.graphManager.includeGraph.delete(uri);
            this.graphManager.parentGraph.delete(uri);

            for (const [parent, children] of this.graphManager.includeGraph.entries()) {
                if (children.has(uri)) {
                    children.delete(uri);
                    if (children.size === 0) this.graphManager.includeGraph.delete(parent);
                }
            }
            for (const [child, parents] of this.graphManager.parentGraph.entries()) {
                if (parents.has(uri)) {
                    parents.delete(uri);
                    if (parents.size === 0) this.graphManager.parentGraph.delete(child);
                }
            }
        }

        this.graphManager.invalidateCache();
        this.graphManager.notifyActiveUrisChanged();
    }

    private isExcluded(fullPath: string): boolean {
        for (const entry of this.excludeRegexes) {
            if (entry.regex) {
                if (entry.regex.test(fullPath)) return true;
            } else if (fullPath.toLowerCase().includes(entry.pattern.toLowerCase())) {
                return true;
            }
        }
        return false;
    }

    public scanWorkspaceFolders(workspaceFolders: string[]): Promise<void> {
        this.hasInitialScanStarted = true;
        if (this.scanningInProgress) {
            this.scanQueue.push(workspaceFolders);
            return Promise.resolve();
        }
        this.scanningInProgress = true;

        return new Promise<void>((resolve) => {
            setTimeout(async () => {
                if (this.disposed) {
                    this.scanningInProgress = false;
                    resolve();
                    return;
                }
                const startTime = Date.now();
                logger.trace(`[Perf] Starting workspace scan for ${workspaceFolders.length} folders...`);
                try {
                    for (const folderUri of workspaceFolders) {
                        await this.scanFolder(folderUri);
                    }
                    let count = 0;
                    for (const proj of this.stateStore.getAllProjectContexts()) {
                        count += proj.scopeManager.getSymbolCount();
                    }
                    logger.trace(`[Perf] Workspace scan complete in ${Date.now() - startTime}ms. ${count} definitions indexed.`);
                } catch (error) {
                    logger.error(`Workspace scan error: ${error}`);
                } finally {
                    this.scanningInProgress = false;

                    if (this.scanQueue.length > 0) {
                        const nextScan = this.scanQueue.shift()!;
                        await this.scanWorkspaceFolders(nextScan);
                    } else {
                        this.completeInitialScan();
                    }
                    resolve();
                }
            }, 0);
        });
    }

    public completeInitialScan(): void {
        this.hasInitialScanStarted = true;
        this.scanningInProgress = false;

        if (this.documentLifecycle) {
            this.documentLifecycle.processPendingDocuments();
        }

        const openDocs = Array.from(this.stateStore.getAllDocs()).map(([uri, state]) => ({ uri, ...state }));
        this.revalidateAll(openDocs).catch(e => logger.error(`Revalidation failed: ${e}`));
        this.graphManager.notifyActiveUrisChanged();

        if (this.onScanComplete) {
            this.onScanComplete();
        }
    }

    private async scanFolder(folderUri: string): Promise<void> {
        const folderPath = URI.parse(normalizeUri(folderUri)).fsPath;
        const folderEntry = this.stateStore.projectRegistry.addWorkspaceFolder(folderPath);

        try {
            const tpjList: string[] = [];
            const tdlList: string[] = [];

            await this.collectFiles(folderPath, tpjList, tdlList);

            if (tpjList.length > 0) {
                this.stateStore.projectRegistry.markFolderHasTpj(folderEntry.uri);

                // Phase 1: Parse each .tpj project with an isolated per-project visited set
                for (const tpj of tpjList) {
                    await this.parseProjectFile(tpj, folderEntry.fsPath);
                }

                // Phase 2: Index remaining non-included files in this folder into nonIncludedScopeManager
                const nonIncMgr = this.stateStore.projectRegistry.getNonIncludedScopeManager(folderEntry.uri);
                const nonIncVisited = new Set<string>();
                const nonIncPromises: Promise<void>[] = [];

                for (const tdl of tdlList) {
                    const fullUri = normalizeUri(URI.file(tdl).toString());
                    const owners = this.stateStore.projectRegistry.getOwningProjects(fullUri);
                    if (owners.length === 0) {
                        nonIncPromises.push(
                            this.indexFileIntoScope(tdl, nonIncMgr, nonIncVisited, true, false, false, false)
                        );
                    }
                }
                if (nonIncPromises.length > 0) {
                    await Promise.all(nonIncPromises);
                }
            } else {
                // No .tpj in this workspace folder: scope strictly to this workspaceFolder
                this.stateStore.projectRegistry.clearFolderTpjMarks(folderEntry.uri);
                const folderProj = this.stateStore.projectRegistry.getOrCreateFolderProject(folderEntry);
                const nonIncMgr = this.stateStore.projectRegistry.getNonIncludedScopeManager(folderEntry.uri);
                const visited = new Set<string>();
                const filePromises: Promise<void>[] = [];

                for (const tdl of tdlList) {
                    const normUri = normalizeUri(URI.file(tdl).toString());
                    const isActive = this.graphManager.isUriActive(normUri);
                    if (isActive) {
                        this.stateStore.projectRegistry.addUriToProject(normUri, folderProj.id);
                        filePromises.push(
                            this.indexFileIntoScope(tdl, folderProj.scopeManager, visited, true, false, true, true)
                        );
                    } else {
                        // Index un-included closed files in nonIncluded so they never pollute open files until [Include:]d
                        filePromises.push(
                            this.indexFileIntoScope(tdl, nonIncMgr, visited, true, false, false, false)
                        );
                    }
                }
                if (filePromises.length > 0) {
                    await Promise.all(filePromises);
                }
            }
        } catch (error) {
            logger.error(`Error scanning ${folderPath}: ${error}`);
        }
    }

    private async collectFiles(dirPath: string, tpjList: string[], tdlList: string[]): Promise<void> {
        if (this.isExcluded(dirPath)) return;

        try {
            const entries = await this.fileAccess.readDirectory(dirPath);

            for (const entry of entries) {
                const entryName = typeof entry === 'string' ? entry : (entry as any).name;
                const fullPath = path.join(dirPath, entryName);
                if (this.isExcluded(fullPath)) continue;

                let isDir = false;
                let isFil = false;
                if (typeof entry !== 'string') {
                    isDir = typeof (entry as any).isDirectory === 'function' ? (entry as any).isDirectory() : false;
                    isFil = typeof (entry as any).isFile === 'function' ? (entry as any).isFile() : false;
                } else {
                    const stat = await this.fileAccess.stat(fullPath);
                    if (stat) {
                        isDir = stat.isDirectory();
                        isFil = stat.isFile();
                    }
                }

                if (isDir) {
                    if (!entryName.startsWith('.') && entryName !== 'node_modules') {
                        await this.collectFiles(fullPath, tpjList, tdlList);
                    }
                } else if (isFil) {
                    const ext = path.extname(entryName).toLowerCase();
                    if (ext === '.tpj') {
                        tpjList.push(fullPath);
                    } else if (['.txt', '.tdl', '.xml', '.tdlxml', '.dat'].includes(ext)) {
                        tdlList.push(fullPath);
                    }
                }
            }
        } catch (err) {
            logger.warn(`Could not read directory ${dirPath}: ${err}`);
        }
    }

    private async parseProjectFile(tpjPath: string, folderFsPath: string): Promise<void> {
        try {
            const tpjUri = normalizeUri(URI.file(tpjPath).toString());
            const content = await this.fileAccess.readFile(tpjPath, 'utf-8');
            const lines = content.split(/\r?\n/);
            const dirPath = path.dirname(tpjPath);
            const rootPaths: string[] = [];
            const rootUris: string[] = [];

            for (let line of lines) {
                line = line.trim();
                if (!line || line.startsWith(';') || line.startsWith('[') || line.startsWith(']')) {
                    continue;
                }

                let entryFile = '';
                if (line.toLowerCase().startsWith('project file=')) {
                    entryFile = line.substring('project file='.length).trim();
                } else if (line.toLowerCase().endsWith('.txt') || line.toLowerCase().endsWith('.tdl') || line.toLowerCase().endsWith('.dat')) {
                    entryFile = line;
                }

                if (entryFile) {
                    entryFile = entryFile.replace(/^["']|["']$/g, '');
                    const targetPath = path.resolve(dirPath, entryFile);
                    if (await this.fileAccess.exists(targetPath)) {
                        rootPaths.push(targetPath);
                        rootUris.push(normalizeUri(URI.file(targetPath).toString()));
                    }
                }
            }

            const projCtx = this.stateStore.projectRegistry.registerTpjProject(tpjUri, rootUris, folderFsPath);
            this.graphManager.registerTpjRoots(tpjUri, rootUris);

            // Per-project visited set guarantees shared files (like common.tdl) are indexed into EVERY owning project
            const projectVisited = new Set<string>();
            const promises: Promise<void>[] = [];

            for (const targetPath of rootPaths) {
                promises.push(this.indexFileIntoScope(targetPath, projCtx.scopeManager, projectVisited, true, false, true, true));
                if (promises.length >= 50) {
                    await Promise.all(promises);
                    promises.length = 0;
                }
            }

            if (promises.length > 0) {
                await Promise.all(promises);
            }

            // Record every root and transitively reached file as owned by this .tpj project
            for (const ru of rootUris) {
                projectVisited.add(normalizeUri(ru));
            }
            this.stateStore.projectRegistry.setProjectIncludedUris(projCtx.id, projectVisited);
            for (const includedUri of projectVisited) {
                this.stateStore.projectRegistry.removeUriFromNonIncluded(includedUri);
            }
        } catch (err) {
            logger.warn(`Error parsing .tpj file ${tpjPath}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        }
    }

    /**
     * Public single-file indexer routing to the active ProjectContext or containing folder's non-included pool.
     */
    public async indexFile(
        filePath: string,
        indexed: Set<string> = new Set(),
        skipValidation: boolean = false,
        forceValidation: boolean = false,
        isActive: boolean = false
    ): Promise<void> {
        const uri = normalizeUri(URI.file(filePath).toString());
        const owners = this.stateStore.projectRegistry.getOwningProjects(uri);
        const folder = this.stateStore.projectRegistry.findContainingWorkspaceFolder(uri);

        if (owners.length > 0 && (isActive || owners.some(o => o.kind === 'tpj'))) {
            for (const owner of owners) {
                const branchVisited = owners.length > 1 ? new Set(indexed) : indexed;
                await this.indexFileIntoScope(
                    filePath,
                    owner.scopeManager,
                    branchVisited,
                    skipValidation,
                    forceValidation,
                    isActive || owner.kind === 'tpj',
                    true
                );
            }
            return;
        }

        if (!isActive && folder) {
            const nonIncMgr = this.stateStore.projectRegistry.getNonIncludedScopeManager(folder.uri);
            await this.indexFileIntoScope(filePath, nonIncMgr, indexed, skipValidation, forceValidation, false, false);
            return;
        }

        const scopeMgr = this.stateStore.getScopeManager(uri);
        await this.indexFileIntoScope(filePath, scopeMgr, indexed, skipValidation, forceValidation, isActive, true);
    }

    /**
     * Parses a file once (reusing `stateStore.indexedDocs` AST cache when `mtimeMs` matches),
     * builds its FileScope into `targetScopeManager`, updates `includeGraph`, and recurses includes.
     */
    public async indexFileIntoScope(
        filePath: string,
        targetScopeManager: ScopeManager,
        indexed: Set<string> = new Set(),
        skipValidation: boolean = false,
        forceValidation: boolean = false,
        isActive: boolean = false,
        recurseIncludes: boolean = true
    ): Promise<void> {
        const uri = normalizeUri(URI.file(filePath).toString());
        if (indexed.has(uri)) return;
        indexed.add(uri);

        const ext = path.extname(filePath).toLowerCase();
        const isXml = ext === '.xml' || ext === '.tdlxml';

        const openState = this.stateStore.getOpen(uri);
        if (openState) {
            if (!isXml) {
                const hasScope = targetScopeManager.fileMap.has(uri);
                const wasWorkspace = hasScope ? targetScopeManager.isFileWorkspaceScope(uri) : undefined;
                const isWorkspace = !isActive;
                if (!hasScope || wasWorkspace !== isWorkspace) {
                    targetScopeManager.buildFileScope(uri, openState.sourceFile, isWorkspace);
                    targetScopeManager.projectScope.referenceIndex.clearFile(uri);
                    targetScopeManager.projectScope.referenceIndex.indexFile(uri, openState.sourceFile);
                }
            }

            if (recurseIncludes) {
                const includes = this.graphManager.updateIncludeGraph(uri, openState.sourceFile);
                const promises: Promise<void>[] = [];
                for (const includedUri of includes) {
                    promises.push(
                        this.indexFileIntoScope(
                            URI.parse(normalizeUri(includedUri)).fsPath,
                            targetScopeManager,
                            indexed,
                            skipValidation,
                            forceValidation,
                            isActive,
                            recurseIncludes
                        )
                    );
                }
                if (promises.length > 0) await Promise.all(promises);
            }
            return;
        }

        let sourceFile: SourceFile;
        let content: string | undefined;

        try {
            const stat = await this.fileAccess.stat(filePath);
            if (!stat) return;

            const lastMtime = this.fileTimestamps.get(uri);
            const cached = this.stateStore.getIndexed(uri);
            const hasScope = targetScopeManager.fileMap.has(uri);
            const wasWorkspace = hasScope ? targetScopeManager.isFileWorkspaceScope(uri) : undefined;
            const isWorkspace = !isActive;

            if (lastMtime !== undefined && lastMtime === stat.mtimeMs && cached) {
                sourceFile = cached.sourceFile;

                // Reuse cached AST across multiple projects without re-parsing!
                if (!hasScope || wasWorkspace !== isWorkspace) {
                    targetScopeManager.buildFileScope(uri, sourceFile, isWorkspace);
                    if (!isXml) {
                        targetScopeManager.projectScope.referenceIndex.clearFile(uri);
                        targetScopeManager.projectScope.referenceIndex.indexFile(uri, sourceFile);
                    }
                }

                if (recurseIncludes) {
                    const includes = this.graphManager.updateIncludeGraph(uri, sourceFile);
                    const promises: Promise<void>[] = [];
                    for (const includedUri of includes) {
                        promises.push(
                            this.indexFileIntoScope(
                                URI.parse(normalizeUri(includedUri)).fsPath,
                                targetScopeManager,
                                indexed,
                                skipValidation,
                                forceValidation,
                                isActive,
                                recurseIncludes
                            )
                        );
                    }
                    if (promises.length > 0) await Promise.all(promises);
                } else {
                    this.graphManager.updateIncludeGraph(uri, sourceFile);
                }

                if (!forceValidation) {
                    return;
                }
            } else {
                this.fileTimestamps.set(uri, stat.mtimeMs);
                content = await this.fileAccess.readFile(filePath, 'utf-8');

                await new Promise(resolve => setImmediate(resolve));

                if (isXml) {
                    sourceFile = parseXmlToAst(content, targetScopeManager);
                } else {
                    const parser = new Parser(content, undefined, targetScopeManager.getFunctionArity.bind(targetScopeManager));
                    sourceFile = parser.parse();
                }

                if (!isXml) {
                    this.stateStore.setIndexed(uri, { sourceFile, diagnostics: [], mtimeMs: stat.mtimeMs });
                }

                targetScopeManager.buildFileScope(uri, sourceFile, !isActive);
                const includes = this.graphManager.updateIncludeGraph(uri, sourceFile);

                if (recurseIncludes) {
                    const promises: Promise<void>[] = [];
                    for (const includedUri of includes) {
                        promises.push(
                            this.indexFileIntoScope(
                                URI.parse(normalizeUri(includedUri)).fsPath,
                                targetScopeManager,
                                indexed,
                                skipValidation,
                                forceValidation,
                                isActive,
                                recurseIncludes
                            )
                        );
                    }

                    targetScopeManager.projectScope.referenceIndex.clearFile(uri);
                    if (!isXml) {
                        targetScopeManager.projectScope.referenceIndex.indexFile(uri, sourceFile);
                    }

                    if (promises.length > 0) await Promise.all(promises);
                } else if (!isXml) {
                    targetScopeManager.projectScope.referenceIndex.clearFile(uri);
                    targetScopeManager.projectScope.referenceIndex.indexFile(uri, sourceFile);
                }
            }

            if (skipValidation) {
                this.diagnosticPublisher.publish(uri, []);
                return;
            }

            const shouldValidate =
                this.stateStore.isMetadataLoaded &&
                !this.scanningInProgress &&
                (isActive || this.graphManager.isUriActive(uri));

            if (!shouldValidate) {
                this.diagnosticPublisher.publish(uri, []);
                return;
            }

            if (content === undefined) {
                content = await this.fileAccess.readFile(filePath, 'utf-8');
            }
            const doc = TextDocument.create(uri, isXml ? 'xml' : 'tdl', 1, content);
            const owners = this.stateStore.getAllProjectsForUri(uri, doc.languageId);

            const diagnostics: Diagnostic[] = sourceFile.errors.map(error => ({
                severity: DiagnosticSeverity.Error,
                range: { start: doc.positionAt(error.start), end: doc.positionAt(error.end) },
                message: error.message,
                code: error.code,
                source: 'tdl'
            }));

            const semanticDiags = await validateSourceFileForProjects(
                sourceFile,
                doc,
                owners.length > 0 ? owners : [{
                    id: targetScopeManager.projectId,
                    name: targetScopeManager.projectId,
                    kind: 'standalone',
                    rootUris: new Set([uri]),
                    includedUris: new Set([uri]),
                    scopeManager: targetScopeManager
                }],
                this.resolveIncludePath,
                this.graphManager
            );
            diagnostics.push(...semanticDiags);

            const finalDiagnostics = filterDiagnostics(diagnostics);
            this.diagnosticPublisher.publish(uri, finalDiagnostics);
            if (!isXml) {
                this.stateStore.setIndexed(uri, { sourceFile, diagnostics: finalDiagnostics, mtimeMs: stat.mtimeMs });
            }
        } catch (err) {
            logger.warn(`Error indexing file ${filePath}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        }
    }

    public async revalidateAll(openDocs: { uri: string }[]): Promise<void> {
        if (this.revalidateTimeout) {
            clearTimeout(this.revalidateTimeout);
        }

        return new Promise((resolve) => {
            this.revalidateTimeout = setTimeout(async () => {
                this.revalidateTimeout = null;

                const t0 = Date.now();
                if (this.disposed || !this.hasInitialScanStarted || this.scanningInProgress) {
                    resolve();
                    return;
                }

                const allManagers = this.stateStore.getAllScopeManagers();
                for (const mgr of allManagers) {
                    mgr.isBulkRevalidating = true;
                }

                logger.trace(`[Perf] revalidateAll started for ${openDocs.length} open docs...`);

                // 1. Revalidate all open documents first
                const openPromises: Promise<void>[] = [];
                for (const docInfo of openDocs) {
                    const openState = this.stateStore.getOpen(normalizeUri(docInfo.uri));
                    if (openState?.document && this.documentLifecycle) {
                        openPromises.push(this.documentLifecycle.rebuild(openState.document));
                    }
                }
                if (openPromises.length > 0) {
                    await Promise.all(openPromises);
                }

                // 2. Validate closed active project files (each unique URI once across all owning projects)
                const activeClosedUris = new Set<string>();
                for (const uriStr of this.stateStore.getAllIndexedUris()) {
                    const normUri = normalizeUri(uriStr);
                    if (this.stateStore.getOpen(normUri)) continue;
                    const owners = this.stateStore.projectRegistry.getOwningProjects(normUri);
                    if (owners.some(o => o.kind === 'tpj') || this.graphManager.isUriActive(normUri)) {
                        activeClosedUris.add(normUri);
                    } else {
                        this.diagnosticPublisher.publish(normUri, []);
                    }
                }

                const promises: Promise<void>[] = [];
                for (const normUri of activeClosedUris) {
                    if (this.disposed) break;
                    const fsPath = URI.parse(normUri).fsPath;
                    promises.push(
                        this.validateClosedUri(normUri, fsPath).catch(err => {
                            logger.error(`Error validating closed file ${fsPath}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
                        })
                    );

                    if (promises.length >= 50) {
                        await Promise.all(promises);
                        promises.length = 0;
                        await new Promise(r => setImmediate(r));
                    }
                }
                if (promises.length > 0) {
                    await Promise.all(promises);
                }

                const elapsed = Date.now() - t0;
                logger.trace(`[Perf] revalidateAll completed in ${elapsed}ms for ${openDocs.length} open docs and ${activeClosedUris.size} active closed files.`);

                for (const mgr of this.stateStore.getAllScopeManagers()) {
                    mgr.isBulkRevalidating = false;
                    mgr.definitionsInScopeCache.clear();
                }

                this.graphManager.notifyActiveUrisChanged();
                resolve();
            }, 500);
        });
    }

    public dispose(): void {
        this.disposed = true;
        this.scanQueue = [];
        if (this.revalidateTimeout) {
            clearTimeout(this.revalidateTimeout);
            this.revalidateTimeout = null;
        }
    }

    private async validateClosedUri(normUri: string, fsPath: string): Promise<void> {
        const cached = this.stateStore.getIndexed(normUri);
        if (!cached) {
            await this.indexFile(fsPath, new Set(), false, true, true);
            return;
        }
        const owners = this.stateStore.projectRegistry.getOwningProjects(normUri);
        if (owners.length === 0) {
            this.diagnosticPublisher.publish(normUri, []);
            return;
        }
        const content = await this.fileAccess.readFile(fsPath, 'utf-8');
        const ext = path.extname(fsPath).toLowerCase();
        const isXml = ext === '.xml' || ext === '.tdlxml';
        const doc = TextDocument.create(normUri, isXml ? 'xml' : 'tdl', 1, content);

        const diagnostics: Diagnostic[] = cached.sourceFile.errors.map(error => ({
            severity: DiagnosticSeverity.Error,
            range: { start: doc.positionAt(error.start), end: doc.positionAt(error.end) },
            message: error.message,
            code: error.code,
            source: 'tdl'
        }));

        const semanticDiags = await validateSourceFileForProjects(
            cached.sourceFile,
            doc,
            owners,
            this.resolveIncludePath,
            this.graphManager
        );
        diagnostics.push(...semanticDiags);

        const finalDiagnostics = filterDiagnostics(diagnostics);
        this.diagnosticPublisher.publish(normUri, finalDiagnostics);
        cached.diagnostics = finalDiagnostics;
    }

    public clearFolderSymbols(folderPath: string): void {
        this.graphManager.invalidateCache();
        const removedUris = this.stateStore.projectRegistry.removeFolder(folderPath);
        const normFolder = path.resolve(folderPath).replace(/\\/g, '/').toLowerCase();
        const isInsideFolder = (uri: string): boolean => {
            try {
                const p = path.resolve(URI.parse(uri).fsPath).replace(/\\/g, '/').toLowerCase();
                return p === normFolder || p.startsWith(normFolder + '/');
            } catch {
                return false;
            }
        };

        for (const uri of removedUris) {
            this.stateStore.deleteIndexed(uri);
            this.fileTimestamps.delete(uri);
            if (uri.toLowerCase().endsWith('.tpj')) {
                this.graphManager.removeTpjRoots(uri);
            }
        }

        for (const [uri, children] of this.graphManager.includeGraph.entries()) {
            if (isInsideFolder(uri)) {
                this.graphManager.includeGraph.delete(uri);
            } else {
                for (const childUri of Array.from(children)) {
                    if (isInsideFolder(childUri)) {
                        children.delete(childUri);
                    }
                }
                if (children.size === 0) {
                    this.graphManager.includeGraph.delete(uri);
                }
            }
        }

        for (const [uri, parents] of this.graphManager.parentGraph.entries()) {
            if (isInsideFolder(uri)) {
                this.graphManager.parentGraph.delete(uri);
            } else {
                for (const parentUri of Array.from(parents)) {
                    if (isInsideFolder(parentUri)) {
                        parents.delete(parentUri);
                    }
                }
                if (parents.size === 0) {
                    this.graphManager.parentGraph.delete(uri);
                }
            }
        }

        this.graphManager.notifyActiveUrisChanged();
    }
}
