/**
 * Verification tests covering all documented TDL definition types and all 12 [System: *] subtypes
 * across Parser, SymbolKind mapping, LSP SymbolKind conversion, and ScopeBuilder indexing.
 */
import { describe, it, expect } from 'vitest';
import { SymbolKind } from 'tally-tdl-shared';
import { SymbolKind as LSPSymbolKind, SemanticTokenTypes } from 'vscode-languageserver';
import { Parser } from '../../core/parser/parser';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import {
    definitionTypeToSymbolKind,
    getSemanticTypeFromSymbol,
    symbolKindToLSPSymbolKind,
    SYSTEM_DEFINITION_NAMES,
    SYSTEM_DEFINITION_NAMES_LOWER,
} from '../../semantics/scopeManager/types';
import { createTestScopeManager } from '../test-setup';

describe('TDL Definitions & System Subtypes Coverage', () => {
    const DEFINITION_EXPECTATIONS: Array<{
        tdlType: string;
        expectedKind: SymbolKind;
        expectedLspKind: LSPSymbolKind;
        expectedSemanticType: string;
    }> = [
        { tdlType: 'Border', expectedKind: SymbolKind.Border, expectedLspKind: LSPSymbolKind.Object, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Button', expectedKind: SymbolKind.Button, expectedLspKind: LSPSymbolKind.Event, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Collection', expectedKind: SymbolKind.Collection, expectedLspKind: LSPSymbolKind.Array, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Color', expectedKind: SymbolKind.Color, expectedLspKind: LSPSymbolKind.Constant, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'COM Interface', expectedKind: SymbolKind.COMInterface, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Exchange', expectedKind: SymbolKind.Exchange, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'ExplodeOwner', expectedKind: SymbolKind.ExplodeOwner, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Field', expectedKind: SymbolKind.Field, expectedLspKind: LSPSymbolKind.Field, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Form', expectedKind: SymbolKind.Form, expectedLspKind: LSPSymbolKind.Interface, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Function', expectedKind: SymbolKind.Function, expectedLspKind: LSPSymbolKind.Function, expectedSemanticType: SemanticTokenTypes.function },
        { tdlType: 'Import File', expectedKind: SymbolKind.ImportFile, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Import Object', expectedKind: SymbolKind.ImportObject, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Include', expectedKind: SymbolKind.Include, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Key', expectedKind: SymbolKind.Button, expectedLspKind: LSPSymbolKind.Event, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Key Value Map', expectedKind: SymbolKind.KeyValueMap, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Line', expectedKind: SymbolKind.Line, expectedLspKind: LSPSymbolKind.Constructor, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Menu', expectedKind: SymbolKind.Menu, expectedLspKind: LSPSymbolKind.Enum, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Name Set', expectedKind: SymbolKind.NameSet, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Notification', expectedKind: SymbolKind.Notification, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Object', expectedKind: SymbolKind.Object, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Object Map', expectedKind: SymbolKind.ObjectMap, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Part', expectedKind: SymbolKind.Part, expectedLspKind: LSPSymbolKind.Struct, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Progress Bar', expectedKind: SymbolKind.ProgressBar, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'QueryBox', expectedKind: SymbolKind.QueryBox, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Recon', expectedKind: SymbolKind.Recon, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Report', expectedKind: SymbolKind.Report, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Resource', expectedKind: SymbolKind.Resource, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Rule Set', expectedKind: SymbolKind.Ruleset, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Style', expectedKind: SymbolKind.Style, expectedLspKind: LSPSymbolKind.Object, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'System', expectedKind: SymbolKind.System, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Table', expectedKind: SymbolKind.Collection, expectedLspKind: LSPSymbolKind.Array, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Theme', expectedKind: SymbolKind.Theme, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
        { tdlType: 'Variable', expectedKind: SymbolKind.Variable, expectedLspKind: LSPSymbolKind.Variable, expectedSemanticType: SemanticTokenTypes.variable },
        { tdlType: 'Watermark', expectedKind: SymbolKind.Watermark, expectedLspKind: LSPSymbolKind.Class, expectedSemanticType: SemanticTokenTypes.class },
    ];

    it('maps every documented definition type across SymbolKind, LSP SymbolKind, and SemanticTokenType', () => {
        const manager = createTestScopeManager();

        // Standalone Key and Table without manager canonicalization map directly
        expect(definitionTypeToSymbolKind('Key')).toBe(SymbolKind.Key);
        expect(symbolKindToLSPSymbolKind(SymbolKind.Key)).toBe(LSPSymbolKind.Key);
        expect(definitionTypeToSymbolKind('Table')).toBe(SymbolKind.Table);
        expect(symbolKindToLSPSymbolKind(SymbolKind.Table)).toBe(LSPSymbolKind.Class);

        for (const entry of DEFINITION_EXPECTATIONS) {
            const mappedKind = definitionTypeToSymbolKind(entry.tdlType, manager);
            expect(mappedKind).toBe(entry.expectedKind);
            expect(symbolKindToLSPSymbolKind(mappedKind)).toBe(entry.expectedLspKind);
            expect(
                getSemanticTypeFromSymbol({
                    name: 'Sample',
                    kind: mappedKind,
                    uri: 'file:///sample.tdl',
                    start: 0,
                    end: 10,
                    definitionType: entry.tdlType,
                })
            ).toBe(entry.expectedSemanticType);
        }
    });

    it('parses and indexes all documented top-level definitions in ScopeBuilder', () => {
        const manager = createTestScopeManager();
        const nonSystemDefs = DEFINITION_EXPECTATIONS.filter(d => d.tdlType !== 'System');
        const tdl = nonSystemDefs
            .map((d, idx) => `[${d.tdlType}: Def_${idx}]`)
            .join('\n');

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);
        expect(sourceFile.definitions).toHaveLength(nonSystemDefs.length);

        const fileScope = buildFileScope(manager, 'file:///all_defs.tdl', sourceFile);
        manager.indexScope(fileScope);

        for (let idx = 0; idx < nonSystemDefs.length; idx++) {
            const entry = nonSystemDefs[idx];
            const lookupName = `def_${idx}`;
            const indexed = manager.nameIndex.get(lookupName);
            expect(indexed?.length).toBeGreaterThan(0);
            expect(indexed![0].kind).toBe(entry.expectedKind);
        }
    });

    it('exposes all 12 documented System definition sub-types and indexes their entries', () => {
        const documentedSubtypes = [
            'Include',
            'Aggregate Query Map',
            'Formula',
            'Formulae',
            'Formulas',
            'Variable',
            'Variables',
            'UDF',
            'UDI',
            'UDT',
            'TDL Name',
            'TDL Names',
            'Form Keys',
            'Menu Keys',
            'Event',
            'Events',
            'Platform',
            'Error Names',
        ];

        for (const subtype of documentedSubtypes) {
            expect(SYSTEM_DEFINITION_NAMES).toContain(subtype);
            const normalized = subtype.toLowerCase().replace(/\s+/g, '');
            expect(SYSTEM_DEFINITION_NAMES_LOWER).toContain(normalized);
        }

        const manager = createTestScopeManager();
        const tdl = `[System: Formula]
    SysF1: "Alpha"

[System: Variables]
    SysV1: Number : 10

[System: UDF]
    SysUdf1: String : 5001

[System: Events]
    AppStartEvent : Load Company : Call : OnCompanyLoad

[System: Form Keys]
    CommonFormKey : Alt + F1 : Display : HelpRep

[System: Menu Keys]
    CommonMenuKey : Alt + F2 : Menu : ToolsMenu

[System: TDL Name]
    AppTitle : "CustomApp"

[System: Platform]
    MinVersion : "3.0"

[System: Error Names]
    Err100 : "Custom Error"

[System: Include]
    HelperFile : "inc.txt"

[System: UDI]
    SysUdi1 : String : 6001

[System: UDT]
    SysUdt1 : Aggregate : 7001`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);
        expect(sourceFile.definitions).toHaveLength(12);

        const fileScope = buildFileScope(manager, 'file:///system_all.tdl', sourceFile);
        manager.indexScope(fileScope);

        expect(manager.projectScope.formulas.has('sysf1')).toBe(true);
        expect(manager.projectScope.variables.has('sysv1')).toBe(true);
        expect(manager.projectScope.udfs.has('sysudf1')).toBe(true);
        expect(manager.projectScope.systemItems.get('events')?.has('appstartevent')).toBe(true);
        expect(manager.projectScope.systemItems.get('formkeys')?.has('commonformkey')).toBe(true);
        expect(manager.projectScope.systemItems.get('menukeys')?.has('commonmenukey')).toBe(true);
        expect(manager.projectScope.systemItems.get('tdlname')?.has('apptitle')).toBe(true);
        expect(manager.projectScope.systemItems.get('platform')?.has('minversion')).toBe(true);
        expect(manager.projectScope.systemItems.get('errornames')?.has('err100')).toBe(true);
        expect(manager.projectScope.systemItems.get('include')?.has('helperfile')).toBe(true);
        expect(manager.projectScope.systemItems.get('udi')?.has('sysudi1')).toBe(true);
        expect(manager.projectScope.systemItems.get('udt')?.has('sysudt1')).toBe(true);
    });

    it('indexes prefixed System IDs (TDL Names, Platform, Error Names, Aggregate Query Map) and comma-separated Form/Menu Keys', () => {
        const manager = createTestScopeManager();
        const tdl = `[System: Form Keys]
    Keys : FrmKeyA, FrmKeyB

[System: Menu Keys]
    Key : MenuKeyA

[System: TDL Names]
    TDL Names : SysTitleId : "Title"

[System: Aggregate Query Map]
    Aggregate Query Map : StockMap : "Select *"

[System: Error Names]
    Error Names : ErrBadInput : "Bad input"`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///system_prefixed.tdl', sourceFile);
        manager.indexScope(fileScope);

        expect(manager.projectScope.systemItems.get('formkeys')?.has('frmkeya')).toBe(true);
        expect(manager.projectScope.systemItems.get('formkeys')?.has('frmkeyb')).toBe(true);
        expect(manager.projectScope.systemItems.get('menukeys')?.has('menukeya')).toBe(true);
        expect(manager.projectScope.systemItems.get('tdlnames')?.has('systitleid')).toBe(true);
        expect(manager.projectScope.systemItems.get('aggregatequerymap')?.has('stockmap')).toBe(true);
        expect(manager.projectScope.systemItems.get('errornames')?.has('errbadinput')).toBe(true);
    });
});
