import { describe, it, expect, beforeEach, vi } from 'vitest';
import { URI } from 'vscode-uri';
import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../../logger';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { normalizeUri } from '../../utils/uri';
import { Parser } from '../../core/parser/parser';

// Mock fs to control what scanDirectoryForProjects / scanDirectoryForStandaloneFiles find
vi.mock('fs', async () => {
    const actualFs = await vi.importActual<typeof import('fs')>('fs');
    return {
        ...actualFs,
        promises: {
            ...actualFs.promises,
            readdir: vi.fn(),
            access: vi.fn(),
            readFile: vi.fn()
        },
        existsSync: vi.fn().mockReturnValue(true)
    };
});

describe('Workspace scan and Folder cleanup', () => {
    let harness: ServerTestHarness;
    
    beforeEach(() => {
        vi.clearAllMocks();
        harness = new ServerTestHarness();
        
        // Disable real indexing so tests run fast
        vi.spyOn(harness.runtime.services.workspaceScanner, 'indexFileIntoScope').mockResolvedValue(undefined);
    });

    describe('Workspace scan', () => {
        it('indexes standalone .tdl files not referenced by .tpj', async () => {
            const folderPath = 'd:\\test-workspace';
            
            // Mock readdir to return a .tdl file and a .txt file
            vi.mocked(fs.promises.readdir).mockResolvedValue([
                { name: 'standalone.tdl', isDirectory: () => false, isFile: () => true },
                { name: 'docs.txt', isDirectory: () => false, isFile: () => true }
            ] as unknown as Awaited<ReturnType<typeof fs.promises.readdir>>);

            const standalonePath = path.resolve(folderPath, 'standalone.tdl');
            const docsPath = path.resolve(folderPath, 'docs.txt');
            harness.files.files.set(harness.files.canonicalize(standalonePath), '');
            harness.files.files.set(harness.files.canonicalize(docsPath), '');

            const indexFileSpy = vi.spyOn(harness.runtime.services.workspaceScanner, 'indexFileIntoScope');
            await harness.runtime.services.workspaceScanner.scanWorkspaceFolders([URI.file(folderPath).toString()]);

            expect(indexFileSpy).toHaveBeenCalledTimes(2);
            expect(indexFileSpy).toHaveBeenCalledWith(path.join(folderPath, 'standalone.tdl'), expect.anything(), expect.any(Set), true, false, false, false);
            expect(indexFileSpy).toHaveBeenCalledWith(path.join(folderPath, 'docs.txt'), expect.anything(), expect.any(Set), true, false, false, false);
        });

        it('does not double-index files referenced by .tpj AND found standalone', async () => {
            const folderPath = 'd:\\test-workspace';
            
            // Mock readdir to return a .tpj file and the .tdl file it references
            vi.mocked(fs.promises.readdir).mockResolvedValue([
                { name: 'project.tpj', isDirectory: () => false, isFile: () => true },
                { name: 'referenced.tdl', isDirectory: () => false, isFile: () => true }
            ] as unknown as Awaited<ReturnType<typeof fs.promises.readdir>>);
            
            // Mock TPJ content via InMemoryFileAccess (parseProjectFile uses fileAccess.readFile)
            const tpjPath = path.resolve(folderPath, 'project.tpj');
            const refPath = path.resolve(folderPath, 'referenced.tdl');
            harness.files.files.set(harness.files.canonicalize(tpjPath), `project file=referenced.tdl`);
            // Referenced file must exist in fileAccess so fileAccess.exists() returns true
            harness.files.files.set(harness.files.canonicalize(refPath), ``);
            
            const indexFileSpy = vi.spyOn(harness.runtime.services.workspaceScanner, 'indexFileIntoScope');
            await harness.runtime.services.workspaceScanner.scanWorkspaceFolders([URI.file(folderPath).toString()]);
            
            expect(indexFileSpy).toHaveBeenCalledTimes(1);
            expect(indexFileSpy).toHaveBeenCalledWith(
                path.join(folderPath, 'referenced.tdl'),
                expect.anything(),
                expect.any(Set),
                true,
                false,
                true,
                true
            );
        });
    });

    describe('Folder cleanup', () => {
        it('clearFolderSymbols removes ProjectContexts and non-included managers under folderPath', () => {
            const folderPath = 'd:\\test-workspace\\folder1';
            const folder2Path = 'd:\\test-workspace\\folder2';
            const uri1 = URI.file(path.join(folderPath, 'file1.tdl')).toString();
            const uri2 = URI.file(path.join(folder2Path, 'file2.tdl')).toString();

            const registry = harness.runtime.services.documentStateStore.projectRegistry;
            registry.setWorkspaceFolders([folderPath, folder2Path]);
            const proj1 = registry.getOrCreateFolderProject(folderPath);
            const proj2 = registry.getOrCreateFolderProject(folder2Path);
            proj1.scopeManager.buildFileScope(normalizeUri(uri1), new Parser('').parse());
            proj1.includedUris.add(normalizeUri(uri1));
            proj2.scopeManager.buildFileScope(normalizeUri(uri2), new Parser('').parse());
            proj2.includedUris.add(normalizeUri(uri2));

            harness.runtime.services.workspaceScanner.clearFolderSymbols(folderPath);

            expect(registry.getProject(proj1.id)).toBeUndefined();
            expect(registry.getProject(proj2.id)).toBeDefined();
        });

        it('clearFolderSymbols cleans parent graph entries pointing to folder', () => {
            const folderPath = 'd:\\test-workspace\\folder1';
            const uriInside = URI.file(path.join(folderPath, 'file1.tdl')).toString();
            const uriOutside = URI.file('d:\\test-workspace\\folder2\\file2.tdl').toString();
            
            // uriOutside includes uriInside
            harness.runtime.services.includeGraphManager.includeGraph.set(uriOutside, new Set([uriInside, 'some-other-uri']));
            
            harness.runtime.services.workspaceScanner.clearFolderSymbols(folderPath);
            
            // The set should no longer contain uriInside
            const children = harness.runtime.services.includeGraphManager.includeGraph.get(uriOutside);
            expect(children?.has(uriInside)).toBe(false);
            expect(children?.has('some-other-uri')).toBe(true);
        });

        it('revalidateAll handles missing closed files gracefully', async () => {
            const tpjUri = URI.file('d:\\test-workspace\\app.tpj').toString();
            const uri1 = URI.file('d:\\test-workspace\\exists.tdl').toString();
            const uri2 = URI.file('d:\\test-workspace\\deleted.tdl').toString();

            harness.runtime.services.documentStateStore.projectRegistry.registerTpjProject(tpjUri, [uri1, uri2], 'd:\\test-workspace');
            harness.runtime.services.includeGraphManager.registerTpjRoots(tpjUri, [uri1, uri2]);
            harness.runtime.services.includeGraphManager.includeGraph.set(uri1, new Set());
            harness.runtime.services.includeGraphManager.includeGraph.set(uri2, new Set());
            harness.runtime.services.documentStateStore.setIndexed(uri1, { sourceFile: new Parser('').parse(), diagnostics: [] });
            harness.runtime.services.documentStateStore.setIndexed(uri2, { sourceFile: new Parser('').parse(), diagnostics: [] });

            // Simulate readFile throwing ENOENT for deleted.tdl
            vi.spyOn(harness.files, 'readFile').mockImplementation(async (fsPath: string) => {
                if (fsPath.includes('deleted')) throw new Error('ENOENT');
                return '';
            });
            vi.spyOn(logger, 'error').mockImplementation(() => {});

            harness.runtime.services.workspaceScanner.hasInitialScanStarted = true;
            await expect(harness.runtime.services.workspaceScanner.revalidateAll([])).resolves.not.toThrow();
        });
    });
});
