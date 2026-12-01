/**
 * Unit tests for LSP folding ranges across definitions, procedural blocks, XML ComplexObjects,
 * single-line vs multi-line comments, trailing inline comments, CRLF line endings, and empty files.
 */
import { describe, it, expect } from 'vitest';
import { FoldingRangeKind } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import { parseXmlToAst } from '../../core/xml/xmlAdapter';
import { provideFoldingRanges } from '../../features/foldingRange';

function foldTdl(text: string, uri = 'file:///fold.tdl') {
    const doc = TextDocument.create(uri, 'tdl', 1, text);
    const sourceFile = new Parser(text).parse();
    return provideFoldingRanges(sourceFile, doc);
}

describe('provideFoldingRanges', () => {
    it('folds multi-line definitions while excluding single-line definitions', () => {
        const tdl = `[Report: SingleLine]

[Report: MultiLine]
    Form : MainForm
    Title : "Hello"`;
        const ranges = foldTdl(tdl);

        expect(ranges).toEqual([
            { startLine: 2, endLine: 4, kind: FoldingRangeKind.Region },
        ]);
    });

    it('folds procedural BlockStatementNodes (IF, WHILE, SWITCH) inside Function definitions', () => {
        const tdl = `[Function: FoldBlocks]
    00 : IF : True
    01 :   WHILE : ##Run
    02 :     LOG : "Loop"
    03 :   END WHILE
    04 :   SWITCH : ##Mode
    05 :     CASE : 1
    06 :       LOG : "1"
    07 :   END SWITCH
    08 : END IF`;
        const ranges = foldTdl(tdl);

        expect(ranges).toContainEqual({ startLine: 0, endLine: 9, kind: FoldingRangeKind.Region });
        expect(ranges).toContainEqual({ startLine: 1, endLine: 9, kind: FoldingRangeKind.Region });
        expect(ranges).toContainEqual({ startLine: 2, endLine: 4, kind: FoldingRangeKind.Region });
        expect(ranges).toContainEqual({ startLine: 5, endLine: 8, kind: FoldingRangeKind.Region });
    });

    it('flushes single-line comment blocks before multi-line comments and ignores inline trailing comments', () => {
        const tdl = `; Header line 1
;; Header line 2
/* Multi-line
   block comment */
[Report: CodeRep]
    Title : "X" ; trailing inline comment
    Form  : "Y" ; second inline comment
; Isolated single comment`;
        const ranges = foldTdl(tdl);

        expect(ranges).toContainEqual({ startLine: 0, endLine: 1, kind: FoldingRangeKind.Comment });
        expect(ranges).toContainEqual({ startLine: 2, endLine: 3, kind: FoldingRangeKind.Comment });
        // Trailing comments on lines 5 and 6 must not fold into a comment region
        const inlineCommentFolds = ranges.filter(
            r => r.kind === FoldingRangeKind.Comment && r.startLine >= 5
        );
        expect(inlineCommentFolds).toEqual([]);
    });

    it('folds XML ComplexObjectNodes cleanly', () => {
        const xml = `<ENVELOPE>
  <BODY>
    <DESC>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="SalesColl">
            <OBJECT NAME="InnerObj">
              <TYPE>Voucher</TYPE>
            </OBJECT>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
        const doc = TextDocument.create('file:///fold.xml', 'xml', 1, xml);
        const sourceFile = parseXmlToAst(xml);
        const ranges = provideFoldingRanges(sourceFile, doc);

        expect(ranges.some(r => r.kind === FoldingRangeKind.Region && r.startLine < r.endLine)).toBe(true);
    });

    it('handles empty documents and CRLF line endings accurately', () => {
        expect(foldTdl('')).toEqual([]);

        const crlf = `; Comment 1\r\n; Comment 2\r\n[Part: CrlfPart]\r\n    Line : L1`;
        const ranges = foldTdl(crlf);
        expect(ranges).toContainEqual({ startLine: 0, endLine: 1, kind: FoldingRangeKind.Comment });
        expect(ranges).toContainEqual({ startLine: 2, endLine: 3, kind: FoldingRangeKind.Region });
    });
});
