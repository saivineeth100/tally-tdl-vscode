import * as path from 'path';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { SourceFile } from '../core/ast/ast';
import { Parser } from '../core/parser/parser';
import { parseXmlToAst } from '../core/xml/xmlAdapter';
import { bindSourceFileCalls } from '../semantics/functionCallBinder';
import { normalizeUri } from '../utils/uri';
import { logger } from '../logger';
import { validateSourceFileForProjects } from '../validation';
import { DocumentStateStore } from './documentStateStore';
import { IncludeGraphManager } from './includeGraphManager';
import { WorkspaceScanner } from './workspaceScanner';
import { DiagnosticPublisher } from '../ports/diagnosticPublisher';
import { Scheduler } from '../ports/scheduler';
import { filterDiagnostics } from '../utils/settingsManager';
import { ProjectContext } from './projectRegistry';
import { clearSemanticTokenCache } from '../features/semanticTokens/semanticTokens';

/**
 * Manages the lifecycle of documents (open, close, change) and triggers single-AST / multi-project rebuilds.
 */
export class DocumentLifecycleService {
    private rebuildTimers = new Map<string, unknown>();
    private readonly REBUILD_DELAY = 200; // ms
    public pendingOpenDocuments = new Map<string, TextDocument>();

    constructor(
        private stateStore: DocumentStateStore,
        private graphManager: IncludeGraphManager,
        private scanner: WorkspaceScanner,
        private diagnosticPublisher: DiagnosticPublisher,
        private scheduler: Scheduler,
        private client: import('../ports/clientGateway').ClientGateway,
        private resolveIncludePath?: (currentPath: string, name: string) => string | null,
        private documentLoader?: import('./documentLoader').DocumentLoader
    ) {}

    public onDidOpen(document: TextDocument): void {
        const uriStr = document.uri;
        logger.trace(`[Trace] Server RECEIVED onDidOpen for ${path.basename(uriStr)}`);
        this.stateStore.deleteIndexed(uriStr);

        if (!this.scanner.hasInitialScanStarted || this.scanner.scanningInProgress) {
            this.pendingOpenDocuments.set(uriStr, document);
            return;
        }

        this.rebuild(document);
    }

