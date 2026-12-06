import { SymbolInfo } from './symbols';

/**
 * Interface for Offset-based Range (simpler than vscode Range)
 */
export interface OffsetRange {
    start: number;
    end: number;
}

export interface ProjectSummaryDTO {
    id: string;
    name: string;
    kind: 'tpj' | 'folder' | 'standalone' | 'untitled';
    tpjUri?: string;
    workspaceFolderUri?: string;
}

export interface ScopeNodeDTO {
    id: string;
    name?: string;
    kind: string;
    projectId?: string;
    projectName?: string;
    range?: OffsetRange;
    structuralParents?: string[];
    structuralChildren?: string[];
    usedDefinitions?: string[];
    objectScope?: string;
    collectionScope?: string;
    accessName?: string;
    inferredObjectScope?: string;
    symbolGroups: { kind: string, count: number }[];
    children: ScopeNodeDTO[];
    hasChildren?: boolean;
    _childrenLoaded?: boolean;
}

export type ScopeTreeDTO = ScopeNodeDTO[];

export interface PaginatedSymbolsDTO {
    symbols: SymbolInfo[];
    totalCount: number;
    page: number;
    limit: number;
    kind: string;
}

export interface SymbolRequestDTO {
    uri: string;
    scopeId: string;
    kind: string;
    page: number;
    limit: number;
    query?: string;
}

export interface ScopeDetailVariable {
    name: string;
    dataType?: string;
    value?: string;
    isSystemVariable?: boolean;
    description?: string;
    range?: OffsetRange;
}

export interface ScopeDetailFormula {
    name: string;
    value?: string;
    parameters?: any[];
    range?: OffsetRange;
}

export interface ScopeDetailChild {
    name: string;
    id: string;
    definitionType: string;
    description?: string;
    uri?: string;
    start?: number;
    end?: number;
    childCount?: number;
}

export interface ScopeModifierContributorDTO {
    targetId: string;
    modifierKind: '#' | '*' | '!' | 'Option' | 'Switch' | 'Local';
    uri?: string;
    start?: number;
    end?: number;
    condition?: string;
    summary?: string;
    projectId?: string;
}

export interface RawAttributeDTO {
    name: string;
    rawValue: string;
    modifierKind?: 'add' | 'replace' | 'delete' | 'change' | 'local';
    values?: string[];
    start?: number;
    end?: number;
}

export interface ScopeDetailsDTO {
    id: string;
    name: string;
    kind: string;
    projectId?: string;
    projectName?: string;
    definitionType?: string;
    objectScope?: string;
    collectionScope?: string;
    accessName?: string;
    inferredObjectScope?: string;
    structuralParents?: string[];
    childrenByType: Record<string, ScopeDetailChild[]>;
    variables: ScopeDetailVariable[];
    formulas: ScopeDetailFormula[];
    fetchedFields: string[];
    computedFields: string[];
    usedDefinitions: string[];
    modifiersCount?: number;
    modifiers?: ScopeModifierContributorDTO[];
    rawAttributes?: RawAttributeDTO[];
    uri?: string;
    start?: number;
    end?: number;
}

export interface ResolvedSymbolLocationDTO {
    name: string;
    definitionType?: string;
    uri: string;
    start: number;
    end: number;
    isBaseTdl?: boolean;
    isMetadataOnly?: boolean;
    projectId?: string;
    modifierKind?: string;
}

export interface ResolveGlobalSymbolResponseDTO {
    locations: ResolvedSymbolLocationDTO[];
}

export interface SlimSymbolDTO {
    id: string;
    name: string;
    kind: string;
    definitionType?: string;
    detail?: string;
    uri?: string;
    start?: number;
    end?: number;
    projectId?: string;
    isModifier?: boolean;
    isOptional?: boolean;
    isBaseTdl?: boolean;
    hasProjectOverride?: boolean;
    category?: string;
    mode?: string;
    returnType?: string;
    aliases?: string;
    type?: string;
    isDiscrete?: boolean;
    description?: string;
    parameters?: import('./parameters').TDLParameter[];
    badgeCounts?: {
        children?: number;
        uses?: number;
        parents?: number;
        modifiers?: number;
    };
}

export interface PaginatedListDTO<T> {
    items: T[];
    totalCount: number;
    page: number;
    limit: number;
    hasMore: boolean;
}

export type ExplorerCategory = 'project' | 'basetdl' | 'schemas' | 'functions' | 'actions' | 'attributes';

export interface ExplorerSearchQueryDTO {
    query: string;
    categories?: ExplorerCategory[];
    projectId?: string;
    uri?: string;
    limitPerCategory?: number;
}

