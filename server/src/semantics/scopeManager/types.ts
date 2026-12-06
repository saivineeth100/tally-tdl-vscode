import { SymbolInfo, SymbolKind, FunctionSymbol, VariableSymbol, FormulaSymbol, DefinitionSymbol, ActionSymbol, AttributeSymbol, SchemaSymbol, UdfSymbol, TDLSchemaProperty } from 'tally-tdl-shared';
import { SemanticTokenTypes, SymbolKind as LSPSymbolKind } from 'vscode-languageserver';
import { normalizeTypeName } from '../../utils/normalizeUtils';

/**
 * Types of scopes in TDL
 */
export enum ScopeKind {
    Global = 'Global',       // Metadata (System definitions)
    Project = 'Project',     // User defined global definitions (Collection, Report, etc.)
    Workspace = 'Workspace', // Loose workspace files
    File = 'File',           // File-level definitions (if any explicit local scope exists)
    Definition = 'Definition', // Inside a definition ([Report: ...])
    Function = 'Function',   // Function specific scope
    Block = 'Block',         // Inside a block (e.g. Function body)
    Local = 'Local'          // Specific local context
}

import { ScopeNodeDTO, ScopeTreeDTO, PaginatedSymbolsDTO, SymbolRequestDTO, ScopeDetailsDTO, ScopeDetailVariable, ScopeDetailFormula, ScopeDetailChild, OffsetRange } from 'tally-tdl-shared';
export { ScopeNodeDTO, ScopeTreeDTO, PaginatedSymbolsDTO, SymbolRequestDTO, ScopeDetailsDTO, ScopeDetailVariable, ScopeDetailFormula, ScopeDetailChild, OffsetRange };
import { ReferenceIndex } from '../symbols/referenceIndex';
/**
 * Represents a scope in the symbol hierarchy
 */
export interface BaseScope {
    id: string;
    kind: ScopeKind;
    parent?: Scope;
    childScopes: Scope[];
    variables: Map<string, VariableSymbol>;
    formulas: Map<string, FormulaSymbol>;
    range?: OffsetRange;
    uri?: string;
}

export interface ObjectExtensionContribution {
    targetObjectName: string; // normalized object name
    originalObjectName: string;
    uri: string;
    isModifier: boolean;
    modifierKind?: '#' | '!' | '*';
    storages: Map<string, TDLSchemaProperty>;
    collections: Map<string, { targetObject: string; prop: TDLSchemaProperty }>;
    methods: Map<string, FormulaSymbol>;
    variables: Map<string, VariableSymbol>;
    uses: Set<string>;
    deletedMembers: Set<string>;
}

export interface GlobalScope extends BaseScope {
    kind: ScopeKind.Global;
    functions: Map<string, FunctionSymbol>;
    actions: Map<string, ActionSymbol>;
    attributes: Map<string, Map<string, AttributeSymbol>>; // Outer key: definitionType (e.g. 'Field'), Inner key: attribute name
    schemas: Map<string, SchemaSymbol>;
    schemaAliases?: Map<string, string>; // Normalized alias -> normalized canonical schema key
    definitions: Map<string, Map<string, DefinitionSymbol>>; // Outer key: definitionType (e.g. 'Form'), Inner key: name
    udfs: Map<string, UdfSymbol>;
    systemItems: Map<string, Map<string, SymbolInfo>>;

    interchangeableTypesMap: Map<string, string>;
    interchangeableAttributesMap: Map<string, string>;
    interchangeableTypesAliasesMap: Map<string, string[]>;
    referenceIndex: ReferenceIndex;
}


export interface ProjectScope extends BaseScope {
    kind: ScopeKind.Project;
    functions: Map<string, FunctionSymbol>;
    udfs: Map<string, UdfSymbol>;
    systemItems: Map<string, Map<string, SymbolInfo>>;
    schemas: Map<string, SchemaSymbol>;
    schemaAliases: Map<string, string>;
    objectExtensions: Map<string, ObjectExtensionContribution[]>;
    referenceIndex: ReferenceIndex;
}

export interface WorkspaceScope extends BaseScope {
    kind: ScopeKind.Workspace;
    referenceIndex: ReferenceIndex;
}

