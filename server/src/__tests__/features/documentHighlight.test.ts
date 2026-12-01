/**
 * Tests for the Document Highlight feature provider.
 * Verifies exact highlight ranges, kinds, same-file isolation, and non-symbol positions.
 */
import { describe, it, expect } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DocumentHighlightParams, Position } from 'vscode-languageserver';
import { AttributeSymbol } from 'tally-tdl-shared';
import { getDocumentHighlights } from '../../features/documentHighlight';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol } from '../harness/testHelpers';
import { normalizeUri } from '../../utils/uri';

function setupHighlightHarness(files: Record<string, string>) {
    const harness = new ServerTestHarness();
    let targetUri = '';
    let position = Position.create(0, 0);

    const normalizedUris = Object.keys(files).map(normalizeUri);
    harness.runtime.services.documentStateStore.projectRegistry.registerTpjProject(
        normalizeUri('file:///mock.tpj'),
        normalizedUris
    );
    harness.runtime.services.includeGraphManager.getProjectNodes = () => new Set(normalizedUris);

    const globalScope = harness.runtime.services.documentStateStore.globalStore.globalScope;
    const reportAttrs = new Map<string, AttributeSymbol>();
    reportAttrs.set('use', createAttributeSymbol('Use', [{ RefersTo: 'Report' }]));
    reportAttrs.set('part', createAttributeSymbol('Part', [{ RefersTo: 'Part' }]));
    reportAttrs.set('local', createAttributeSymbol('Local', []));
    reportAttrs.set('set', createAttributeSymbol('Set', [{ RefersTo: 'Variable' }]));
    reportAttrs.set('setas', createAttributeSymbol('Set as', [{ RefersTo: 'Variable' }]));
    globalScope.attributes.set('report', reportAttrs);

    const fieldAttrs = new Map<string, AttributeSymbol>();
    fieldAttrs.set('setas', createAttributeSymbol('Set as', [{ RefersTo: 'Variable' }]));
    globalScope.attributes.set('field', fieldAttrs);

    for (const [uri, content] of Object.entries(files)) {
        const normUri = normalizeUri(uri);
        let cleanContent = content;
        if (content.includes('|')) {
            const offset = content.indexOf('|');
            cleanContent = content.replace('|', '');
            targetUri = normUri;
            position = TextDocument.create(normUri, 'tdl', 1, cleanContent).positionAt(offset);
        }

        const fsPath = uri.replace(/^file:\/\/\//, '');
        const canonicalPath = harness.files.canonicalize(fsPath);

        harness.files.files.set(canonicalPath, cleanContent);
        harness.simulateOpen(normUri, 'tdl', cleanContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
    }

    return { harness, targetUri, position };
}

describe('Document Highlight Service', () => {
    it('returns exact highlight ranges for a definition name and its references within the same file', async () => {
        const { harness, targetUri, position } = setupHighlightHarness({
            'file:///test.tdl': `
[Report: |BaseReport]
Use: BaseReport
Use: BaseReport
`
        });

        const params: DocumentHighlightParams = {
            textDocument: { uri: targetUri },
            position
        };

        const highlights = await getDocumentHighlights(
            params,
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        const doc = harness.documents.get(targetUri)!;
        expect(highlights).toBeDefined();
        expect(highlights).toHaveLength(3);
        expect(highlights!.map(h => h.range.start.line).sort((a, b) => a - b)).toEqual([1, 2, 3]);
        expect(highlights!.map(h => doc.getText(h.range))).toEqual(['BaseReport', 'BaseReport', 'BaseReport']);
        harness.dispose();
    });

    it('does NOT return highlights from other files', async () => {
        const { harness, targetUri, position } = setupHighlightHarness({
            'file:///file1.tdl': `
[Report: |TestReport]
Use: TestReport
`,
            'file:///file2.tdl': `
[Report: AnotherReport]
Use: TestReport
`
        });

        const params: DocumentHighlightParams = {
            textDocument: { uri: targetUri },
            position
        };

        const highlights = await getDocumentHighlights(
            params,
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        const doc = harness.documents.get(targetUri)!;
        expect(highlights).toBeDefined();
        expect(highlights).toHaveLength(2);
        expect(highlights!.map(h => h.range.start.line).sort((a, b) => a - b)).toEqual([1, 2]);
        expect(highlights!.every(h => doc.getText(h.range) === 'TestReport')).toBe(true);
        harness.dispose();
    });

    it('returns empty array when cursor is on whitespace/non-symbol position', async () => {
        const { harness, targetUri, position } = setupHighlightHarness({
            'file:///test.tdl': `
[Report: BaseReport]
|   
Use: BaseReport
`
        });

        const params: DocumentHighlightParams = {
            textDocument: { uri: targetUri },
            position
        };

        const highlights = await getDocumentHighlights(
            params,
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        expect(highlights).toEqual([]);
        harness.dispose();
    });
});
