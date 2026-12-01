/**
 * Tests for definition header semantic token generation.
 * Validates that definition types, names (with or without spaces),
 * and modifiers in the header are correctly assigned their semantic token roles.
 */
import { describe, it, expect } from 'vitest';
import { SemanticTokenTypes, SemanticTokenModifiers } from 'vscode-languageserver';
import { parseAndGetTokens } from './helpers';

describe('Semantic Tokens - [deftype:defname]', () => {
    it('should tokenize Class Definitions', () => {
        const tdl = `[Report: MyReport]`;
        const tokens = parseAndGetTokens(tdl);

        const classToken = tokens.find(t => t.text === 'MyReport');
        expect(classToken).toBeDefined();
        expect(classToken!.type).toBe(SemanticTokenTypes.class);
        expect(classToken!.modifiers).toContain(SemanticTokenModifiers.declaration);

        const typeToken = tokens.find(t => t.text === 'Report');
        expect(typeToken).toBeDefined();
        expect(typeToken!.type).toBe(SemanticTokenTypes.keyword);
    });

    it('should tokenize Class Definitions with spaces', () => {
        const tdl = `[Report: My Report Name]`;
        const tokens = parseAndGetTokens(tdl);

        const classToken = tokens.find(t => t.text === 'My Report Name');
        expect(classToken).toBeDefined();
        expect(classToken!.type).toBe(SemanticTokenTypes.class);
        expect(classToken!.modifiers).toContain(SemanticTokenModifiers.declaration);
    });

    it('should tokenize Modifiers', () => {
        const tdl = `[#Report: Test]`;
        const tokens = parseAndGetTokens(tdl);

        const modifierToken = tokens.find(t => t.text === '#');
        expect(modifierToken).toBeDefined();
        expect(modifierToken!.type).toBe(SemanticTokenTypes.modifier);

        const nameToken = tokens.find(t => t.text === 'Test');
        expect(nameToken).toBeDefined();
        expect(nameToken!.type).toBe(SemanticTokenTypes.class);
        expect(nameToken!.modifiers).toContain(SemanticTokenModifiers.modification);
    });

    it('should assign correct semantic roles for exclamation modifier header [!Report: MyReport]', () => {
        const tdl = `[!Report: MyReport]`;
        const tokens = parseAndGetTokens(tdl);

        const modifierToken = tokens.find(t => t.text === '!');
        const typeToken = tokens.find(t => t.text === 'Report');
        const nameToken = tokens.find(t => t.text === 'MyReport');

        expect(modifierToken).toBeDefined();
        expect(modifierToken!.type).toBe(SemanticTokenTypes.modifier);

        expect(typeToken).toBeDefined();
        expect(typeToken!.type).toBe(SemanticTokenTypes.keyword);

        expect(nameToken).toBeDefined();
        expect(nameToken!.type).toBe(SemanticTokenTypes.class);
        expect(nameToken!.modifiers).toContain(SemanticTokenModifiers.modification);
    });

    it('should handle definition names containing spaces', () => {
        const tdl = `[Report: Balance Sheet]`;
        const tokens = parseAndGetTokens(tdl);

        const typeToken = tokens.find(t => t.text === 'Report');
        const nameToken = tokens.find(t => t.text === 'Balance Sheet');

        expect(typeToken).toBeDefined();
        expect(typeToken!.type).toBe(SemanticTokenTypes.keyword);

        expect(nameToken).toBeDefined();
        expect(nameToken!.type).toBe(SemanticTokenTypes.class);
        expect(nameToken!.modifiers).toContain(SemanticTokenModifiers.declaration);
    });

    it('should assign correct semantic roles for System: Formula, System: Variable, System: TDL Name and System: UDF headers', () => {
        const tdl = `[System: Formula]\n[System: Variable]\n[System: TDL Name]\n[System: UDF]`;
        const tokens = parseAndGetTokens(tdl);

        const typeTokens = tokens.filter(t => t.text === 'System');
        const formulaToken = tokens.find(t => t.text === 'Formula');
        const variableToken = tokens.find(t => t.text === 'Variable');
        const tdlNameToken = tokens.find(t => t.text === 'TDL Name');
        const udfToken = tokens.find(t => t.text === 'UDF');

        expect(typeTokens.length).toBe(4);
        typeTokens.forEach(t => {
            expect(t.type).toBe(SemanticTokenTypes.keyword);
        });

        expect(formulaToken).toBeDefined();
        expect(formulaToken!.type).toBe(SemanticTokenTypes.class);
        expect(formulaToken!.modifiers).toContain(SemanticTokenModifiers.declaration);

        expect(variableToken).toBeDefined();
        expect(variableToken!.type).toBe(SemanticTokenTypes.class);
        expect(variableToken!.modifiers).toContain(SemanticTokenModifiers.declaration);

        expect(tdlNameToken).toBeDefined();
        expect(tdlNameToken!.type).toBe(SemanticTokenTypes.class);
        expect(tdlNameToken!.modifiers).toContain(SemanticTokenModifiers.declaration);

        expect(udfToken).toBeDefined();
        expect(udfToken!.type).toBe(SemanticTokenTypes.class);
        expect(udfToken!.modifiers).toContain(SemanticTokenModifiers.declaration);
    });

    it('should only tokenize non-whitespace segments and ignore extra spacing', () => {
        const tdl = `[   Report   :   Balance Sheet   ]`;
        const tokens = parseAndGetTokens(tdl);

        const spaceTokens = tokens.filter(t => t.text?.trim() === '');
        expect(spaceTokens.length).toBe(0);

        const typeToken = tokens.find(t => t.text === 'Report');
        const nameToken = tokens.find(t => t.text === 'Balance Sheet');

        expect(typeToken).toBeDefined();
        expect(typeToken!.type).toBe(SemanticTokenTypes.keyword);
        expect(typeToken!.length).toBe(6);

        expect(nameToken).toBeDefined();
        expect(nameToken!.type).toBe(SemanticTokenTypes.class);
        expect(nameToken!.modifiers).toContain(SemanticTokenModifiers.declaration);
        expect(nameToken!.length).toBe(13);
    });
});