export interface FileScope extends BaseScope {
    kind: ScopeKind.File;
}

export interface LocalContextOverride {
    accessName?: string;
    objectScope?: string;
    parentObjectScope?: string;
    objectExScope?: string;
    targetObjectScope?: string;
    collectionScope?: string;
    tableCollection?: string;
    storageName?: string;
    repeatBindings?: Map<string, string>;
}

export interface SnapshotAttributeRecord {
    name: string;
    rawValue: string;
    modifierKind?: 'add' | 'replace' | 'delete' | 'change' | 'local';
    targetType?: string;
    targetName?: string;
    positionModifier?: string;
    positionReference?: string;
    values?: string[];
    start?: number;
    end?: number;
}

export interface ExtendedModifierContributor {
    targetDefinitionId: string;
    modifierKind: '#' | '*' | '!' | 'Option' | 'Switch' | 'Local';
    uri: string;
    range: OffsetRange;
    condition?: string;
    sourceDefinitionId?: string;
    targetName?: string;
    summary?: string;
}

export interface DefinitionScope extends BaseScope {
    kind: ScopeKind.Definition;
    definition?: DefinitionSymbol;
    structuralChildren: Map<string, Set<string>>;
    uses: Set<string>;
    accessName?: string;
    objectScope?: string;
    parentObjectScope?: string;
    objectExScope?: string;
    targetObjectScope?: string;
    collectionScope?: string;
    sourceCollections?: string[];
    walkPaths?: string[];
    walkExCollections?: string[];
    tableCollection?: string;
    storageName?: string;
    repeatBindings?: Map<string, string>;
    explodeTargets?: string[];
    localContextOverrides?: Map<string, LocalContextOverride>;
    computedFields?: Set<string>;
    fetchedFields?: Set<string>;
}

export interface FunctionScope extends BaseScope {
    kind: ScopeKind.Function;
    definition?: DefinitionSymbol;
    objectScope?: string;
    collectionScope?: string;
}

export interface BlockScope extends BaseScope {
    kind: ScopeKind.Block;
}

export interface LocalScope extends BaseScope {
    kind: ScopeKind.Local;
}

export type Scope = GlobalScope | ProjectScope | WorkspaceScope | FileScope | DefinitionScope | FunctionScope | BlockScope | LocalScope;

export function hasDefinitions(scope: Scope): scope is GlobalScope {
    return scope.kind === ScopeKind.Global;
}

export function hasFunctionsAndActions(scope: Scope): scope is GlobalScope {
    return scope.kind === ScopeKind.Global;
}

export function hasAttributes(scope: Scope): scope is GlobalScope {
    return scope.kind === ScopeKind.Global;
}

export function hasSchemas(scope: Scope): scope is GlobalScope {
    return scope.kind === ScopeKind.Global;
}


export interface ModifierContribution {
    targetDefinitionId: string;
    modifierKind: '#' | '!' | '*';
    uri: string;
    range: OffsetRange;
    scope: Scope;
    order: number;
    deletedChildren?: Map<string, Set<string>>;
    replacedChildren?: Map<string, Map<string, string>>;
}

export const SYSTEM_DEFINITION_NAMES = [
    'Aggregate Query Map',
    'Error Names',
    'Event',
    'Events',
    'Form Keys',
    'Formula',
    'Formulae',
    'Formulas',
    'Include',
    'Menu Keys',
    'Platform',
    'TDL Name',
    'TDL Names',
    'UDF',
    'UDI',
    'UDT',
    'Variable',
    'Variables',
];

export const SYSTEM_DEFINITION_NAMES_LOWER = SYSTEM_DEFINITION_NAMES.map(name => normalizeTypeName(name));

/**
 * System subtypes (`0x01` Formula, `0x02` Variable) that permit `#` modify / `*` reinitialize header modifiers
 * (`tdl_lexer_and_scilexer_guide.md` §5.1).
 */
export const SYSTEM_MODIFIABLE_SUBTYPES: ReadonlySet<string> = new Set([
    'formula',
    'formulae',
    'formulas',
    'variable',
    'variables',
]);

