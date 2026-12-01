
/**
 * Parser definition header, modifier, diagnostic propagation, and parent-link tests.
 */
import { describe, expect, test } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import { TokenKind } from '../../../core/lexer/tokenKind';
import { cleanAST } from './utils';

describe('Parser Definitions Tests', () => {

    test('Parse Basic Definition', () => {
        const input = `[Report: MyReport]`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Definition with Attributes', () => {
        const input = `
[Report: MyReport]
    Title: "My Tally Report"
    Form: MyForm
`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Definition with Spaces in Name', () => {
        const input = `[Report: My Report Name]`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Definition with Symbols in Name (Include)', () => {
        const input = `[Include: file.txt]`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Definition with @@include', () => {
        const input = `[@@include : license\\licfuncs.tdl]`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Definition Range includes Attributes', () => {
        const input = `
[Report: MyReport]
    Title: "My Tally Report"
`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Parse Menu Definition with Numbers and Decimals', () => {
        const input = `[Menu: Whats New in Rel 1.52]

	Indent		: "Dynamic Evaluation in Functions"
	Item		: Blank
	Key Item	: "Dynamic Action" 		`;
        const parser = new Parser(input);
        const sourceFile = parser.parse();

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    test('Populates parent references across File -> Definition -> Attribute -> Identifier', () => {
        const parser = new Parser('[Report: Test]\nUse: Base');
        const file = parser.parse();
        expect(file.definitions.length).toBe(1);
        const def = file.definitions[0];
        expect(def.parent).toBe(file);

        const attr = def.attributes[0];
        expect(attr.parent).toBe(def);
        expect(attr.name.parent).toBe(attr);
    });

    test('Supports placeholder (!!) and const (@ / @@) header modifiers while preserving @@include', () => {
        const tdl = `[!!Report: PlaceholderRep]
    Use: BaseRep

[@Field: LocalConstField]
    Set as: "A"

[@@Field: GlobalConstField]
    Set as: "B"

[@@include: inc\\helper.tdl]`;
        const sourceFile = new Parser(tdl).parse();

        expect(sourceFile.errors).toEqual([]);
        expect(sourceFile.definitions).toHaveLength(4);

        const [placeholderDef, localConstDef, globalConstDef, includeDef] = sourceFile.definitions;
        expect(placeholderDef.modifier?.Kind).toBe(TokenKind.ExclamationToken);
        expect(placeholderDef.modifier?.Text).toBe('!!');
        expect(placeholderDef.type.text).toBe('Report');

        expect(localConstDef.modifier?.Kind).toBe(TokenKind.AtTheRateToken);
        expect(localConstDef.type.text).toBe('Field');

        expect(globalConstDef.modifier?.Kind).toBe(TokenKind.DoubleAtTheRateToken);
        expect(globalConstDef.type.text).toBe('Field');

        expect(includeDef.modifier).toBeUndefined();
        expect(includeDef.type.text.toLowerCase()).toBe('@@include');
    });

    test('Parses case-insensitive Function header and reports stray attributes and lexer diagnostics', () => {
        const funcSource = new Parser('[function: MyLowerFunc]\n  Return: Number\n  10: RETURN: 1').parse();
        expect(funcSource.errors).toEqual([]);
        expect(funcSource.definitions[0].statements).toHaveLength(1);
        expect(funcSource.definitions[0].attributes).toHaveLength(1);

        const straySource = new Parser('Title: "Orphan Attribute"').parse();
        expect(straySource.errors.some(e => e.code === 'TDL1006')).toBe(true);

        const lexerErrSource = new Parser('[Report: Bad]\nTitle: "Unclosed').parse();
        expect(lexerErrSource.errors.some(e => e.code === 'TDL1000')).toBe(true);

        const unmatchedCommentSource = new Parser('[Report: Bad] */').parse();
        expect(unmatchedCommentSource.errors.some(e => e.code === 'TDL1000')).toBe(true);
    });
});
