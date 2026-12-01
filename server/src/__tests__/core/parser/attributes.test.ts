
/**
 * Parser attribute, modifier, statement action, and complex target path tests.
 */
import { describe, expect, test } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import { SwitchNode, SyntaxKind } from '../../../core/ast/ast';
import { cleanAST } from './utils';

describe('Parser Complex Attributes Tests', () => {
    test('Parse Complex Attributes (Function, var, field)', () => {
        const input = `[Report: complex]
        Set As: $$IsEmpty : #FieldName
        Set By: ##Variable
        Width: 10
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Multi-line Attributes (Line Continuation)', () => {
        const input = `[System: Formula]
        My Formula : if $$IsEmpty:##MyVar +
                     then "Empty" +
                     else "Not Empty"
                     
        Another Formula: "Hello " +
            "World"`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse List Values with line breaks', () => {
        const input = `[Collection: My Coll]
        Data : "Item 1",
        "Item 2",
        "Item 3"
        `;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('should parse Function attributes in any casing, spacing, and aliases', () => {
        const tdl = `
[Function: MultiWordTest]
    L I S T V A R I A B L E : MyListVar : String
    LocalFormula  : Formula1  : 10 + 20
    var iables    : x         : Number
    Return        : Number
    Action        : Display   : My Report
    Fetch Object  : Ledger    : ##LedgerName
    StaticVariable: SVar      : Number
    
    10 : RETURN : ##x
`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('should parse and set isAttributeModifier and modifierType on modifier attributes', () => {
        const tdl = `
[Report: MyReport]
    Add: Part: MyPart
    Delete: Part: OldPart
    Replace: Part: OldPart: NewPart
    Local: Field: MyField: Set As: "Val"
`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        expect(sourceFile.errors).toEqual([]);
        
        const attributes = sourceFile.definitions[0].attributes;
        expect(attributes.length).toBe(4);

        expect(attributes[0].isAttributeModifier).toBe(true);
        expect(attributes[0].modifierType).toBe('add');

        expect(attributes[1].isAttributeModifier).toBe(true);
        expect(attributes[1].modifierType).toBe('delete');

        expect(attributes[2].isAttributeModifier).toBe(true);
        expect(attributes[2].modifierType).toBe('replace');

        expect(attributes[3].isAttributeModifier).toBe(true);
        expect(attributes[3].modifierType).toBe('local');

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Recognizes Change and standard attribute modifiers inside Function body', () => {
        const tdl = `[#Function: PatchFunc]
    Change: Variable: MyVar: String
    Add: Variable: ExtraVar: Number
    Delete: Variable: OldVar
    Replace: Returns: String: Number
    Local: Field: Fld: Set As: "X"
    Option: OptFn: Yes
    Switch: SwCase: AltFn: True
    Use: BaseFn
    10: RETURN: 0`;
        const sourceFile = new Parser(tdl).parse();

        expect(sourceFile.errors).toEqual([]);
        const attrs = sourceFile.definitions[0].attributes;
        expect(attrs.map(a => [a.name.text, a.isAttributeModifier, a.modifierType])).toEqual([
            ['Change', true, 'replace'],
            ['Add', true, 'add'],
            ['Delete', true, 'delete'],
            ['Replace', true, 'replace'],
            ['Local', true, 'local'],
            ['Option', true, 'option'],
            ['Switch', true, 'switch'],
            ['Use', true, 'use'],
        ]);
    });

    test('Parses Switch/Case/Default blocks, FOR IN, object context paths, array indexing, and & in unquoted values', () => {
        const switchFile = new Parser(`[Function: SwitchAndLoops]
 00 : Switch : ##Mode
 01 :   Case : 1
 01a :    Set : X : 10
 02 :   Case : 2
 02a :    Set : X : 20
 03 :   Default
 03a :    Set : X : 30
 04 : End Switch
 05 : FOR IN : KeyVar : CVEmp
 06 : END FOR
 07 : New Object : Ledger : ##Arr[##Counter]`).parse();

        expect(switchFile.errors).toEqual([]);
        const stmts = switchFile.definitions[0].statements;
        expect(stmts).toHaveLength(3);
        const switchNode = stmts[0] as SwitchNode;
        expect(switchNode.action.text.toUpperCase()).toBe('SWITCH');
        expect(switchNode.cases).toHaveLength(2);
        expect(switchNode.cases[0].value?.kind).toBe(SyntaxKind.Literal);
        expect(switchNode.cases[0].statements).toHaveLength(1);
        expect(switchNode.defaultCase?.statements).toHaveLength(1);
        expect(stmts[1].action.text.toUpperCase()).toBe('FOR IN');
        expect(stmts[2].action.text.toUpperCase()).toBe('NEW OBJECT');

        const reportFile = new Parser(`[Report: ContextAndAmp]
    Form: (Ledger, ##LedName).Address[Last].Address
    Key Item: Form Height & Width : E : Display : Form Height Width`).parse();

        expect(reportFile.errors).toEqual([]);
        expect(reportFile.definitions[0].attributes).toHaveLength(2);
    });
});