export interface ExplorerSearchHitDTO {
    id: string;
    name: string;
    category: ExplorerCategory;
    kind: string;
    definitionType?: string;
    detail?: string;
    score: number;
    scopeId?: string;
    projectId?: string;
    uri?: string;
    start?: number;
    end?: number;
    isBaseTdl?: boolean;
}

export interface ExplorerSearchGroupDTO {
    category: ExplorerCategory;
    label: string;
    totalCount: number;
    items: ExplorerSearchHitDTO[];
}

export interface ExplorerSearchResultDTO {
    query: string;
    groups: ExplorerSearchGroupDTO[];
    elapsedMs: number;
}

export interface ActiveContextItemDTO {
    label: string;
    value: string;
    schemaName?: string;
    uri?: string;
    start?: number;
    end?: number;
    icon?: string;
}

export interface ActiveDataContextDTO {
    sourceSchemaStack: string[];
    targetSchemaStack?: string[];
    reportSchema?: string;
    lineSchema?: string;
    collectionName?: string;
    collSrcSchema?: string;
    loopCollSchema?: string;
    accessName?: string;
    computedMethods?: string[];
    items: ActiveContextItemDTO[];
}

export interface ActiveHierarchyNodeDTO {
    id: string;
    name: string;
    definitionType: string;
    relation?: string;
    uri?: string;
    start?: number;
    end?: number;
    isBaseTdl?: boolean;
    hasChildren?: boolean;
    children?: ActiveHierarchyNodeDTO[];
    modifierKind?: string;
    isActive?: boolean;
    isExpanded?: boolean;
    contextSchema?: string;
    targetSchema?: string;
}

export interface ActiveFileOutlineNodeDTO {
    id: string;
    kind: 'definition' | 'attribute' | 'statement';
    name: string;
    definitionType?: string;
    modifierKind?: string;
    detail?: string;
    uri: string;
    start: number;
    end: number;
    isActive?: boolean;
    isExpanded?: boolean;
    contextSchema?: string;
    targetSchema?: string;
    children?: ActiveFileOutlineNodeDTO[];
}

export interface ActiveHierarchyDTO {
    enclosingDef?: {
        id: string;
        name: string;
        definitionType: string;
        uri: string;
        start: number;
        end: number;
        isUiDef?: boolean;
        modifierKind?: string;
    };
    direction: 'downstream' | 'upstream';
    structural: ActiveHierarchyNodeDTO[];
    inheritance: ActiveHierarchyNodeDTO[];
    modifiers: ScopeModifierContributorDTO[];
    fileOutline?: ActiveFileOutlineNodeDTO[];
    dataContext?: ActiveDataContextDTO;
    projectId?: string;
}

export interface ContextSchemaDTO {
    pinnedSchema?: string;
    sourceReason?: string;
    collectionName?: string;
    projectId?: string;
}

export interface SchemaPropertyDetailDTO {
    name: string;
    isComplex: boolean;
    isRepeated: boolean;
    dataType?: string;
    objectName?: string;
    isExtension?: boolean;
    udfId?: number;
    uri?: string;
    start?: number;
    end?: number;
}

export interface EffectiveAttributeHistoryDTO {
    source: 'base' | 'use' | 'modifier' | 'local';
    sourceId: string;
    action: 'set' | 'add' | 'delete' | 'replace' | 'change';
    rawValue: string;
    uri?: string;
    start?: number;
    end?: number;
    line?: number;
}

export interface EffectiveAttributeDTO {
    name: string;
    finalValues: string[];
    rawValue: string;
    status: 'base' | 'use' | 'modifier' | 'local' | 'deleted';
    provenanceLabel: string;
    sourceUri?: string;
    sourceStart?: number;
    sourceEnd?: number;
    sourceLine?: number;
    history: EffectiveAttributeHistoryDTO[];
}

export interface EffectiveDefinitionDTO {
    id: string;
    name: string;
    definitionType: string;
    projectId?: string;
    isBaseTdl: boolean;
    baseSourceAvailable: boolean;
    inheritanceChain: string[];
    modifierChain: ScopeModifierContributorDTO[];
    attributes: EffectiveAttributeDTO[];
    variables: ScopeDetailVariable[];
    formulas: ScopeDetailFormula[];
    structuralChildrenByType: Record<string, ScopeDetailChild[]>;
    fetchedFields: string[];
    computedFields: string[];
}

