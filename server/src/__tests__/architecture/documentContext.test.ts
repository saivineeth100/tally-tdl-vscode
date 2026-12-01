/**
 * Tests for DocumentContextResolver, DocumentLoader, and IncludePathResolver.
 * Verifies URI normalization, parsed context lookup, offset resolution,
 * disk fallback loading, and include path resolution using ServerTestHarness.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DocumentLoader } from '../../services/documentLoader';
import { IncludePathResolver } from '../../services/includePathResolver';
import { InMemoryDocumentRepository, InMemoryFileAccess } from '../harness/testAdapters';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Position } from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import { normalizeUri } from '../../utils/uri';

describe('Document Context and File Access', () => {
    let harness: ServerTestHarness;
    let repo: InMemoryDocumentRepository;
    let fileAccess: InMemoryFileAccess;

    beforeEach(() => {
        harness = new ServerTestHarness();
        repo = new InMemoryDocumentRepository();
        fileAccess = new InMemoryFileAccess();
    });

    describe('DocumentContextResolver', () => {
        it('resolveOpen() finds existing documents and normalizes URIs', () => {
            const uri = 'file:///Test.tdl';
            const normUri = normalizeUri(uri);
            const doc = harness.simulateOpen(normUri, 'tdl', '[Report: Sample]');

            const ctx = harness.runtime.services.contextResolver.resolveOpen(uri);
            expect(ctx).toBeDefined();
            expect(ctx?.uri).toBe(normUri);
            expect(ctx?.document).toBe(doc);
        });

        it('resolveOpen() returns undefined when document is not open', () => {
            const ctx = harness.runtime.services.contextResolver.resolveOpen('file:///missing.tdl');
            expect(ctx).toBeUndefined();
        });

        it('resolveParsed() returns context with parsed AST, scope manager, and project nodes', () => {
            const uri = 'file:///test.tdl';
            const content = '[Report: MyReport]\n    Form: MyForm';
            harness.simulateOpen(uri, 'tdl', content);
            harness.runtime.documentLifecycle.processPendingDocuments();

            const ctx = harness.runtime.services.contextResolver.resolveParsed(uri);
            expect(ctx).toBeDefined();
            expect(ctx?.sourceFile.definitions).toHaveLength(1);
            expect(ctx?.sourceFile.definitions[0].name?.text).toBe('MyReport');
            expect(ctx?.scopeManager).toBeDefined();
            expect(ctx?.projectNodes).toBeInstanceOf(Set);
        });

        it('resolveAtPosition() calculates exact offset independently without prior test state', () => {
            const uri = 'file:///position-test.tdl';
            const content = 'hello world\nsecond line';
            harness.simulateOpen(uri, 'tdl', content);
            harness.runtime.documentLifecycle.processPendingDocuments();

            const pos = Position.create(1, 2); // 'second line', character 2 ('c')
            const ctx = harness.runtime.services.contextResolver.resolveAtPosition(uri, pos);

            expect(ctx).toBeDefined();
            expect(ctx?.position).toEqual(pos);
            expect(ctx?.offset).toBe(14); // 11 + 1 (newline) + 2
        });
    });

    describe('DocumentLoader', () => {
        it('returns open document if available', async () => {
            const loader = new DocumentLoader(repo, fileAccess);
            const doc = TextDocument.create('file:///test.tdl', 'tdl', 1, 'open text');
            repo.set('file:///test.tdl', doc);

            const loaded = await loader.loadDocument('file:///test.tdl');
            expect(loaded).toBe(doc);
            expect(loaded?.getText()).toBe('open text');
        });

        it('reads from disk if not open and sets language correctly', async () => {
            const loader = new DocumentLoader(repo, fileAccess);

            const uri = 'file:///test.xml';
            const fsPath = URI.parse(uri).fsPath;
            const canonicalPath = fileAccess.canonicalize(fsPath);

            fileAccess.files.set(canonicalPath, '<xml></xml>');

            const loaded = await loader.loadDocument(uri);
            expect(loaded).toBeDefined();
            expect(loaded?.version).toBe(0);
            expect(loaded?.languageId).toBe('xml');
            expect(loaded?.getText()).toBe('<xml></xml>');
        });
    });

    describe('IncludePathResolver', () => {
        it('resolves relative to current file first', async () => {
            const resolver = new IncludePathResolver(fileAccess, () => []);

            const currentFilePath = fileAccess.canonicalize('/workspace/folder/main.tdl');
            const includeName = 'utils.tdl';
            const expectedPath = fileAccess.canonicalize('/workspace/folder/utils.tdl');

            fileAccess.files.set(expectedPath, 'content');

            const result = await resolver.resolveIncludePath(currentFilePath, includeName);
            expect(result).toBe(expectedPath);
        });

        it('resolves relative to workspace roots if not found locally', async () => {
            const workspaceRoots = ['/workspace/root1', '/workspace/root2'];
            const resolver = new IncludePathResolver(fileAccess, () => workspaceRoots);

            const currentFilePath = fileAccess.canonicalize('/workspace/other/main.tdl');
            const includeName = 'global.tdl';

            const expectedPath = fileAccess.canonicalize('/workspace/root2/global.tdl');
            fileAccess.files.set(expectedPath, 'content');

            const result = await resolver.resolveIncludePath(currentFilePath, includeName);
            expect(result).toBe(expectedPath);
        });

        it('returns null if file is nowhere to be found', async () => {
            const resolver = new IncludePathResolver(fileAccess, () => ['/workspace/root']);

            const currentFilePath = fileAccess.canonicalize('/workspace/folder/main.tdl');
            const result = await resolver.resolveIncludePath(currentFilePath, 'missing.tdl');

            expect(result).toBeNull();
        });
    });
});
