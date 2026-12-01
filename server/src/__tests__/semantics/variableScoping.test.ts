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

    it('should index StaticVariable and List Variable plus LIST action mutations cleanly', () => {
        const manager = createTestScopeManager();
        const tdl = `[Function: ListAndStaticFn]
    Static Variable : RunCount : Number : 0
    List Variable   : SelectedIds : String
    01 : LIST ADD    : SelectedIds : "ID-1"
    02 : LIST SET    : SelectedIds : 1 : "ID-2"
    03 : LIST DELETE : SelectedIds : 1
    04 : LIST FILL   : SelectedIds : ActiveColl : $Name`;
        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///list_static.tdl', sourceFile);
        manager.indexScope(fileScope);

        const fnScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'function:listandstaticfn');
        expect(fnScope).toBeDefined();
        expect(manager.resolveVariable('RunCount', fnScope!)?.dataType).toBe('Number');
        expect(manager.resolveVariable('SelectedIds', fnScope!)?.dataType).toBe('String');
    });

    it('should parse and index Field-level Modifies and standalone/Compound Variable definitions with Repeat and Persistent', () => {
        const manager = createTestScopeManager();
        const tdl = `[Variable: GlobalToggle]
    Type       : Logical
    Persistent : Yes
    Default    : No

[Variable: InvoiceCompoundVar]
    Repeat   : Yes
    Variable : ItemName : String
    Variable : ItemQty  : Number

[Field: ToggleInput]
    Modifies : GlobalToggle
    Variable : FieldLocalVar : String`;
        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///compound_var.tdl', sourceFile);
        manager.indexScope(fileScope);

        const compoundScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'variable:invoicecompoundvar');
        expect(compoundScope).toBeDefined();
        expect(manager.resolveVariable('ItemName', compoundScope!)?.dataType).toBe('String');
        expect(manager.resolveVariable('ItemQty', compoundScope!)?.dataType).toBe('Number');

        const fieldScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'field:toggleinput');
        expect(fieldScope).toBeDefined();
        expect(manager.resolveVariable('FieldLocalVar', fieldScope!)?.dataType).toBe('String');
    });

    it('should shadow project System variables with narrower Report or Function scope declarations', () => {
        const manager = createTestScopeManager();
        const tdl = `[System: Variables]
    SharedCounter : Number : 100

[Report: ShadowReport]
    Variable : SharedCounter : String : "ReportScope"

[Function: InnerShadowFn]
    Variable : SharedCounter : Logical : Yes`;
        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///shadowing.tdl', sourceFile);
        manager.indexScope(fileScope);

        const reportScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'report:shadowreport');
        const fnScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'function:innershadowfn');

        expect(manager.resolveVariable('SharedCounter', fileScope)?.uri).toBe('file:///shadowing.tdl');
        expect(manager.resolveVariable('SharedCounter', reportScope!)?.dataType).toBe('String');
        expect(manager.resolveVariable('SharedCounter', fnScope!)?.dataType).toBe('Logical');
    });
});
