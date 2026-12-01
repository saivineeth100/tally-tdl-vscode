/**
 * Contract tests for provideInlayHints ensuring empty hint output for valid, empty, and malformed TDL documents.
 */
import { describe, it, expect } from 'vitest';
import { Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import { provideInlayHints } from '../../features/inlayHints';
import { createTestScopeManager } from '../test-setup';

describe('provideInlayHints', () => {
    it('returns [] for valid, empty, and malformed documents without throwing', () => {
        const scopeManager = createTestScopeManager();
        const fullRange = Range.create(0, 0, 50, 0);

        for (const text of [
            '[Function: Sample]\n  01 : LOG : $$Sprintf:"%s":$Name',
            '',
            '[Unclosed : "Bad',
        ]) {
            const doc = TextDocument.create('file:///inlay.tdl', 'tdl', 1, text);
            const sourceFile = new Parser(text).parse();
            const hints = provideInlayHints(sourceFile, doc, fullRange, scopeManager);
            expect(hints).toEqual([]);
        }
    });
});
