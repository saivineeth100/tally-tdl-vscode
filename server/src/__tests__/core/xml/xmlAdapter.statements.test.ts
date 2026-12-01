import { expect, test, describe } from 'vitest';
import { parseXmlToAst } from '../../../core/xml/xmlAdapter';
import { BlockStatementNode, IdentifierNode, LiteralNode, SyntaxKind } from '../../../core/ast/ast';

describe('XML Adapter - Statements', () => {
    test('should parse simple ACTION statements', () => {
        const xml = `<TDLMESSAGE>
            <REPORT NAME="MyReport">
                <ACTION>01 : Call : MyFunc</ACTION>
            </REPORT>
        </TDLMESSAGE>`;
        const ast = parseXmlToAst(xml);

        expect(ast.definitions[0].statements).toHaveLength(1);
        const stmt = ast.definitions[0].statements[0];

        expect(stmt.kind).toBe(SyntaxKind.Statement);
        const label = stmt.label;
        const labelText = label?.kind === SyntaxKind.Identifier
            ? (label as IdentifierNode).text
            : label?.kind === SyntaxKind.Literal
                ? String((label as LiteralNode).value)
                : undefined;
        expect(labelText).toBe('01');
        expect(stmt.action.text).toBe('Call');
        expect(stmt.args.length).toBeGreaterThan(0);
    });

    test('should group IF blocks correctly', () => {
        const xml = `<TDLMESSAGE>
            <FUNCTION NAME="MyFunc">
                <ACTION>01 : IF : $$IsEmpty:$$Value</ACTION>
                <ACTION>02 :   MsgBox : "Empty"</ACTION>
                <ACTION>03 : ENDIF</ACTION>
            </FUNCTION>
        </TDLMESSAGE>`;
        const ast = parseXmlToAst(xml);

        expect(ast.definitions[0].statements).toHaveLength(1);

        const ifStmt = ast.definitions[0].statements[0] as BlockStatementNode;
        expect(ifStmt.action.text.toUpperCase()).toBe('IF');
        expect(ifStmt.statements).toHaveLength(1);

        const innerStmt = ifStmt.statements[0];
        expect(innerStmt.action.text.toUpperCase()).toBe('MSGBOX');
    });

    test('should handle multiple statements and attributes mixed', () => {
        const xml = `<TDLMESSAGE>
            <REPORT NAME="MyReport">
                <USE>BaseReport</USE>
                <ACTION>Call : Func1</ACTION>
                <SET>Var : 2</SET>
                <ACTION>Call : Func2</ACTION>
            </REPORT>
        </TDLMESSAGE>`;
        const ast = parseXmlToAst(xml);
        
        const def = ast.definitions[0];
        expect(def.attributes.length).toBe(2);
        expect(def.statements.length).toBe(2);
    });
});
