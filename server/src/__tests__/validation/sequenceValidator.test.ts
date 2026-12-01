import { describe, it, expect } from 'vitest';
import { validateLabelSequences } from '../../validation/sequenceValidator';
import { Parser } from '../../core/parser/parser';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DiagnosticRules } from '../../diagnostics';

function createMockDocument(text: string): TextDocument {
    return TextDocument.create('file://test.tdl', 'tdl', 1, text);
}

describe('sequenceValidator', () => {
    it('should detect broken numeric sequences', () => {
        const text = `[Function: Test]
001 : Statement 1
003 : Statement 2
`;
        const doc = createMockDocument(text);
        const parser = new Parser(text);
        const sourceFile = parser.parse();

        const diagnostics = validateLabelSequences(sourceFile, doc);
        expect(diagnostics.length).toBe(1);
        expect(diagnostics[0].code).toBe(DiagnosticRules.BrokenLabelSeqence.code);
        expect(diagnostics[0].message).toContain("Expected: '002'");
        expect(diagnostics[0].data?.expectedLabel).toBe('002');
    });

    it('should not flag valid gaps (like jumping from numbers to letters)', () => {
        const text = `[Function: Test]
001 : Statement 1
002 : Statement 2
A : Statement A
B : Statement B
D : Statement D
`;
        const doc = createMockDocument(text);
        const parser = new Parser(text);
        const sourceFile = parser.parse();

        const diagnostics = validateLabelSequences(sourceFile, doc);
        expect(diagnostics.length).toBe(1); // Only the D after B is flagged
        expect(diagnostics[0].message).toContain("Expected: 'C'");
    });

    it('should not flag nested block statements (including ELSE and ENDIF) in valid sequences', () => {
        const text = `[Function: Test]
00 : IF ##Condition
01 :     log : "fgf"
02 : Else :
03 :     Log : "fdgdr"
04 : ENDIF
`;
        const doc = createMockDocument(text);
        const parser = new Parser(text);
        const sourceFile = parser.parse();

        const diagnostics = validateLabelSequences(sourceFile, doc);
        expect(diagnostics.length).toBe(0);
    });

    it('infers consistent numeric step sizes (+5, +10) and flags breaks against the inferred step', () => {
        const validStep10 = `[Function: StepTen]
00 : SET : X : 1
10 : SET : Y : 2
20 : LOG : ##X
30 : RETURN : ##Y`;
        expect(validateLabelSequences(new Parser(validStep10).parse(), createMockDocument(validStep10))).toHaveLength(0);

        const brokenStep10 = `[Function: BrokenStepTen]
00 : SET : X : 1
10 : SET : Y : 2
20 : LOG : ##X
40 : RETURN : ##Y`;
        const brokenDiags = validateLabelSequences(new Parser(brokenStep10).parse(), createMockDocument(brokenStep10));
        expect(brokenDiags).toHaveLength(1);
        expect(brokenDiags[0].code).toBe(DiagnosticRules.BrokenLabelSeqence.code);
        expect((brokenDiags[0].data as { expectedLabel?: string })?.expectedLabel).toBe('30');

        const validStep5 = `[Function: StepFive]
G05 : SET : X : 1
G10 : LOG : ##X
G15 : RETURN : 1`;
        expect(validateLabelSequences(new Parser(validStep5).parse(), createMockDocument(validStep5))).toHaveLength(0);
    });

    it('supports numericAlpha insertion labels (18 -> 18A -> 18B -> 19) without false positives and validates SWITCH cases', () => {
        const insertionTdl = `[Function: InsertionsAndSwitch]
17 : SET : Mode : 1
18 : SWITCH : ##Mode
18A :   CASE : 1
18B :     LOG : "Case 1"
18C :   DEFAULT
18D :     LOG : "Default"
19 : END SWITCH`;
        expect(validateLabelSequences(new Parser(insertionTdl).parse(), createMockDocument(insertionTdl))).toHaveLength(0);

        const outOfOrderInsertion = `[Function: BadInsertion]
18 : SET : X : 1
18B : LOG : "First"
18A : LOG : "Out of order"
19 : RETURN : ##X`;
        const diags = validateLabelSequences(new Parser(outOfOrderInsertion).parse(), createMockDocument(outOfOrderInsertion));
        expect(diags).toHaveLength(1);
        expect(diags[0].code).toBe(DiagnosticRules.BrokenLabelSeqence.code);
    });
});
