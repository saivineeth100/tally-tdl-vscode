/**
 * Programmatic registry invariants guaranteeing zero rule-key collisions and
 * globally unique diagnostic codes across all DiagnosticRules sub-tables.
 */
import { describe, it, expect } from 'vitest';
import {
    ArityRules,
    AttributeRules,
    DefinitionRules,
    DiagnosticRules,
    SchemaRules,
    StatementRules,
    SyntaxRules,
} from '../../diagnostics';

describe('DiagnosticRules Registry Invariants', () => {
    it('assigns a strictly unique diagnostic code to every rule entry', () => {
        const seenCodes = new Map<string, string>();
        const duplicates: Array<{ ruleName: string; existingRule: string; code: string }> = [];

        for (const [ruleName, rule] of Object.entries(DiagnosticRules)) {
            const existing = seenCodes.get(rule.code);
            if (existing) {
                duplicates.push({ ruleName, existingRule: existing, code: rule.code });
            } else {
                seenCodes.set(rule.code, ruleName);
            }
        }

        expect(duplicates).toEqual([]);
    });

    it('has zero property key collisions across rule category tables', () => {
        const categories = {
            SyntaxRules,
            DefinitionRules,
            SchemaRules,
            StatementRules,
            ArityRules,
            AttributeRules,
        };

        const seenKeys = new Map<string, string>();
        const keyCollisions: Array<{ key: string; firstTable: string; secondTable: string }> = [];

        for (const [tableName, table] of Object.entries(categories)) {
            for (const key of Object.keys(table)) {
                const firstTable = seenKeys.get(key);
                if (firstTable) {
                    keyCollisions.push({ key, firstTable, secondTable: tableName });
                } else {
                    seenKeys.set(key, tableName);
                }
            }
        }

        expect(keyCollisions).toEqual([]);
    });

    it('preserves separated non-colliding codes for MissingParameters, MissingAttributeParameters, DuplicateDiscreteAttribute, and tdlserver.dll rules', () => {
        expect(DiagnosticRules.MissingParameters.code).toBe('TDL021');
        expect(DiagnosticRules.TooManyParameters.code).toBe('TDL020');
        expect(DiagnosticRules.DuplicateDiscreteAttribute.code).toBe('TDL022');
        expect(DiagnosticRules.MissingAttributeParameters.code).toBe('TDL2004');
        expect(DiagnosticRules.AttributeOutsideDefinition.code).toBe('TDL1006');
        expect(DiagnosticRules.MandatoryParameterAfterOptional.code).toBe('TDL4012');

        for (let codeNum = 2023; codeNum <= 2039; codeNum++) {
            const expectedCode = `TDL${codeNum}`;
            expect(Object.values(DiagnosticRules).some(r => r.code === expectedCode)).toBe(true);
        }
    });
});
