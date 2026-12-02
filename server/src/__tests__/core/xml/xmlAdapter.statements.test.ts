/**
 * Unit tests for XML adapter procedural <ACTION> statements, IF/ENDIF block grouping,
 * and mixed attribute + statement definitions.
 */
import { expect, test, describe } from 'vitest';
import { parseXmlToAst } from '../../../core/xml/xmlAdapter';
import { BlockStatementNode, IdentifierNode, LiteralNode, SyntaxKind } from '../../../core/ast/ast';

describe('XML Adapter - Statements', () => {
    test('should parse simple ACTION statements with exact label and action ranges', () => {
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
                ? String((label as LiteralNode).token.Text)
                : undefined;
        expect(labelText).toBe('01');
        expect(stmt.action.text).toBe('Call');
        expect(stmt.args).toHaveLength(1);
        expect(stmt.start).toBeGreaterThanOrEqual(xml.indexOf('<ACTION>'));
        expect(stmt.end).toBeLessThanOrEqual(xml.indexOf('</ACTION>') + '</ACTION>'.length);
    });

    test('should group IF blocks correctly with body and ENDIF endStatement', () => {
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
        expect(ifStmt.endStatement?.action.text.toUpperCase()).toBe('ENDIF');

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
        expect(def.attributes).toHaveLength(2);
        expect(def.attributes.map(a => a.name.text)).toEqual(['USE', 'SET']);
        expect(def.statements).toHaveLength(2);
        expect(def.statements.map(s => s.action.text)).toEqual(['Func1', 'Func2']);
    });
});
