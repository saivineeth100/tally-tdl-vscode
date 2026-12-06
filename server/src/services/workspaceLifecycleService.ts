import {
    InitializeParams,
    InitializeResult,
    FileChangeType,
    DidChangeConfigurationParams,
    WorkspaceFoldersChangeEvent
} from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import * as path from 'path';
import * as fs from 'fs';

import { DocumentStateStore } from './documentStateStore';
import { logger } from '../logger';
import { updateSettings } from '../utils/settingsManager';
import {
    loadMetadata as loadNewMetadata,
    loadExternalLibraries,
    buildExternalLibraryLayers
} from '../semantics/metadataLoader';
import { getServerCapabilities } from '../protocol/capabilities';
import { normalizeUri } from '../utils/uri';

export class WorkspaceLifecycleService {
    public globalWorkspaceFolders: string[] = [];
    public hasWorkspaceFolderCapability: boolean = false;
    public initParams: InitializeParams | undefined;
    public currentTargetVersion: string = '7.0';
    private globalExternalLibraryPaths: string[] = [];

    // Set by createServerRuntime to resolve circular dependency during construction
    public scanner?: import('./workspaceScanner').WorkspaceScanner;
    public documentLifecycle?: import('./documentLifecycleService').DocumentLifecycleService;
    public graphManager?: import('./includeGraphManager').IncludeGraphManager;

    constructor(
        private client: import('../ports/clientGateway').ClientGateway,
        private stateStore: DocumentStateStore,
        private fileAccess: import('../ports/fileAccess').FileAccess
    ) {
        this.resolveIncludePath = this.resolveIncludePath.bind(this);
    }

    /**
     * Resolves an `[Include: ...]` / `[Import: ...]` path relative to `currentPath`'s directory,
     * and only within the containing workspace folder (never leaking across separate workspace folders).
     */
    public resolveIncludePath(currentPath: string, includeName: string): string | null {
        const currentDirPath = path.resolve(path.dirname(currentPath), includeName);
        if (this.fileAccess.existsSync(currentDirPath)) {
            if (fs.existsSync(currentDirPath)) {
                try {
                    return fs.realpathSync.native(currentDirPath);
                } catch {
                    return currentDirPath;
                }
            }
            return currentDirPath;
        }

        // Only fall back to the containing workspace folder root (never arbitrary other folders)
        const containingFolder = this.stateStore.projectRegistry.findContainingWorkspaceFolder(currentPath);
        if (containingFolder) {
            const rootPath = path.resolve(containingFolder.fsPath, includeName);
            if (this.fileAccess.existsSync(rootPath)) {
                if (fs.existsSync(rootPath)) {
                    try {
                        return fs.realpathSync.native(rootPath);
                    } catch {
                        return rootPath;
                    }
                }
                return rootPath;
            }
        }

        return null;
    }

    public async loadMetadata(version: string) {
        let dataDir = path.resolve(__dirname, './data');
        if (!fs.existsSync(dataDir)) {
            dataDir = path.resolve(__dirname, '../../data');
        }

        this.stateStore.globalStore.clearAllMetadataAndBase();
        await loadNewMetadata(dataDir, version, this.stateStore.globalStore, false);
    }

    public async initialize(params: InitializeParams): Promise<InitializeResult> {
        this.initParams = params;

        if (params.workspaceFolders) {
            this.globalWorkspaceFolders = params.workspaceFolders.map(f => URI.parse(f.uri).fsPath);
            this.stateStore.projectRegistry.setWorkspaceFolders(this.globalWorkspaceFolders);
            if (this.scanner) this.scanner.workspaceFolders = this.globalWorkspaceFolders;
        }

        const capabilities = params.capabilities;
        this.hasWorkspaceFolderCapability = !!(
            capabilities.workspace && !!capabilities.workspace.workspaceFolders
        );

        return {
            capabilities: getServerCapabilities()
        };
    }

    private async applyFolderConfiguration(folderUri: string): Promise<void> {
        try {
            const folderSettings = await this.client.getConfiguration<any>('tallyTDL', folderUri);
            if (!folderSettings) return;

            if (Array.isArray(folderSettings.externalLibraries)) {
                const globalSet = new Set(this.globalExternalLibraryPaths.map(p => path.resolve(p).toLowerCase()));
                const folderOnlyPaths = folderSettings.externalLibraries.filter(
                    (p: string) => typeof p === 'string' && !globalSet.has(path.resolve(p).toLowerCase())
                );
                if (folderOnlyPaths.length > 0) {
                    const layers = await buildExternalLibraryLayers(folderOnlyPaths);
                    this.stateStore.projectRegistry.setFolderExternalLibraries(folderUri, layers);
                } else {
                    this.stateStore.projectRegistry.setFolderExternalLibraries(folderUri, []);
                }
            }
        } catch (err) {
            logger.warn(`Failed to load scoped configuration for ${folderUri}: ${err}`);
        }
    }

