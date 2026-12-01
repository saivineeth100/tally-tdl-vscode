/**
 * Behavioral unit tests for TDL expressions, operator precedence, inline conditionals,
 * prefix references, dimensions, method wildcards/ancestors, and depth guards.
 */
import { describe, expect, test } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import {
    BinaryExpressionNode,
    ConditionalExpressionNode,
    FormulaReferenceNode,
    FunctionCallNode,
    ListNode,
    LiteralNode,
    MethodReferenceNode,
    SyntaxKind,
    UnaryExpressionNode,
} from '../../../core/ast/ast';
import { TokenKind } from '../../../core/lexer/tokenKind';

function parseSingleAttrValues(attrLine: string, defHeader = '[Field: TestExpr]') {
    const sourceFile = new Parser(`${defHeader}\n    ${attrLine}`).parse();
    return {
        sourceFile,
        values: sourceFile.definitions[0].attributes[0].value,
    };
}

describe('Parser - TDL Expressions & Precedence', () => {
    test('Enforces documented operator precedence: OR < AND < NOT < Comparison < AddSub < MulDiv', () => {
        const { sourceFile, values } = parseSingleAttrValues(
            'Set as: $A + $B * 2 > 10 AND NOT $Flag OR $Fallback = "Ok"'
        );
        expect(sourceFile.errors).toEqual([]);
        expect(values).toHaveLength(1);

        const orNode = values[0] as BinaryExpressionNode;
        expect(orNode.kind).toBe(SyntaxKind.BinaryExpression);
        expect(orNode.operator.Kind).toBe(TokenKind.OrToken);

        const andNode = orNode.left as BinaryExpressionNode;
        expect(andNode.kind).toBe(SyntaxKind.BinaryExpression);
        expect(andNode.operator.Kind).toBe(TokenKind.AndToken);

        const cmpLeft = andNode.left as BinaryExpressionNode;
        expect(cmpLeft.operator.Kind).toBe(TokenKind.GreaterThanToken);

        const addNode = cmpLeft.left as BinaryExpressionNode;
        expect(addNode.operator.Kind).toBe(TokenKind.PlusToken);
        const mulNode = addNode.right as BinaryExpressionNode;
        expect(mulNode.operator.Kind).toBe(TokenKind.AsteriskToken);

        const notNode = andNode.right as UnaryExpressionNode;
        expect(notNode.kind).toBe(SyntaxKind.UnaryExpression);
        expect(notNode.operator.Kind).toBe(TokenKind.NotToken);

        const eqNode = orNode.right as BinaryExpressionNode;
        expect(eqNode.operator.Kind).toBe(TokenKind.EqualsToken);
    });

    test('Parses inline IF..THEN..ELSE, nested ELSE IF, multi-line continuations, and parenthesized conditionals', () => {
        const tdl = `[System: Formula]
    TierLabel: IF ##Score > 90 THEN "Gold" ELSE IF ##Score > 50 THEN "Silver" ELSE "Bronze"
    Wrapped: (IF ##Flag THEN +
                "Yes" ELSE +
                "No")`;
        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const tierExpr = sourceFile.definitions[0].attributes[0].value[0] as ConditionalExpressionNode;
        expect(tierExpr.kind).toBe(SyntaxKind.ConditionalExpression);
        expect((tierExpr.condition as BinaryExpressionNode).operator.Kind).toBe(TokenKind.GreaterThanToken);
        expect((tierExpr.thenBranch as LiteralNode).value).toBe('Gold');

        const nestedElse = tierExpr.elseBranch as ConditionalExpressionNode;
        expect(nestedElse.kind).toBe(SyntaxKind.ConditionalExpression);
        expect((nestedElse.thenBranch as LiteralNode).value).toBe('Silver');
        expect((nestedElse.elseBranch as LiteralNode).value).toBe('Bronze');

        const wrappedExpr = sourceFile.definitions[0].attributes[1].value[0] as ConditionalExpressionNode;
        expect(wrappedExpr.kind).toBe(SyntaxKind.ConditionalExpression);
        expect((wrappedExpr.thenBranch as LiteralNode).value).toBe('Yes');
        expect((wrappedExpr.elseBranch as LiteralNode).value).toBe('No');
    });

    test('Stops prefix reference identifiers before AND / OR / THEN / ELSE keywords', () => {
        const { sourceFile: s1, values: v1 } = parseSingleAttrValues('Set as: $Amount AND $Tax');
        expect(s1.errors).toEqual([]);
        const b1 = v1[0] as BinaryExpressionNode;
        expect(b1.kind).toBe(SyntaxKind.BinaryExpression);
        expect((b1.left as MethodReferenceNode).methodName.text).toBe('Amount');
        expect((b1.right as MethodReferenceNode).methodName.text).toBe('Tax');

        const { sourceFile: s2, values: v2 } = parseSingleAttrValues('Set as: $$KeyExplode OR @@GlobalFlag');
        expect(s2.errors).toEqual([]);
        const b2 = v2[0] as BinaryExpressionNode;
        expect(b2.operator.Kind).toBe(TokenKind.OrToken);
        expect((b2.left as FunctionCallNode).functionName.text).toBe('KeyExplode');
        expect((b2.right as FormulaReferenceNode).isGlobal).toBe(true);
        expect((b2.right as FormulaReferenceNode).formulaName.text).toBe('GlobalFlag');

        const { sourceFile: s3, values: v3 } = parseSingleAttrValues('Set as: IF ##IsActive THEN Yes ELSE No');
        expect(s3.errors).toEqual([]);
        const c3 = v3[0] as ConditionalExpressionNode;
        expect(c3.kind).toBe(SyntaxKind.ConditionalExpression);
        expect((c3.thenBranch as LiteralNode).value).toBe('Yes');
        expect((c3.elseBranch as LiteralNode).value).toBe('No');
    });

    test('Parses unary !, <>, word comparison ops, BETWEEN..AND, IN list, and postfix Null', () => {
        const { sourceFile: uFile, values: uVals } = parseSingleAttrValues('Inactive: !#IsLocked');
        expect(uFile.errors).toEqual([]);
        const unaryBang = uVals[0] as UnaryExpressionNode;
        expect(unaryBang.kind).toBe(SyntaxKind.UnaryExpression);
        expect(unaryBang.operator.Kind).toBe(TokenKind.ExclamationToken);
        expect(unaryBang.right.kind).toBe(SyntaxKind.FieldReference);

        const { sourceFile: neFile, values: neVals } = parseSingleAttrValues('Filter: $Type <> "Cancelled"');
        expect(neFile.errors).toEqual([]);
        expect((neVals[0] as BinaryExpressionNode).operator.Kind).toBe(TokenKind.NotEqualsToken);

        const { sourceFile: wordOpsFile } = parseSingleAttrValues('Check1: $A Equals $B');
        expect((wordOpsFile.definitions[0].attributes[0].value[0] as BinaryExpressionNode).operator.Text).toBe('Equals');

        const { sourceFile: lessFile } = parseSingleAttrValues('Check2: $A Less Than $B');
        expect((lessFile.definitions[0].attributes[0].value[0] as BinaryExpressionNode).operator.Text).toBe('Less Than');

        const { sourceFile: gtFile } = parseSingleAttrValues('Check3: $A Greater Than $B');
        expect((gtFile.definitions[0].attributes[0].value[0] as BinaryExpressionNode).operator.Text).toBe('Greater Than');

        const { sourceFile: inFile, values: inVals } = parseSingleAttrValues('Set as: $Code IN ("A", "B", "C")');
        expect(inFile.errors).toEqual([]);
        const inBin = inVals[0] as BinaryExpressionNode;
        expect(inBin.operator.Kind).toBe(TokenKind.InToken);
        expect(inBin.right.kind).toBe(SyntaxKind.List);
        expect((inBin.right as ListNode).values).toHaveLength(3);

        const { sourceFile: bwFile, values: bwVals } = parseSingleAttrValues('Set as: $Rate BETWEEN 10 AND 20');
        expect(bwFile.errors).toEqual([]);
        const bwBin = bwVals[0] as BinaryExpressionNode;
        expect(bwBin.operator.Kind).toBe(TokenKind.BetweenToken);
        const bwRange = bwBin.right as BinaryExpressionNode;
        expect(bwRange.kind).toBe(SyntaxKind.BinaryExpression);
        expect(bwRange.operator.Kind).toBe(TokenKind.AndToken);
        expect((bwRange.left as LiteralNode).value).toBe(10);
        expect((bwRange.right as LiteralNode).value).toBe(20);

        const { sourceFile: nullFile, values: nullVals } = parseSingleAttrValues('Invisible: #Field Null');
        expect(nullFile.errors).toEqual([]);
        const nullBin = nullVals[0] as BinaryExpressionNode;
        expect(nullBin.operator.Kind).toBe(TokenKind.NullToken);
    });

    test('Preserves original multi-word string operator text on BinaryExpression.operator', () => {
        const operators = ['Starting With', 'Ending With', 'Beginning With', 'Begins With', 'Containing', 'Like'];
        for (const op of operators) {
            const { sourceFile, values } = parseSingleAttrValues(`Filter: $Name ${op} "Abc"`);
            expect(sourceFile.errors).toEqual([]);
            const bin = values[0] as BinaryExpressionNode;
            expect(bin.kind).toBe(SyntaxKind.BinaryExpression);
            expect(bin.operator.Text.toLowerCase()).toBe(op.toLowerCase());
            expect((bin.right as LiteralNode).value).toBe('Abc');
        }
    });

    test('Parses $$Func(expr):arg2:arg3, @LocalFormula vs @@GlobalFormula, _$ ancestors, and $.* wildcards', () => {
        const { sourceFile: fnFile, values: fnVals } = parseSingleAttrValues('Set as: $$Round(($Amt * 1.18)):0.01:Yes');
        expect(fnFile.errors).toEqual([]);
        const fn = fnVals[0] as FunctionCallNode;
        expect(fn.kind).toBe(SyntaxKind.FunctionCall);
        expect(fn.functionName.text).toBe('Round');
        expect(fn.arguments).toHaveLength(3);

        const { sourceFile: formFile } = parseSingleAttrValues('Set as: @LocalFormula + @@GlobalFormula');
        const formBin = formFile.definitions[0].attributes[0].value[0] as BinaryExpressionNode;
        expect((formBin.left as FormulaReferenceNode).isGlobal).toBe(false);
        expect((formBin.right as FormulaReferenceNode).isGlobal).toBe(true);

        const { sourceFile: ancFile, values: ancVals } = parseSingleAttrValues('Set as: _$ParentMethod + __$GrandParentMethod');
        expect(ancFile.errors).toEqual([]);
        const ancBin = ancVals[0] as BinaryExpressionNode;
        expect((ancBin.left as MethodReferenceNode).ancestorDepth).toBe(1);
        expect((ancBin.left as MethodReferenceNode).methodName.text).toBe('ParentMethod');
        expect((ancBin.right as MethodReferenceNode).ancestorDepth).toBe(2);
        expect((ancBin.right as MethodReferenceNode).methodName.text).toBe('GrandParentMethod');

        const { sourceFile: wildFile, values: wildVals } = parseSingleAttrValues('Fetch: $.*, $Ledger.*');
        expect(wildFile.errors).toEqual([]);
        expect(wildVals).toHaveLength(2);
        expect((wildVals[0] as MethodReferenceNode).isWildcard).toBe(true);
        expect((wildVals[1] as MethodReferenceNode).isWildcard).toBe(true);

        const { sourceFile: odbcFile, values: odbcVals } = parseSingleAttrValues('Fetch: $_ODBCColumn');
        expect(odbcFile.errors).toEqual([]);
        expect((odbcVals[0] as MethodReferenceNode).kind).toBe(SyntaxKind.MethodReference);
        expect((odbcVals[0] as MethodReferenceNode).methodName.text).toBe('_ODBCColumn');
    });

    test('Parses field dimensions, percentages, Format strings, and StringLiteralToken values without corrupting text', () => {
        const tdl = `[Field: DimField]
    Width   : 60% Page
    Space Left: 20 %Screen
    Height  : Grow 25%
    Max     : 10 inch
    Format  : "NoZero,Percentage"
    Set as  : "Escaped ""Quote"" Value"`;
        const sourceFile = new Parser(tdl).parse();

        expect(sourceFile.errors).toEqual([]);
        const attrs = sourceFile.definitions[0].attributes;
        expect(attrs).toHaveLength(6);
        expect((attrs[4].value[0] as LiteralNode).value).toBe('NoZero,Percentage');
        expect((attrs[5].value[0] as LiteralNode).value).toBe('Escaped "Quote" Value');
        expect((attrs[5].value[0] as LiteralNode).token.Text).toBe('"Escaped ""Quote"" Value"');
    });

    test('Guards against pathological expression nesting via TDL1005 instead of crashing', () => {
        const depth = 220;
        const deeplyNested = `${'('.repeat(depth)}1${')'.repeat(depth)}`;
        const { sourceFile } = parseSingleAttrValues(`Set as: ${deeplyNested}`);

        expect(sourceFile.errors.some(e => e.code === 'TDL1005')).toBe(true);
    });
});
