/**
 * Tests for Report/Form/Part semantic token roles when definitions share the same name
 * across headers and attribute references.
 */
import { describe, it, expect } from 'vitest';
import { SemanticTokenTypes, SemanticTokenModifiers } from 'vscode-languageserver';
import { parseAndGetTokens } from './helpers';

describe('Report Semantic Tokens', () => {
    it('should tokenize all Report/Form/Part declarations and references sharing the same name', () => {
        const tdl = `[Report: FieldTriggerEx]

	Form: FieldTriggerEx

[Form: FieldTriggerEx]

	Parts: FieldTriggerEx`;
        const tokens = parseAndGetTokens(tdl);

        const matching = tokens.filter(t => t.text === 'FieldTriggerEx');
        expect(matching).toHaveLength(4);

        const expectedOffsets = [
            tdl.indexOf('FieldTriggerEx'),
            tdl.indexOf('FieldTriggerEx', tdl.indexOf('Form: ')),
            tdl.indexOf('FieldTriggerEx', tdl.indexOf('[Form: ')),
            tdl.indexOf('FieldTriggerEx', tdl.indexOf('Parts: '))
        ];

        for (let i = 0; i < 4; i++) {
            expect(matching[i].startChar).toBe(expectedOffsets[i]);
            expect(matching[i].type).toBe(SemanticTokenTypes.class);
        }

        // Definition headers carry the declaration modifier; attribute references do not
        expect(matching[0].modifiers).toContain(SemanticTokenModifiers.declaration);
        expect(matching[2].modifiers).toContain(SemanticTokenModifiers.declaration);
        expect(matching[1].modifiers ?? []).not.toContain(SemanticTokenModifiers.declaration);
        expect(matching[3].modifiers ?? []).not.toContain(SemanticTokenModifiers.declaration);
    });
});
