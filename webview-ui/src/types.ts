import type {
    ActiveHierarchyDTO,
    BaseTdlIndexDTO,
    DocsDefTypeSummaryDTO,
    DocsIndexDTO,
    EffectiveAttributeDTO,
    EffectiveAttributeHistoryDTO,
    EffectiveDefinitionDTO,
    ExplorerCategory,
    ExplorerSearchGroupDTO,
    ExplorerSearchHitDTO,
    ExplorerSearchResultDTO,
    PaginatedListDTO,
    ProjectIndexDTO,
    ProjectSummaryDTO,
    RawAttributeDTO,
    SchemaPropertyDetailDTO,
    ScopeDetailChild,
    ScopeDetailFormula,
    ScopeDetailsDTO,
    ScopeDetailVariable,
    ScopeModifierContributorDTO,
    ScopeNodeDTO,
    SlimSymbolDTO,
    TDLParameter
} from 'tally-tdl-shared';

export type ScopeNode = ScopeNodeDTO & { childIds?: string[] };
export type {
    ActiveHierarchyDTO,
    BaseTdlIndexDTO,
    DocsDefTypeSummaryDTO,
    DocsIndexDTO,
    EffectiveAttributeDTO,
    EffectiveAttributeHistoryDTO,
    EffectiveDefinitionDTO,
    ExplorerCategory,
    ExplorerSearchGroupDTO,
    ExplorerSearchHitDTO,
    ExplorerSearchResultDTO,
    PaginatedListDTO,
    ProjectIndexDTO,
    ProjectSummaryDTO,
    RawAttributeDTO,
    SchemaPropertyDetailDTO,
    ScopeDetailChild,
    ScopeDetailFormula,
    ScopeDetailsDTO,
    ScopeDetailVariable,
    ScopeModifierContributorDTO,
    SlimSymbolDTO,
    TDLParameter
};

export interface SymbolGroup {
    kind: string;
    count: number;
}

export interface SymbolsResult {
    symbols: SymbolEntry[];
    totalCount: number;
    page: number;
    limit: number;
}

export interface SymbolEntry {
    name: string;
    kind?: string;
    definitionType?: string;
    description?: string;
    category?: string;
    parameters?: any[];
    returnType?: string;
    structuralChildren?: string[];
    structuralParents?: string[];
    usedDefinitions?: string[];
    modifiersCount?: number;
    serializedProperties?: any[];
    serializedComplexProperties?: any[];
    isPrimary?: boolean;
    uri?: string;
    start?: number;
    end?: number;
}

export interface WebviewMessage {
    command: string;
    data?: any;
    scopeId?: string;
    children?: ScopeNode[];
    reqId?: string;
    view?: string;
    projectIndex?: ProjectIndexDTO;
    baseTdlIndex?: BaseTdlIndexDTO;
    docsIndex?: DocsIndexDTO;
    showDebugTab?: boolean;
    activeUri?: string;
    focusTarget?: any;
    target?: any;
    suggestions?: import('./types/playground').PlaygroundSuggestionsDTO;
    attributes?: import('./types/playground').DefTypeAttributeDTO[];
    defType?: string;
    schemaProperties?: import('./types/playground').SchemaPropertyDTO[];
    schemaType?: string;
    companies?: string[];
    templates?: import('./types/playground').PlaygroundTemplateDTO[];
    history?: import('./types/playground').PlaygroundHistoryEntryDTO[];
    historyEntry?: import('./types/playground').PlaygroundHistoryEntryDTO;
    state?: import('./types/playground').PlaygroundStateDTO;
}
