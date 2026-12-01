/**
 * Positive and negative validation tests for all StatementRules (TDL4000-TDL4012),
 * covering IF/ELSE, SWITCH/CASE/DEFAULT, DO IF, loops, labels, actions, and parameters.
 */
import { describe, it, expect } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { IdentifierNode, ReturnNode, StatementNode } from '../../core/ast/ast';
import { Parser } from '../../core/parser/parser';
import { Token } from '../../core/lexer/token';
import { TokenKind } from '../../core/lexer/tokenKind';
import { DiagnosticRules, validateSourceFile } from '../../validation';
import { createTestScopeManager } from '../test-setup';

async function validateTdl(tdl: string) {
    const scopeManager = createTestScopeManager();
    const uri = 'file:///statement_validation.tdl';
    const sourceFile = new Parser(tdl).parse();
    scopeManager.buildFileScope(uri, sourceFile);
    const doc = TextDocument.create(uri, 'tdl', 1, tdl);
    return validateSourceFile(sourceFile, doc, undefined, scopeManager);
}

describe('Statement Validation Rules (TDL4000-TDL4012)', () => {
    it('TDL4000: flags undeclared ##Variable references while accepting declared variables and FOR iterators', async () => {
        const diags = await validateTdl(`[Function: VarCheck]
    Variable : DeclaredVar : Number : 1
    00 : SET : DeclaredVar : ##MissingVar + ##DeclaredVar
    01 : FOR RANGE : LoopIdx : Number : 1 : 5 : 1
    02 :   LOG : ##LoopIdx
    03 : END FOR`);

        const undefDiags = diags.filter(d => d.code === DiagnosticRules.UndefinedVariable.code);
        expect(undefDiags).toHaveLength(1);
        expect(undefDiags[0].message).toContain('MissingVar');
    });

    it('TDL4001: detects unclosed IF, SWITCH, and START BANK REQUEST blocks with accurate expectedEnd', async () => {
        const diags = await validateTdl(`[Function: UnclosedBlocks]
    00 : IF : True
    01 :   SWITCH : 1
    02 :     CASE : 1
    03 :       START BANK REQUEST
    04 :         LOG : "Wait"`);

        const missingEnds = diags.filter(d => d.code === DiagnosticRules.MissingEndStatement.code);
        expect(missingEnds.length).toBeGreaterThanOrEqual(3);
        const expectedEnds = missingEnds.map(d => (d.data as { expectedEnd?: string })?.expectedEnd);
        expect(expectedEnds).toContain('End If');
        expect(expectedEnds).toContain('End Switch');
        expect(expectedEnds).toContain('End Bank Request');

        const cleanDiags = await validateTdl(`[Function: ClosedBlocks]
    00 : IF : True
    01 :   LOG : "Ok"
    02 : END IF`);
        expect(cleanDiags.filter(d => d.code === DiagnosticRules.MissingEndStatement.code)).toHaveLength(0);
    });

    it('TDL4002 & TDL4003: flags BREAK/CONTINUE outside loop and RETURN outside Function', async () => {
        const tdl = `[Function: OutsideLoop]
    00 : BREAK
    01 : CONTINUE
    02 : WHILE : True
    03 :   BREAK
    04 :   CONTINUE
    05 : END WHILE

[Report: NonFuncReturn]
    Title : "Report"`;
        const scopeManager = createTestScopeManager();
        const uri = 'file:///loop_return_validation.tdl';
        const sourceFile = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sourceFile);

        const tok = new Token(TokenKind.IdentifierToken, 0, 0, 6);
        tok.Text = 'RETURN';
        sourceFile.definitions[1].statements.push(new ReturnNode(new StatementNode(undefined, new IdentifierNode([tok], 'RETURN'), [])));

        const doc = TextDocument.create(uri, 'tdl', 1, tdl);
        const diags = await validateSourceFile(sourceFile, doc, undefined, scopeManager);

        expect(diags.filter(d => d.code === DiagnosticRules.InvalidLoopStatement.code)).toHaveLength(2);
        expect(diags.filter(d => d.code === DiagnosticRules.InvalidReturn.code)).toHaveLength(1);
    });

    it('TDL4004, TDL4005, TDL4006 & TDL4007: validates SET/EXCHANGE/INCREMENT/DECREMENT targets and args', async () => {
        const diags = await validateTdl(`[Function: ArgChecks]
    Variable : V1 : Number : 1
    Variable : V2 : Number : 2
    00 : SET
    01 : SET : 123 : 10
    02 : SET : V1
    03 : EXCHANGE : V1 : 45
    04 : SET : V1 : 100
    05 : EXCHANGE : V1 : V2
    06 : INCREMENT : V1 : 1
    07 : DECREMENT : V2 : 1`);

        expect(diags.filter(d => d.code === DiagnosticRules.MissingTargetVariable.code)).toHaveLength(1);
        expect(diags.filter(d => d.code === DiagnosticRules.InvalidTargetVariable.code)).toHaveLength(1);
        expect(diags.filter(d => d.code === DiagnosticRules.MissingArgument.code)).toHaveLength(1);
        expect(diags.filter(d => d.code === DiagnosticRules.InvalidExchangeArgument.code)).toHaveLength(1);
    });

    it('TDL4008, TDL4009 & TDL4010: validates duplicate labels, broken sequences, and unknown actions across ELSE and SWITCH/CASE/DEFAULT', async () => {
        const diags = await validateTdl(`[Function: SwitchAndElseValidation]
    Variable : Mode : Number : 1
    00 : IF : True
    01 :   LOG : "Then"
    02 : ELSE
    03 :   NONEXISTENT ELSE ACTION : "X"
    04 : END IF
    05 : SWITCH : ##Mode
    06 :   CASE : 1
    07 :     NONEXISTENT CASE ACTION : "Y"
    08 :   DEFAULT
    08 :     LOG : "Dup label"
    10 : END SWITCH`);

        expect(diags.filter(d => d.code === DiagnosticRules.UnknownAction.code)).toHaveLength(2);
        expect(diags.filter(d => d.code === DiagnosticRules.DuplicateLabel.code)).toHaveLength(1);
        expect(diags.filter(d => d.code === DiagnosticRules.BrokenLabelSeqence.code).length).toBeGreaterThanOrEqual(1);
    });

    it('TDL4012: warns when a mandatory Function Parameter appears after an optional Parameter with default', async () => {
        const badDiags = await validateTdl(`[Function: BadParamOrder]
    Parameter : OptFirst : String : "default"
    Parameter : ReqSecond : Number
    Returns : Number
    00 : RETURN : ##ReqSecond`);

        const orderWarns = badDiags.filter(d => d.code === DiagnosticRules.MandatoryParameterAfterOptional.code);
        expect(orderWarns).toHaveLength(1);
        expect(orderWarns[0].message).toContain('ReqSecond');

        const goodDiags = await validateTdl(`[Function: GoodParamOrder]
    Parameter : ReqFirst : Number
    Parameter : OptSecond : String : "default"
    Returns : Number
    00 : RETURN : ##ReqFirst`);

        expect(goodDiags.filter(d => d.code === DiagnosticRules.MandatoryParameterAfterOptional.code)).toHaveLength(0);
    });
});
