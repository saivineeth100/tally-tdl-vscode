/**
 * Unit tests for variable (##), field reference (#), and local/global formula (@ / @@)
 * completion providers using ServerTestHarness.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';

describe('Variable, Field & Formula Completion Providers (##, #, @, @@)', () => {
    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    it('completes System, Report, and Function ##Variables', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[System: Variables]
    SVProjectGlobal : String : "X"

[Function: ScopedFn]
    Variable : FnLocalVar : Number
    01 : LOG : ##`;
        const uri = 'file:///var_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdl.indexOf('##') + 2;
        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset),
        });

        const labels = result.items.map(i => i.label);
        expect(labels).toContain('FnLocalVar');
        expect(labels).toContain('SVProjectGlobal');
        harness.dispose();
    });

    it('completes #Field references strictly from enclosing Line scope', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Field: FldQuantity]
    Type : Number

[Field: FldRate]
    Type : Number

[Field: FldAmount]
    Set as : #

[Line: InvoiceLine]
    Fields : FldQuantity, FldRate, FldAmount`;
        const uri = 'file:///field_ref_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdl.indexOf('Set as : #') + 'Set as : #'.length;
        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset),
        });

        const labels = result.items.map(i => i.label);
        expect(labels).toContain('FldQuantity');
        expect(labels).toContain('FldRate');
        harness.dispose();
    });

    it('distinguishes local @Formula completions from global @@Formula completions', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[System: Formula]
    GlobalTaxRate : 0.18

[Field: CalcField]
    LocalMargin : $Rate * 0.1
    Set as : @
    Border : @@`;
        const uri = 'file:///formula_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const localOffset = tdl.indexOf('Set as : @') + 'Set as : @'.length;
        const localRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(localOffset),
        });
        expect(localRes.items.some(i => i.label === 'LocalMargin')).toBe(true);
        expect(localRes.items.some(i => i.label === 'GlobalTaxRate')).toBe(false);

        const globalOffset = tdl.indexOf('Border : @@') + 'Border : @@'.length;
        const globalRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(globalOffset),
        });
        expect(globalRes.items.some(i => i.label === 'GlobalTaxRate')).toBe(true);
        harness.dispose();
    });
});
