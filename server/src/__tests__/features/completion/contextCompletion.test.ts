/**
 * Integration tests for context-aware TDL completions:
 * bare $, $., $.., _$, $(Part|Line, "AccessName"), $$AccessObj, Collection Fetch, and [Function] actions.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { populateMetadata } from '../../test-setup';

function extractCursor(rawText: string): { text: string; position: { line: number; character: number } } {
    const idx = rawText.indexOf('|');
    if (idx === -1) {
        throw new Error('Cursor marker "|" not found in snippet');
    }
    const text = rawText.slice(0, idx) + rawText.slice(idx + 1);
    const before = rawText.slice(0, idx);
    const lines = before.split('\n');
    return {
        text,
        position: {
            line: lines.length - 1,
            character: lines[lines.length - 1].length
        }
    };
}

describe('Context-Aware Completion Tests', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('suggests inferred Ledger schema properties for bare $, $., and parent schema properties for $.. and _$', async () => {
        const snippet1 = `
[Collection: LedSrc]
    Type: Ledger

[Report: CtxRep]
    Form: CtxForm

[Form: CtxForm]
    Part: CtxPart

[Part: CtxPart]
    Line: CtxLine
    Repeat: CtxLine : LedSrc

[Line: CtxLine]
    Object: BillAllocations
    Field: CtxFld

[Field: CtxFld]
    Set as: $Opening|
`;
        const c1 = extractCursor(snippet1);
        harness.simulateOpen('file:///ctx_comp1.tdl', 'tdl', c1.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const items1 = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_comp1.tdl' },
            position: c1.position
        });
        expect(items1?.items.some(i => i.label.replace(/\s+/g, '').toLowerCase() === 'openingbalance' || i.label.toLowerCase().includes('amount'))).toBe(true);

        const snippetParent = `
[Collection: LedSrc2]
    Type: Ledger

[Report: CtxRep2]
    Form: CtxForm2

[Form: CtxForm2]
    Part: CtxPart2

[Part: CtxPart2]
    Line: CtxLine2
    Repeat: CtxLine2 : LedSrc2

[Line: CtxLine2]
    Object: BillAllocations
    Field: CtxFld2

[Field: CtxFld2]
    Set as: $..|
`;
        const c2 = extractCursor(snippetParent);
        harness.simulateOpen('file:///ctx_comp2.tdl', 'tdl', c2.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const items2 = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_comp2.tdl' },
            position: c2.position
        });
        expect(items2?.items.some(i => i.label.replace(/\s+/g, '').toLowerCase() === 'openingbalance')).toBe(true);

        const snippetAncestor = snippetParent.replace('Set as: $..|', 'Set as: _$|');
        const c3 = extractCursor(snippetAncestor);
        harness.simulateOpen('file:///ctx_comp3.tdl', 'tdl', c3.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const items3 = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_comp3.tdl' },
            position: c3.position
        });
        expect(items3?.items.some(i => i.label.replace(/\s+/g, '').toLowerCase() === 'openingbalance')).toBe(true);
    });

    it('suggests registered Part/Line Access Names inside $(Part, "...") and resolves inferred schema on dot', async () => {
        const snippetAccess = `
[Part: CustomerLedPart]
    Access Name: "CustomerPart"
    Object: Ledger
    Line: CustomerLedLine

[Line: CustomerLedLine]
    Field: CustomerNameFld

[Field: CustomerNameFld]
    Set as: $Name

[Field: CallerFld]
    Set as: $(Part, "|
`;
        const c1 = extractCursor(snippetAccess);
        harness.simulateOpen('file:///ctx_acc1.tdl', 'tdl', c1.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const items1 = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_acc1.tdl' },
            position: c1.position
        });
        expect(items1?.items.some(i => i.label === 'CustomerPart')).toBe(true);

        const snippetAccessDot = snippetAccess.replace('Set as: $(Part, "|', 'Set as: $(Part, "CustomerPart").|');
        const c2 = extractCursor(snippetAccessDot);
        harness.simulateOpen('file:///ctx_acc2.tdl', 'tdl', c2.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const items2 = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_acc2.tdl' },
            position: c2.position
        });
        expect(items2?.items.some(i => i.label.replace(/\s+/g, '').toLowerCase() === 'openingbalance')).toBe(true);
    });

    it('switches UI scope for #Field completion inside $$AccessObj:Part:"..."', async () => {
        const snippet = `
[Part: RemotePart]
    Access Name: "RemoteP"
    Line: RemoteLine

[Line: RemoteLine]
    Field: RemoteTargetFld

[Field: RemoteTargetFld]
    Set as: "OK"

[Field: LocalCallerFld]
    Set as: $$AccessObj:Part:"RemoteP":#|
`;
        const c = extractCursor(snippet);
        harness.simulateOpen('file:///ctx_hash.tdl', 'tdl', c.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const items = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_hash.tdl' },
            position: c.position
        });
        expect(items?.items.some(i => i.label === 'RemoteTargetFld')).toBe(true);
    });

    it('suggests Fetch properties on [Collection] and Set Value / Insert Collection Object targets inside [Function]', async () => {
        const snippetFetch = `
[Collection: MyLedgerColl]
    Type: Ledger
    Fetch: Name, |
`;
        const cf = extractCursor(snippetFetch);
        harness.simulateOpen('file:///ctx_fetch.tdl', 'tdl', cf.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const fetchItems = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_fetch.tdl' },
            position: cf.position
        });
        expect(fetchItems?.items.some(i => i.label.replace(/\s+/g, '').toLowerCase() === 'openingbalance')).toBe(true);

        const snippetFn = `
[Function: CreateVchFn]
    010 : New Object : Voucher
    020 : Insert Collection Object : |
`;
        const cfn = extractCursor(snippetFn);
        harness.simulateOpen('file:///ctx_fn1.tdl', 'tdl', cfn.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const fnItems = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_fn1.tdl' },
            position: cfn.position
        });
        expect(fnItems?.items.some(i => i.label.toLowerCase().includes('ledger'))).toBe(true);

        const snippetSetVal = `
[Function: CreateVchFn2]
    010 : New Object : Voucher
    020 : Set Value : |
`;
        const csv = extractCursor(snippetSetVal);
        harness.simulateOpen('file:///ctx_fn2.tdl', 'tdl', csv.text);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const svItems = await harness.runtime.completion.complete({
            textDocument: { uri: 'file:///ctx_fn2.tdl' },
            position: csv.position
        });
        expect(svItems?.items.some(i => {
            const norm = i.label.replace(/\s+/g, '').toLowerCase();
            return norm === 'vouchernumber' || norm === 'date';
        })).toBe(true);
    });
});
