/**
 * Unit tests for includeEditUtils (createIncludeTextEdit): insertion position,
 * existing [Include]/[Import]/[@@Include] deduplication, and path normalization.
 */
import { describe, it, expect } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import { createIncludeTextEdit } from '../../utils/includeEditUtils';

describe('includeEditUtils - createIncludeTextEdit', () => {
    it('inserts at file top when no existing includes are present', () => {
        const text = '[Report: Main]\n    Title : "Hi"';
        const doc = TextDocument.create('file:///main.tdl', 'tdl', 1, text);
        const sf = new Parser(text).parse();

        const edit = createIncludeTextEdit(doc, sf, 'helpers\\utils.tdl');
        expect(edit).toBeDefined();
        const updated = TextDocument.applyEdits(doc, [edit!]);
        expect(updated).toBe('[Include: helpers/utils.tdl]\n[Report: Main]\n    Title : "Hi"');
    });

    it('appends after the last existing Include/Import/@@Include and avoids duplicates', () => {
        const text = '[Include: first.tdl]\n[@@Include: "helpers/utils.tdl"]\n\n[Report: Main]';
        const doc = TextDocument.create('file:///main.tdl', 'tdl', 1, text);
        const sf = new Parser(text).parse();

        expect(createIncludeTextEdit(doc, sf, 'helpers\\utils.tdl')).toBeUndefined();

        const edit = createIncludeTextEdit(doc, sf, 'more.tdl');
        expect(edit).toBeDefined();
        const updated = TextDocument.applyEdits(doc, [edit!]);
        expect(updated).toBe('[Include: first.tdl]\n[@@Include: "helpers/utils.tdl"]\n[Include: more.tdl]\n\n[Report: Main]');
    });
});
