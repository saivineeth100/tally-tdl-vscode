/**
 * Behavioral unit tests for AST query and traversal helpers (`astQuery.ts`).
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import {
    findAttributeAtOffset,
    findDefinitionAtOffset,
    findFunctionAtOffset,
    findNodeAtOffset,
    findStatementAtOffset,
    getChildStatements,
    walkAST,
} from '../../../core/ast/astQuery';
import {
    AttributeNode,
    ComplexObjectNode,
    ConditionalExpressionNode,
    FunctionCallNode,
    IdentifierNode,
    SwitchNode,
    SyntaxKind,
} from '../../../core/ast/ast';
import { Token } from '../../../core/lexer/token';
import { TokenKind } from '../../../core/lexer/tokenKind';

function makeIdentToken(start: number, text: string): Token {
    const token = new Token(TokenKind.IdentifierToken, start, start, text.length);
    token.Text = text;
    return token;
}

describe('astQuery Utilities', () => {
    describe('findDefinitionAtOffset (binary search)', () => {
        it('finds definition at offset', () => {
            const tdl = `
[Part: FirstPart]
    Line: FirstLine

[Part: SecondPart]
    Line: SecondLine
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            // Offset 20 is inside FirstPart body
            const first = findDefinitionAtOffset(sourceFile, 20);
            expect(first?.name?.text).toBe('FirstPart');

            // Offset 60 is inside SecondPart
            const second = findDefinitionAtOffset(sourceFile, 60);
            expect(second?.name?.text).toBe('SecondPart');
        });

        it('returns undefined before first definition', () => {
            const parser = new Parser('   \n  [Part: A]');
            const sourceFile = parser.parse();
            const def = findDefinitionAtOffset(sourceFile, 1);
            expect(def).toBeUndefined();
        });
        
        it('handles single-definition file', () => {
            const parser = new Parser('[Part: A]');
            const sourceFile = parser.parse();
            const def = findDefinitionAtOffset(sourceFile, 5);
            expect(def?.name?.text).toBe('A');
        });

        it('handles empty definitions list', () => {
            const parser = new Parser('  /* just comments */  ');
            const sourceFile = parser.parse();
            const def = findDefinitionAtOffset(sourceFile, 5);
            expect(def).toBeUndefined();
        });
    });

    describe('findFunctionAtOffset (recursive)', () => {
        it('finds outer function on name', () => {
            const parser = new Parser('[Part: A]\n  Set as: $$Eval:10');
            const sourceFile = parser.parse();
            const attr = sourceFile.definitions[0].attributes[0];
            
            const funcCallOffset = attr.value[0].start + 2; // On "$$Eval"
            const result = findFunctionAtOffset(attr.value, funcCallOffset);
            
            expect(result).toBeDefined();
            expect(result?.funcNode.functionName?.text).toBe('Eval');
            expect(result?.onFuncName).toBe(true);
            expect(result?.paramIndex).toBe(-1);
        });

        it('finds nested function at inner name', () => {
            const parser = new Parser('[Part: A]\n  Set as: $$Eval:($$Amount:Ledger)');
            const sourceFile = parser.parse();
            const attr = sourceFile.definitions[0].attributes[0];
            
            // $$Eval is at value[0], its argument is ($$Amount:Ledger)
            // offset of "$$Amount"
            const innerFuncNode = (attr.value[0] as FunctionCallNode).arguments[0] as FunctionCallNode;
            const offset = innerFuncNode.start + 2; // On "$$Amount"
            
            const result = findFunctionAtOffset(attr.value, offset);
            expect(result).toBeDefined();
            expect(result?.funcNode.functionName?.text).toBe('Amount');
            expect(result?.onFuncName).toBe(true);
        });

        it('returns correct paramIndex for nested function arg', () => {
            const parser = new Parser('[Part: A]\n  Set as: $$Eval:($$Amount:Ledger)');
            const sourceFile = parser.parse();
            const attr = sourceFile.definitions[0].attributes[0];
            
            const innerFuncNode = (attr.value[0] as FunctionCallNode).arguments[0] as FunctionCallNode;
            const ledgerArg = innerFuncNode.arguments[0];
            const offset = ledgerArg.start + 2; // On "Ledger"
            
            const result = findFunctionAtOffset(attr.value, offset);
            expect(result).toBeDefined();
            expect(result?.funcNode.functionName?.text).toBe('Amount');
            expect(result?.paramIndex).toBe(0);
            expect(result?.onFuncName).toBe(false);
        });
    });

    describe('walkAST', () => {
        it('visits all definitions', () => {
            const parser = new Parser('[Part: A]\n[Part: B]');
            const sourceFile = parser.parse();
            let defCount = 0;
            walkAST(sourceFile, (node) => {
                if ('type' in node && 'name' in node && 'attributes' in node) {
                    defCount++;
                }
            });
            // It will also visit the type and name IdentifierNodes, but they won't have 'attributes'
            expect(defCount).toBe(2);
        });

        it('visits nested statement nodes', () => {
            const parser = new Parser('[Function: Test]\n 01 : IF : True\n 02 :   Return : 1\n 03 : ENDIF');
            const sourceFile = parser.parse();
            let stmtCount = 0;
            let identifierCount = 0;
            
            walkAST(sourceFile, (node) => {
                if ('action' in node && 'args' in node) {
                    stmtCount++;
                }
                if (node.kind === SyntaxKind.Identifier) {
                    identifierCount++;
                }
            });
            
            // Should find 3 statements: IF, Return, and ENDIF (via endStatement)
            expect(stmtCount).toBe(3);
            // Identifiers: Test, True, 1 (depending on how literals vs identifiers are parsed)
            expect(identifierCount).toBeGreaterThan(0);
        });

        it('visits ELSE branches, SWITCH cases/default, directives, ComplexObjects, and ConditionalExpressions', () => {
            const tdl = `<InUse: Report: Rep1>
[Function: BranchTest]
 01 : IF : (IF ##Flag THEN "A" ELSE "B") = "A"
 02 :   Return : 1
 03 : ELSE
 04 :   Switch : ##Mode
 05 :     Case : 1
 06 :       Return : 2
 07 :     Default
 08 :       Return : 3
 09 :   End Switch
 10 : END IF`;
            const sourceFile = new Parser(tdl).parse();
            const objId = new IdentifierNode([makeIdentToken(0, 'Obj')], 'Obj');
            const nestedAttrName = new IdentifierNode([makeIdentToken(10, 'Name')], 'Name');
            const colonToken = new Token(TokenKind.ColonToken, 14, 14, 1);
            colonToken.Text = ':';
            const complexObj = new ComplexObjectNode(0, 20, objId);
            complexObj.attributes.push(new AttributeNode(10, 20, nestedAttrName, colonToken, []));
            sourceFile.definitions[0].complexObjects.push(complexObj);

            const visitedKinds = new Set<SyntaxKind>();
            const visitedActions: string[] = [];

            walkAST(sourceFile, (node) => {
                visitedKinds.add(node.kind);
                if ('action' in node && 'args' in node) {
                    visitedActions.push((node as { action: { text: string } }).action.text.toUpperCase());
                }
            });

            expect(visitedKinds.has(SyntaxKind.InUseDirective)).toBe(true);
            expect(visitedKinds.has(SyntaxKind.ComplexObject)).toBe(true);
            expect(visitedKinds.has(SyntaxKind.ConditionalExpression)).toBe(true);
            expect(visitedActions).toContain('IF');
            expect(visitedActions).toContain('ELSE');
            expect(visitedActions).toContain('SWITCH');
            expect(visitedActions).toContain('CASE');
            expect(visitedActions).toContain('DEFAULT');
            expect(visitedActions).toContain('END SWITCH');
            expect(visitedActions).toContain('END IF');
        });
    });

    describe('getChildStatements & offset finders across blocks and ComplexObjects', () => {
        it('extracts child statements uniformly for BlockStatement, Else/Switch, and Case/Default', () => {
            const tdl = `[Function: ChildrenTest]
 01 : IF : True
 02 :   Return : 1
 03 : ELSE
 04 :   Return : 2
 05 : END IF
 06 : Switch : ##X
 07 :   Case : 1
 08 :     Return : 3
 09 :   Default
 10 :     Return : 4
 11 : End Switch`;
            const sourceFile = new Parser(tdl).parse();
            const fn = sourceFile.definitions[0];
            const ifNode = fn.statements[0];
            const switchNode = fn.statements[1] as SwitchNode;

            expect(getChildStatements(ifNode).length).toBeGreaterThanOrEqual(2);
            expect(getChildStatements(switchNode).length).toBe(3); // CASE + DEFAULT + END SWITCH
            expect(getChildStatements(switchNode.cases[0]).length).toBe(1);
            expect(getChildStatements(switchNode.defaultCase!).length).toBe(1);
        });

        it('finds ComplexObject attributes, nested ELSE/SWITCH statements, ConditionalExpression nodes, and FunctionCall in MethodReference', () => {
            const tdl = `[Function: FindersTest]
 01 : IF : False
 02 :   Return : 0
 03 : ELSE
 04 :   Return : (IF ##Flag THEN $$Eval:10 ELSE 0)
 05 : END IF
 06 : Set : X : $Prop[$$IdxFn:1]`;
            const sourceFile = new Parser(tdl).parse();

            const def = sourceFile.definitions[0];
            const objId = new IdentifierNode([makeIdentToken(def.start, 'Obj')], 'Obj');
            const nestedAttrName = new IdentifierNode([makeIdentToken(def.start + 5, 'Nested')], 'Nested');
            const colonToken = new Token(TokenKind.ColonToken, def.start + 11, def.start + 11, 1);
            colonToken.Text = ':';
            const nestedAttr = new AttributeNode(
                def.start + 5,
                def.start + 15,
                nestedAttrName,
                colonToken,
                []
            );
            const complexObj = new ComplexObjectNode(def.start, def.start + 15, objId);
            complexObj.attributes.push(nestedAttr);
            def.complexObjects.push(complexObj);
            expect(findAttributeAtOffset(def, nestedAttr.start + 1)).toBe(nestedAttr);

            const elseReturnIdx = tdl.indexOf('Return : (IF');
            const foundStmt = findStatementAtOffset(def, elseReturnIdx + 2);
            expect(foundStmt?.action.text.toUpperCase()).toBe('RETURN');

            const elseReturnArgs = foundStmt!.args;
            const condIdx = tdl.indexOf('IF ##Flag');
            const foundNode = findNodeAtOffset(elseReturnArgs, condIdx + 1);
            expect(foundNode?.kind).toBe(SyntaxKind.ConditionalExpression);

            const condExpr = elseReturnArgs[0] as ConditionalExpressionNode;
            expect(condExpr.kind).toBe(SyntaxKind.ConditionalExpression);
            const evalCall = condExpr.thenBranch as FunctionCallNode;
            expect(evalCall.kind).toBe(SyntaxKind.FunctionCall);
            const foundEval = findFunctionAtOffset(elseReturnArgs, evalCall.start + 3);
            expect(foundEval?.funcNode.functionName?.text).toBe('Eval');

            const setStmt = def.statements[1];
            const idxFnOffset = tdl.indexOf('$$IdxFn') + 3;
            const foundIdxFn = findFunctionAtOffset(setStmt.args, idxFnOffset);
            expect(foundIdxFn?.funcNode.functionName?.text).toBe('IdxFn');
        });
    });
});
