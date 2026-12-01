import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AttributeSymbol, SchemaSymbol, SymbolKind } from 'tally-tdl-shared';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { provideCodeActions } from '../../features/codeActions';
import { CodeActionParams, Diagnostic, CodeActionKind, Range, DiagnosticSeverity } from 'vscode-languageserver';
import { DiagnosticRules } from '../../diagnostics';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol } from '../harness/testHelpers';

describe('Code Actions', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
    });

    afterEach(() => {
        harness.dispose();
    });

    function setup(tdl: string) {
        const uri = 'file:///test.tdl';

        const scopeManager = harness.runtime.services.documentStateStore.getScopeManager(uri);

        const reportAttrs = new Map<string, AttributeSymbol>();
        reportAttrs.set('form', createAttributeSymbol('Form'));
        reportAttrs.set('title', createAttributeSymbol('Title'));
        scopeManager.globalScope.attributes.set('report', reportAttrs);

        const voucherSchema: SchemaSymbol = {
            name: 'Voucher',
            kind: SymbolKind.Object,
            uri: 'global:metadata',
            start: 0,
            end: 0,
            definitionType: 'Schema',
            properties: new Map([
                ['Party Ledger Name', { Name: 'Party Ledger Name', DataType: 'String', IsComplex: false, IsRepeated: false }]
            ]),
            complexProperties: new Map(),
            isPrimary: true
        };
        scopeManager.globalScope.schemas.set('voucher', voucherSchema);

        const { documentStateStore } = harness.runtime.services;
        harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        return {
            uri,
            documentStateStore,
            documents: harness.documents
        };
    }

    it('QuickFix for unknown attribute suggests closest match', () => {
        const tdl = `[Report: Test]\nTitl: My Report`;
        const { uri, documentStateStore, documents } = setup(tdl);

        const diagnostic: Diagnostic = {
            range: Range.create(1, 0, 1, 4),
            message: 'Unknown attribute Titl',
            severity: DiagnosticSeverity.Error,
            code: DiagnosticRules.UnknownAttribute.code,
            data: { attrName: 'Titl', defTypeName: 'Report' }
        };

        const params: CodeActionParams = {
            textDocument: { uri },
            range: diagnostic.range,
            context: { diagnostics: [diagnostic] }
        };

        const actions = provideCodeActions(params, documentStateStore, documents);

        expect(actions.length).toBe(2);
        expect(actions[0].kind).toBe(CodeActionKind.QuickFix);
        expect(actions[0].title).toBe("Change to 'Title'");
        expect(actions[0].edit?.changes?.[uri]).toBeDefined();
        expect(actions[0].edit?.changes?.[uri][0].newText).toBe('Title');
    });

    it('QuickFix for missing definition creates definition', () => {
        const tdl = `[Report: Test]\nForm: MyForm`;
        const { uri, documentStateStore, documents } = setup(tdl);

        const diagnostic: Diagnostic = {
            range: Range.create(1, 6, 1, 12),
            message: 'Missing definition',
            severity: DiagnosticSeverity.Error,
            code: DiagnosticRules.MissingDefinition.code,
            data: { name: 'MyForm', type: 'Form' }
        };

        const params: CodeActionParams = {
            textDocument: { uri },
            range: diagnostic.range,
            context: { diagnostics: [diagnostic] }
        };

        const actions = provideCodeActions(params, documentStateStore, documents);

        expect(actions.length).toBe(2);
        expect(actions[0].kind).toBe(CodeActionKind.QuickFix);
        expect(actions[0].title).toContain("Create missing 'Form' definition 'MyForm'");
        expect(actions[0].edit?.changes?.[uri]).toBeDefined();
        expect(actions[0].edit?.changes?.[uri][0].newText).toContain('[Form: MyForm]');
    });

    it('QuickFix for broken label sequence cascades correctly', () => {
        const tdl = `[Function: MyFunc]\n10: MsgBox: "Hello"\n30: MsgBox: "World"\n40: Return`;
        const { uri, documentStateStore, documents } = setup(tdl);

        const doc = documents.get(uri)!;
        const offset = tdl.indexOf('30:');
        const pos = doc.positionAt(offset);

        const diagnostic: Diagnostic = {
            range: { start: pos, end: doc.positionAt(offset + 2) },
            message: 'Broken label sequence',
            severity: DiagnosticSeverity.Error,
            code: DiagnosticRules.BrokenLabelSeqence.code,
            data: { expectedLabel: '20' }
        };

        const params: CodeActionParams = {
            textDocument: { uri },
            range: diagnostic.range,
            context: { diagnostics: [diagnostic] }
        };

        const actions = provideCodeActions(params, documentStateStore, documents);

        expect(actions.length).toBe(2);
        expect(actions[0].kind).toBe(CodeActionKind.QuickFix);
        expect(actions[0].title).toBe("Fix downstream label sequence");
        const edits = actions[0].edit?.changes?.[uri];
        expect(edits).toBeDefined();
        expect(edits?.length).toBe(2);
        expect(edits![0].newText).toBe('20');
        expect(edits![1].newText).toBe('21');
    });

    it('No code actions for diagnostics without fixes', () => {
        const tdl = `[Report: Test]`;
        const { uri, documentStateStore, documents } = setup(tdl);

        const diagnostic: Diagnostic = {
            range: Range.create(0, 0, 0, 0),
            message: 'Some other error',
            severity: DiagnosticSeverity.Error,
            code: 9999
        };

        const params: CodeActionParams = {
            textDocument: { uri },
            range: diagnostic.range,
            context: { diagnostics: [diagnostic] }
        };

        const actions = provideCodeActions(params, documentStateStore, documents);
        expect(actions.length).toBe(0);
    });

    it('QuickFix for unknown schema property suggests closest match', () => {
        const tdl = `[Voucher: Test]\nPartyLederName: "Test"`;
        const { uri, documentStateStore, documents } = setup(tdl);

        const diagnostic: Diagnostic = {
            range: Range.create(1, 0, 1, 14),
            message: 'Unknown schema property PartyLederName',
            severity: DiagnosticSeverity.Error,
            code: DiagnosticRules.UnknownSchemaProperty.code,
            data: { attrName: 'PartyLederName', schemaName: 'Voucher' }
        };

        const params: CodeActionParams = {
            textDocument: { uri },
            range: diagnostic.range,
            context: { diagnostics: [diagnostic] }
        };

        const actions = provideCodeActions(params, documentStateStore, documents);

        expect(actions.length).toBe(2); // One for QuickFix, one for Disable Diagnostic
        expect(actions[0].kind).toBe(CodeActionKind.QuickFix);
        expect(actions[0].title).toBe("Change to 'Party Ledger Name'");
        expect(actions[0].edit?.changes?.[uri]).toBeDefined();
        expect(actions[0].edit?.changes?.[uri][0].newText).toBe('Party Ledger Name');
    });

    it('QuickFix for MissingEndStatement preserves opener indentation, label increment, and CRLF', () => {
        const tdl = `[Function: EndFixFn]\r\n    10 : IF : ##Flag\r\n`;
        const { uri, documentStateStore, documents } = setup(tdl);
        const doc = documents.get(uri)!;

        const diagnostic: Diagnostic = {
            range: Range.create(1, 4, 1, 18),
            message: 'Missing ENDIF',
            severity: DiagnosticSeverity.Error,
            code: DiagnosticRules.MissingEndStatement.code,
            data: { expectedEnd: 'ENDIF' }
        };

        const actions = provideCodeActions(
            { textDocument: { uri }, range: diagnostic.range, context: { diagnostics: [diagnostic] } },
            documentStateStore,
            documents
        );

        const fixAction = actions.find(a => a.title === "Insert 'ENDIF'");
        expect(fixAction).toBeDefined();
        const applied = TextDocument.applyEdits(doc, fixAction!.edit!.changes![uri]);
        expect(applied).toContain('    10 : IF : ##Flag\r\n    11 : ENDIF');
    });

    it('QuickFix cascades label fixes across Switch Case/Default child statements', () => {
        const tdl = `[Function: SwFixFn]\n10 : SWITCH : ##Mode\n20 : CASE : 1\n40 : DEFAULT\n50 : END SWITCH`;
        const { uri, documentStateStore, documents } = setup(tdl);
        const doc = documents.get(uri)!;
        const offset = tdl.indexOf('40 :');

        const diagnostic: Diagnostic = {
            range: { start: doc.positionAt(offset), end: doc.positionAt(offset + 2) },
            message: 'Broken label sequence',
            severity: DiagnosticSeverity.Error,
            code: DiagnosticRules.BrokenLabelSeqence.code,
            data: { expectedLabel: '30' }
        };

        const actions = provideCodeActions(
            { textDocument: { uri }, range: diagnostic.range, context: { diagnostics: [diagnostic] } },
            documentStateStore,
            documents
        );

        const fixAction = actions.find(a => a.title === 'Fix downstream label sequence');
        expect(fixAction).toBeDefined();
        const applied = TextDocument.applyEdits(doc, fixAction!.edit!.changes![uri]);
        expect(applied).toContain('30 : DEFAULT\n31 : END SWITCH');
    });
});