    private async refreshAllFolderConfigurations(): Promise<void> {
        for (const folder of this.stateStore.projectRegistry.getWorkspaceFolders()) {
            await this.applyFolderConfiguration(folder.uri);
        }
    }

    public async initialized() {
        if (this.scanner) {
            this.scanner.onScanComplete = () => {
                this.client.refreshSemanticTokens();
                this.client.refreshCodeLens();
            };
        }

        const settings = await this.client.getConfiguration<any>('tallyTDL');
        if (settings) {
            updateSettings(settings);
            if (settings.targetVersion) {
                this.currentTargetVersion = settings.targetVersion;
            }
        }

        // Load immutable Global Scope ONCE per server
        await this.loadMetadata(this.currentTargetVersion);
        this.stateStore.isMetadataLoaded = true;

        if (this.scanner && !this.scanner.scanningInProgress) {
            this.scanner.revalidateAll(Array.from(this.stateStore.getAllDocs()).map(d => ({ uri: d[0] })))
                .catch(e => logger.error(`Revalidation failed after metadata load: ${e}`));
        }

        this.client.refreshSemanticTokens();
        this.client.refreshCodeLens();

        if (settings) {
            if (settings.excludePaths && Array.isArray(settings.excludePaths) && this.scanner) {
                this.scanner.setExcludePaths(settings.excludePaths);
            }
            if (settings.externalLibraries && Array.isArray(settings.externalLibraries)) {
                this.globalExternalLibraryPaths = settings.externalLibraries;
                await loadExternalLibraries(settings.externalLibraries, this.stateStore.globalStore);
            }
        }

        let initialFolderUris: string[] = [];
        if (this.initParams && this.initParams.workspaceFolders && this.initParams.workspaceFolders.length > 0) {
            this.globalWorkspaceFolders = this.initParams.workspaceFolders.map(f => URI.parse(f.uri).fsPath);
            this.stateStore.projectRegistry.setWorkspaceFolders(this.globalWorkspaceFolders);
            initialFolderUris = this.initParams.workspaceFolders.map(f => f.uri);
        } else if (this.hasWorkspaceFolderCapability) {
            const folders = await this.client.getWorkspaceFolders();
            if (folders && folders.length > 0) {
                this.globalWorkspaceFolders = folders.map(f => URI.parse(f.uri).fsPath);
                this.stateStore.projectRegistry.setWorkspaceFolders(this.globalWorkspaceFolders);
                initialFolderUris = folders.map(f => f.uri);
            }
        }

        if (initialFolderUris.length > 0 && this.scanner) {
            for (const folderUri of initialFolderUris) {
                await this.applyFolderConfiguration(folderUri);
            }
            this.scanner.workspaceFolders = this.globalWorkspaceFolders;
            this.scanner.scanWorkspaceFolders(initialFolderUris);
        } else {
            const fallbackResult = this.fallbackInitParams(this.initParams);
            if (!fallbackResult && this.scanner) {
                this.scanner.completeInitialScan();
            }
        }
    }

    private fallbackInitParams(params: InitializeParams | undefined): boolean {
        if (params && params.rootUri) {
            const fsPath = URI.parse(params.rootUri).fsPath;
            this.globalWorkspaceFolders = [fsPath];
            this.stateStore.projectRegistry.setWorkspaceFolders(this.globalWorkspaceFolders);
            if (this.scanner) {
                this.scanner.workspaceFolders = this.globalWorkspaceFolders;
                this.scanner.scanWorkspaceFolders([params.rootUri]);
            }
            return true;
        } else if (params && params.rootPath) {
            const fsPath = URI.file(params.rootPath).fsPath;
            this.globalWorkspaceFolders = [fsPath];
            this.stateStore.projectRegistry.setWorkspaceFolders(this.globalWorkspaceFolders);
            if (this.scanner) {
                this.scanner.workspaceFolders = this.globalWorkspaceFolders;
                this.scanner.scanWorkspaceFolders([URI.file(params.rootPath).toString()]);
            }
            return true;
        }
        return false;
    }

