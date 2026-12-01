import { describe, it, expect } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import {
    SyntaxKind,
    BinaryExpressionNode,
    ExpressionNode,
    FunctionCallNode,
    MethodReferenceNode,
    ComplexMethodReferenceNode,
    IdentifierNode,
    LiteralNode,
    FormulaReferenceNode
} from '../../../core/ast/ast';

describe('Pure Syntactic Parser - Colon Expressions & Object Specs (No ScopeManager)', () => {
    it('parses Local : Field : CollAmtTotal : Set as : $$FilterValue:$Name:SelectGroup:2:TSPLSmplNameFilter without $Name stealing colons', () => {
        const tdl = `[Line: TestLine]
    Local : Field : CollAmtTotal : Set as : $$FilterValue:$Name:SelectGroup:2:TSPLSmplNameFilter
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const attr = sf.definitions[0].attributes[0];
        // Field, CollAmtTotal, Set as, $$FilterValue:...
        expect(attr.value.length).toBe(4);
        const fn = attr.value[3] as FunctionCallNode;
        expect(fn.kind).toBe(SyntaxKind.FunctionCall);
        expect(fn.functionName.text).toBe('FilterValue');
        expect(fn.arguments.length).toBe(4);

        const arg0 = fn.arguments[0] as MethodReferenceNode;
        expect(arg0.kind).toBe(SyntaxKind.MethodReference);
        expect(arg0.methodName.text).toBe('Name');
        expect(arg0.objectName).toBeUndefined();
        expect(arg0.formula).toBeUndefined();

        expect((fn.arguments[1] as IdentifierNode).text).toBe('SelectGroup');
        expect((fn.arguments[2] as LiteralNode).value).toBe(2);
        expect((fn.arguments[3] as IdentifierNode).text).toBe('TSPLSmplNameFilter');
    });

    it('keeps $LedgerName separate from $$GroupIndirectExpenses inside $$IsLedofGrp', () => {
        const tdl = `[System: Formula]
    IsExp : $$IsLedofGrp:$LedgerName:$$GroupIndirectExpenses
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const fn = sf.definitions[0].attributes[0].value[0] as FunctionCallNode;
        expect(fn.functionName.text).toBe('IsLedofGrp');
        expect(fn.arguments.length).toBe(2);
        expect((fn.arguments[0] as MethodReferenceNode).methodName.text).toBe('LedgerName');
        expect((fn.arguments[0] as MethodReferenceNode).objectName).toBeUndefined();
        expect((fn.arguments[1] as FunctionCallNode).functionName.text).toBe('GroupIndirectExpenses');
    });

    it('preserves parenthesized nested function inside $$Sprintf:($$LocaleString:"%s %s"):@@A:@@B', () => {
        const tdl = `[Field: TestField]
    Set as : $$Sprintf:($$LocaleString:"%s %s"):@@LicEdition:@@RentalLicStr
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const fn = sf.definitions[0].attributes[0].value[0] as FunctionCallNode;
        expect(fn.functionName.text).toBe('Sprintf');
        expect(fn.arguments.length).toBe(3);

        const inner = fn.arguments[0] as FunctionCallNode;
        expect(inner.kind).toBe(SyntaxKind.FunctionCall);
        expect(inner.functionName.text).toBe('LocaleString');
        expect(inner.isParenthesized).toBe(true);
        expect(inner.arguments.length).toBe(1);

        expect((fn.arguments[1] as FormulaReferenceNode).formulaName.text).toBe('LicEdition');
        expect((fn.arguments[2] as FormulaReferenceNode).formulaName.text).toBe('RentalLicStr');
    });

    it('preserves parenthesized $Method:Object:Formula inside $$IfValueLogical', () => {
        const tdl = `[System: Formula]
    Check : $$IfValueLogical:($IsGSTRecompQryInRpt:Company:##SVCurrentCompany):No
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const fn = sf.definitions[0].attributes[0].value[0] as FunctionCallNode;
        expect(fn.functionName.text).toBe('IfValueLogical');
        expect(fn.arguments.length).toBe(2);

        const methodArg = fn.arguments[0] as MethodReferenceNode;
        expect(methodArg.kind).toBe(SyntaxKind.MethodReference);
        expect(methodArg.isParenthesized).toBe(true);
        expect(methodArg.methodName.text).toBe('IsGSTRecompQryInRpt');
        expect(methodArg.objectName?.text).toBe('Company');
        expect(methodArg.formula).toBeDefined();
    });

    it('parses relative dot method paths ($..LedgerName and $...ActualQty)', () => {
        const tdl = `[System: Formula]
    F1 : $..LedgerName
    F2 : $...ActualQty
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const m1 = sf.definitions[0].attributes[0].value[0] as MethodReferenceNode;
        expect(m1.kind).toBe(SyntaxKind.MethodReference);
        expect(m1.methodName.text).toBe('LedgerName');
        expect(m1.relativeDepth).toBe(2);

        const m2 = sf.definitions[0].attributes[1].value[0] as MethodReferenceNode;
        expect(m2.kind).toBe(SyntaxKind.MethodReference);
        expect(m2.methodName.text).toBe('ActualQty');
        expect(m2.relativeDepth).toBe(3);
    });

    it('parses (Type, Id).Collection[Index, $$Func:...].Field object specifications in Modify Object', () => {
        const tdl = `[Function: TestModify]
    0090 : Modify Object : (Voucher, ##CurrentVchMSTID).ExcludedTaxations[1, $$Evaluate:##pIsCurrentTaxType].TaxType : ##pCurrentTaxType
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const stmt = sf.definitions[0].statements[0];
        expect(stmt.action.text).toBe('Modify Object');
        expect(stmt.args.length).toBe(2);

        const objSpec = stmt.args[0] as ComplexMethodReferenceNode;
        expect(objSpec.kind).toBe(SyntaxKind.MethodReference);
        expect(objSpec.primaryObject.type.text).toBe('Voucher');
        expect(objSpec.pathSpecs.length).toBe(1);
        expect(objSpec.pathSpecs[0].collectionName.text).toBe('ExcludedTaxations');
        expect((objSpec.pathSpecs[0].index as LiteralNode).value).toBe(1);

        const condFn = objSpec.pathSpecs[0].condition as FunctionCallNode;
        expect(condFn.kind).toBe(SyntaxKind.FunctionCall);
        expect(condFn.functionName.text).toBe('Evaluate');
        expect(condFn.arguments.length).toBe(1);
        expect(objSpec.methodName?.text).toBe('TaxType');
    });

    it('stops $$Func colon arguments at binary operators like + (Compound List.txt line 207)', () => {
        const tdl = `[Function: TestPlus]
    60 : LOG : "Position " + $$String:$$LoopIndex + " is " + $$ListValueEx:CVEmp:$$LoopIndex
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const stmt = sf.definitions[0].statements[0];
        expect(stmt.args.length).toBe(1);

        // Collect all FunctionCallNodes in the binary expression tree
        const calls: FunctionCallNode[] = [];
        const walk = (n: ExpressionNode | undefined) => {
            if (!n) return;
            if (n.kind === SyntaxKind.FunctionCall) {
                const fn = n as FunctionCallNode;
                calls.push(fn);
                for (const a of fn.arguments || []) walk(a);
            } else if (n.kind === SyntaxKind.BinaryExpression) {
                const bin = n as BinaryExpressionNode;
                walk(bin.left);
                walk(bin.right);
            }
        };
        walk(stmt.args[0]);

        const strCall = calls.find(c => c.functionName.text === 'String');
        const listValCall = calls.find(c => c.functionName.text === 'ListValueEx');
        expect(strCall).toBeDefined();
        expect(strCall!.arguments.length).toBe(1);
        expect((strCall!.arguments[0] as FunctionCallNode).functionName.text).toBe('LoopIndex');

        expect(listValCall).toBeDefined();
        expect(listValCall!.arguments.length).toBe(2);
        expect((listValCall!.arguments[0] as IdentifierNode).text).toBe('CVEmp');
        expect((listValCall!.arguments[1] as FunctionCallNode).functionName.text).toBe('LoopIndex');
    });

    it('handles multi-line + continuations inside $$Func colon args and binary/parenthesized expressions', () => {
        const tdl = `[Field: MultiLineTest]
    Set as : $$FilterValue:$Name:SelectGroup: +
             2:TSPLSmplNameFilter
    Invisible : (##VarA = 1) AND +
                ((##VarB = 2) OR +
                 (##VarC = 3)) +
                OR (##VarD = 4)
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const attrs = sf.definitions[0].attributes;
        expect(attrs.length).toBe(2);

        // Set as: $$FilterValue split across '+' still parses as 1 FunctionCallNode with 4 args
        const fn = attrs[0].value[0] as FunctionCallNode;
        expect(fn.kind).toBe(SyntaxKind.FunctionCall);
        expect(fn.functionName.text).toBe('FilterValue');
        expect(fn.arguments.length).toBe(4);
        expect((fn.arguments[2] as LiteralNode).value).toBe(2);
        expect((fn.arguments[3] as IdentifierNode).text).toBe('TSPLSmplNameFilter');

        // Invisible: entire multi-line boolean expression stays a single BinaryExpressionNode
        expect(attrs[1].value.length).toBe(1);
        expect(attrs[1].value[0].kind).toBe(SyntaxKind.BinaryExpression);
    });

    it('parses multi-word identifiers starting with boolean keywords (On/No/Yes/Off) as single IdentifierNodes', () => {
        const tdl = `[Report: On Focus]
    Form : On Form Accept Modify Object
    Local : Field : On Form Accept Modify Object Reference : Set as : If ##Flag Then Yes Else No

[Part: On Form Accept Modify Object]
    Lines : Note, On Form Accept Modify Object Date, No of Days
`;
        const sf = new Parser(tdl).parse();
        expect(sf.errors).toEqual([]);

        const formVal = sf.definitions[0].attributes[0].value[0] as IdentifierNode;
        expect(formVal.kind).toBe(SyntaxKind.Identifier);
        expect(formVal.text).toBe('On Form Accept Modify Object');

        const localFieldTarget = sf.definitions[0].attributes[1].value[1] as IdentifierNode;
        expect(localFieldTarget.kind).toBe(SyntaxKind.Identifier);
        expect(localFieldTarget.text).toBe('On Form Accept Modify Object Reference');

        const linesVals = sf.definitions[1].attributes[0].value as IdentifierNode[];
        expect(linesVals.map(v => v.text)).toEqual([
            'Note',
            'On Form Accept Modify Object Date',
            'No of Days'
        ]);
    });
});
