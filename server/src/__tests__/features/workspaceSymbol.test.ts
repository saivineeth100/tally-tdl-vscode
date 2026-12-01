/**
 * Tests for the Workspace Symbols provider supporting plain name queries,
 * `#type:query` and `#type query` filters, and case-insensitive matching.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    CancellationTokenSource,
    SymbolKind as LSPSymbolKind,
    WorkspaceSymbolParams
} from 'vscode-languageserver';
import { getWorkspaceSymbols } from '../../features/workspaceSymbol';
import { ServerTestHarness } from '../harness/serverTestHarness';

describe('Workspace Symbols', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
    });

    afterEach(() => {
        harness.dispose();
    });

    function openTdl(content: string, uri: string = 'file:///test.tdl'): void {
        harness.simulateOpen(uri, 'tdl', content);
        harness.runtime.documentLifecycle.processPendingDocuments();
    }

    async function querySymbols(query: string) {
        const params: WorkspaceSymbolParams = { query };
        return getWorkspaceSymbols(
            params.query,
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            new CancellationTokenSource().token
        );
    }

    it('Search by name returns matches', async () => {
        openTdl('[Report: MyReport]\n[Field: MyField]');

        const symbols = await querySymbols('MyRep');
        expect(symbols).toHaveLength(1);
        expect(symbols[0].name).toBe('MyReport');
        expect(symbols[0].kind).toBe(LSPSymbolKind.Class);
    });

    it('Type filter syntax', async () => {
        openTdl('[Report: MyReport]\n[Field: MyField]');

        const symbols = await querySymbols('#field:MyFi');
        expect(symbols).toHaveLength(1);
        expect(symbols[0].name).toBe('#field: MyField');
    });

    it('Type filter without query returns all of type', async () => {
        openTdl('[Report: MyReport]\n[Field: MyField]\n[Field: MyField2]');

        const symbols = await querySymbols('#field:');
        expect(symbols).toHaveLength(2);
        expect(symbols.map(s => s.name)).toEqual(['#field: MyField', '#field: MyField2']);
    });

    it('Space separated type filter syntax', async () => {
        openTdl('[Report: MyReport]\n[Field: MyField]');

        const symbols = await querySymbols('#field MyFi');
        expect(symbols).toHaveLength(1);
        expect(symbols[0].name).toBe('#field MyField');
    });

    it('Empty query returns all', async () => {
        openTdl('[Report: MyReport]\n[Field: MyField]');

        const symbols = await querySymbols('');
        expect(symbols).toHaveLength(2);
    });

    it('Case-insensitive matching', async () => {
        openTdl('[Report: MyReport]');

        const symbols = await querySymbols('myreport');
        expect(symbols).toHaveLength(1);
        expect(symbols[0].name).toBe('MyReport');
    });

    it('Multi-word query matches separated words in symbol names', async () => {
        openTdl('[Report: Sales Summary Report]\n[Report: Purchase Register]');

        const symbols = await querySymbols('sales rep');
        expect(symbols).toHaveLength(1);
        expect(symbols[0].name).toBe('Sales Summary Report');
    });
});
