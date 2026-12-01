/**
 * Tests for function arity, action arity, and getArityBounds parameter calculations.
 */
import { describe, it, expect } from 'vitest';
import { Diagnostic } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getArityBounds, validateFunctionArity, validateActionArity, ARITY_BYPASS_BUILTINS, isArityBypassBuiltin } from '../../validation/arityValidation';
import { ScopeManager } from '../../semantics/scopeManager';
import { FunctionCallNode, StatementNode, IdentifierNode, LiteralNode, ExpressionNode } from '../../core/ast/ast';
import { Token } from '../../core/lexer/token';
import { TokenKind } from '../../core/lexer/tokenKind';
import { createActionSymbol, createFunctionSymbol, createParameter } from '../harness/testHelpers';

function createTestDoc(content: string = ' '.repeat(40)): TextDocument {
    return TextDocument.create('file:///test.tdl', 'tdl', 1, content);
}

function makeToken(kind: TokenKind, text: string, start: number = 0): Token {
    const token = new Token(kind, start, start, text.length);
    token.Text = text;
    return token;
}

function makeIdentifier(text: string, start: number = 0): IdentifierNode {
    return new IdentifierNode([makeToken(TokenKind.IdentifierToken, text, start)], text);
}

function makeFunctionCall(name: string, args: ExpressionNode[], end: number = 20): FunctionCallNode {
    const node = new FunctionCallNode(0, end, makeIdentifier(name, 0));
    node.arguments = args;
    return node;
}

describe('Function arity validation', () => {
    it('reports too few args for function', () => {
        const scopeManager = new ScopeManager();
        scopeManager.globalScope.functions.set(
            'myfunc',
            createFunctionSymbol('MyFunc', [
                { ParameterType: 'P1', IsMandatory: true },
                { ParameterType: 'P2', IsMandatory: true }
            ])
        );

        const doc = createTestDoc();
        const diagnostics: Diagnostic[] = [];
        const funcNode = makeFunctionCall('$$MyFunc', [makeIdentifier('Arg1', 9)], 15);

        validateFunctionArity(funcNode, doc, scopeManager, diagnostics);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].code).toBe('TDL021');
    });

    it('reports too many args (TDL020) for fixed-arity function', () => {
        const scopeManager = new ScopeManager();
        scopeManager.globalScope.functions.set(
            'myfunc',
            createFunctionSymbol('MyFunc', [
                { ParameterType: 'P1', IsMandatory: true },
                { ParameterType: 'P2', IsMandatory: false }
            ])
        );

        const doc = createTestDoc();
        const diagnostics: Diagnostic[] = [];
        const funcNode = makeFunctionCall(
            '$$MyFunc',
            [makeIdentifier('A', 9), makeIdentifier('B', 11), makeIdentifier('C', 13)],
            15
        );

        validateFunctionArity(funcNode, doc, scopeManager, diagnostics);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].code).toBe('TDL020');
    });

    it('reports too many args (TDL020) for zero-arg function', () => {
        const scopeManager = new ScopeManager();
        scopeManager.globalScope.functions.set('lastresult', createFunctionSymbol('LastResult', []));

        const doc = createTestDoc();
        const diagnostics: Diagnostic[] = [];
        const funcNode = makeFunctionCall('$$LastResult', [makeIdentifier('Extra', 13)], 18);

        validateFunctionArity(funcNode, doc, scopeManager, diagnostics);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].code).toBe('TDL020');
    });

    it('allows unlimited args for IsVariableArgument function', () => {
        const scopeManager = new ScopeManager();
        scopeManager.globalScope.functions.set(
            'sprintf',
            createFunctionSymbol('Sprintf', [
                { ParameterType: 'Format', IsMandatory: true, IsVariableArgument: false },
                { ParameterType: 'Args', IsMandatory: false, IsVariableArgument: true }
            ])
        );

        const doc = createTestDoc();
        const diagnostics: Diagnostic[] = [];
        const formatLit = new LiteralNode(makeToken(TokenKind.StringLiteralToken, '"%s"', 10));
        const funcNode = makeFunctionCall(
            '$$Sprintf',
            [formatLit, makeIdentifier('A', 15), makeIdentifier('B', 18), makeIdentifier('C', 21)],
            25
        );

        validateFunctionArity(funcNode, doc, scopeManager, diagnostics);

        expect(diagnostics).toHaveLength(0);
    });

    it('bypasses arity errors for all 10 special tdlserver.dll polymorphic built-in functions', () => {
        const scopeManager = new ScopeManager();
        const builtins = [
            'InitValue',
            'Evaluate',
            'Date',
            'InWords',
            'IsExploded',
            'String',
            'ReadINI',
            'GetInfoFromHierarchy',
            'GetBatchInfoFromHierarchy',
            'TimestampToDateTime',
        ];
        expect(ARITY_BYPASS_BUILTINS.size).toBe(10);

        for (const fnName of builtins) {
            expect(isArityBypassBuiltin(fnName)).toBe(true);
            scopeManager.globalScope.functions.set(
                fnName.toLowerCase(),
                createFunctionSymbol(fnName, [{ ParameterType: 'Arg1', IsMandatory: true }])
            );
            const doc = createTestDoc();
            const diagsZero: Diagnostic[] = [];
            validateFunctionArity(makeFunctionCall(`$$${fnName}`, [], 15), doc, scopeManager, diagsZero);
            expect(diagsZero).toHaveLength(0);

            const diagsMany: Diagnostic[] = [];
            validateFunctionArity(
                makeFunctionCall(`$$${fnName}`, [makeIdentifier('A'), makeIdentifier('B'), makeIdentifier('C')], 20),
                doc,
                scopeManager,
                diagsMany
            );
            expect(diagsMany).toHaveLength(0);
        }
    });

    it('reports TDL020 when a user [Function] declaring zero parameters is called with arguments', () => {
        const scopeManager = new ScopeManager();
        scopeManager.globalScope.functions.set(
            'zeroarguserfn',
            createFunctionSymbol('ZeroArgUserFn', [])
        );

        const doc = createTestDoc();
        const diagnostics: Diagnostic[] = [];
        const funcNode = makeFunctionCall('$$ZeroArgUserFn', [makeIdentifier('UnexpectedArg', 16)], 30);

        validateFunctionArity(funcNode, doc, scopeManager, diagnostics);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].code).toBe('TDL020');
    });
});

