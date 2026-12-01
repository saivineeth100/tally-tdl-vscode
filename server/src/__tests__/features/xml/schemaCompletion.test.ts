/**
 * Tests for XML schema-driven tag and value completion via ServerTestHarness.
 * Validates primary schema tags, nested .LIST child schemas, and Logical value suggestions.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CompletionItemKind, InsertTextFormat, CompletionItem } from 'vscode-languageserver';
import { SchemaSymbol, SymbolKind } from 'tally-tdl-shared';
import { ServerTestHarness } from '../../harness/serverTestHarness';

describe('XML Schema Completion', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        const globalStore = harness.runtime.services.documentStateStore.globalStore;
        globalStore.primarySchemaNames = ['VOUCHER'];

        const voucherSchema: SchemaSymbol = {
            name: 'Voucher',
            kind: SymbolKind.Object,
            uri: 'global:metadata',
            start: 0,
            end: 0,
            definitionType: 'Schema',
            properties: new Map([
                ['Party Ledger Name', { Name: 'Party Ledger Name', DataType: 'String', IsComplex: false, IsRepeated: false }],
                ['Is Optional', { Name: 'Is Optional', DataType: 'Logical', IsComplex: false, IsRepeated: false }]
            ]),
            complexProperties: new Map([['All Ledger Entries', 'Ledger Entry']]),
            isPrimary: true
        };
        globalStore.globalScope.schemas.set('voucher', voucherSchema);

        const ledgerSchema: SchemaSymbol = {
            name: 'Ledger Entry',
            kind: SymbolKind.Object,
            uri: 'global:metadata',
            start: 0,
            end: 0,
            definitionType: 'Schema',
            properties: new Map([
                ['Ledger Name', { Name: 'Ledger Name', DataType: 'String', IsComplex: false, IsRepeated: false }]
            ]),
            complexProperties: new Map(),
            isPrimary: false
        };
        globalStore.globalScope.schemas.set('ledgerentry', ledgerSchema);
    });

    afterEach(() => {
        harness.dispose();
    });

    const getItems = async (xmlText: string, offset: number): Promise<CompletionItem[]> => {
        const uri = 'file:///schema-test.xml';
        const doc = harness.simulateOpen(uri, 'xml', xmlText);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const list = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });
        return list.items;
    };

    it('suggests properties for primary schema root tag', async () => {
        const xml = `<VOUCHER><`;
        const items = await getItems(xml, xml.length);

        const party = items.find(i => i.label === 'PARTYLEDGERNAME');
        expect(party).toBeDefined();
        expect(party?.kind).toBe(CompletionItemKind.Property);
        expect(party?.insertTextFormat).toBe(InsertTextFormat.Snippet);
        expect(party?.insertText).toBe('PARTYLEDGERNAME>$0</PARTYLEDGERNAME>');
        expect(items.find(i => i.label === 'ISOPTIONAL')).toBeDefined();
    });

    it('suggests properties for nested schema tag using normalized names', async () => {
        const xml = `<TALLYMESSAGE>
            <VOUCHER>
                <ALLLEDGERENTRIES.LIST>
                    <`;
        const items = await getItems(xml, xml.length);
        expect(items.find(i => i.label === 'LEDGERNAME')).toBeDefined();
    });

    it('suggests Yes/No for Logical datatype properties', async () => {
        const xml = `<VOUCHER><ISOPTIONAL>`;
        const items = await getItems(xml, xml.length);
        expect(items.find(i => i.label === 'Yes')).toBeDefined();
        expect(items.find(i => i.label === 'No')).toBeDefined();
    });
});
