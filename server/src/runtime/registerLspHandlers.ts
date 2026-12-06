import { Connection, HoverParams, Hover } from 'vscode-languageserver/node';
import { ServerRuntime } from './serverRuntime';
import { logger } from '../logger';
import { CustomRequests, CustomNotifications } from '../protocol/customProtocol';

function wrapSafeHandler<P, R>(label: string, fallback: R, handler: (params: P) => R | Promise<R>): (params: P) => Promise<R> {
    return async (params: P): Promise<R> => {
        try {
            return await handler(params);
        } catch (err) {
            logger.error(`[LSP] Error in ${label}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
            return fallback;
        }
    };
}

function wrapSafeNotification<P>(label: string, handler: (params: P) => unknown | Promise<unknown>): (params: P) => Promise<void> {
    return async (params: P): Promise<void> => {
        try {
            await handler(params);
        } catch (err) {
            logger.error(`[LSP] Error in notification ${label}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        }
    };
}

/**
 * Maps all connection.on* methods to their respective runtime service handlers.
 * This ensures the entry point server.ts contains zero business or routing logic.
 */
export function registerLspHandlers(connection: Connection, runtime: ServerRuntime) {
    // 1. Workspace Lifecycle
    connection.onInitialize((params) => runtime.workspaceLifecycle.initialize(params));
    connection.onInitialized(() => {
        if (runtime.workspaceLifecycle.hasWorkspaceFolderCapability && connection.workspace) {
            connection.workspace.onDidChangeWorkspaceFolders(
                wrapSafeNotification('onDidChangeWorkspaceFolders', (event) => runtime.workspaceLifecycle.onDidChangeWorkspaceFolders(event))
            );
        }
        return Promise.resolve(runtime.workspaceLifecycle.initialized()).catch((err) => {
            logger.error(`[LSP] Error in onInitialized: ${err instanceof Error ? err.stack || err.message : String(err)}`);
        });
    });
    connection.onDidChangeWatchedFiles(
        wrapSafeNotification('onDidChangeWatchedFiles', (change) => runtime.workspaceLifecycle.onDidChangeWatchedFiles(change))
    );
    connection.onDidChangeConfiguration(
        wrapSafeNotification('onDidChangeConfiguration', (change) => runtime.workspaceLifecycle.onDidChangeConfiguration(change))
    );

    // 2. Document Features
    connection.onDocumentSymbol(runtime.documentFeatures.documentSymbols);

    connection.onHover(async (params: HoverParams): Promise<Hover | null> => {
        try {
            logger.trace(`[Trace] Server RECEIVED onHover for ${params.textDocument.uri}`);
            return await runtime.documentFeatures.hover(params);
        } catch (e) {
            logger.error(`Error in onHover for ${params.textDocument.uri}: ${e instanceof Error ? e.stack || e.message : String(e)}`);
            return null;
        }
    });

    connection.onFoldingRanges(runtime.documentFeatures.foldingRanges);
    connection.onSignatureHelp(runtime.documentFeatures.signatureHelp);
    connection.languages.inlayHint.on(runtime.documentFeatures.inlayHints);
    connection.onCodeLens(runtime.documentFeatures.codeLens);
    connection.onCodeLensResolve(runtime.documentFeatures.resolveCodeLens);
    connection.languages.semanticTokens.on(runtime.documentFeatures.semanticTokens);
    connection.languages.semanticTokens.onDelta(runtime.documentFeatures.semanticTokensDelta);
    connection.onDocumentFormatting(runtime.documentFeatures.formatDocument);
    connection.onDocumentOnTypeFormatting(runtime.documentFeatures.formatOnType);
    connection.onDocumentLinks(runtime.documentFeatures.documentLinks);
    connection.onCodeAction(runtime.documentFeatures.codeActions);

    // 3. Navigation
    connection.onDefinition(wrapSafeHandler('onDefinition', null, (params) => runtime.navigation.definition(params)));
    connection.onRenameRequest(wrapSafeHandler('onRenameRequest', null, (params) => runtime.navigation.rename(params)));
    connection.onPrepareRename(wrapSafeHandler('onPrepareRename', null, (params) => runtime.navigation.prepareRename(params)));
    connection.onReferences(wrapSafeHandler('onReferences', [], (params) => runtime.navigation.references(params)));
    connection.onWorkspaceSymbol((params, token) =>
        Promise.resolve(runtime.navigation.workspaceSymbol(params, token)).catch((err) => {
            logger.error(`[LSP] Error in onWorkspaceSymbol: ${err instanceof Error ? err.stack || err.message : String(err)}`);
            return [];
        })
    );
    connection.onDocumentHighlight(wrapSafeHandler('onDocumentHighlight', null, (params) => runtime.navigation.documentHighlight(params)));

    // 4. Completion
    connection.onCompletion(wrapSafeHandler('onCompletion', { isIncomplete: false, items: [] }, (params) => runtime.completion.complete(params)));
    if (typeof connection.onCompletionResolve === 'function') {
        connection.onCompletionResolve((item) =>
            Promise.resolve(runtime.completion.resolve(item)).catch((err) => {
                logger.error(`[LSP] Error in onCompletionResolve: ${err instanceof Error ? err.stack || err.message : String(err)}`);
                return item;
            })
        );
    }

    // 5. Custom Requests (TDL -> XML, Scope Viewer, etc.)
    connection.onRequest(CustomRequests.GetScopeTreeDebug, (params: { uri?: string }) => runtime.customRequests.getScopeTreeDebug(params || {}));
    connection.onRequest(CustomRequests.GetScopeChildren, (params: { uri?: string, scopeId: string, projectId?: string }) => runtime.customRequests.getScopeChildren(params));
    connection.onRequest(CustomRequests.GetScopeNode, (params: { uri?: string, scopeId: string, projectId?: string }) => runtime.customRequests.getScopeNode(params));
    connection.onRequest(CustomRequests.GetScopeSymbols, (params: { uri?: string, scopeId: string, kind: string, page: number, limit: number, query?: string, projectId?: string }) => runtime.customRequests.getScopeSymbols(params));
    connection.onRequest(CustomRequests.GetScopeDetails, (params: { uri?: string, scopeId: string, projectId?: string }) => runtime.customRequests.getScopeDetails(params));
    connection.onRequest(CustomRequests.ResolveGlobalSymbol, (params: { uri?: string, projectId?: string, name: string, expectedType: string }) => runtime.customRequests.resolveGlobalSymbol(params));
    connection.onRequest(CustomRequests.ConvertToXml, (params: { uri: string }) => runtime.customRequests.convertToXml(params));
    connection.onRequest(CustomRequests.GetPlaygroundSuggestions, (params: import('tally-tdl-shared').PlaygroundSuggestionQueryDTO) => runtime.customRequests.getPlaygroundSuggestions(params));
    connection.onRequest(CustomRequests.GetAttributesForDefType, (params: { defType: string; uri?: string; projectId?: string }) => runtime.customRequests.getAttributesForDefType(params));
    connection.onRequest(CustomRequests.GetSchemaProperties, (params: { schemaType: string; uri?: string; projectId?: string }) => runtime.customRequests.getSchemaProperties(params));
    connection.onRequest(CustomRequests.ParseEnvelopeXml, (params: { xml: string; uri?: string; projectId?: string }) => runtime.customRequests.parseEnvelopeXml(params));
    connection.onRequest(CustomRequests.GetProjectsForUri, (params: { uri?: string }) => runtime.customRequests.getProjectsForUri(params || {}));
    connection.onRequest(CustomRequests.SetActiveProjectForUri, (params: { uri: string; projectId: string }) => runtime.customRequests.setActiveProjectForUri(params));
    connection.onRequest(CustomRequests.SearchExplorer, (params: import('tally-tdl-shared').ExplorerSearchQueryDTO) => runtime.customRequests.searchExplorer(params));
    connection.onRequest(CustomRequests.GetActiveHierarchy, (params: { uri: string; position: { line: number; character: number }; direction?: 'downstream' | 'upstream'; projectId?: string }) => runtime.customRequests.getActiveHierarchy(params));
    connection.onRequest(CustomRequests.GetEffectiveDefinition, (params: { uri?: string; projectId?: string; scopeId: string }) => runtime.customRequests.getEffectiveDefinition(params));
    connection.onRequest(CustomRequests.GetSchemaForContext, (params: { uri?: string; position?: { line: number; character: number }; projectId?: string }) => runtime.customRequests.getSchemaForContext(params || {}));
    connection.onRequest(CustomRequests.GetSchemaPropertiesPaginated, (params: { schemaName: string; page?: number; limit?: number; query?: string; uri?: string; projectId?: string }) => runtime.customRequests.getSchemaPropertiesPaginated(params));
    connection.onRequest(CustomRequests.GetProjectIndex, (params: { uri?: string; projectId?: string }) => runtime.customRequests.getProjectIndex(params || {}));
    connection.onRequest(CustomRequests.GetBaseTdlIndex, (params: { uri?: string; projectId?: string }) => runtime.customRequests.getBaseTdlIndex(params));
    connection.onRequest(CustomRequests.GetDocsIndex, () => runtime.customRequests.getDocsIndex());
    connection.onRequest(CustomRequests.GetBaseTdlPreview, (params: { scopeId?: string; uri?: string; projectId?: string }) => runtime.customRequests.getBaseTdlPreview(params || {}));
    connection.onRequest(CustomRequests.GetGlobalList, (params: { category: 'functions' | 'actions' | 'attributes' | 'basetdl'; subCategory?: string; page?: number; limit?: number; query?: string; onlyOverridden?: boolean; uri?: string; projectId?: string }) => runtime.customRequests.getGlobalList(params));
    connection.onNotification(
        CustomNotifications.BuildCustomLibraryCache,
        wrapSafeNotification('BuildCustomLibraryCache', (params: { folderPath: string }) => runtime.customRequests.buildCustomLibraryCache(params))
    );
}
