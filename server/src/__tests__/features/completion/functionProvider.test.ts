/**
 * Unit tests for function completion provider ($$ built-ins, project [Function],
 * colon snippet syntax, return-type prioritization, and completionItem/resolve).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';
import { getFunctionSuggestions } from '../../../features/completion/providers/functionProvider';

describe('Function Completion Provider ($$) & Resolve', () => {
    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    it('suggests built-in and project-defined [Function] items on $$ trigger with colon syntax', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const tdl = `[Function: CustomTaxCalc]
    Parameter : Base : Amount
    Returns   : Amount
    10 : RETURN : ##Base * 0.18

[Field: TaxOut]
    Set as : $$`;
        const uri = 'file:///func_comp.tdl';
        harness.files.set(uri, tdl);
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = tdl.indexOf('Set as : $$') + 'Set as : $$'.length;
        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(offset),
        });

        const customFn = result.items.find(i => i.label === 'CustomTaxCalc');
        expect(customFn).toBeDefined();
        expect(customFn?.insertText).toBe('CustomTaxCalc:');

        const lenFn = result.items.find(i => i.label === 'StringLength');
        expect(lenFn).toBeDefined();
        expect(lenFn?.insertText).toBe('StringLength:');

        // Test completion resolve for both built-in function and Set As attribute
        const resolvedFn = await harness.runtime.completion.resolve(lenFn!);
        expect(resolvedFn.documentation).toBeDefined();
        const docContent = typeof resolvedFn.documentation === 'string'
            ? resolvedFn.documentation
            : resolvedFn.documentation?.value;
        expect(docContent).toContain('StringLength');

        const attrResolved = await harness.runtime.completion.resolve({
            label: 'Set As',
            data: { type: 'attribute', defType: 'Field', name: 'Set As' },
        });
        expect(attrResolved.documentation).toBeDefined();
        harness.dispose();
    });

    it('prioritizes return-type matching functions and avoids duplicating $$ in getFunctionSuggestions', () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);
        const scopeManager = harness.runtime.services.documentStateStore.getScopeManager('file:///fn_sort.tdl');

        const suggestions = getFunctionSuggestions(scopeManager, '', 'String', false);
        const strLen = suggestions.find(i => i.label === '$$StringLength');
        const roundFn = suggestions.find(i => i.label === '$$Round');
        expect(strLen?.insertText).not.toContain('$$');
        expect(strLen?.insertText).toContain(':$0');
        expect(strLen?.sortText?.startsWith('1_')).toBe(true); // returns Long
        expect(roundFn).toBeDefined();

        const prefixed = getFunctionSuggestions(scopeManager, '', 'Long', true);
        const strLenMatch = prefixed.find(i => i.label === '$$StringLength');
        expect(strLenMatch?.sortText?.startsWith('0_')).toBe(true);
        expect(strLenMatch?.insertText).toBe('$$StringLength:$0');
        harness.dispose();
    });
});
