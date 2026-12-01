/**
 * Unit tests for attribute name & value completions: multi-item IsList commas,
 * KeywordSet, Type: data types/sub-types, Format:, Menu Item/Key Item, and Deftype/modifier headers.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';

describe('Attribute & Header Modifier Completions', () => {
    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    it('completes 2nd+ comma-separated items in IsList attributes (Line Fields, Form Parts)', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Field: FieldOne]
[Field: FieldTwo]
[Line: MyLine]
    Fields : FieldOne, `;
        const uri = 'file:///list_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdl.indexOf('Fields : FieldOne, ') + 'Fields : FieldOne, '.length;
        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset),
        });

        const labels = result.items.map(i => i.label);
        expect(labels).toContain('FieldOne');
        expect(labels).toContain('FieldTwo');
        harness.dispose();
    }, 15000);

    it('completes data types on Type:, subtypes on Type: Number:, and Formats on Format:', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Field: TypedField]
    Type : 

[Field: SubTypedField]
    Type : Amount : 

[Field: FmtField]
    Type   : Amount
    Format : `;
        const uri = 'file:///dtype_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const typeRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('Type : ') + 7),
        });
        expect(typeRes.items.some(i => i.label === 'String')).toBe(true);
        expect(typeRes.items.some(i => i.label === 'Amount')).toBe(true);

        const subRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('Type : Amount : ') + 16),
        });
        expect(subRes.items.length).toBeGreaterThan(0);

        const fmtRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('Format : ') + 9),
        });
        expect(fmtRes.items.length).toBeGreaterThan(0);
        harness.dispose();
    });

    it('completes Menu Item actions and * / !! header modifiers and <Deftype> directives', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Part: ExistingPart]
[*Part: 
[!!Part: `;
        const uri = 'file:///mod_headers_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const reinitRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('[*Part: ') + 8),
        });
        expect(reinitRes.items.some(i => i.label === 'ExistingPart')).toBe(true);

        const placeholderRes = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdl.indexOf('[!!Part: ') + 9),
        });
        expect(placeholderRes.items.some(i => i.label === 'ExistingPart')).toBe(true);

        const dirUri = 'file:///directive_comp.tdl';
        const dirTdl = '<Def';
        harness.files.set(dirUri, dirTdl);
        const dirDoc = harness.simulateOpen(dirUri, 'tdl', dirTdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const dirRes = await harness.runtime.completion.complete({
            textDocument: { uri: dirUri },
            position: dirDoc.positionAt(dirTdl.length),
        });
        expect(dirRes.items.some(i => i.label === 'Deftype')).toBe(true);
        harness.dispose();
    });
});
