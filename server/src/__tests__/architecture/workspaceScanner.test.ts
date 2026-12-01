import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WorkspaceScanner } from '../../services/workspaceScanner';
import { DocumentStateStore } from '../../services/documentStateStore';
import { IncludeGraphManager } from '../../services/includeGraphManager';
import { DocumentLifecycleService } from '../../services/documentLifecycleService';
import { MockClientGateway, MockDiagnosticPublisher, InMemoryFileAccess, DeterministicScheduler } from '../harness/testAdapters';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { normalizeUri } from '../../utils/uri';

describe('Phase 1: Workspace Scanner - Open File Scope Migration', () => {
    let stateStore: DocumentStateStore;
    let graphManager: IncludeGraphManager;
    let fileAccess: InMemoryFileAccess;
    let diagnostics: MockDiagnosticPublisher;
    let client: MockClientGateway;
    let scanner: WorkspaceScanner;
    let lifecycle: DocumentLifecycleService;
    let scheduler: DeterministicScheduler;

    beforeEach(() => {
        stateStore = new DocumentStateStore();
        client = new MockClientGateway();
        diagnostics = new MockDiagnosticPublisher();
        fileAccess = new InMemoryFileAccess();
        scheduler = new DeterministicScheduler();

        graphManager = new IncludeGraphManager(stateStore, client);
        graphManager.resolveIncludePath = (currentPath: string, includeName: string) => {
            if (includeName === 'child.tdl') return 'z:\\test_workspace\\child.tdl';
            return null;
        };
        
        scanner = new WorkspaceScanner(stateStore, graphManager, fileAccess, diagnostics);

        lifecycle = new DocumentLifecycleService(
            stateStore,
            graphManager,
            scanner,
            diagnostics,
            scheduler,
            client
        );
        scanner.documentLifecycle = lifecycle;
    });

    it('correctly migrates an already open file to project scope during a workspace scan (via include)', async () => {
        // Setup file system with a .tpj file and a child file
        const rootUri = URI.file('z:/test_workspace').toString();
        const tpjPath = 'z:/test_workspace/project.tpj';
        const childPath = 'z:/test_workspace/child.tdl';
        
        fileAccess.set(tpjPath, 'Project File=child.tdl');
        fileAccess.set(childPath, '[Report: ChildReport]');

        // 1. Simulate the user opening the child file BEFORE the workspace scan starts.
        // Because there are no .tpj files known yet, this will be placed in project scope (as a standalone file).
        const childDoc = TextDocument.create(URI.file(childPath).toString(), 'tdl', 1, '[Report: ChildReport]');
        lifecycle.onDidOpen(childDoc);

        // Manually flush the pending open documents queue to simulate completion of the workspace scan
        lifecycle.processPendingDocuments();

        // Verify it was opened and has definitions in its isolated ScopeManager
        expect(stateStore.getOpen(childDoc.uri)).toBeDefined();
        const initialSymbolCount = stateStore.getScopeManager(childDoc.uri).getSymbolCount();
        expect(initialSymbolCount).toBeGreaterThan(0);

        // 2. Simulate the workspace scan starting
        await scanner['scanWorkspaceFolders']([rootUri]);

        // 3. Verify the file scope was successfully reconstructed and inserted into the .tpj ProjectScope
        const projMgr = stateStore.getScopeManager(childDoc.uri);
        const finalSymbolCount = projMgr.getSymbolCount();
        expect(finalSymbolCount).toBeGreaterThan(0);

        // Explicitly check that the child's definitions are accessible in the project scopeIndex
        const defs = projMgr.getGlobalDefinitionsByType('report', true);
        const childReportDef = defs.find((d: { name: string }) => d.name.toLowerCase() === 'childreport');
        expect(childReportDef).toBeDefined();
        expect(childReportDef?.uri).toBe(URI.file(childPath).toString());
    });

    it('correctly migrates an already open root project file to project scope during a workspace scan', async () => {
        const rootUri = URI.file('z:/test_workspace').toString();
        const tpjPath = 'z:/test_workspace/project.tpj';
        const mainPath = 'z:/test_workspace/main.tdl';
        
        fileAccess.set(tpjPath, 'Project File=main.tdl');
        fileAccess.set(mainPath, '[Report: MainReport]');

        // 1. Simulate the user opening the main file BEFORE the workspace scan starts.
        const mainDoc = TextDocument.create(URI.file(mainPath).toString(), 'tdl', 1, '[Report: MainReport]');
        lifecycle.onDidOpen(mainDoc);

        // 2. Simulate the workspace scan starting
        await scanner.scanWorkspaceFolders([rootUri]);

        // 2.5 Manually flush pending open documents
        lifecycle.processPendingDocuments();

        // 3. Verify the file was migrated to ProjectScope
        const mainMgr = stateStore.getScopeManager(mainDoc.uri);
        expect(mainMgr.isFileWorkspaceScope(mainDoc.uri)).toBe(false);

        // Verify that getScopeAt correctly finds the inner scope (since [Report: MainReport] starts at offset 0)
        const scopeAt = mainMgr.getScopeAt(mainDoc.uri, 0);
        expect(scopeAt).toBeDefined();
        expect(scopeAt?.kind).toBe('Definition');
        expect(scopeAt?.id).toBe('Report:MainReport');

        // Explicitly check that the main's definitions are accessible in the project scope index
        const defs = mainMgr.getGlobalDefinitionsByType('report', true);
        const mainReportDef = defs.find((d: { name: string }) => d.name.toLowerCase() === 'mainreport');
        expect(mainReportDef).toBeDefined();
        expect(mainReportDef?.uri).toBe(URI.file(mainPath).toString());
    });

    it('correctly traverses a nested "samples" directory collecting projects and non-included files in isolation', async () => {
        const rootUri = URI.file('z:/test_workspace').toString();
        
        fileAccess.set('z:/test_workspace/samples/projectA/main.tpj', 'Project File=foo.tdl');
        fileAccess.set('z:/test_workspace/samples/projectA/foo.tdl', '[Report: FooReport]');
        fileAccess.set('z:/test_workspace/samples/standalone/bar.tdl', '[Report: BarReport]');
        fileAccess.set('z:/test_workspace/standalone_root.tdl', '[Report: RootReport]');

        // 1. Simulate the workspace scan starting
        await scanner['scanWorkspaceFolders']([rootUri]);

        // 2. Project file should be in projectA's isolated ScopeManager
        const fooUri = URI.file('z:/test_workspace/samples/projectA/foo.tdl').toString();
        const projMgr = stateStore.getScopeManager(fooUri);
        expect(projMgr.isFileWorkspaceScope(fooUri)).toBe(false);

        // 3. Non-included files should be isolated in the workspace folder's nonIncluded pool (never leaking into projMgr)
        const folderEntry = stateStore.projectRegistry.findContainingWorkspaceFolder(rootUri);
        expect(folderEntry).toBeDefined();
        const nonIncMgr = stateStore.projectRegistry.getNonIncludedScopeManager(folderEntry!.uri);

        const barUri = normalizeUri(URI.file('z:/test_workspace/samples/standalone/bar.tdl').toString());
        const rootStandaloneUri = normalizeUri(URI.file('z:/test_workspace/standalone_root.tdl').toString());
        expect(nonIncMgr.isFileWorkspaceScope(barUri)).toBe(true);
        expect(nonIncMgr.isFileWorkspaceScope(rootStandaloneUri)).toBe(true);

        // 4. Verify project symbols are strictly isolated from non-included files
        const projDefs = projMgr.getGlobalDefinitionsByType('report', true);
        expect(projDefs.find((d: { name: string }) => d.name.toLowerCase() === 'fooreport')).toBeDefined();
        expect(projDefs.find((d: { name: string }) => d.name.toLowerCase() === 'barreport')).toBeUndefined();
        expect(projDefs.find((d: { name: string }) => d.name.toLowerCase() === 'rootreport')).toBeUndefined();

        const nonIncMatches = stateStore.projectRegistry.findNonIncludedSymbols(fooUri, 'BarReport', 'Report');
        expect(nonIncMatches.some(m => m.name === 'BarReport')).toBe(true);
    });
});
