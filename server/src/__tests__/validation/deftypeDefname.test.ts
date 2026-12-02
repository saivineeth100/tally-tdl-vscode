/**
 * Tests for definition header validation and diagnostics.
 * Validates that definition types, definition names (with or without spaces),
 * modifiers, duplicate definitions, and whitespace edge cases are properly checked.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AttributeSymbol, DefinitionSymbol, SymbolKind } from 'tally-tdl-shared';
import { Parser } from '../../core/parser/parser';
import { validateSourceFile } from '../../validation';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DiagnosticSeverity } from 'vscode-languageserver';
import { DiagnosticRules } from '../../diagnostics';
import { ScopeManager } from '../../semantics/scopeManager';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol, createDefinitionSymbol } from '../harness/testHelpers';

describe('Validation - [deftype:defname]', () => {
    let harness: ServerTestHarness;
    let mockScopeManager: ScopeManager;

    beforeEach(() => {
        harness = new ServerTestHarness();
        mockScopeManager = harness.runtime.services.documentStateStore.getScopeManager('file:///test.tdl');

        // Setup initial global definitions
        mockScopeManager.globalScope.definitions = new Map<string, Map<string, DefinitionSymbol>>([
            [
                'report',
                new Map([
                    ['balancesheet', createDefinitionSymbol('balancesheet', 'report', SymbolKind.Report)],
                    ['trialbalance', createDefinitionSymbol('trialbalance', 'report', SymbolKind.Report)]
                ])
            ],
            ['menu', new Map()],
            ['form', new Map()]
        ]);

        mockScopeManager.definitionTypeLabels.set('report', 'Report');

        // Add attributes map in globalScope
        const reportAttrs = new Map<string, AttributeSymbol>();
        reportAttrs.set('use', createAttributeSymbol('Use', [{ RefersTo: 'Report' }]));
        mockScopeManager.globalScope.attributes.set('report', reportAttrs);
    });

    afterEach(() => {
        harness.dispose();
    });

    // Relocated / generic validation tests
    it('should detect duplicate Report definition', async () => {
        const tdl = `[Report: Balance Sheet]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);

        const error = diagnostics.find(d => d.code === DiagnosticRules.DuplicateDefinition.code);
        expect(error).toBeDefined();
        expect(error?.severity).toBe(DiagnosticSeverity.Error);
    });

    it('should allow modified definition (#)', async () => {
        const tdl = `[#Report: Balance Sheet]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        expect(diagnostics.length).toBe(0);
    });

    it('should NOT allow ! modifier for existing definition', async () => {
        const tdl = `[!Report: Balance Sheet]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        expect(diagnostics.length).toBe(1);
        expect(diagnostics[0].code).toBe(DiagnosticRules.InvalidOptionalModifier.code);
    });

    it('should NOT report ModifierMissingTarget for ! modifier if definition does not exist', async () => {
        const tdl = `[!Report: New Report]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        expect(diagnostics.length).toBe(0);
    });

    it('should allow new definition', async () => {
        const tdl = `[Report: My New Report]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        expect(diagnostics.length).toBe(0);
    });

    it('should detect duplicate Menu definition', async () => {
        const tdl = `[Menu: Gateway of Tally]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        mockScopeManager.globalScope.definitions
            .get('menu')
            ?.set('gatewayoftally', createDefinitionSymbol('gatewayoftally', 'menu', SymbolKind.Menu));

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const error = diagnostics.find(d => d.code === DiagnosticRules.DuplicateDefinition.code);
        expect(error).toBeDefined();
    });

    it('should validate file-level Deftype directive', async () => {
        const tdl = `<Deftype: Report>\n[MyReport]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const warning = diagnostics.find(d => d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(warning).toBeUndefined();
    });

    it('should emit warning for file-level Deftype directive with invalid type', async () => {
        const tdl = `<Deftype: InvalidDefType>\n[MyReport]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const warning = diagnostics.find(d => d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(warning).toBeDefined();
        expect(warning?.severity).toBe(DiagnosticSeverity.Warning);
    });

    it('should detect unknown definition type diagnostic', async () => {
        const tdl = `[InvalidType: MyName]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const warning = diagnostics.find(d => d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(warning).toBeDefined();
        expect(warning?.severity).toBe(DiagnosticSeverity.Warning);
        expect(warning?.message).toContain('InvalidType');
    });

    it('should flag duplicate definition even if name has spaces', async () => {
        const tdl = `[Report: Trial Balance]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        // Preload another definition of the same type and name (trialbalance is in setup)
        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const error = diagnostics.find(d => d.code === DiagnosticRules.DuplicateDefinition.code);
        expect(error).toBeDefined();
        expect(error?.severity).toBe(DiagnosticSeverity.Error);
    });

    it('should ignore case differences in definition types', async () => {
        const tdl = `[report: Balance Sheet]`; // lowercase report
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        // It detects the duplicate because report is a duplicate (Balance Sheet)
        const error = diagnostics.find(d => d.code === DiagnosticRules.DuplicateDefinition.code);
        expect(error).toBeDefined();
    });

    it('should handle whitespace in definition headers correctly', async () => {
        const tdl = `[   Report   :   New Sheet   ]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        expect(diagnostics.length).toBe(0);
    });

    it('should validate System: Formula and System: Variable headers and not flag duplicate errors for multiple blocks', async () => {
        const tdl = `
        [System: Formula]
            MyURL1 : "http://localhost"
        [System: Formula]
            MyURL2 : "http://localhost2"
        [System: Variable]
            MyVar1 : "Value"
        `;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        // None of these headers should flag duplicate or unknown definition type warnings
        const error = diagnostics.find(d => d.code === DiagnosticRules.DuplicateDefinition.code || d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(error).toBeUndefined();
    });
    it('should detect unknown definition type diagnostic for invalid System definition names', async () => {
        const tdl = `[System: InvalidName]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const warning = diagnostics.find(d => d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(warning).toBeDefined();
        expect(warning?.severity).toBe(DiagnosticSeverity.Warning);
        expect(warning?.message).toContain('InvalidName');
    });
    it('should flag Error TDL2015 for ! and Warning TDL2031 for disallowed #/* modifiers on System definitions', async () => {
        const tdl = `[#System: Formula]\n[*System: Variable]\n[#System: Events]\n[!System: Variable]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const errors = diagnostics.filter(d => d.code === DiagnosticRules.InvalidModifierForSystem.code);
        const warnings = diagnostics.filter(d => d.code === DiagnosticRules.IgnoredSystemModifier.code);

        expect(errors).toHaveLength(1);
        expect(errors[0].severity).toBe(DiagnosticSeverity.Error);
        expect(errors[0].message).toBe("Modifiers are not allowed on System definitions.");

        expect(warnings).toHaveLength(1);
        expect(warnings[0].severity).toBe(DiagnosticSeverity.Warning);
        expect(warnings[0].message).toContain('Events');
    });
    it('should handle incomplete definitions safely', async () => {
        const tdl = `[Report:`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        // It might report syntax/missing bracket error, but should not crash or throw exceptions
        expect(diagnostics).toBeDefined();
    });

    it('should recognize Variable and Variables definition types as valid headers', async () => {
        const tdl = `[Variable: MyVariable1]\n[Variables: MyVariable2]`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        const doc = TextDocument.create('test.tdl', 'tally', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, mockScopeManager);
        const unknownTypeDiag = diagnostics.find(d => d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(unknownTypeDiag).toBeUndefined();
    });
});
