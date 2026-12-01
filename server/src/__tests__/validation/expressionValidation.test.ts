/**
 * Positive and negative tests for binary/conditional expression type validation (TDL2006),
 * function return type mismatch, and out-of-scope Field references (TDL2012).
 */
import { describe, it, expect } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import { DiagnosticRules, validateSourceFile } from '../../validation';
import { createTestScopeManager } from '../test-setup';

async function validateExprTdl(tdl: string) {
    const scopeManager = createTestScopeManager();
    const uri = 'file:///expr_validation.tdl';
    const sourceFile = new Parser(tdl).parse();
    scopeManager.buildFileScope(uri, sourceFile);
    const doc = TextDocument.create(uri, 'tdl', 1, tdl);
    return validateSourceFile(sourceFile, doc, undefined, scopeManager);
}

describe('Expression Validation (TDL2006 & TDL2012)', () => {
    it('flags incompatible arithmetic operands in BinaryExpression (Logical + Number, String * Number)', async () => {
        const diags = await validateExprTdl(`[Field: BadMathField]
    Set as : True + 10
    Width  : "abc" * 2`);

        const typeMismatches = diags.filter(d => d.code === DiagnosticRules.TypeMismatch.code);
        expect(typeMismatches.length).toBeGreaterThanOrEqual(2);
    });

    it('accepts valid TDL string concatenation, numeric arithmetic, comparisons, and ConditionalExpression', async () => {
        const diags = await validateExprTdl(`[Field: ValidExprField]
    Set as    : "Total: " + 10
    Invisible : IF 10 > 5 THEN True ELSE False`);

        expect(diags.filter(d => d.code === DiagnosticRules.TypeMismatch.code)).toEqual([]);
    });

    it('flags UnknownFieldReference (TDL2012) when #Field is not in enclosing Line scope, and accepts when in scope', async () => {
        const diags = await validateExprTdl(`[Field: InScopeFld]
    Set as : "10"

[Field: OutOfScopeFld]
    Set as : "20"

[Field: FormulaFld]
    Set as : #InScopeFld + #OutOfScopeFld

[Line: ScopeLine]
    Fields : InScopeFld, FormulaFld`);

        const fieldErrors = diags.filter(d => d.code === DiagnosticRules.UnknownFieldReference.code);
        expect(fieldErrors.some(d => d.message.includes('OutOfScopeFld'))).toBe(true);
        expect(fieldErrors.some(d => d.message.includes('InScopeFld'))).toBe(false);
    });

    it('validates function call return TypeMismatch (TDL2006) inside expression attributes', async () => {
        const diags = await validateExprTdl(`[Field: ReturnTypeCheck]
    Invisible : $$StringLength:"abc"`);

        const mismatches = diags.filter(d => d.code === DiagnosticRules.TypeMismatch.code);
        expect(mismatches.length).toBeGreaterThanOrEqual(1);
    });
});
