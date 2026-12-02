import { describe, expect, test } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import { cleanAST } from './utils';
import { SyntaxKind, MethodReferenceNode, ComplexMethodReferenceNode } from '../../../core/ast/ast';

describe('Parser Method References Tests', () => {
    test('Parse Simple Method Reference', () => {
        const input = `[Report: complex]
        Set As: $MethodName
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Complex Method Reference with Index and Property', () => {
        const input = `[Report: complex]
        Set As: $(Ledger, "Cash").Bills[1].Amount
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Simple Dotted Method Reference with Index', () => {
        const input = `[Report: complex]
        Set As: $Bills[1].Amount
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Nested Complex Dotted Method Reference with Index and Condition', () => {
        const input = `[Report: complex]
        Set As: $Group.Ledger.Bills[1, "Amount > 10"].Amount
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Reference Access with Multiple Colons', () => {
        const input = `[Report: complex]
        Set As: $Bills[index].methodName: Ledger : ##SVLedgerName
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Deep Reference Access', () => {
        const input = `[Report: complex]
        Set As: $Group:Ledger:LedgerEntries[last].ledgername
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Method Reference in Function Statement', () => {
        const input = `[Function: complexFunc]
        10 : SET : myVar : $Bills[index].methodName: Ledger : ##SVLedgerName
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Method Reference in Collection Statement', () => {
        const input = `[Collection: myColl]
        Walk : $Group:Ledger:LedgerEntries[last].ledgername
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Object Ex trailing dot without bleeding into next line, Target Object Ex, and $(Ledger, #LedName).BillAllocations[First, $Name=#LedBillMatch].OpeningBalance', () => {
        const input = `[Part: Part Object Association]
    Object Ex   : (Ledger, "Customer").    ;; Part is associated with Primary Object
    Access Name : "Part 1"

[Object Map: CustomerMap]
    Target Object Ex : LedMailingDetails : 1 : ($ApplicableFrom=$LedMailingApplicableFrom)

[Field: BillOpening]
    Set as : $(Ledger, #LedName).BillAllocations[First, $Name=#LedBillMatch].OpeningBalance
    Type   : Amount

[Field: TrailingSeg]
    Set as : $(Ledger, "Customer").*`;

        const sf = new Parser(input).parse();
        expect(sf.errors).toEqual([]);

        // 1. Object Ex does not cross newline into Access Name
        const partDef = sf.definitions[0];
        expect(partDef.attributes).toHaveLength(2);
        expect(partDef.attributes[0].name.text).toBe('Object Ex');
        const objExVal = partDef.attributes[0].value[0] as ComplexMethodReferenceNode;
        expect(objExVal.kind).toBe(SyntaxKind.MethodReference);
        expect(objExVal.primaryObject.type.text).toBe('Ledger');
        expect(objExVal.methodName).toBeUndefined();
        expect(partDef.attributes[1].name.text).toBe('Access Name');

        // 2. Target Object Ex triple-slot attribute
        const objMapDef = sf.definitions[1];
        expect(objMapDef.attributes).toHaveLength(1);
        const targetAttr = objMapDef.attributes[0];
        expect(targetAttr.name.text).toBe('Target Object Ex');
        expect(targetAttr.value).toHaveLength(3);
        expect(targetAttr.value[2].kind).toBe(SyntaxKind.BinaryExpression);

        // 3. $(Ledger, #LedName).BillAllocations[First, $Name=#LedBillMatch].OpeningBalance
        const billField = sf.definitions[2];
        const complexExpr = billField.attributes[0].value[0] as ComplexMethodReferenceNode;
        expect(complexExpr.kind).toBe(SyntaxKind.MethodReference);
        expect(complexExpr.primaryObject.type.text).toBe('Ledger');
        expect(complexExpr.primaryObject.identifier?.kind).toBe(SyntaxKind.FieldReference);
        expect(complexExpr.pathSpecs).toHaveLength(1);
        expect(complexExpr.pathSpecs![0].collectionName.text).toBe('BillAllocations');
        expect((complexExpr.pathSpecs![0].index as { text?: string })?.text).toBe('First');
        expect(complexExpr.pathSpecs![0].condition?.kind).toBe(SyntaxKind.BinaryExpression);
        expect(complexExpr.methodName?.text).toBe('OpeningBalance');

        // 4. Wildcard '*' segment after dot
        const wildExpr = sf.definitions[3].attributes[0].value[0] as ComplexMethodReferenceNode;
        expect(wildExpr.methodName?.text).toBe('*');
    });
});
