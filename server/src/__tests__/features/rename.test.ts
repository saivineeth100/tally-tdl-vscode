/**
 * Tests for Rename and PrepareRename feature providers.
 * Verifies same-file, cross-file, closed-file, and prefix-preserving (# / ##)
 * renames by applying WorkspaceEdits and asserting exact resulting text.
 */
import { describe, it, expect } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { RenameParams, PrepareRenameParams, Position, Range } from 'vscode-languageserver';
import { AttributeSymbol } from 'tally-tdl-shared';
import { URI } from 'vscode-uri';
import { renameSymbol, prepareRename } from '../../features/rename';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol } from '../harness/testHelpers';
import { normalizeUri } from '../../utils/uri';

function isPrepareRenameWithPlaceholder(
    value: Range | { range: Range; placeholder: string } | null
): value is { range: Range; placeholder: string } {
    return value !== null && 'placeholder' in value;
}

function setupRenameHarness(files: Record<string, string>) {
    const harness = new ServerTestHarness();
    let targetUri = '';
    let position = Position.create(0, 0);

    const absoluteFiles: Record<string, string> = {};
    for (const [uri, content] of Object.entries(files)) {
        const absUri = uri.replace('file:///', 'file:///d:/');
        absoluteFiles[normalizeUri(absUri)] = content;
    }

    const uris = Object.keys(absoluteFiles);
    harness.runtime.services.documentStateStore.projectRegistry.registerTpjProject(
        normalizeUri('file:///d:/mock.tpj'),
        uris
    );
    harness.runtime.services.includeGraphManager.getProjectNodes = () => new Set(uris);

    const globalScope = harness.runtime.services.documentStateStore.globalStore.globalScope;
    const reportAttrs = new Map<string, AttributeSymbol>();
    reportAttrs.set('use', createAttributeSymbol('Use', [{ RefersTo: 'Report' }]));
    reportAttrs.set('part', createAttributeSymbol('Part', [{ RefersTo: 'Part' }]));
    reportAttrs.set('local', createAttributeSymbol('Local', []));
    reportAttrs.set('set', createAttributeSymbol('Set', [{ RefersTo: 'Variable' }]));
    reportAttrs.set('setas', createAttributeSymbol('Set as', [{ RefersTo: 'Variable' }]));
    globalScope.attributes.set('report', reportAttrs);

    const partAttrs = new Map<string, AttributeSymbol>();
    partAttrs.set('line', createAttributeSymbol('Line', [{ RefersTo: 'Line' }]));
    globalScope.attributes.set('part', partAttrs);

    const fieldAttrs = new Map<string, AttributeSymbol>();
    fieldAttrs.set('setas', createAttributeSymbol('Set as', [{ RefersTo: 'Variable' }]));
    globalScope.attributes.set('field', fieldAttrs);
    globalScope.attributes.set('variable', new Map<string, AttributeSymbol>());

    for (const [normUri, content] of Object.entries(absoluteFiles)) {
        let cleanContent = content;
        if (content.includes('|')) {
            const offset = content.indexOf('|');
            cleanContent = content.replace('|', '');
            targetUri = normUri;
            position = TextDocument.create(normUri, 'tdl', 1, cleanContent).positionAt(offset);
        }

        const fsPath = URI.parse(normUri).fsPath;
        const canonicalPath = harness.files.canonicalize(fsPath);
        harness.files.files.set(canonicalPath, cleanContent);
        harness.simulateOpen(normUri, 'tdl', cleanContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
    }

    return { harness, targetUri, position };
}

describe('Rename Service', () => {
    it('should rename definition and update all references accurately', async () => {
        const { harness, targetUri, position } = setupRenameHarness({
            'file:///test.tdl': `
[Report: |BaseReport]
Use: BaseReport
`
        });

        const params: RenameParams = {
            textDocument: { uri: targetUri },
            position,
            newName: 'NewReport'
        };

        const edit = await renameSymbol(
            params,
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        expect(edit).not.toBeNull();
        const edits = edit?.changes?.[targetUri];
        expect(edits).toBeDefined();
        expect(edits).toHaveLength(2);

        const doc = harness.documents.get(targetUri)!;
        const result = TextDocument.applyEdits(doc, edits!);
        expect(result).toBe(`\n[Report: NewReport]\nUse: NewReport\n`);
        harness.dispose();
    });

    it('should preserve ## prefix when renaming System variables', async () => {
        const { harness, targetUri, position } = setupRenameHarness({
            'file:///test.tdl': `
[System: Variable]
|MyVar : String

[Report: TestReport]
Set: MyVar: "Hello"
Local: Field: Default: Set as: ##MyVar
`
        });

        const edit = await renameSymbol(
            { textDocument: { uri: targetUri }, position, newName: 'NewVar' },
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        expect(edit).not.toBeNull();
        const edits = edit?.changes?.[targetUri];
        expect(edits).toBeDefined();
        expect(edits).toHaveLength(3);

        const doc = harness.documents.get(targetUri)!;
        const result = TextDocument.applyEdits(doc, edits!);
        expect(result).toContain('NewVar : String');
        expect(result).toContain('Set: NewVar: "Hello"');
        expect(result).toContain('Local: Field: Default: Set as: ##NewVar');
        harness.dispose();
    });

    it('should return null if new name is empty or whitespace', async () => {
        const { harness, targetUri, position } = setupRenameHarness({
            'file:///test.tdl': `
[Report: |BaseReport]
`
        });

        const edit = await renameSymbol(
            { textDocument: { uri: targetUri }, position, newName: '   ' },
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );
        expect(edit).toBeNull();
        harness.dispose();
    });

    it('should handle cross-file rename and apply cleanly to both documents', async () => {
        const { harness, targetUri, position } = setupRenameHarness({
            'file:///file1.tdl': `
[Report: |BaseReport]
`,
            'file:///file2.tdl': `
[Report: TestReport]
Use: BaseReport
`
        });

        const edit = await renameSymbol(
            { textDocument: { uri: targetUri }, position, newName: 'NewReport' },
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        const uri1 = normalizeUri('file:///d:/file1.tdl');
        const uri2 = normalizeUri('file:///d:/file2.tdl');
        expect(edit?.changes?.[uri1]).toHaveLength(1);
        expect(edit?.changes?.[uri2]).toHaveLength(1);

        const updated1 = TextDocument.applyEdits(harness.documents.get(uri1)!, edit!.changes![uri1]);
        const updated2 = TextDocument.applyEdits(harness.documents.get(uri2)!, edit!.changes![uri2]);
        expect(updated1).toBe('\n[Report: NewReport]\n');
        expect(updated2).toBe('\n[Report: TestReport]\nUse: NewReport\n');
        harness.dispose();
    });

    describe('prepareRename', () => {
        it('should return exact range and placeholder for definitions', async () => {
            const { harness, targetUri, position } = setupRenameHarness({
                'file:///test.tdl': `
[Report: |BaseReport]
`
            });
            const params: PrepareRenameParams = {
                textDocument: { uri: targetUri },
                position
            };

            const result = await prepareRename(
                params,
                harness.runtime.services.documentStateStore,
                harness.documents,
                harness.runtime.services.documentLoader,
                harness.runtime.services.includeGraphManager
            );

            expect(isPrepareRenameWithPlaceholder(result)).toBe(true);
            if (isPrepareRenameWithPlaceholder(result)) {
                expect(result.placeholder).toBe('BaseReport');
                const doc = harness.documents.get(targetUri)!;
                expect(doc.getText(result.range)).toBe('BaseReport');
            }
            harness.dispose();
        });

        it('should exclude ## prefix from prepareRename range for variables', async () => {
            const { harness, targetUri, position } = setupRenameHarness({
                'file:///test.tdl': `
[System: Variable]
MyVar : String

[Report: Test]
Local: Field: Default: Set as: ##|MyVar
`
            });

            const result = await prepareRename(
                { textDocument: { uri: targetUri }, position },
                harness.runtime.services.documentStateStore,
                harness.documents,
                harness.runtime.services.documentLoader,
                harness.runtime.services.includeGraphManager
            );

            expect(isPrepareRenameWithPlaceholder(result)).toBe(true);
            if (isPrepareRenameWithPlaceholder(result)) {
                expect(result.placeholder).toBe('MyVar');
                const doc = harness.documents.get(targetUri)!;
                expect(doc.getText(result.range)).toBe('MyVar');
            }
            harness.dispose();
        });
    });

    describe('Cross-file rename in closed files', () => {
        it('should preserve # prefix in closed files via InMemoryFileAccess', async () => {
            const { harness, targetUri, position } = setupRenameHarness({
                'file:///test.tdl': `
[Field: |MyField]
Set as: "Hello"
`,
                'file:///closed.tdl': `
[Report: Test]
Local: Field: Default: Set as: #MyField
`
            });

            const closedUri = normalizeUri('file:///d:/closed.tdl');
            const closedDocBefore = harness.documents.get(closedUri)!;
            harness.simulateClose(closedUri);
            await harness.runtime.services.workspaceScanner.indexFile(
                URI.parse(closedUri).fsPath,
                new Set(),
                false,
                false,
                true
            );

            const edit = await renameSymbol(
                { textDocument: { uri: targetUri }, position, newName: 'NewField' },
                harness.runtime.services.documentStateStore,
                harness.documents,
                harness.runtime.services.documentLoader,
                harness.runtime.services.includeGraphManager
            );

            const closedEdits = edit?.changes?.[closedUri];
            expect(closedEdits).toBeDefined();
            expect(closedEdits).toHaveLength(1);
            expect(closedEdits![0].newText).toBe('NewField');
            expect(closedEdits![0].range.start.character).toBe(32);

            const updatedClosed = TextDocument.applyEdits(closedDocBefore, closedEdits!);
            expect(updatedClosed).toContain('Local: Field: Default: Set as: #NewField');
            harness.dispose();
        });

        it('should preserve ## prefix in closed files via InMemoryFileAccess', async () => {
            const { harness, targetUri, position } = setupRenameHarness({
                'file:///test.tdl': `
[System: Variable]
|MyVar : String
`,
                'file:///closed.tdl': `
[Report: Test]
Local: Field: Default: Set as: ##MyVar
`
            });

            const closedUri = normalizeUri('file:///d:/closed.tdl');
            const closedDocBefore = harness.documents.get(closedUri)!;
            harness.simulateClose(closedUri);
            await harness.runtime.services.workspaceScanner.indexFile(
                URI.parse(closedUri).fsPath,
                new Set(),
                false,
                false,
                true
            );

            const edit = await renameSymbol(
                { textDocument: { uri: targetUri }, position, newName: 'NewVar' },
                harness.runtime.services.documentStateStore,
                harness.documents,
                harness.runtime.services.documentLoader,
                harness.runtime.services.includeGraphManager
            );

            const closedEdits = edit?.changes?.[closedUri];
            expect(closedEdits).toBeDefined();
            expect(closedEdits).toHaveLength(1);
            expect(closedEdits![0].newText).toBe('NewVar');
            expect(closedEdits![0].range.start.character).toBe(33);

            const updatedClosed = TextDocument.applyEdits(closedDocBefore, closedEdits!);
            expect(updatedClosed).toContain('Local: Field: Default: Set as: ##NewVar');
            harness.dispose();
        });

        it('should preserve @@ prefix when renaming System Formula references across files', async () => {
            const { harness, targetUri, position } = setupRenameHarness({
                'file:///sys.tdl': `[System: Formula]
GlobalRate : 18`,
                'file:///calc.tdl': `[Field: RateOut]
Set as : @@Global|Rate`
            });

            const edit = await renameSymbol(
                { textDocument: { uri: targetUri }, position, newName: 'TaxRate' },
                harness.runtime.services.documentStateStore,
                harness.documents,
                harness.runtime.services.documentLoader,
                harness.runtime.services.includeGraphManager
            );

            expect(edit?.changes).toBeDefined();
            const sysUri = normalizeUri('file:///d:/sys.tdl');
            const calcUri = normalizeUri('file:///d:/calc.tdl');
            const updatedSys = TextDocument.applyEdits(harness.documents.get(sysUri)!, edit!.changes![sysUri]!);
            const updatedCalc = TextDocument.applyEdits(harness.documents.get(calcUri)!, edit!.changes![calcUri]!);
            expect(updatedSys).toContain('TaxRate : 18');
            expect(updatedCalc).toContain('Set as : @@TaxRate');
            harness.dispose();
        });
    });
});