/** System-scope event keywords (`0x0F–0x18` in `tdl_lexer_and_scilexer_guide.md` §6.4). */
export const SYSTEM_SCOPE_EVENTS: ReadonlySet<string> = new Set([
    'systemstart',
    'systemend',
    'loadcompany',
    'closecompany',
    'timer',
    'natlangquery',
    'beforedeleteobject',
    'afterdeleteobject',
    'beforecancelobject',
    'aftercancelobject',
]);

/** UI / object-scoped `On:` event keywords (`0x01–0x0E` and aliases). */
export const ALLOWED_ON_EVENTS_BY_DEF: Record<string, ReadonlySet<string>> = {
    report: new Set(['beforeprint', 'afterprint', 'print', 'beforeexport', 'exportobject', 'afterexport', 'load', 'close', 'endreport']),
    form: new Set(['formaccept', 'accept', 'reject', 'beforeprint', 'afterprint', 'print', 'beforeexport', 'exportobject', 'afterexport', 'load', 'close', 'focus']),
    part: new Set(['focus', 'beforeprint', 'afterprint', 'print', 'beforeexport', 'exportobject', 'afterexport', 'load', 'close']),
    line: new Set(['focus', 'load', 'accept']),
    field: new Set(['focus', 'accept']),
    button: new Set(['focus', 'accept']),
    key: new Set(['focus', 'accept']),
    menu: new Set(['focus', 'load', 'close', 'accept']),
    importfile: new Set(['startimport', 'importobject', 'afterimportobject', 'endimport']),
    importobject: new Set(['startimport', 'importobject', 'afterimportobject', 'endimport']),
};

export const KNOWN_TDL_EVENTS: ReadonlySet<string> = new Set([
    ...SYSTEM_SCOPE_EVENTS,
    ...Object.values(ALLOWED_ON_EVENTS_BY_DEF).flatMap(set => Array.from(set)),
]);

/**
 * Helper to map TDL definition type string to SymbolKind
 */
export function definitionTypeToSymbolKind(defType: string, manager?: any): SymbolKind {
    const normalizedType = normalizeTypeName(defType);
    let canonicalType = normalizedType;
    if (manager && typeof manager.getCanonicalTypeName === 'function') {
        canonicalType = manager.getCanonicalTypeName(normalizedType);
    }
    return Direct(canonicalType);
}


function Direct(defType: string): SymbolKind {
    switch (defType) {
        case 'collection': return SymbolKind.Collection;
        case 'report': return SymbolKind.Report;
        case 'field': return SymbolKind.Field;
        case 'form': return SymbolKind.Form;
        case 'part': return SymbolKind.Part;
        case 'line': return SymbolKind.Line;
        case 'menu': return SymbolKind.Menu;
        case 'function': return SymbolKind.Function;
        case 'button': return SymbolKind.Button;
        case 'key': return SymbolKind.Key;
        case 'border': return SymbolKind.Border;
        case 'style': return SymbolKind.Style;
        case 'color': return SymbolKind.Color;
        case 'colour': return SymbolKind.Color;
        case 'cominterface': return SymbolKind.COMInterface;
        case 'exchange': return SymbolKind.Exchange;
        case 'explodeowner': return SymbolKind.ExplodeOwner;
        case 'import': return SymbolKind.Unknown; // Import is special
        case 'importfile': return SymbolKind.ImportFile;
        case 'importobject': return SymbolKind.ImportObject;
        case 'include': return SymbolKind.Include;
        case 'keyvaluemap': return SymbolKind.KeyValueMap;
        case 'nameset': return SymbolKind.NameSet;
        case 'notification': return SymbolKind.Notification;
        case 'object': return SymbolKind.Object;
        case 'objectmap': return SymbolKind.ObjectMap;
        case 'progressbar': return SymbolKind.ProgressBar;
        case 'querybox': return SymbolKind.QueryBox;
        case 'recon': return SymbolKind.Recon;
        case 'resource': return SymbolKind.Resource;
        case 'ruleset': return SymbolKind.Ruleset;
        case 'table': return SymbolKind.Table;
        case 'theme': return SymbolKind.Theme;
        case 'watermark': return SymbolKind.Watermark;
        case 'udf': return SymbolKind.UDF;
        case 'variable': return SymbolKind.Variable;
        case 'variables': return SymbolKind.Variable;
        case 'formula': return SymbolKind.Formula;
        case 'formulae': return SymbolKind.Formula;
        case 'formulas': return SymbolKind.Formula;
        case 'system': return SymbolKind.System;
        default: return SymbolKind.Unknown;
    }
}