describe('Action arity validation', () => {
    it('reports missing mandatory args for action', () => {
        const scopeManager = new ScopeManager();
        scopeManager.globalScope.actions.set(
            'myaction',
            createActionSymbol('MyAction', [{ ParameterType: 'P1', IsMandatory: true }])
        );

        const doc = createTestDoc();
        const diagnostics: Diagnostic[] = [];
        const stmtNode = new StatementNode(undefined, makeIdentifier('MyAction', 0), []);

        validateActionArity(stmtNode, doc, scopeManager, diagnostics);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].code).toBe('TDL021');
    });
});

describe('getArityBounds', () => {
    it('returns min=0 max=0 for empty params', () => {
        expect(getArityBounds([])).toEqual({ min: 0, max: 0 });
    });

    it('returns min=2 for params [mandatory, mandatory, optional]', () => {
        const bounds = getArityBounds([
            createParameter({ ParameterType: 'A', IsMandatory: true }),
            createParameter({ ParameterType: 'B', IsMandatory: true }),
            createParameter({ ParameterType: 'C', IsMandatory: false })
        ]);
        expect(bounds).toEqual({ min: 2, max: 3 });
    });

    it('returns bounded colon max for params with IsList (comma-list in one colon slot)', () => {
        const bounds = getArityBounds([
            createParameter({ ParameterType: 'A', IsMandatory: true }),
            createParameter({ ParameterType: 'B', IsList: true })
        ]);
        expect(bounds).toEqual({ min: 1, max: 2 });
    });

    it('returns max=null for params with IsVariableArgument', () => {
        const bounds = getArityBounds([
            createParameter({ ParameterType: 'A', IsMandatory: true }),
            createParameter({ ParameterType: 'B', IsVariableArgument: true })
        ]);
        expect(bounds).toEqual({ min: 1, max: null });
    });
});
