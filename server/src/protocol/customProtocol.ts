// Request and Notification types for custom methods

export namespace CustomRequests {
    export const GetScopeTreeDebug = "tdl/getScopeTreeDebug";
    export const GetScopeChildren = "tdl/getScopeChildren";
    export const GetScopeNode = "tdl/getScopeNode";
    export const GetScopeSymbols = "tdl/getScopeSymbols";
    export const GetScopeDetails = "tdl/getScopeDetails";
    export const ResolveGlobalSymbol = "tdl/resolveGlobalSymbol";
    export const ConvertToXml = "tdl/convertToXml";
    export const GetPlaygroundSuggestions = "tdl/getPlaygroundSuggestions";
    export const GetAttributesForDefType = "tdl/getAttributesForDefType";
    export const GetSchemaProperties = "tdl/getSchemaProperties";
    export const ParseEnvelopeXml = "tdl/parseEnvelopeXml";
    export const GetProjectsForUri = "tdl/getProjectsForUri";
    export const SetActiveProjectForUri = "tdl/setActiveProjectForUri";
    export const SearchExplorer = "tdl/searchExplorer";
    export const GetActiveHierarchy = "tdl/getActiveHierarchy";
    export const GetEffectiveDefinition = "tdl/getEffectiveDefinition";
    export const GetSchemaForContext = "tdl/getSchemaForContext";
    export const GetSchemaPropertiesPaginated = "tdl/getSchemaPropertiesPaginated";
    export const GetProjectIndex = "tdl/getProjectIndex";
    export const GetBaseTdlIndex = "tdl/getBaseTdlIndex";
    export const GetDocsIndex = "tdl/getDocsIndex";
    export const GetBaseTdlPreview = "tdl/getBaseTdlPreview";
    export const GetGlobalList = "tdl/getGlobalList";
}

export namespace CustomNotifications {
    export const BuildCustomLibraryCache = "tdl/buildCustomLibraryCache";
    export const ActiveUrisChanged = "tdl/activeUrisChanged";
    export const ActiveProjectChanged = "tdl/activeProjectChanged";
    export const ScopeDidChange = "tdl/scopeDidChange";
}