    public async onDidChangeWorkspaceFolders(event: WorkspaceFoldersChangeEvent) {
        for (const folder of event.removed) {
            const folderPath = URI.parse(folder.uri).fsPath;
            this.globalWorkspaceFolders = this.globalWorkspaceFolders.filter(f => f !== folderPath);
            if (this.scanner) {
                this.scanner.workspaceFolders = this.globalWorkspaceFolders;
                this.scanner.clearFolderSymbols(folderPath);
            } else {
                this.stateStore.projectRegistry.removeFolder(folderPath);
            }
        }

        const addedUris: string[] = [];
        for (const folder of event.added) {
            const folderPath = URI.parse(folder.uri).fsPath;
            if (!this.globalWorkspaceFolders.includes(folderPath)) {
                this.globalWorkspaceFolders.push(folderPath);
                this.stateStore.projectRegistry.addWorkspaceFolder(folderPath);
                await this.applyFolderConfiguration(folder.uri);
                addedUris.push(folder.uri);
            }
        }

        if (addedUris.length > 0 && this.scanner) {
            this.scanner.workspaceFolders = this.globalWorkspaceFolders;
            this.scanner.scanWorkspaceFolders(addedUris);
        }
    }

    public async onDidChangeConfiguration(change: DidChangeConfigurationParams) {
        const tdlSettings = change.settings?.tallyTDL;
        const freshGlobalSettings = tdlSettings || (await this.client.getConfiguration<any>('tallyTDL'));

        if (freshGlobalSettings) {
            updateSettings(freshGlobalSettings);

            if (Array.isArray(freshGlobalSettings.excludePaths) && this.scanner) {
                this.scanner.setExcludePaths(freshGlobalSettings.excludePaths);
            }

            let requiresMetadataReload = false;
            if (freshGlobalSettings.targetVersion && freshGlobalSettings.targetVersion !== this.currentTargetVersion) {
                this.currentTargetVersion = freshGlobalSettings.targetVersion;
                requiresMetadataReload = true;
            }

            if (requiresMetadataReload) {
                this.client.showInformationMessage(`Tally TDL: Loading metadata for version ${this.currentTargetVersion}...`);
                this.stateStore.isMetadataLoaded = false;
                await this.loadMetadata(this.currentTargetVersion);
                this.stateStore.isMetadataLoaded = true;
            }

            if (Array.isArray(freshGlobalSettings.externalLibraries)) {
                this.globalExternalLibraryPaths = freshGlobalSettings.externalLibraries;
                await loadExternalLibraries(freshGlobalSettings.externalLibraries, this.stateStore.globalStore);
                for (const mgr of this.stateStore.getAllScopeManagers()) {
                    mgr.effectiveSchemaCache.clear();
                    mgr.definitionsInScopeCache.clear();
                }
            }
        }

        await this.refreshAllFolderConfigurations();
        this.client.refreshSemanticTokens();
        this.client.refreshCodeLens();

        if (this.scanner) {
            this.scanner.revalidateAll(Array.from(this.stateStore.getAllDocs()).map(d => ({ uri: d[0] })));
        }
        this.graphManager?.scheduleScopeDidChange();
    }

    public onDidChangeWatchedFiles(change: { changes: { uri: string; type: FileChangeType }[] }) {
        let shouldNotifyActive = false;
        const tpjFoldersToRescan = new Set<string>();

        for (const changeEvent of change.changes) {
            const normUri = normalizeUri(changeEvent.uri);
            if (normUri.toLowerCase().endsWith('.tpj')) {
                const folder = this.stateStore.projectRegistry.findContainingWorkspaceFolder(normUri);
                if (folder) {
                    tpjFoldersToRescan.add(folder.uri);
                }
                if (changeEvent.type === FileChangeType.Deleted) {
                    const projectId = `tpj:${normUri}`;
                    this.stateStore.projectRegistry.removeProject(projectId);
                    this.graphManager?.removeTpjRoots(normUri);
                }
                continue;
            }

            if (changeEvent.type === FileChangeType.Deleted) {
                for (const proj of this.stateStore.getAllProjectContexts()) {
                    proj.scopeManager.removeFileScope(normUri);
                    proj.scopeManager.projectScope.referenceIndex.clearFile(normUri);
                    this.stateStore.projectRegistry.removeUriFromProject(normUri, proj.id);
                }
                this.stateStore.projectRegistry.removeUriFromNonIncluded(normUri);
                this.stateStore.deleteIndexed(normUri);
                shouldNotifyActive = true;
            }
        }

        if (tpjFoldersToRescan.size > 0 && this.scanner) {
            this.scanner.scanWorkspaceFolders(Array.from(tpjFoldersToRescan));
        } else if (shouldNotifyActive && this.scanner) {
            this.scanner.revalidateAll(Array.from(this.stateStore.getAllDocs()).map(d => ({ uri: d[0] })));
        }
        if (change.changes.length > 0) {
            this.graphManager?.scheduleScopeDidChange();
        }
    }
}
