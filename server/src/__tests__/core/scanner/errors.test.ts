/**
 * Lexer error handling and edge-case tests (unclosed literals/comments, unmatched delimiters, BOM, operators).
 */
import { describe, expect, test } from 'vitest';
import { Lexer } from '../../../core/lexer/lexer';
import { Token } from '../../../core/lexer/token';
import { TokenKind } from '../../../core/lexer/tokenKind';

describe('Lexer Error and Edge Cases', () => {

    test('Unclosed String Literal', () => {
        const tdl = `[Report: Test]\nTitle: "Unclosed string \nVariable: Test`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();
        expect(lexer.diagnostics).toMatchSnapshot();
        expect(Token.mapTokens(tokens, tdl)).toMatchSnapshot();
    });

    test('Unclosed String Literal at EOF', () => {
        const tdl = `[Report: Test]\nTitle: "Unclosed string at EOF`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();
        expect(lexer.diagnostics.length).toBe(1);
        expect(lexer.diagnostics[0].message).toBe('Unclosed string literal');
        expect(lexer.diagnostics).toMatchSnapshot();
        expect(Token.mapTokens(tokens, tdl)).toMatchSnapshot();
    });

    test('Unclosed Multi Line String Literal', () => {
        const tdl = `[Report: Test]
Title: "This is an unclosed +
multi-line string +
that stops here
Variable: Test`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();
        
        expect(lexer.diagnostics.length).toBe(1);
        expect(lexer.diagnostics[0].message).toBe('Unclosed string literal');
        
        // The diagnostic should start on line 2 (where the quote is) and end on line 4 (where it stops).
        // Let's verify that the tokens recover and correctly parse Variable: Test
        const variableToken = tokens.find(t => t.Text === 'Variable');
        expect(variableToken).toBeDefined(); // Ensures recovery happened!

        expect(lexer.diagnostics).toMatchSnapshot();
        expect(Token.mapTokens(tokens, tdl)).toMatchSnapshot();
    });

    test('Unclosed Multi Line Comment', () => {
        const tdl = `/* This comment never ends
[Report: Trial Balance]
Title: "Hello"`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();
        expect(lexer.diagnostics).toMatchSnapshot();
        expect(Token.mapTokens(tokens, tdl)).toMatchSnapshot();
    });

    test('Illegal Characters and Valid Special Operators', () => {
        // `~`, `\`, and `&` are valid TDL tokens (Tilde, BackSlash, Ampersand); `^` is illegal.
        const tdl = `[Report: ~Test\\&^]`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();

        expect(tokens.some(t => t.Kind === TokenKind.TildeToken)).toBe(true);
        expect(tokens.some(t => t.Kind === TokenKind.BackSlashToken)).toBe(true);
        expect(tokens.some(t => t.Kind === TokenKind.AmpersandToken)).toBe(true);
        expect(lexer.diagnostics).toEqual([
            {
                code: 'TDL1000',
                message: 'Unexpected character: ^',
                start: tdl.indexOf('^'),
                length: 1,
            },
        ]);
    });

    test('Unmatched multi-line comment closing delimiter emits TDL1000', () => {
        const tdl = `[Report: Test] */`;
        const lexer = new Lexer(tdl);
        lexer.Generate();

        expect(lexer.diagnostics).toEqual([
            {
                code: 'TDL1000',
                message: 'Multi-line comment ending character found without starting',
                start: tdl.indexOf('*/'),
                length: 2,
            },
        ]);
    });

    test('UTF-8 BOM is treated as whitespace trivia and does not emit Unknown token', () => {
        const tdl = `\uFEFF[Report: BOMReport]`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();

        expect(lexer.diagnostics).toHaveLength(0);
        expect(tokens.some(t => t.Kind === TokenKind.Unknown)).toBe(false);
        expect(tokens[0].Kind).toBe(TokenKind.OpenSquareBracketToken);
        expect(tokens[0].Leading?.some(t => t.Text === '\uFEFF')).toBe(true);
    });

    test('Line continuation supports multi-line comment after +', () => {
        const tdl = `Set: + /* continuing line */\n  "Value"`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();

        expect(lexer.diagnostics).toHaveLength(0);
        const colonIdx = tokens.findIndex(t => t.Kind === TokenKind.ColonToken);
        expect(colonIdx).toBeGreaterThan(-1);
        expect(tokens.some(t => t.Kind === TokenKind.PlusToken)).toBe(false);
        expect(tokens.some(t => t.Kind === TokenKind.StringLiteralToken && t.Value === 'Value')).toBe(true);
    });

    test('Escaped quotes inside double and single quoted strings unescape in Token.Value', () => {
        const tdl = `"Escaped "" Quote" 'It''s ok'`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();

        const strTokens = tokens.filter(t => t.Kind === TokenKind.StringLiteralToken);
        expect(strTokens).toHaveLength(2);
        expect(strTokens[0].Text).toBe(`"Escaped "" Quote"`);
        expect(strTokens[0].Value).toBe(`Escaped " Quote`);
        expect(strTokens[1].Text).toBe(`'It''s ok'`);
        expect(strTokens[1].Value).toBe(`It's ok`);
    });

    test('Supports <> not-equals and multi-word keyword tokens', () => {
        const tdl = `<> IF THEN ELSE EQUAL EQUALS LESS LESSER GREATER MORE THAN BEGINNING BEGINS WITH`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate().filter(t => t.Kind !== TokenKind.EndOfFileToken);

        expect(tokens.map(t => t.Kind)).toEqual([
            TokenKind.NotEqualsToken,
            TokenKind.IfToken,
            TokenKind.ThenToken,
            TokenKind.ElseToken,
            TokenKind.EqualToken,
            TokenKind.EqualsKeywordToken,
            TokenKind.LessToken,
            TokenKind.LesserToken,
            TokenKind.GreaterToken,
            TokenKind.MoreToken,
            TokenKind.ThanToken,
            TokenKind.BeginningToken,
            TokenKind.BeginsToken,
            TokenKind.WithToken,
        ]);
    });

    test('Empty File', () => {
        const tdl = ``;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();
        expect(lexer.diagnostics).toMatchSnapshot();
        expect(Token.mapTokens(tokens, tdl)).toMatchSnapshot();
    });

    test('Only Whitespace and Comments', () => {
        const tdl = `   \n\n;; Just a comment\n\n   /* block \n */ \n`;
        const lexer = new Lexer(tdl);
        const tokens = lexer.Generate();
        expect(lexer.diagnostics).toMatchSnapshot();
        expect(Token.mapTokens(tokens, tdl)).toMatchSnapshot();
    });

    test('Decimal numbers lex as single NumberToken values', () => {
        const lexer = new Lexer('1.52 0.5 100.00');
        const numberTokens = lexer.Generate().filter(t => t.Kind === TokenKind.NumberToken);

        expect(numberTokens.map(t => t.Text)).toEqual(['1.52', '0.5', '100.00']);
    });

    test('Unterminated strings do not hang and produce StringLiteralToken plus diagnostic', () => {
        const lexer = new Lexer('Title: "Unterminated string');
        const tokens = lexer.Generate();
        const stringToken = tokens.find(t => t.Kind === TokenKind.StringLiteralToken);

        expect(stringToken).toBeDefined();
        expect(stringToken?.Text).toBe('"Unterminated string');
        expect(lexer.diagnostics.length).toBe(1);
    });

    test('Single-line comment at EOF attaches as SingleLineComment trivia', () => {
        const lexer = new Lexer(';; comment at EOF');
        const tokens = lexer.Generate();
        const eofToken = tokens.find(t => t.Kind === TokenKind.EndOfFileToken);
        const commentTrivia = eofToken?.Leading?.find(t => t.Kind === TokenKind.SingleLineComment);

        expect(eofToken).toBeDefined();
        expect(commentTrivia).toBeDefined();
        expect(commentTrivia?.Text).toBe(';; comment at EOF');
    });

    test('Single quotes lex as StringLiteralToken preserving inner double quotes', () => {
        const lexer = new Lexer(`'Echo "Completed Successfully"'`);
        const stringToken = lexer.Generate().find(t => t.Kind === TokenKind.StringLiteralToken);

        expect(stringToken).toBeDefined();
        expect(stringToken?.Text).toBe(`'Echo "Completed Successfully"'`);
        expect(stringToken?.Value).toBe(`Echo "Completed Successfully"`);
    });

});
