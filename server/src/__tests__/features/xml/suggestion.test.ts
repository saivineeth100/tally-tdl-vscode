/**
 * Tests for TDL XML completion suggestions via ServerTestHarness.
 * Validates definition types, attributes inside open definitions, and definition name
 * suggestions using real parsed XML documents without mutating global test state.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { CompletionItemKind, InsertTextFormat } from 'vscode-languageserver';
import { SymbolKind } from 'tally-tdl-shared';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { createDefinitionSymbol } from '../../harness/testHelpers';

describe('XML Suggestions Tests', () => {
    let harness: ServerTestHarness;

    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('returns correct XML definition_type suggestion', async () => {
        const xmlContent = '<TDL><TDLMESSAGE><R';
        const uri = 'untitled:Untitled-1';
        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(xmlContent.length)
        });

        const reportItem = result.items.find(i => i.label === 'REPORT');
        expect(reportItem).toBeDefined();
        expect(reportItem?.insertTextFormat).toBe(InsertTextFormat.Snippet);
        expect(reportItem?.insertText).toBe('REPORT NAME="$1">\n\t$0\n</REPORT>');
    });

    it('returns correct XML attribute suggestion inside a Report tag', async () => {
        const xmlContent = '<TDL><TDLMESSAGE><REPORT NAME="MyReport">\n<F';
        const uri = 'untitled:Untitled-1';
        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(xmlContent.length)
        });

        const formItem = result.items.find(i => i.label === 'FORM');
        expect(formItem).toBeDefined();
        expect(formItem?.label).toBe('FORM');
    });

    it('returns XML attribute suggestions for incomplete tags', async () => {
        const xmlContent = '<TDL><TDLMESSAGE><REPORT NAME="MyReport">\n<FORM';
        const uri = 'untitled:Untitled-1';
        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(xmlContent.length)
        });

        const formItem = result.items.find(i => i.label === 'FORM');
        expect(formItem).toBeDefined();
    });

    it('returns definition_name suggestions for new definitions', async () => {
        const xmlContent = '<TDLMESSAGE><FORM NAME="S"></FORM></TDLMESSAGE>';
        const uri = 'untitled:Untitled-1';
        const offset = xmlContent.indexOf('"S') + 2;

        // Mutate only this harness's isolated globalScope clone (never testScopeManager)
        const globalDefs = harness.runtime.services.documentStateStore.globalStore.globalScope.definitions;
        let formsMap = globalDefs.get('form');
        if (!formsMap) {
            formsMap = new Map();
            globalDefs.set('form', formsMap);
        }
        formsMap.set(
            'simpletrialbalance',
            createDefinitionSymbol('Simple Trial Balance', 'Form', SymbolKind.Form, {
                uri: 'test://other.xml',
                start: 0,
                end: 10
            })
        );

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        const item = result.items.find(i => i.label === 'Simple Trial Balance');
        expect(item).toBeDefined();
        expect(item?.insertText).toBe('Simple Trial Balance');
        expect(item?.kind).toBeDefined();
    });

    it('returns definition_name suggestions when modifying a definition (ISMODIFY="Yes")', async () => {
        const xmlContent = '<TDLMESSAGE><FORM NAME="Simp" ISMODIFY="Yes"></FORM></TDLMESSAGE>';
        const uri = 'file:///test-modify.xml';
        const offset = xmlContent.indexOf('"Simp') + 5;

        const globalDefs = harness.runtime.services.documentStateStore.globalStore.globalScope.definitions;
        let formsMap = globalDefs.get('form');
        if (!formsMap) {
            formsMap = new Map();
            globalDefs.set('form', formsMap);
        }
        formsMap.set(
            'simpletrialbalance',
            createDefinitionSymbol('Simple Trial Balance', 'Form', SymbolKind.Form, {
                uri: 'test://other.xml',
                start: 0,
                end: 10
            })
        );

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        const formItem = result.items.find(i => i.label === 'Simple Trial Balance');
        expect(formItem).toBeDefined();
        expect(formItem?.kind).not.toBe(CompletionItemKind.Text);
    });
});