    public onDidChangeContent(document: TextDocument): void {
        const uri = document.uri;
        if (this.pendingOpenDocuments.has(uri)) {
            this.pendingOpenDocuments.set(uri, document);
            return;
        }

        try {
            this.updateAstAndScope(document);
        } catch (err) {
            logger.error(`[DocumentLifecycle] updateAstAndScope failed for ${uri}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        }

        const existing = this.rebuildTimers.get(uri);
        if (existing) this.scheduler.clearTimeout(existing);

        this.rebuildTimers.set(uri, this.scheduler.setTimeout(() => {
            this.rebuildTimers.delete(uri);
            void this.rebuild(document);
        }, this.REBUILD_DELAY));
    }

    public processPendingDocuments(): void {
        for (const [, document] of this.pendingOpenDocuments.entries()) {
            this.rebuild(document);
        }
        this.pendingOpenDocuments.clear();
    }

    public onDidClose(document: TextDocument): void {
        const uriStr = document.uri;
        const normUri = normalizeUri(uriStr);

        const existingTimer = this.rebuildTimers.get(uriStr);
        if (existingTimer) {
            this.scheduler.clearTimeout(existingTimer);
            this.rebuildTimers.delete(uriStr);
        }

        this.pendingOpenDocuments.delete(uriStr);
        this.stateStore.deleteOpen(normUri);
        clearSemanticTokenCache(uriStr);
        clearSemanticTokenCache(normUri);

        const owners = this.stateStore.projectRegistry.getOwningProjects(normUri, document.languageId);

        this.graphManager.invalidateCache();

        const fsPath = URI.parse(normUri).fsPath;
        const hasTpjOwner = owners.some(o => o.kind === 'tpj');
        const stillActive = hasTpjOwner || this.graphManager.isUriActive(normUri);

        if (!stillActive) {
            // Standalone or no-tpj closed unreferenced file should no longer pollute active ProjectScopes
            for (const owner of owners) {
                owner.scopeManager.projectScope.referenceIndex.clearFile(normUri);
                if (owner.kind === 'standalone' || owner.kind === 'untitled') {
                    this.stateStore.projectRegistry.removeProject(owner.id);
                } else {
                    owner.scopeManager.removeFileScope(normUri);
                }
            }
        }

        if (!normUri.startsWith('untitled:')) {
            this.scanner.indexFile(fsPath, new Set(), false, false, stillActive).catch(err => {
                logger.warn(`Failed to re-index closed file: ${err instanceof Error ? err.stack || err.message : String(err)}`);
            });
        }

        if (!stillActive) {
            this.diagnosticPublisher.publish(uriStr, []);
        }
        this.graphManager.notifyActiveUrisChanged();
        this.graphManager.scheduleScopeDidChange(normUri);
    }

    public async rebuild(doc: TextDocument): Promise<void> {
        try {
            this.updateAstAndScope(doc);
            await this.validateAndPublish(doc);
        } catch (err) {
            logger.error(`[DocumentLifecycle] rebuild failed for ${doc.uri}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        }
    }

    private isXmlDoc(doc: TextDocument): boolean {
        const lower = doc.uri.toLowerCase();
        return doc.languageId === 'xml' || doc.languageId === 'tdlxml' || lower.endsWith('.xml') || lower.endsWith('.tdlxml');
    }

    public updateAstAndScope(doc: TextDocument): void {
        const t0 = Date.now();
        let sourceFile: SourceFile;
        const text = doc.getText();
        const isXml = this.isXmlDoc(doc);

        const normUri = normalizeUri(doc.uri);
        const primaryScopeMgr = this.stateStore.getScopeManager(normUri, doc.languageId);

        const oldDocState = this.stateStore.getOpen(normUri);
        const oldSourceFile = oldDocState?.sourceFile;

        if (isXml) {
            sourceFile = parseXmlToAst(text, primaryScopeMgr);
        } else {
            const parser = new Parser(text, oldSourceFile);
            sourceFile = parser.parse();
        }
        const t1 = Date.now();

        this.stateStore.setOpen(normUri, { sourceFile, diagnostics: oldDocState?.diagnostics || [], document: doc });
        this.graphManager.updateIncludeGraph(normUri, sourceFile);

        const owners = this.stateStore.getAllProjectsForUri(normUri, doc.languageId);
        const isActive = this.graphManager.isUriActive(normUri);

        if (!isXml) {
            // Remove from nonIncluded workspace pool when open as active editor document
            this.stateStore.projectRegistry.removeUriFromNonIncluded(normUri);

            for (const owner of owners) {
                const ownerActive =
                    owner.kind === 'tpj' ||
                    owner.kind === 'standalone' ||
                    owner.kind === 'untitled' ||
                    isActive;
                owner.scopeManager.buildFileScope(normUri, sourceFile, !ownerActive);
                owner.scopeManager.projectScope.referenceIndex.clearFile(normUri);
                owner.scopeManager.projectScope.referenceIndex.indexFile(normUri, sourceFile);
            }
            bindSourceFileCalls(sourceFile, primaryScopeMgr);
        } else if (owners.length > 0 && (owners[0].kind === 'standalone' || owners[0].kind === 'untitled')) {
            owners[0].scopeManager.buildFileScope(normUri, sourceFile, !isActive);
            owners[0].scopeManager.projectScope.referenceIndex.clearFile(normUri);
            owners[0].scopeManager.projectScope.referenceIndex.indexFile(normUri, sourceFile);
        }

        const t2 = Date.now();
        logger.trace(`[Perf] updateAstAndScope ${path.basename(doc.uri)}: Total=${t2 - t0}ms (Parse=${t1 - t0}ms, Sym/Scope=${t2 - t1}ms)`);
        this.graphManager.scheduleScopeDidChange(normUri, owners[0]?.id);
    }

    private async syncProjectMembership(normUri: string, sourceFile: SourceFile, owners: ProjectContext[], isXml: boolean): Promise<void> {
        const includes = this.graphManager.updateIncludeGraph(normUri, sourceFile);

        for (const owner of owners) {
            if (owner.kind === 'tpj') {
                const reachable = this.graphManager.getProjectNodes(normUri, owner.id);
                const { added, removed } = this.stateStore.projectRegistry.setProjectIncludedUris(owner.id, reachable);
                await this.hydrateProjectMembers(owner, added, removed);
            } else {
                const reachable = this.graphManager.getProjectNodes(normUri, owner.id);
                for (const incUri of includes) {
                    const normInc = normalizeUri(incUri);
                    reachable.add(normInc);
                    this.stateStore.projectRegistry.addUriToProject(normInc, owner.id);
                }
                for (const memberUri of reachable) {
                    if (memberUri === normUri) continue;
                    const openMember = this.stateStore.getOpen(memberUri);
                    if (openMember) {
                        if (!isXml && !owner.scopeManager.fileMap.has(memberUri)) {
                            owner.scopeManager.buildFileScope(memberUri, openMember.sourceFile, false);
                            owner.scopeManager.projectScope.referenceIndex.indexFile(memberUri, openMember.sourceFile);
                        }
                        continue;
                    }
                    const cachedMember = this.stateStore.getIndexed(memberUri);
                    if (cachedMember) {
                        this.stateStore.projectRegistry.removeUriFromNonIncluded(memberUri);
                        if (!owner.scopeManager.fileMap.has(memberUri) || owner.scopeManager.isFileWorkspaceScope(memberUri)) {
                            owner.scopeManager.buildFileScope(memberUri, cachedMember.sourceFile, false);
                            owner.scopeManager.projectScope.referenceIndex.clearFile(memberUri);
                            owner.scopeManager.projectScope.referenceIndex.indexFile(memberUri, cachedMember.sourceFile);
                        }
                    } else if (!memberUri.startsWith('untitled:')) {
                        await this.scanner.indexFileIntoScope(
                            URI.parse(memberUri).fsPath,
                            owner.scopeManager,
                            new Set([normUri]),
                            true,
                            false,
                            true
                        );
                    }
                }
            }
        }
    }

    private async hydrateProjectMembers(owner: ProjectContext, added: string[], removed: string[]): Promise<void> {
        for (const addedUri of added) {
            this.stateStore.projectRegistry.removeUriFromNonIncluded(addedUri);
            const openState = this.stateStore.getOpen(addedUri);
            if (openState) {
                owner.scopeManager.buildFileScope(addedUri, openState.sourceFile, false);
                owner.scopeManager.projectScope.referenceIndex.clearFile(addedUri);
                owner.scopeManager.projectScope.referenceIndex.indexFile(addedUri, openState.sourceFile);
                continue;
            }
            const cachedState = this.stateStore.getIndexed(addedUri);
            if (cachedState) {
                owner.scopeManager.buildFileScope(addedUri, cachedState.sourceFile, false);
                owner.scopeManager.projectScope.referenceIndex.clearFile(addedUri);
                owner.scopeManager.projectScope.referenceIndex.indexFile(addedUri, cachedState.sourceFile);
                continue;
            }
            if (!addedUri.startsWith('untitled:')) {
                await this.scanner.indexFileIntoScope(
                    URI.parse(addedUri).fsPath,
                    owner.scopeManager,
                    new Set(),
                    false,
                    false,
                    true
                );
            }
        }

        // Demote orphaned closed files back to workspace folder's non-included pool for Auto-Include
        for (const remUri of removed) {
            if (this.stateStore.getOpen(remUri)) continue;
            const remainingOwners = this.stateStore.projectRegistry.getOwningProjects(remUri);
            if (remainingOwners.length === 0) {
                const cachedState = this.stateStore.getIndexed(remUri);
                const folder = this.stateStore.projectRegistry.findContainingWorkspaceFolder(remUri);
                if (cachedState && folder) {
                    const nonIncMgr = this.stateStore.projectRegistry.getNonIncludedScopeManager(folder.uri);
                    nonIncMgr.buildFileScope(remUri, cachedState.sourceFile, true);
                }
                if (!this.graphManager.isUriActive(remUri)) {
                    this.diagnosticPublisher.publish(remUri, []);
                }
            }
        }
    }

    public async validateAndPublish(doc: TextDocument, validateDependents: boolean = true): Promise<void> {
        const t2 = Date.now();
        const normUri = normalizeUri(doc.uri);
        const docState = this.stateStore.getOpen(normUri);
        if (!docState) return;

        const sourceFile = docState.sourceFile;
        const isStale = (): boolean => {
            const latest = this.stateStore.getOpen(normUri);
            return !latest || (latest.document !== undefined && latest.document !== doc) || latest.sourceFile !== sourceFile;
        };

        const isXml = this.isXmlDoc(doc);
        const owners = this.stateStore.getAllProjectsForUri(normUri, doc.languageId);

        await this.syncProjectMembership(normUri, sourceFile, owners, isXml);
        if (isStale()) return;

        const t3 = Date.now();

        const syntaxDiagnostics: Diagnostic[] = sourceFile.errors.map(error => ({
            severity: DiagnosticSeverity.Error,
            range: { start: doc.positionAt(error.start), end: doc.positionAt(error.end) },
            message: error.message,
            code: error.code,
            source: 'tdl'
        }));

        const diagnostics: Diagnostic[] = [...syntaxDiagnostics];

        if (!this.scanner.scanningInProgress && this.stateStore.isMetadataLoaded && this.scanner.hasInitialScanStarted) {
            const semanticDiagnostics = await validateSourceFileForProjects(
                sourceFile,
                doc,
                owners,
                this.resolveIncludePath,
                this.graphManager
            );
            diagnostics.push(...semanticDiagnostics);
        }
        if (isStale()) return;
        const t4 = Date.now();

        this.stateStore.setOpen(normUri, { sourceFile, diagnostics, document: doc });
        this.graphManager.notifyActiveUrisChanged();

        const finalDiagnostics = filterDiagnostics(diagnostics);
        this.diagnosticPublisher.publish(doc.uri, finalDiagnostics);

        this.client.refreshSemanticTokens();
        this.client.refreshCodeLens();

        logger.trace(`[Perf] validateAndPublish ${path.basename(doc.uri)}: Total=${t4 - t2}ms (Includes=${t3 - t2}ms, Validate=${t4 - t3}ms)`);

        if (validateDependents) {
            const dependentUris = new Set<string>();
            for (const owner of owners) {
                for (const u of this.graphManager.getProjectNodes(normUri, owner.id)) {
                    dependentUris.add(u);
                }
            }

            for (const [openUri, openState] of this.stateStore.getAllDocs()) {
                const normOpenUri = normalizeUri(openUri);
                if (normOpenUri !== normUri && openState.document && dependentUris.has(normOpenUri)) {
                    this.validateAndPublish(openState.document, false).catch(err => {
                        logger.error(`Failed to validate dependent doc ${normOpenUri}: ${err}`);
                    });
                }
            }
        }
    }

    public dispose(): void {
        for (const timer of this.rebuildTimers.values()) {
            this.scheduler.clearTimeout(timer);
        }
        this.rebuildTimers.clear();
    }
}