/**
 * Helper to map Symbol Info to Semantic Token Type
 */
export function getSemanticTypeFromSymbol(symbol: SymbolInfo): string {
    switch (symbol.kind) {
        case SymbolKind.Collection:
        case SymbolKind.Report:
        case SymbolKind.Field:
        case SymbolKind.Form:
        case SymbolKind.Part:
        case SymbolKind.Line:
        case SymbolKind.Menu:
        case SymbolKind.Button:
        case SymbolKind.Key:
        case SymbolKind.Border:
        case SymbolKind.Style:
        case SymbolKind.Color:
        case SymbolKind.COMInterface:
        case SymbolKind.Object:
        case SymbolKind.Exchange:
        case SymbolKind.ExplodeOwner:
        case SymbolKind.ImportFile:
        case SymbolKind.ImportObject:
        case SymbolKind.Include:
        case SymbolKind.KeyValueMap:
        case SymbolKind.NameSet:
        case SymbolKind.Notification:
        case SymbolKind.ObjectMap:
        case SymbolKind.ProgressBar:
        case SymbolKind.QueryBox:
        case SymbolKind.Recon:
        case SymbolKind.Resource:
        case SymbolKind.Ruleset:
        case SymbolKind.System:
        case SymbolKind.Table:
        case SymbolKind.Theme:
        case SymbolKind.Watermark:
            return SemanticTokenTypes.class;
        case SymbolKind.Function: return SemanticTokenTypes.function;
        case SymbolKind.UDF: return SemanticTokenTypes.property;
        case SymbolKind.Variable:
        case SymbolKind.Formula:
            return SemanticTokenTypes.variable;
        default: return SemanticTokenTypes.variable;
    }
}

/**
 * Canonical mapping from internal SymbolKind to LSP SymbolKind.
 * All features should use this instead of maintaining separate switch statements.
 */
export function symbolKindToLSPSymbolKind(kind: SymbolKind): LSPSymbolKind {
    switch (kind) {
        case SymbolKind.Collection: return LSPSymbolKind.Array;
        case SymbolKind.Report: return LSPSymbolKind.Class;
        case SymbolKind.Form: return LSPSymbolKind.Interface;
        case SymbolKind.Part: return LSPSymbolKind.Struct;
        case SymbolKind.Line: return LSPSymbolKind.Constructor;
        case SymbolKind.Field: return LSPSymbolKind.Field;
        case SymbolKind.Menu: return LSPSymbolKind.Enum;
        case SymbolKind.Button: return LSPSymbolKind.Event;
        case SymbolKind.Key: return LSPSymbolKind.Key;
        case SymbolKind.Border: return LSPSymbolKind.Object;
        case SymbolKind.Style: return LSPSymbolKind.Object;
        case SymbolKind.Color: return LSPSymbolKind.Constant;
        case SymbolKind.Function: return LSPSymbolKind.Function;
        case SymbolKind.UDF: return LSPSymbolKind.Property;
        case SymbolKind.Variable: return LSPSymbolKind.Variable;
        case SymbolKind.Object:
        case SymbolKind.COMInterface:
        case SymbolKind.Exchange:
        case SymbolKind.ExplodeOwner:
        case SymbolKind.ImportFile:
        case SymbolKind.ImportObject:
        case SymbolKind.Include:
        case SymbolKind.KeyValueMap:
        case SymbolKind.NameSet:
        case SymbolKind.Notification:
        case SymbolKind.ObjectMap:
        case SymbolKind.ProgressBar:
        case SymbolKind.QueryBox:
        case SymbolKind.Recon:
        case SymbolKind.Resource:
        case SymbolKind.Ruleset:
        case SymbolKind.System:
        case SymbolKind.Table:
        case SymbolKind.Theme:
        case SymbolKind.Watermark:
            return LSPSymbolKind.Class;
        default: return LSPSymbolKind.Object;
    }
}

