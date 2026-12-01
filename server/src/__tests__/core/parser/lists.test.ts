/**
 * Tests for comma-separated and colon-separated attribute value lists in the TDL parser,
 * and reference resolution within multi-value list attributes.
 */
import { describe, it, expect } from 'vitest';
import { AttributeSymbol } from 'tally-tdl-shared';
import { Parser } from '../../../core/parser/parser';
import { findReferenceAtOffset } from '../../../features/definition';
import { IdentifierNode, SyntaxKind } from '../../../core/ast/ast';
import { ScopeManager } from '../../../semantics/scopeManager';
import { createAttributeSymbol } from '../../harness/testHelpers';

describe('Parser - List Values', () => {
    it('should parse comma-separated values as separate parameters', () => {
        const text = `[Form: Test]
        Parts: P1, P2`;
        const sourceFile = new Parser(text).parse();

        const formDef = sourceFile.definitions[0];
        const partsAttr = formDef.attributes[0];

        expect(partsAttr.name.text).toBe('Parts');
        expect(partsAttr.value).toHaveLength(2);

        expect(partsAttr.value[0].kind).toBe(SyntaxKind.Identifier);
        expect((partsAttr.value[0] as IdentifierNode).text).toBe('P1');

        expect(partsAttr.value[1].kind).toBe(SyntaxKind.Identifier);
        expect((partsAttr.value[1] as IdentifierNode).text).toBe('P2');
    });

    it('should parse colon-separated values as separate identifier parameters', () => {
        const text = `[Form: Test]
        Parts: P1 : P2`;
        const sourceFile = new Parser(text).parse();

        const partsAttr = sourceFile.definitions[0].attributes[0];
        expect(partsAttr.value).toHaveLength(2);
        expect(partsAttr.value[0].kind).toBe(SyntaxKind.Identifier);
        expect((partsAttr.value[0] as IdentifierNode).text).toBe('P1');
        expect(partsAttr.value[1].kind).toBe(SyntaxKind.Identifier);
        expect((partsAttr.value[1] as IdentifierNode).text).toBe('P2');
    });

    it('should find reference inside comma-separated attribute list', () => {
        const text = `[Form: Test]
        Parts: P1, P2`;
        const sourceFile = new Parser(text).parse();

        const scopeManager = new ScopeManager();
        const formAttrs = new Map<string, AttributeSymbol>();
        formAttrs.set('parts', createAttributeSymbol('Parts', [{ IsList: true, RefersTo: 'Part' }]));
        scopeManager.globalScope.attributes.set('form', formAttrs);

        const p2Start = text.indexOf('P2');
        const ref = findReferenceAtOffset(sourceFile, p2Start + 1, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('P2');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(p2Start);
        expect(ref?.end).toBe(p2Start + 2);
    });
});
