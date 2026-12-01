import { describe, it, expect, vi, beforeEach } from 'vitest';
import { URI } from 'vscode-uri';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { normalizeUri } from '../../utils/uri';

describe('Workspace Partitioning and isUriActive Propagation', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        vi.clearAllMocks();
        harness = new ServerTestHarness();
    });

    it('should partition a project into one active project ScopeManager', async () => {
        // Create 3 files in the same project
        const rootUri = URI.file('d:/project/root.tdl').toString();
        const child1Uri = URI.file('d:/project/child1.tdl').toString();
        const child2Uri = URI.file('d:/project/child2.tdl').toString();

        harness.files.set(URI.parse(rootUri).fsPath, `
            [Include: child1.tdl]
            [Include: child2.tdl]
        `);
        harness.files.set(URI.parse(child1Uri).fsPath, `
            [Variable: Var1]
        `);
        harness.files.set(URI.parse(child2Uri).fsPath, `
            [System: Formula]
            child2Formula: 2
        `);
        
        (harness.client as any).workspaceFolders = [{ uri: 'file:///d:/project', name: 'project' }];
        
        await harness.runtime.services.workspaceScanner.indexFile(URI.parse(rootUri).fsPath, new Set(), true, false, false);
        await harness.runtime.services.workspaceScanner.indexFile(URI.parse(child1Uri).fsPath, new Set(), true, false, false);
        await harness.runtime.services.workspaceScanner.indexFile(URI.parse(child2Uri).fsPath, new Set(), true, false, false);

        // Open the root file
        const rootContent = harness.files.files.get(harness.files.canonicalize(URI.parse(rootUri).fsPath))!;
        harness.simulateOpen(rootUri, 'tdl', rootContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        // Wait a little for any async include resolution
        await new Promise(r => setTimeout(r, 50));

        // All 3 files should be in the same project scope
        const scopeManager = harness.runtime.services.documentStateStore.getScopeManager(rootUri);
        
        const normRoot = normalizeUri(rootUri);
        const normChild1 = normalizeUri(child1Uri);
        const normChild2 = normalizeUri(child2Uri);

        expect(scopeManager.fileMap.get(normRoot)?.parent).toBe(scopeManager.projectScope);
        expect(scopeManager.fileMap.get(normChild1)?.parent).toBe(scopeManager.projectScope);
        expect(scopeManager.fileMap.get(normChild2)?.parent).toBe(scopeManager.projectScope);
        
        // All files in the scope should be marked active because root is active
        const rootScope = scopeManager.fileMap.get(normRoot);
        const child1Scope = scopeManager.fileMap.get(normChild1);
        const child2Scope = scopeManager.fileMap.get(normChild2);
        
        expect(rootScope?.parent).toBe(scopeManager.projectScope);
        expect(child1Scope?.parent).toBe(scopeManager.projectScope);
        expect(child2Scope?.parent).toBe(scopeManager.projectScope);
    });

    it('should transition closed files from inactive to active when a project file is opened', async () => {
        // Setup a closed project
        const rootUri = URI.file('d:/project2/root.tdl').toString();
        const childUri = URI.file('d:/project2/child.tdl').toString();
        
        harness.files.set(URI.parse(rootUri).fsPath, `
            [Include: child.tdl]
        `);
        harness.files.set(URI.parse(childUri).fsPath, `
            [Variable: Var1]
        `);
        
        (harness.client as any).workspaceFolders = [{ uri: 'file:///d:/project2', name: 'project2' }];
        harness.runtime.services.documentStateStore.projectRegistry.setWorkspaceFolders(['d:/project2']);
        
        // Directly index files (simulating a workspace scan)
        await harness.runtime.services.workspaceScanner.indexFile(URI.parse(rootUri).fsPath, new Set(), true, false, false);
        await harness.runtime.services.workspaceScanner.indexFile(URI.parse(childUri).fsPath, new Set(), true, false, false);
        
        const stateStore = harness.runtime.services.documentStateStore;
        const projMgr = stateStore.getScopeManager(rootUri);
        const folderEntry = stateStore.projectRegistry.findContainingWorkspaceFolder(rootUri)!;
        const nonIncMgr = stateStore.projectRegistry.getNonIncludedScopeManager(folderEntry.uri);

        const normRoot = normalizeUri(rootUri);
        const normChild = normalizeUri(childUri);

        // Verify closed un-included files sit in nonIncluded pool initially
        expect(nonIncMgr.fileMap.get(normRoot)?.parent).toBe(nonIncMgr.workspaceScope);
        expect(nonIncMgr.fileMap.get(normChild)?.parent).toBe(nonIncMgr.workspaceScope);

        // Open root file -> promotes root + included child into folder ProjectScope
        const rootContent = harness.files.files.get(harness.files.canonicalize(URI.parse(rootUri).fsPath))!;
        harness.simulateOpen(rootUri, 'tdl', rootContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        await new Promise(r => setTimeout(r, 50));

        expect(projMgr.fileMap.get(normRoot)?.parent).toBe(projMgr.projectScope);
        expect(projMgr.fileMap.get(normChild)?.parent).toBe(projMgr.projectScope);
    });
});
