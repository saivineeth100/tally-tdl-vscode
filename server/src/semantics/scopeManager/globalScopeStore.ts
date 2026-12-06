import {
    DefinitionSymbol,
    FormulaSymbol,
    FunctionSymbol,
    SchemaSymbol,
    SymbolInfo,
    UdfSymbol,
    VariableSymbol
} from 'tally-tdl-shared';
import { ReferenceIndex } from '../symbols/referenceIndex';
import {
    GlobalScope,
    ModifierContribution,
    ExtendedModifierContributor,
    ObjectExtensionContribution,
    Scope,
    ScopeKind
} from './types';

/**
 * Represents a read-only overlay loaded from an external `.bin` library cache.
 * Can be attached to either GlobalScopeStore (shared by all projects) or a specific ProjectScope.
 */
export interface ExternalLibraryLayer {
    id: string;
    definitions: Map<string, Map<string, DefinitionSymbol>>;
    scopeIndex: Map<string, Map<string, Scope[]>>;
    nameIndex: Map<string, DefinitionSymbol[]>;
    variables: Map<string, VariableSymbol>;
    formulas: Map<string, FormulaSymbol>;
    functions: Map<string, FunctionSymbol>;
    udfs: Map<string, UdfSymbol>;
    systemItems: Map<string, Map<string, SymbolInfo>>;
    schemas: Map<string, SchemaSymbol>;
    schemaAliases: Map<string, string>;
    objectExtensions: Map<string, ObjectExtensionContribution[]>;
    parentDefinitions: Map<string, Set<string>>;
    childDefinitions: Map<string, Set<string>>;
    useInheritance: Map<string, Set<string>>;
    inUseInheritance: Map<string, Set<string>>;
    modifierContributions: Map<string, ModifierContribution[]>;
    accessNames: Map<string, Set<string>>;
    explodeOwners: Map<string, Set<string>>;
    fileMap: Map<string, Scope>;
    definitionTypeLabels: Map<string, string>;
}

export interface DefinitionTypeMeta {
    name: string;
    description?: string;
    category?: string;
    aliases?: string;
}

/**
 * Tier 1: Immutable Global Scope Store shared across the entire single-server runtime.
 * Holds Tally metadata (schemas, actions, attributes, built-in functions), Base TDL
 * definitions/functions/variables/formulas/graphs, and the swappable global external library layer.
 */
export class GlobalScopeStore {
    public readonly globalScope: GlobalScope;

    public definitionTypeLabels = new Map<string, string>(); // normalized -> Original Casing
    public definitionTypeMeta = new Map<string, DefinitionTypeMeta>(); // normalized -> meta from Definition.json
    public keywordSets = new Map<string, string[]>();
    public primarySchemaNames: string[] = [];

    // Read-only Base TDL structural & symbol graphs (never mutated by user projects)
    public baseScopeIndex = new Map<string, Map<string, Scope[]>>();
    public baseNameIndex = new Map<string, DefinitionSymbol[]>();
    public baseParentDefinitions = new Map<string, Set<string>>();
    public baseChildDefinitions = new Map<string, Set<string>>();
    public baseUseInheritance = new Map<string, Set<string>>();
    public baseInUseInheritance = new Map<string, Set<string>>();
    public baseModifierContributions = new Map<string, ModifierContribution[]>();
    public baseExtendedModifiers = new Map<string, ExtendedModifierContributor[]>();
    public baseAccessNames = new Map<string, Set<string>>();
    public baseExplodeOwners = new Map<string, Set<string>>();
    public baseObjectExtensions = new Map<string, ObjectExtensionContribution[]>();

    // Global external library layers (swappable without reloading 7.0_basetdl.bin)
    public externalLibraryLayers: ExternalLibraryLayer[] = [];

    constructor() {
        this.globalScope = GlobalScopeStore.createEmptyGlobalScope();
    }

    public static createEmptyGlobalScope(id: string = 'global'): GlobalScope {
        return {
            id,
            kind: ScopeKind.Global,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            functions: new Map(),
            actions: new Map(),
            attributes: new Map(),
            schemas: new Map(),
            schemaAliases: new Map(),
            definitions: new Map(),
            udfs: new Map(),
            systemItems: new Map(),
            interchangeableAttributesMap: new Map(),
            interchangeableTypesMap: new Map(),
            interchangeableTypesAliasesMap: new Map(),
            referenceIndex: new ReferenceIndex()
        };
    }

    public clearBaseTdl(): void {
        this.globalScope.definitions.clear();
        this.globalScope.variables.clear();
        this.globalScope.formulas.clear();
        this.globalScope.udfs.clear();
        this.globalScope.systemItems.clear();
        this.globalScope.referenceIndex = new ReferenceIndex();

        this.baseScopeIndex.clear();
        this.baseNameIndex.clear();
        this.baseParentDefinitions.clear();
        this.baseChildDefinitions.clear();
        this.baseUseInheritance.clear();
        this.baseInUseInheritance.clear();
        this.baseModifierContributions.clear();
        this.baseExtendedModifiers.clear();
        this.baseAccessNames.clear();
        this.baseExplodeOwners.clear();
        this.baseObjectExtensions.clear();
    }

    public clearAllMetadataAndBase(): void {
        this.globalScope.functions.clear();
        this.globalScope.actions.clear();
        this.globalScope.attributes.clear();
        this.globalScope.schemas.clear();
        this.globalScope.schemaAliases?.clear();
        this.globalScope.interchangeableTypesMap.clear();
        this.globalScope.interchangeableAttributesMap.clear();
        this.globalScope.interchangeableTypesAliasesMap.clear();
        this.keywordSets.clear();
        this.primarySchemaNames = [];
        this.definitionTypeLabels.clear();
        this.definitionTypeMeta.clear();
        this.clearBaseTdl();
    }

    public setExternalLibraryLayers(layers: ExternalLibraryLayer[]): void {
        this.externalLibraryLayers = layers;
    }
}
