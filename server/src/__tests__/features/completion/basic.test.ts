/**
 * Tests for basic completion context detection, function markdown documentation building,
 * and local (@) vs. global (@@) formula completion scoping via ServerTestHarness.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import {
    detectCompletionContext,
    findDefinitionAtCursor,
    buildFunctionDocumentation
} from '../../../features/completion';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { createFunctionSymbol } from '../../harness/testHelpers';

describe('Completion Context Detection', () => {
    it('should detect definition name context without modifier', () => {
        const input = `[Report: `;
        const context = detectCompletionContext(input, undefined, input.length, undefined);

        expect(context.type).toBe('definition_name');
        expect(context.defType).toBe('Report');
        expect(context.hasModifier).toBe(false);
    });

    it('should detect definition name context with modifier (#)', () => {
        const input = `[#Report: `;
        const context = detectCompletionContext(input, undefined, input.length, undefined);

        expect(context.type).toBe('definition_name');
        expect(context.defType).toBe('Report');
        expect(context.hasModifier).toBe(true);
        expect(context.modifier).toBe('#');
    });

    it('should detect attribute context in empty line', () => {
        const input = `[Report: R]\n   `;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;

        const currentDef = findDefinitionAtCursor(sourceFile, cursor);
        expect(currentDef).toBeDefined();
        expect(currentDef?.type.text).toBe('Report');

        const context = detectCompletionContext('   ', sourceFile, cursor, currentDef);
        expect(context.type).toBe('attribute');
    });
});

describe('Function Documentation Builder', () => {
    it('should build proper markdown documentation for functions', () => {
        const func = createFunctionSymbol(
            'AmountAdd',
            [
                { ParameterType: 'Value1', DataType: 'Amount', IsMandatory: true },
                { ParameterType: 'Value2', DataType: 'Amount', IsMandatory: false }
            ],
            {
                description: 'This function adds the two amount values passed as parameters.',
                returnType: 'Amount'
            }
        );

        const doc = buildFunctionDocumentation(func);
        expect(doc).toContain('```tdl');
        expect(doc).toContain('$$AmountAdd(Value1: Amount, [Value2: Amount]): Amount');
        expect(doc).toContain('This function adds the two amount values passed as parameters.');
        expect(doc).toContain('**Required**');
        expect(doc).toContain('*Optional*');
    });
});

describe('TDL Formula Completion Scoping', () => {
    it('returns only global formula names for @@ context', async () => {
        const harness = new ServerTestHarness();
        const uri = 'untitled:Untitled-1';
        const tdlContent = `[System: Formula]
    GlobalFormula : "Global"

[Report: MyReport]
    Local Formula : MyLocalFormula : "Local"
    Set As : @@`;

        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdlContent.length)
        });

        const localFormulaItem = result.items.find(i => i.label === 'MyLocalFormula');
        const globalFormulaItem = result.items.find(i => i.label === 'GlobalFormula');

        expect(localFormulaItem).toBeUndefined();
        expect(globalFormulaItem).toBeDefined();
        harness.dispose();
    });

    it('returns only local formula names for @ context', async () => {
        const harness = new ServerTestHarness();
        const uri = 'untitled:Untitled-2';
        const tdlContent = `[System: Formula]
    GlobalFormula : "Global"

[Report: MyReport]
    Local Formula : MyLocalFormula : "Local"
    Set As : @`;

        const doc = harness.simulateOpen(uri, 'tdl', tdlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.completion.complete({
            textDocument: { uri },
            position: doc.positionAt(tdlContent.length)
        });

        const localFormulaItem = result.items.find(i => i.label === 'MyLocalFormula');
        const globalFormulaItem = result.items.find(i => i.label === 'GlobalFormula');

        expect(localFormulaItem).toBeDefined();
        expect(globalFormulaItem).toBeUndefined();
        harness.dispose();
    });
});
