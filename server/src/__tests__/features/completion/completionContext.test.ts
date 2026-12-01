/**
 * Tests for TDL completion context detection across attribute values,
 * multi-parameter attributes, global formulas (@@), and InUse directives.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import { detectCompletionContext, findDefinitionAtCursor } from '../../../features/completion';

describe('Completion Attribute Value Context', () => {
    it('should detect attribute_value context', () => {
        const input = `[Report: MyReport]\n    Form: My`;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;
        const currentDef = findDefinitionAtCursor(sourceFile, cursor);

        const context = detectCompletionContext('    Form: My', sourceFile, cursor, currentDef);

        expect(context.type).toBe('attribute_value');
        expect(context.attributeName).toBe('Form');
        expect(context.paramIndex).toBe(0);
        expect(context.partial).toBe('My');
    });

    it('should detect attribute_value context for second parameter', () => {
        const input = `[Report: MyReport]\n    Title: "My Title", Sub`;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;
        const currentDef = findDefinitionAtCursor(sourceFile, cursor);

        const context = detectCompletionContext('    Title: "My Title", Sub', sourceFile, cursor, currentDef);

        expect(context.type).toBe('attribute_value');
        expect(context.attributeName).toBe('Title');
        expect(context.paramIndex).toBe(1);
        expect(context.partial).toBe('Sub');
    });

    it('should detect formula context with @@', () => {
        const input = `[Report: MyReport]\n    Set As : @@My`;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;
        const currentDef = findDefinitionAtCursor(sourceFile, cursor);

        const context = detectCompletionContext('    Set As : @@My', sourceFile, cursor, currentDef);

        expect(context.type).toBe('global_formula');
        expect(context.partial).toBe('My');
    });

    it('should detect InUse type or name context', () => {
        const input = `[Report: MyReport]\n    <InUse: Mixin`;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;
        const currentDef = findDefinitionAtCursor(sourceFile, cursor);

        const context = detectCompletionContext('    <InUse: Mixin', sourceFile, cursor, currentDef);

        expect(context.type).toBe('definition_type');
        expect(context.partial).toBe('Mixin');
    });

    it('should detect InUse name context with type specified', () => {
        const input = `[Report: MyReport]\n    <InUse: Form: Mixin`;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;
        const currentDef = findDefinitionAtCursor(sourceFile, cursor);

        const context = detectCompletionContext('    <InUse: Form: Mixin', sourceFile, cursor, currentDef);

        expect(context.type).toBe('definition_name');
        expect(context.partial).toBe('Mixin');
        expect(context.isInUse).toBe(true);
        expect(context.defType).toBe('Form');
    });

    it('should detect InUse context after comma', () => {
        const input = `[Report: MyReport]\n    <InUse: Report: R1, Form: Mixin`;
        const sourceFile = new Parser(input).parse();
        const cursor = input.length;
        const currentDef = findDefinitionAtCursor(sourceFile, cursor);

        const context = detectCompletionContext('    <InUse: Report: R1, Form: Mixin', sourceFile, cursor, currentDef);

        expect(context.type).toBe('definition_name');
        expect(context.partial).toBe('Mixin');
        expect(context.isInUse).toBe(true);
        expect(context.defType).toBe('Form');
    });
});
