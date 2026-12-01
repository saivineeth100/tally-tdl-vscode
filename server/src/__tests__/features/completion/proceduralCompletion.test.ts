/**
 * Unit tests for procedural function completion (actions, action parameters,
 * Parameter/Variable/Returns attributes) and UI On: event completions.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';

describe('Procedural & Event Completions', () => {
    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    it('completes procedural actions (SET, LOG, IF) and action parameters inside [Function]', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Function: ProcComp]
    Parameter : Count : Number
    Return    : Logical
    10 : SE
    20 : SET : Count : 5
    30 : LOG : `;
        const uri = 'file:///proc_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const actionOffset = tdl.indexOf('10 : SE') + '10 : SE'.length;
        const actionRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(actionOffset),
        });
        expect(actionRes.items.some(i => i.label.toUpperCase() === 'SET')).toBe(true);

        const paramOffset = tdl.indexOf('20 : SET : ') + '20 : SET : '.length;
        const paramRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(paramOffset),
        });
        expect(paramRes.items.length).toBeGreaterThan(0);

        const attrOffset = tdl.indexOf('Return');
        const fnAttrRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(attrOffset + 3),
        });
        expect(fnAttrRes.items.some(i => i.label.toLowerCase() === 'return')).toBe(true);
        harness.dispose();
    });

    it('completes attribute completions on On: and Function Parameter attributes', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Form: EventCompForm]
    On

[Function: HeaderAttrFn]
    Par`;
        const uri = 'file:///on_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const formAttrRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('\n    On') + 7),
        });
        expect(formAttrRes.items.some(i => i.label.toLowerCase() === 'on')).toBe(true);

        const paramAttrRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('Par') + 3),
        });
        expect(paramAttrRes.items.some(i => i.label.toLowerCase() === 'parameter')).toBe(true);
        harness.dispose();
    });
});