export interface ProjectIndexDTO {
    projectId: string;
    projectName: string;
    projects: ProjectSummaryDTO[];
    definitionTypes: { defType: string; count: number }[];
    activeOverrides: ScopeModifierContributorDTO[];
    files: ScopeNodeDTO[];
    summaryCounts: {
        variables: number;
        formulas: number;
        functions: number;
        udfs: number;
        schemas: number;
        definitions: number;
        overrides: number;
    };
}

export interface BaseTdlIndexDTO {
    definitionTypes: { defType: string; count: number; overriddenCount: number }[];
    totalCount: number;
}

export interface DocsDefTypeSummaryDTO {
    name: string;
    count: number;
    description?: string;
    category?: string;
    aliases?: string;
}

export interface DocsIndexDTO {
    functions: { categories: { name: string; count: number }[]; totalCount: number };
    actions: { categories: { name: string; count: number }[]; totalCount: number };
    attributes: { defTypes: DocsDefTypeSummaryDTO[]; totalCount: number };
}

/** Mirrors DefinitionNode for serialization to/from webview */
export interface PlaygroundDefinitionDTO {
    defType: string;
    name: string;
    attributes: PlaygroundAttributeDTO[];
    isModify?: boolean;
    isFixed?: boolean;
    isInitialize?: boolean;
    isOption?: boolean;
    isInternal?: boolean;
}

/** Mirrors AttributeNode for serialization */
export interface PlaygroundAttributeDTO {
    name: string;
    values: string[];
}

/** Property in a Tally XML Message Object */
export interface PlaygroundTallyPropertyDTO {
    name: string;
    value?: string;
    children?: PlaygroundTallyPropertyDTO[]; // For nested lists like ALLLEDGERENTRIES.LIST
    isList?: boolean;
}

/** Tally Message Object (e.g. LEDGER, VOUCHER, STOCKITEM) */
export interface PlaygroundTallyObjectDTO {
    objectType: string;                      // e.g. 'LEDGER', 'VOUCHER', 'STOCKITEM'
    action: 'Create' | 'Alter' | 'Delete';
    name?: string;                           // Optional NAME attribute
    objView?: string;                        // Optional OBJVIEW attribute (e.g. "Accounting Voucher View")
    vchType?: string;                        // Optional VCHTYPE attribute (for vouchers)
    properties: PlaygroundTallyPropertyDTO[];
}

/** Static variable representation */
export interface PlaygroundStaticVariableDTO {
    name: string;
    value: string;
}

/** Full playground state DTO */
export interface PlaygroundStateDTO {
    tallyRequest: 'Export' | 'Import';
    type: 'Collection' | 'Data';
    id: string;
    staticVariables: PlaygroundStaticVariableDTO[];
    definitions: PlaygroundDefinitionDTO[];
    tallyObjects?: PlaygroundTallyObjectDTO[];
    linkedFilePath?: string;
    linkedFileName?: string;
}

/** Query for on-demand suggestions */
export interface PlaygroundSuggestionQueryDTO {
    category: 'definitionType' | 'schemaType' | 'collection' | 'report' | 'definitionName' | 'attributeValue' | 'staticVariable';
    query?: string;
    limit?: number;
    defType?: string;
    attributeName?: string;
    paramIndex?: number;
    currentDefinition?: PlaygroundDefinitionDTO;
    uri?: string;
    projectId?: string;
}

/** Response for on-demand suggestions */
export interface PlaygroundSuggestionsDTO {
    category: 'definitionType' | 'schemaType' | 'collection' | 'report' | 'definitionName' | 'attributeValue' | 'staticVariable';
    items: string[];
    defType?: string;
    attributeName?: string;
    paramIndex?: number;
}

/** Attribute info for a definition type */
export interface DefTypeAttributeDTO {
    name: string;
    description?: string;
    type?: string;
    isDiscrete?: boolean;
    parameters?: import('./parameters').TDLParameter[];
}

/** Schema property info */
export interface SchemaPropertyDTO {
    name: string;
    isComplex: boolean;
    isRepeated: boolean;
    dataType?: string;
    objectName?: string;
}

/** History entry for a request/response pair */
export interface PlaygroundHistoryEntryDTO {
    id: string;
    timestamp: number;
    requestXml: string;
    responsePath?: string;
    statusCode?: number;
    elapsedMs?: number;
    label: string;
    type: string;
    idField: string;
    error?: string;
}

/** Quick start template representation */
export interface PlaygroundTemplateDTO {
    name: string;
    description: string;
    prefix: string;
    xml: string;
    category: 'Export' | 'Import' | 'Report';
}
