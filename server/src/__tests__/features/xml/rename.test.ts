/**
 * Tests for Rename and PrepareRename in TDL XML (.tdlxml) documents.
 * Validates end-to-end prepareRename and renameSymbol via ServerTestHarness,
 * applying WorkspaceEdits and asserting exact resulting XML content.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { prepareRename, renameSymbol } from '../../../features/rename';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { populateMetadata } from '../../test-setup';
import { normalizeUri } from '../../../utils/uri';

describe('XML Rename Tests', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('should prepareRename and rename a Report definition and its USE reference in XML', async () => {
        const uri = normalizeUri('file:///rename-report.tdlxml');
        const xmlContent = `<TDL>
  <TDLMESSAGE>
    <REPORT NAME="MyReport">
      <USE>MyOtherReport</USE>
    </REPORT>
    <REPORT NAME="MyOtherReport">
    </REPORT>
  </TDLMESSAGE>
</TDL>`;

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = xmlContent.indexOf('MyOtherReport') + 2;
        const position = doc.positionAt(offset);

        const prepared = await prepareRename(
            { textDocument: { uri }, position },
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        expect(prepared).not.toBeNull();
        expect(prepared && 'placeholder' in prepared ? prepared.placeholder : undefined).toBe('MyOtherReport');
        if (prepared && 'range' in prepared) {
            expect(doc.getText(prepared.range)).toBe('MyOtherReport');
        }

        const edit = await renameSymbol(
            { textDocument: { uri }, position, newName: 'RenamedReport' },
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        expect(edit).not.toBeNull();
        const fileEdits = edit?.changes?.[uri];
        expect(fileEdits).toBeDefined();
        expect(fileEdits).toHaveLength(2);

        const updated = TextDocument.applyEdits(doc, fileEdits!);
        expect(updated).toContain('<USE>RenamedReport</USE>');
        expect(updated).toContain('<REPORT NAME="RenamedReport">');
        expect(updated).not.toContain('MyOtherReport');
    });

    it('should rename a Part inside a comma-separated PARTS list in XML without corrupting siblings', async () => {
        const uri = normalizeUri('file:///rename-parts.tdlxml');
        const xmlContent = `<TDL>
  <TDLMESSAGE>
    <FORM NAME="MyForm">
      <PARTS>Part1, Part2, Part3</PARTS>
    </FORM>
    <PART NAME="Part2">
    </PART>
  </TDLMESSAGE>
</TDL>`;

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = xmlContent.indexOf('Part2') + 2;
        const position = doc.positionAt(offset);

        const edit = await renameSymbol(
            { textDocument: { uri }, position, newName: 'UpdatedPart' },
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager
        );

        expect(edit).not.toBeNull();
        const fileEdits = edit?.changes?.[uri];
        expect(fileEdits).toBeDefined();
        expect(fileEdits).toHaveLength(2);

        const updated = TextDocument.applyEdits(doc, fileEdits!);
        expect(updated).toContain('<PARTS>Part1, UpdatedPart, Part3</PARTS>');
        expect(updated).toContain('<PART NAME="UpdatedPart">');
        expect(updated).not.toContain('Part2');
    });
});
