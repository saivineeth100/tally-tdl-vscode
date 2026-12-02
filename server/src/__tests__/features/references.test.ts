/**
 * Tests for the Find All References feature provider.
 * Verifies same-file, multi-file, closed-file, Local attribute, modifier,
 * and variable reference discovery with exact URI and range assertions.
 */
import { describe, it, expect } from 'vitest';
import { AttributeSymbol } from 'tally-tdl-shared';
import { URI } from 'vscode-uri';
import { findReferences } from '../../features/references';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol } from '../harness/testHelpers';
import { normalizeUri } from '../../utils/uri';

function setupReferencesHarness(files: Record<string, string>) {
    const harness = new ServerTestHarness();
    let targetUri = '';
    let offset = -1;

    const absoluteFiles: Record<string, string> = {};
    for (const [uri, content] of Object.entries(files)) {
        const absUri = uri.startsWith('file:///d:/') ? uri : uri.replace('file:///', 'file:///d:/');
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
    partAttrs.set('repeat', createAttributeSymbol('Repeat', [{ RefersTo: 'Line' }, { RefersTo: 'Collection' }]));
    globalScope.attributes.set('part', partAttrs);

    const fieldAttrs = new Map<string, AttributeSymbol>();
    fieldAttrs.set('setas', createAttributeSymbol('Set as', [{ RefersTo: 'Variable' }]));
    globalScope.attributes.set('field', fieldAttrs);
    globalScope.attributes.set('variable', new Map<string, AttributeSymbol>());

    for (const [normUri, content] of Object.entries(absoluteFiles)) {
        let cleanContent = content;
        if (content.includes('|')) {
            offset = content.indexOf('|');
            cleanContent = content.replace('|', '');
            targetUri = normUri;
        }

        const fsPath = URI.parse(normUri).fsPath;
        const canonicalPath = harness.files.canonicalize(fsPath);
        harness.files.files.set(canonicalPath, cleanContent);
        harness.simulateOpen(normUri, 'tdl', cleanContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
    }

    return { harness, targetUri, offset };
}

describe('References Service', () => {
    it('should find definition and usage references within the same file with exact lines', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Report: TestReport]
                Use: Base|Report
                
                [Report: BaseReport]
                Use: AnotherReport
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        const doc = harness.documents.get(targetUri)!;
        expect(refs).toHaveLength(2);
        expect(refs.every(r => normalizeUri(r.uri) === targetUri)).toBe(true);
        expect(refs.map(r => r.range.start.line).sort((a, b) => a - b)).toEqual([2, 4]);
        expect(refs.map(r => doc.getText(r.range))).toEqual(['BaseReport', 'BaseReport']);
        harness.dispose();
    });

    it('should find references across multiple files with exact URIs and lines', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///file1.tdl': `
                [Report: |BaseReport]
            `,
            'file:///file2.tdl': `
                [Report: TestReport]
                Use: BaseReport
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        const file1Uri = normalizeUri('file:///d:/file1.tdl');
        const file2Uri = normalizeUri('file:///d:/file2.tdl');
        expect(refs).toHaveLength(2);
        expect(refs.map(r => normalizeUri(r.uri)).sort()).toEqual([file1Uri, file2Uri].sort());
        expect(refs.find(r => normalizeUri(r.uri) === file1Uri)?.range.start.line).toBe(1);
        expect(refs.find(r => normalizeUri(r.uri) === file2Uri)?.range.start.line).toBe(2);
        harness.dispose();
    });

    it('should differentiate between definition types sharing the same name', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Report: |MyReport]
                [Part: MyReport]
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        expect(refs).toHaveLength(1);
        expect(refs[0].range.start.line).toBe(1);
        harness.dispose();
    });

    it('should not have false positives for substring matches', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Report: |BaseReport]
                
                [Report: BaseReport123]
                Use: BaseReport123
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        expect(refs).toHaveLength(1);
        expect(refs[0].range.start.line).toBe(1);
        harness.dispose();
    });

    it('should find references when triggered on an attribute value', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Report: TestReport]
                Use: |BaseReport
                
                [Report: BaseReport]
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        expect(refs).toHaveLength(2);
        expect(refs.map(r => r.range.start.line).sort((a, b) => a - b)).toEqual([2, 4]);
        harness.dispose();
    });

    it('should handle missing targetUri gracefully', async () => {
        const { harness } = setupReferencesHarness({});
        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            'file:///d:/nonexistent.tdl',
            10,
            true
        );
        expect(refs).toEqual([]);
        harness.dispose();
    });

    it('should find variable references in Set attribute and ##Var expressions', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [System: Variable]
                MyVar : String

                [Report: TestReport]
                Set: MyVar: "Hello"
                Local: Field: Default: Set as: ##|MyVar
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        const lines = refs.map(r => r.range.start.line).sort((a, b) => a - b);
        expect(lines).toContain(5);
        expect(lines).toContain(6);
        harness.dispose();
    });

    it('should find references in closed files via InMemoryFileAccess without fs mocks', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Report: |BaseReport]
            `,
            'file:///closed.tdl': `
                [Report: ChildReport]
                Use: BaseReport
            `
        });

        const closedUri = normalizeUri('file:///d:/closed.tdl');
        harness.simulateClose(closedUri);
        await harness.runtime.services.workspaceScanner.indexFile(
            URI.parse(closedUri).fsPath,
            new Set(),
            false,
            false,
            true
        );

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        expect(refs).toHaveLength(2);
        expect(refs.map(r => normalizeUri(r.uri)).sort()).toEqual([targetUri, closedUri].sort());
        harness.dispose();
    });

    it('should find references in Local attributes with exact line numbers', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Field: |MyField]
                Set as: "Hello"
                
                [Report: MyReport]
                Local: Field: MyField: Set as: "World"
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        expect(refs).toHaveLength(2);
        expect(refs.map(r => r.range.start.line).sort((a, b) => a - b)).toEqual([1, 5]);
        harness.dispose();
    });

    it('should count modifiers as references but exclude base definition when includeDeclaration=false', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Part: |MyPart]
                
                [#Part: MyPart]
                
                [!Part: MyPart]
                
                [Report: SomeReport]
                Part: MyPart
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            false
        );

        expect(refs).toHaveLength(3);
        const modifiers = refs.filter(r => r.isModifier);
        const usages = refs.filter(r => !r.isModifier);
        expect(modifiers).toHaveLength(2);
        expect(usages).toHaveLength(1);
        expect(modifiers.map(m => m.range.start.line).sort((a, b) => a - b)).toEqual([3, 5]);
        expect(usages[0].range.start.line).toBe(8);
        harness.dispose();
    });

    it('should return the exact same reference count and breakdown when triggered from a modifier', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///test.tdl': `
                [Part: MyPart]
                
                [#Part: |MyPart]
                
                [!Part: MyPart]
                
                [Report: SomeReport]
                Part: MyPart
            `
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            false
        );

        expect(refs).toHaveLength(3);
        const modifiers = refs.filter(r => r.isModifier);
        const usages = refs.filter(r => !r.isModifier);
        expect(modifiers).toHaveLength(2);
        expect(usages).toHaveLength(1);
        harness.dispose();
    });

    it('should find cross-file [System: Formula] declarations and procedural statement references', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///defs.tdl': `[System: Formula]
    GlobalTax : 18`,
            'file:///use.tdl': `[Function: CalcTax]
    10 : LOG : @@Global|Tax`
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        expect(refs.some(r => r.uri.endsWith('defs.tdl') && r.range.start.line === 1)).toBe(true);
        expect(refs.some(r => r.uri.endsWith('use.tdl') && r.range.start.line === 1)).toBe(true);
        harness.dispose();
    });

    it('should find all usages (Lines, Repeat, Use) and declaration for multi-word definitions containing "in"', async () => {
        const { harness, targetUri, offset } = setupReferencesHarness({
            'file:///list_var_report.tdl': `[Part: List Var in Rep]
    Lines  : List Var in Rep Title, List Var in Rep
    Repeat : List Var in Rep : Ledger

    [Line: List Var in Rep Title]
        Use : List Var in Rep

    [Line: |List Var in Rep]
        Fields : Info Field`
        });

        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            targetUri,
            offset,
            true
        );

        const lines = refs.map(r => r.range.start.line).sort((a, b) => a - b);
        expect(lines).toEqual([1, 2, 5, 7]);
        harness.dispose();
    });
});
