/**
 * Tests for single-line (;;) and multi-line (/* ... *\/) comment parsing in the TDL parser.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import { SyntaxKind } from '../../../core/ast/ast';

describe('Comment Parsing', () => {
    it('should parse single-line comments', () => {
        const tdl = `
        ;; This is a comment
        [Report: Test]
        `;
        const sourceFile = new Parser(tdl).parse();

        expect(sourceFile.comments).toHaveLength(1);
        expect(sourceFile.comments[0].kind).toBe(SyntaxKind.Comment);
        expect(sourceFile.comments[0].text.trim()).toBe(';; This is a comment');
        expect(sourceFile.comments[0].isMultiLine).toBe(false);
    });

    it('should parse multi-line comments', () => {
        const tdl = `
        /* 
           This is a 
           Multi line comment 
        */
        [Report: Test]
        `;
        const sourceFile = new Parser(tdl).parse();

        expect(sourceFile.comments).toHaveLength(1);
        expect(sourceFile.comments[0].kind).toBe(SyntaxKind.Comment);
        expect(sourceFile.comments[0].isMultiLine).toBe(true);
        expect(sourceFile.comments[0].text).toContain('Multi line comment');
    });
});
