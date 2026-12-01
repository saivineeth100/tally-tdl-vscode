/**
 * Tests for TDL variable scoping and resolution across Report, System, and Function scopes,
 * and scoped variable completion inside Set attributes without mutating global testScopeManager.
 */
import { describe, it, expect } from 'vitest';
import { SymbolKind } from 'tally-tdl-shared';
import { Parser } from '../../core/parser/parser';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { createTestScopeManager } from '../test-setup';
import { provideAttributeValueCompletions } from '../../features/completion/providers/attributeProvider';
import { CompletionContext } from '../../features/completion/contextAnalyzer';
import { createDefinitionSymbol, createVariableSymbol } from '../harness/testHelpers';

describe('Variable Scoping and Resolution', () => {
    it('should resolve variable declared at Report scope', () => {
        const manager = createTestScopeManager();
        const tdl = `
        [Report: MyReport]
            Variable: Explode Flag : Logical
        `;
        const sourceFile = new Parser(tdl).parse();

        const fileScope = buildFileScope(manager, 'file:///test_scoping.tdl', sourceFile);
        manager.indexScope(fileScope);

        const reportScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'report:myreport');
        expect(reportScope).toBeDefined();

        const resolved = manager.resolveVariable('Explode Flag', reportScope!);
        expect(resolved).toBeDefined();
        expect(resolved?.name).toBe('Explode Flag');
    });

    it('should resolve variables declared in inline format', () => {
        const manager = createTestScopeManager();
        const tdl = `
        [Report: MyReport]
            Variable: Var1, Var2 : String
        `;
        const sourceFile = new Parser(tdl).parse();

        const fileScope = buildFileScope(manager, 'file:///test_scoping.tdl', sourceFile);
        manager.indexScope(fileScope);

        const reportScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'report:myreport');
        expect(reportScope).toBeDefined();

        expect(manager.resolveVariable('Var1', reportScope!)?.name).toBe('Var1');
        expect(manager.resolveVariable('Var2', reportScope!)?.name).toBe('Var2');
    });

    it('should resolve variables declared at System scope', () => {
        const manager = createTestScopeManager();
        const tdl = `
        [System: Variables]
            SVCurrentCompany : "My Company"
            Variable: SVGlobVar1, SVGlobVar2 : String : "Global"
        `;
        const sourceFile = new Parser(tdl).parse();

        const fileScope = buildFileScope(manager, 'file:///test_scoping.tdl', sourceFile);
        manager.indexScope(fileScope);

        expect(manager.resolveVariable('SVCurrentCompany', fileScope)?.name).toBe('SVCurrentCompany');
        expect(manager.resolveVariable('SVGlobVar1', fileScope)?.name).toBe('SVGlobVar1');
        expect(manager.resolveVariable('SVGlobVar2', fileScope)?.name).toBe('SVGlobVar2');
    });

    it('should resolve variable declared at Function scope', () => {
        const manager = createTestScopeManager();
        const tdl = `
        [Function: MyFunction]
            Variable: LocalVar : Number
            Static Variable: StaticVar : String
        `;
        const sourceFile = new Parser(tdl).parse();

        const fileScope = buildFileScope(manager, 'file:///test_scoping.tdl', sourceFile);
        manager.indexScope(fileScope);

        const funcScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'function:myfunction');
        expect(funcScope).toBeDefined();

        expect(manager.resolveVariable('LocalVar', funcScope!)?.name).toBe('LocalVar');
    });

    it('should suggest scoped variables for Set attribute value completion inside Report definition', () => {
        const manager = createTestScopeManager();
        const tdl = `
        [Report: MyReport]
            Variable: Explode Flag : Logical
            Set: 
        `;
        const sourceFile = new Parser(tdl).parse();
        const fileScope = buildFileScope(manager, 'file:///test_scoping_set.tdl', sourceFile);
        manager.indexScope(fileScope);

        manager.projectScope.variables.set(
            'svtestglobal',
            createVariableSymbol('SVTestGlobal', { uri: 'global:metadata' })
        );

        let varDefs = manager.globalScope.definitions.get('variable');
        if (!varDefs) {
            varDefs = new Map();
            manager.globalScope.definitions.set('variable', varDefs);
        }
        varDefs.set(
            'outofscopetemplate',
            createDefinitionSymbol('OutOfScopeTemplate', 'Variable', SymbolKind.Variable, {
                uri: 'global:metadata'
            })
        );

        const reportScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'report:myreport');
        expect(reportScope).toBeDefined();

        const context: CompletionContext = {
            type: 'attribute_value',
            hasModifier: false,
            attributeName: 'Set',
            paramIndex: 0,
            valueParts: [],
            partial: ''
        };

        const suggestions = provideAttributeValueCompletions(
            manager,
            'Report',
            context,
            undefined,
            reportScope,
            sourceFile.definitions[0]
        );
        const variableNames = suggestions.map(s => s.label);

        expect(variableNames).toContain('Explode Flag');
        expect(variableNames).toContain('SVTestGlobal');
        expect(variableNames).not.toContain('OutOfScopeTemplate');
    });

    it('should suggest scoped variables inside Function UDF definition scope', () => {
        const manager = createTestScopeManager();
        const tdl = `
        [Function: MyFunction]
            Variable: LocalVar : Number
        `;
        const sourceFile = new Parser(tdl).parse();
        const fileScope = buildFileScope(manager, 'file:///test_scoping_func.tdl', sourceFile);
        manager.indexScope(fileScope);

        const funcScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'function:myfunction');
        expect(funcScope).toBeDefined();

        const reachableVars = manager.getAllVariablesInScope(funcScope!);
        expect(reachableVars.has('localvar')).toBe(true);
    });
});
