import { describe, it, expect, beforeEach } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { ScopeManager, ScopeKind, DefinitionScope } from '../../semantics/scopeManager';
import { ScopeViewerService } from '../../semantics/scopeManager/scopeViewerService';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { Parser } from '../../core/parser/parser';
import { Lexer } from '../../core/lexer/lexer';
import { SchemaSymbol, SymbolKind } from 'tally-tdl-shared';

describe('ScopeViewerService', () => {
    let manager: ScopeManager;
    let viewer: ScopeViewerService;

    beforeEach(() => {
                manager = new ScopeManager();
        
        // Mock structural relationships needed for these tests
        manager.globalScope.interchangeableAttributesMap.set('form', 'form');
        manager.globalScope.interchangeableAttributesMap.set('part', 'part');
        manager.globalScope.interchangeableAttributesMap.set('line', 'line');
        manager.globalScope.interchangeableAttributesMap.set('field', 'field');
        
        viewer = new ScopeViewerService(manager);
    });

    it('should include structural children as actual nodes in the tree', () => {
        const sourceCode = `
[Report: MyReport]
    Form: MyForm

[Form: MyForm]
    Part: MyPart

[Part: MyPart]
        `;

        const parser = new Parser(sourceCode);
        const ast = parser.parse();

        const fileScope = buildFileScope(manager, 'test.tdl', ast);
        manager.indexScope(fileScope);

        const serialized = viewer.getScopeNode('Report:MyReport');
        expect(serialized).toBeDefined();
        
        // Fetch children
        const children = viewer.getScopeChildren('Report:MyReport');

        // Should have "Structural Hierarchy" child
        const structuralFolder = children.find(c => c.kind === 'Structural Hierarchy');
        expect(structuralFolder).toBeDefined();

        // Structural Hierarchy should contain "Form:MyForm"
        const formNode = structuralFolder!.children.find(c => c.id.toLowerCase() === 'form:myform');
        expect(formNode).toBeDefined();
        
        // And if we get Form:MyForm directly, it should have "Part:MyPart"
        const formChildren = viewer.getScopeChildren('Form:MyForm');
        const formStructural = formChildren.find(c => c.kind === 'Structural Hierarchy');
        expect(formStructural).toBeDefined();
        
        const partNode = formStructural!.children.find(c => c.id.toLowerCase() === 'part:mypart');
        expect(partNode).toBeDefined();
    });

    it('should include structural children for global definitions', () => {
        // Simulate a Base TDL cache load where definitions are in the fileMap but shifted to globalScope definitions
        const sourceCode = `
[Report: BaseReport]
    Form: BaseForm

[Form: BaseForm]
        `;

        const parser = new Parser(sourceCode);
        const ast = parser.parse();

        const fileScope = buildFileScope(manager, 'base.tdl', ast);
        manager.indexScope(fileScope);

        // In the real system, buildVersionCache moves the definitions to globalScope
        for (const [defType, defMap] of manager.scopeIndex.entries()) {
            let globalDefMap = manager.globalScope.definitions.get(defType);
            if (!globalDefMap) {
                globalDefMap = new Map();
                manager.globalScope.definitions.set(defType, globalDefMap);
            }
            for (const [name, syms] of defMap.entries()) {
                for (const sym of syms) {
                    if (sym.kind === ScopeKind.Definition) {
                        const ds = sym as DefinitionScope;
                        if (ds.definition) {
                            globalDefMap.set(name, ds.definition);
                        }
                    }
                }
            }
        }
        manager.scopeIndex.clear();

        // And the UI requests it!
        const reportScope = manager.getScopeById('Report:BaseReport');
        expect(reportScope).toBeDefined();

        const children = viewer.getScopeChildren('Report:BaseReport');

        // Should have "Structural Hierarchy" child
        const structuralFolder = children.find(c => c.kind === 'Structural Hierarchy');
        expect(structuralFolder).toBeDefined();
        expect(structuralFolder!._childrenLoaded).toBe(true);
        
        // Structural Hierarchy should contain "Form:BaseForm"
        const formNode = structuralFolder!.children.find(c => c.id.toLowerCase() === 'form:baseform');
        expect(formNode).toBeDefined();
    });

    it('should include Use definitions and structural parents correctly', () => {
        const sourceCode = `
[Report: A]
    Use: B

[Report: B]

[Form: MyForm]
    Part: MyPart

[Part: MyPart]
        `;

        const parser = new Parser(sourceCode);
        const ast = parser.parse();
        const fileScope = buildFileScope(manager, 'use_test.tdl', ast);
        manager.indexScope(fileScope);

        const reportA = viewer.getScopeNode('Report:A');
        expect(reportA!.usedDefinitions).toBeDefined();
        expect(reportA!.usedDefinitions).toContain('report:b');

        const partNode = viewer.getScopeNode('Part:MyPart');
        expect(partNode!.structuralParents).toBeDefined();
        expect(partNode!.structuralParents).toContain('form:myform');
    });

    it('should return comprehensive scope details for a Report definition', () => {
        const sourceCode = `
[Report: SalesReport]
    Form: SalesForm
    Variable: SVCompany : String
    Variable: ReportTotal : Number
    Local Formula: CalcTotal : 100 + 200
    Use: BaseReport

[Form: SalesForm]
    Part: SalesPart

[Part: SalesPart]
    Line: SalesLine

[Line: SalesLine]
    Field: SalesField

[Field: SalesField]
    Set as: "Hello"
        `;

        const parser = new Parser(sourceCode);
        const ast = parser.parse();
        const fileScope = buildFileScope(manager, 'report_details_test.tdl', ast);
        manager.indexScope(fileScope);

        const details = viewer.getScopeDetails('Report:SalesReport');
        expect(details).toBeDefined();
        expect(details!.name).toBe('SalesReport');
        expect(details!.definitionType).toBe('Report');
        expect(details!.kind).toBe(ScopeKind.Definition);

        // Variables
        expect(details!.variables).toBeDefined();
        expect(details!.variables.length).toBe(2);
        const varNames = details!.variables.map(v => v.name.toLowerCase());
        expect(varNames).toContain('svcompany');
        expect(varNames).toContain('reporttotal');

        // Formulas
        expect(details!.formulas).toBeDefined();
        expect(details!.formulas.length).toBe(1);
        expect(details!.formulas[0].name.toLowerCase()).toBe('calctotal');

        // Structural children grouped by type
        expect(details!.childrenByType).toBeDefined();
        expect(details!.childrenByType['Form']).toBeDefined();
        expect(details!.childrenByType['Form'].length).toBe(1);
        expect(details!.childrenByType['Form'][0].name).toBe('SalesForm');

        // Uses
        expect(details!.usedDefinitions).toBeDefined();
        expect(details!.usedDefinitions).toContain('report:basereport');
    });

    it('should return scope details for a Field definition', () => {
        const sourceCode = `
[Field: CustomField]
    Set as: "Sample Value"
    Variable: FieldVar : Logical
        `;

        const parser = new Parser(sourceCode);
        const ast = parser.parse();
        const fileScope = buildFileScope(manager, 'field_details_test.tdl', ast);
        manager.indexScope(fileScope);

        const details = viewer.getScopeDetails('Field:CustomField');
        expect(details).toBeDefined();
        expect(details!.name).toBe('CustomField');
        expect(details!.definitionType).toBe('Field');
        expect(details!.variables.length).toBe(1);
        expect(details!.variables[0].name.toLowerCase()).toBe('fieldvar');
    });

    it('should invalidate sorted cache on scopeVersion updates and honor pagination limit without clamping to totalCount', () => {
        const firstTdl = `[Report: AlphaRep]\n[Report: BetaRep]`;
        buildFileScope(manager, 'file:///p1.tdl', new Parser(firstTdl).parse());

        const page1 = viewer.getSymbolsPaginated('project', 'Report', 1, 1);
        expect(page1.totalCount).toBe(2);
        expect(page1.symbols).toHaveLength(1);
        expect(page1.symbols[0].name).toBe('AlphaRep');

        const secondTdl = `[Report: AaaFirstRep]`;
        buildFileScope(manager, 'file:///p2.tdl', new Parser(secondTdl).parse());

        const updatedPage1 = viewer.getSymbolsPaginated('project', 'Report', 1, 1);
        expect(updatedPage1.totalCount).toBe(3);
        expect(updatedPage1.symbols).toHaveLength(1);
        expect(updatedPage1.symbols[0].name).toBe('AaaFirstRep');
    });

    it('should extract Menu routing edges and Form Sub Form first-slot edges in active hierarchy', () => {
        manager.globalScope.interchangeableAttributesMap.set('menu', 'menu');
        manager.globalScope.interchangeableAttributesMap.set('report', 'report');
        manager.globalScope.interchangeableAttributesMap.set('subform', 'form');

        const tdl = [
            '[Menu: MainMenu]',
            '    Item: Sales Register : Display : SalesRegisterRep',
            '',
            '[Report: SalesRegisterRep]',
            '    Form: SalesRegForm',
            '',
            '[Form: SalesRegForm]',
            '    Part: MainPart',
            '    Sub Form: ChildConfigForm : ##ShowConfig',
            '',
            '[Form: ChildConfigForm]',
            '    Part: ConfigPart'
        ].join('\n');

        const doc = TextDocument.create('file:///nav.tdl', 'tdl', 1, tdl);
        const sf = new Parser(tdl).parse();
        buildFileScope(manager, 'file:///nav.tdl', sf);

        const menuOffset = doc.offsetAt({ line: 0, character: 3 });
        const menuHierarchy = viewer.getActiveHierarchy(sf, 'file:///nav.tdl', menuOffset, 'downstream');
        expect(menuHierarchy.enclosingDef?.id).toBe('menu:mainmenu');
        expect(menuHierarchy.structural.some(n => n.id.toLowerCase() === 'report:salesregisterrep')).toBe(true);

        const formOffset = doc.offsetAt({ line: 6, character: 3 });
        const formHierarchy = viewer.getActiveHierarchy(sf, 'file:///nav.tdl', formOffset, 'downstream');
        expect(formHierarchy.enclosingDef?.id).toBe('form:salesregform');
        expect(formHierarchy.structural.some(n => n.id.toLowerCase() === 'form:childconfigform')).toBe(true);
    });

    it('should compute effective merged attributes across Use, #Modifier, and Local overrides', () => {
        const baseTdl = [
            '[Report: BaseRpt]',
            '    Title: "Base Title"',
            '    Form: OldForm',
            '    Local: Field: F1 : Set as : "A"'
        ].join('\n');
        const projTdl = [
            '[Report: MyChildRpt]',
            '    Use: Report:BaseRpt',
            '    Replace: Form: NewForm',
            '',
            '[#Report: MyChildRpt]',
            '    Delete: Local',
            '    Add: Variable: MyVar : String'
        ].join('\n');

        const baseSf = new Parser(baseTdl).parse();
        const projSf = new Parser(projTdl).parse();
        const asts = new Map([
            ['basetdl://base/7.0/base.tdl', baseSf],
            ['file:///child.tdl', projSf]
        ]);
        buildFileScope(manager, 'basetdl://base/7.0/base.tdl', baseSf);
        buildFileScope(manager, 'file:///child.tdl', projSf);

        const effective = viewer.getEffectiveDefinition('Report:MyChildRpt', uri => asts.get(uri));
        expect(effective).toBeDefined();
        const formAttr = effective!.attributes.find(a => a.name.toLowerCase() === 'form');
        expect(formAttr?.finalValues).toEqual(['NewForm']);
        expect(formAttr?.history.some(h => h.action === 'replace')).toBe(true);

        const varAttr = effective!.attributes.find(a => a.name.toLowerCase() === 'variable');
        expect(varAttr?.status).toBe('modifier');
        expect(varAttr?.finalValues).toEqual(['MyVar', 'String']);
    });

    it('should search nested schema properties safely even on cyclic schema references', () => {
        const voucherSchema: SchemaSymbol = {
            name: 'Voucher',
            kind: SymbolKind.Object,
            definitionType: 'Object',
            isPrimary: true,
            uri: 'basetdl://schema/Voucher',
            start: 0,
            end: 0,
            properties: new Map([['date', { Name: 'Date', IsComplex: false, IsRepeated: false, DataType: 'Date' }]]),
            complexProperties: new Map([['allledgerentries', 'LedgerEntry']])
        };
        const ledgerEntrySchema: SchemaSymbol = {
            name: 'LedgerEntry',
            kind: SymbolKind.Object,
            definitionType: 'Object',
            isPrimary: false,
            uri: 'basetdl://schema/LedgerEntry',
            start: 0,
            end: 0,
            properties: new Map([['amount', { Name: 'Amount', IsComplex: false, IsRepeated: false, DataType: 'Amount' }]]),
            complexProperties: new Map([['parentvoucher', 'Voucher']])
        };
        manager.globalScope.schemas.set('voucher', voucherSchema);
        manager.globalScope.schemas.set('ledgerentry', ledgerEntrySchema);
        manager.scopeVersion++;

        const nestedMatches = viewer.getSymbolsPaginated('global', 'Schema_Voucher', 1, 50, 'Amount');
        expect(nestedMatches.symbols.some(s => s.name === 'Voucher')).toBe(true);

        const props = viewer.getSchemaPropertiesPaginated('LedgerEntry', 1, 50, 'Amount');
        expect(props.totalCount).toBe(1);
        expect(props.items[0].name).toBe('Amount');

        const searchRes = viewer.searchExplorer('Amount', ['schemas']);
        const schemaGroup = searchRes.groups.find(g => g.category === 'schemas');
        expect(schemaGroup).toBeDefined();
        expect(schemaGroup!.items.some(i => i.name === 'LedgerEntry')).toBe(true);

        const primaryRes = viewer.getSymbolsPaginated('global', 'PrimarySchemas', 1, 50);
        expect(primaryRes.symbols.some(s => s.name === 'Voucher')).toBe(true);
        expect(primaryRes.symbols.some(s => s.name === 'LedgerEntry')).toBe(false);
    });

    it('synthesizes Base TDL attributes and preview from symbol/scope tree when no AST source exists', () => {
        const tdl = [
            '[Part: SynthPart]',
            '    Object: Ledger',
            '    Collection: LedgersColl',
            '    Line: SynthLine',
            '    Repeat: SynthLine : LedgersColl',
            '',
            '[Line: SynthLine]',
            '    Field: SynthFld'
        ].join('\n');

        buildFileScope(manager, 'basetdl://base/7.0/synth.tdl', new Parser(tdl).parse());
        manager.fileMap.clear();

        const preview = viewer.getBaseTdlPreview('Part:SynthPart');
        expect(preview).toContain('Object : Ledger');
        expect(preview).toContain('Collection : LedgersColl');
        expect(preview).toContain('Repeat : synthline : LedgersColl');

        const details = viewer.getScopeDetails('Part:SynthPart');
        expect(details?.rawAttributes?.some(a => a.name === 'Object' && a.values?.includes('Ledger'))).toBe(true);
        expect(details?.rawAttributes?.some(a => a.name === 'Collection' && a.values?.includes('LedgersColl'))).toBe(true);

        const effective = viewer.getEffectiveDefinition('Part:SynthPart');
        expect(effective?.baseSourceAvailable).toBe(false);
        expect(effective?.attributes.some(a => a.name === 'Object' && a.finalValues.includes('Ledger'))).toBe(true);
    });
});

