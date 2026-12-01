/**
 * Tests for definition-level validation: duplicate labels, circular includes,
 * out-of-project references, InUse directives, and overlapping schema/definition names.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DiagnosticSeverity } from 'vscode-languageserver';
import { AttributeSymbol, DefinitionSymbol, SymbolKind } from 'tally-tdl-shared';
import { Parser } from '../../core/parser/parser';
import { validateSourceFile } from '../../validation';
import { DiagnosticRules } from '../../diagnostics';
import { ScopeManager } from '../../semantics/scopeManager';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol, createDefinitionSymbol } from '../harness/testHelpers';

describe('Definition Validation', () => {
    let harness: ServerTestHarness;
    let scopeManager: ScopeManager;

    beforeEach(() => {
        harness = new ServerTestHarness();
        scopeManager = harness.runtime.services.documentStateStore.getScopeManager('file:///test.tdl');

        scopeManager.globalScope.definitions = new Map<string, Map<string, DefinitionSymbol>>([
            [
                'report',
                new Map([
                    ['balancesheet', createDefinitionSymbol('balancesheet', 'report', SymbolKind.Report)],
                    ['trialbalance', createDefinitionSymbol('trialbalance', 'report', SymbolKind.Report)]
                ])
            ],
            [
                'field',
                new Map([
                    ['name', createDefinitionSymbol('name', 'field', SymbolKind.Field)],
                    ['amount', createDefinitionSymbol('amount', 'field', SymbolKind.Field)]
                ])
            ],
            ['menu', new Map()],
            ['form', new Map()]
        ]);

        const reportAttrs = new Map<string, AttributeSymbol>();
        reportAttrs.set('use', createAttributeSymbol('Use', [{ RefersTo: 'Report' }]));
        scopeManager.globalScope.attributes.set('report', reportAttrs);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('should detect duplicate labels within a function', async () => {
        const tdl = `[Function: MyFunction]
        01 : LOG : "Hello"
        01 : LOG : "World"
        `;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('file:///test.tdl', 'tdl', 1, tdl);
        scopeManager.buildFileScope(doc.uri, sourceFile);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);
        const error = diagnostics.find(d => d.code === DiagnosticRules.DuplicateLabel.code);
        expect(error).toBeDefined();
    });

    it('should detect circular includes', async () => {
        const tdl = `[Include: other.tdl]`;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('file:///main.tdl', 'tdl', 1, tdl);

        vi.spyOn(harness.runtime.services.includeGraphManager, 'hasCircularIncludes').mockReturnValue(true);
        vi.spyOn(harness.runtime.services.includeGraphManager, 'getProjectNodes').mockReturnValue(new Set<string>());

        const diagnostics = await validateSourceFile(
            sourceFile,
            doc,
            undefined,
            scopeManager,
            undefined,
            harness.runtime.services.includeGraphManager
        );
        const error = diagnostics.find(d => d.code === DiagnosticRules.CircularInclude.code);
        expect(error).toBeDefined();
        expect(error?.severity).toBe(DiagnosticSeverity.Error);
    });

    it('should flag out of project definition usage', async () => {
        const tdl = `[Report: MyReport]
        Use: OtherReport`;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('file:///main.tdl', 'tdl', 1, tdl);

        vi.spyOn(harness.runtime.services.includeGraphManager, 'hasCircularIncludes').mockReturnValue(false);
        vi.spyOn(harness.runtime.services.includeGraphManager, 'getProjectNodes').mockReturnValue(
            new Set<string>(['file:///main.tdl'])
        );

        const unlinkedSf = new Parser('[Report: OtherReport]').parse();
        scopeManager.buildFileScope('file:///unlinked.tdl', unlinkedSf);

        const diagnostics = await validateSourceFile(
            sourceFile,
            doc,
            undefined,
            scopeManager,
            undefined,
            harness.runtime.services.includeGraphManager
        );
        const error = diagnostics.find(
            d => d.code === DiagnosticRules.MissingDefinition.code && d.message.includes('OtherReport')
        );
        expect(error).toBeDefined();
        expect(error?.severity).toBe(DiagnosticSeverity.Warning);
    });

    it('should emit warning for InUse directive with missing definition', async () => {
        const tdl = `[Report: ChildReport]
            <InUse: Report: MissingReport>`;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('test.tdl', 'tdl', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);
        const warning = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
        expect(warning).toBeDefined();
        expect(warning?.severity).toBe(DiagnosticSeverity.Warning);
    });

    it('should NOT emit warning for InUse directive with valid definition', async () => {
        const tdl = `[Report: ChildReport]
            <InUse: Report: Balance Sheet>`;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('test.tdl', 'tdl', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);
        expect(diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code)).toBeUndefined();
    });

    it('should emit warning for InUse directive with unknown type', async () => {
        const tdl = `[Report: ChildReport]
            <InUse: InvalidType: Mixin>`;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('test.tdl', 'tdl', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);
        const warning = diagnostics.find(d => d.code === DiagnosticRules.UnknownDefinitionType.code);
        expect(warning).toBeDefined();
        expect(warning?.severity).toBe(DiagnosticSeverity.Warning);
    });

    it('should validate multiple comma-separated definitions in InUse directive', async () => {
        const tdl = `[Report: ChildReport]
            <InUse: Report: Balance Sheet, Form: MissingForm, MixinReport>`;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('test.tdl', 'tdl', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);

        const warnings = diagnostics.filter(d => d.code === DiagnosticRules.MissingDefinition.code);
        expect(warnings).toHaveLength(2);
        expect(warnings[0].message).toContain('MissingForm');
        expect(warnings[1].message).toContain('MixinReport');
    });

    it('should validate Notification definition attributes without treating as schema object', async () => {
        const notifAttrs = new Map<string, AttributeSymbol>();
        notifAttrs.set('activityname', createAttributeSymbol('Activity Name', [{ ParameterType: 'Value' }]));
        notifAttrs.set('activityid', createAttributeSymbol('ActivityID', [{ ParameterType: 'Value' }]));
        scopeManager.globalScope.attributes.set('notification', notifAttrs);
        scopeManager.definitionTypeLabels.set('notification', 'Notification');

        scopeManager.globalScope.schemas.set('notification', {
            name: 'Notification',
            kind: SymbolKind.Object,
            uri: 'global:metadata',
            start: 0,
            end: 0,
            definitionType: 'Schema',
            properties: new Map(),
            complexProperties: new Map(),
            isPrimary: false
        });

        const tdl = `[Notification: DueSalesOrderNotification]
            Activity Name: "Due Sales Order"
            Activity ID: 100
        `;
        const sourceFile = new Parser(tdl).parse();
        const doc = TextDocument.create('test.tdl', 'tdl', 1, tdl);

        const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);
        expect(diagnostics).toEqual([]);
    });
});
