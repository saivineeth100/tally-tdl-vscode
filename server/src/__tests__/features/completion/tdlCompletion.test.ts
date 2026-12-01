/**
 * End-to-end TDL completion tests for Local chains, Option/Switch/Use attributes,
 * and Add/Delete modifier completions via ServerTestHarness.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';

describe('TDL Completion', () => {
    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    it('suggests strictly in-scope targets for Local chains', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Report: myreport]
Use: BaseReport

[Form: myform]
Part: mypart, otherpart
Local : Part : 

[Part: mypart]
[Part: otherpart]
[Part: unrelatedpart]
`;

        harness.files.set('d:/test.tdl', tdlContent);
        const uri = 'file:///d:/test.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Local : Part : ') + 'Local : Part : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        const labels = result.items.map(i => i.label);
        expect(labels).toContain('mypart');
        expect(labels).toContain('otherpart');
        expect(labels).not.toContain('unrelatedpart');
        harness.dispose();
    });

    it('suggests same-type optional definitions for Option attribute completions', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[!Part: MyPartOpt]
[Part: MyPart]
Option : 
`;
        harness.files.set('d:/test_opt.tdl', tdlContent);
        const uri = 'file:///d:/test_opt.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Option : ') + 'Option : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        expect(result.items.find(i => i.label === 'MyPartOpt')).toBeDefined();
        harness.dispose();
    });

    it('suggests same-type optional definitions for Switch attribute completions at parameter index 1', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[!Part: TargetPartOpt]
[Part: MyPart]
Switch : CaseLabel : 
`;
        harness.files.set('d:/test_sw.tdl', tdlContent);
        const uri = 'file:///d:/test_sw.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Switch : CaseLabel : ') + 'Switch : CaseLabel : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        expect(result.items.find(i => i.label === 'TargetPartOpt')).toBeDefined();
        harness.dispose();
    });

    it('suggests current definition type matching items for Use completions', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Part: BasePart]
[Part: MyPart]
Use : 
`;
        harness.files.set('d:/test_use.tdl', tdlContent);
        const uri = 'file:///d:/test_use.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Use : ') + 'Use : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        expect(result.items.find(i => i.label === 'BasePart')).toBeDefined();
        harness.dispose();
    });

    it('suggests restricted definition types (Form, Part, Line, Field) for Local modifier completions', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Form: MyForm]
Local : 
`;
        harness.files.set('d:/test_local_types.tdl', tdlContent);
        const uri = 'file:///d:/test_local_types.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Local : ') + 'Local : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        const labels = result.items.map(i => i.label);
        for (const expected of ['Form', 'Part', 'Line', 'Field', 'Collection', 'Key', 'Button', 'Style']) {
            expect(labels).toContain(expected);
        }
        expect(labels).not.toContain('Report');
        harness.dispose();
    });

    it('suggests attribute value completions for target attribute inside Local chain', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Part: MyPart]
Local : Field : MyField : Set As : @@
`;
        harness.files.set('d:/test_local_val.tdl', tdlContent);
        const uri = 'file:///d:/test_local_val.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Set As : @@') + 'Set As : @@'.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        expect(result.items.length).toBeGreaterThan(0);
        expect(result.items.find(i => i.label.toLowerCase() === 'dspmstnamestylestr')).toBeDefined();
        harness.dispose();
    });

    it('suggests nested modifier elements inside Local chains', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Part: MyPart]
Local : Part : MyPart : add : Line : 

[Line: MyLine]
`;
        harness.files.set('d:/test_local_nested.tdl', tdlContent);
        const uri = 'file:///d:/test_local_nested.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Line : ') + 'Line : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        const labels = result.items.map(i => i.label);
        expect(labels).toContain('Before');
        expect(labels).toContain('After');
        expect(labels).toContain('MyLine');
        harness.dispose();
    });

    it('suggests top-level Add modifier elements', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Part: MyPart]
add : Line : 

[Line: MyLine]
`;
        harness.files.set('d:/test_toplevel_nested.tdl', tdlContent);
        const uri = 'file:///d:/test_toplevel_nested.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdlContent.indexOf('Line : ') + 'Line : '.length;

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset)
        });

        const labels = result.items.map(i => i.label);
        expect(labels).toContain('Before');
        expect(labels).toContain('After');
        expect(labels).toContain('MyLine');
        harness.dispose();
    });

    it('suggests top-level and nested Delete modifier elements', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdlContent = `
[Form: MyForm]
Delete : Part : 
Local : Part : MyPart : Delete : Line : 

[Part: MyPart]
[Line: MyLine]
`;
        harness.files.set('d:/test_delete_completions.tdl', tdlContent);
        const uri = 'file:///d:/test_delete_completions.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offsetToplevel = tdlContent.indexOf('Delete : Part : ') + 'Delete : Part : '.length;
        const resultToplevel = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offsetToplevel)
        });
        expect(resultToplevel.items.find(i => i.label === 'MyPart')).toBeDefined();

        const offsetNested = tdlContent.indexOf('Delete : Line : ') + 'Delete : Line : '.length;
        const resultNested = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offsetNested)
        });
        expect(resultNested.items.find(i => i.label === 'MyLine')).toBeDefined();
        harness.dispose();
    });
});
