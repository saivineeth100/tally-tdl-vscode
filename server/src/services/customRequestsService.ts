import { URI } from 'vscode-uri';
import {
    ActiveHierarchyDTO,
    BaseTdlIndexDTO,
    ContextSchemaDTO,
    DefTypeAttributeDTO,
    DocsIndexDTO,
    EffectiveDefinitionDTO,
    ExplorerSearchQueryDTO,
    ExplorerSearchResultDTO,
    PaginatedListDTO,
    PlaygroundSuggestionQueryDTO,
    PlaygroundSuggestionsDTO,
    PlaygroundStateDTO,
    ProjectIndexDTO,
    ProjectSummaryDTO,
    ResolveGlobalSymbolResponseDTO,
    ResolvedSymbolLocationDTO,
    SchemaPropertyDTO,
    SchemaPropertyDetailDTO,
    SlimSymbolDTO
} from 'tally-tdl-shared';
import { DocumentStateStore } from './documentStateStore';
import { IncludeGraphManager } from './includeGraphManager';
import { DocumentRepository } from '../ports/documentRepository';
import { generateXml } from '../features/xmlGenerator';
import { buildCustomLibraryCache } from '../semantics/cacheBuilder';
import { provideDefinitionTypeCompletions, getSuggestionsForDefinitionType } from '../features/completion/providers/definitionProvider';
import { provideSchemaTypeCompletions } from '../features/completion/providers/xmlProvider';
import { provideAttributeValueCompletions } from '../features/completion/providers/attributeProvider';
import { CompletionContext } from '../features/completion/contextAnalyzer';
import { parseXmlEnvelopeToPlaygroundState } from '../core/xml/xmlAdapter';
import { ScopeManager, ScopeNodeDTO } from '../semantics/scopeManager';

const PROJ_SCOPE_PREFIX = '::proj::';

function encodeProjectScopeId(projectId: string, rawScopeId: string): string {
    if (rawScopeId === 'global' || rawScopeId.startsWith('global_') || rawScopeId.startsWith(PROJ_SCOPE_PREFIX)) {
        return rawScopeId;
    }
    return `${PROJ_SCOPE_PREFIX}${encodeURIComponent(projectId)}::${rawScopeId}`;
}

function decodeProjectScopeId(scopeId: string): { projectId?: string; rawScopeId: string } {
    if (scopeId && scopeId.startsWith(PROJ_SCOPE_PREFIX)) {
        const rest = scopeId.slice(PROJ_SCOPE_PREFIX.length);
        const sep = rest.indexOf('::');
        if (sep !== -1) {
            return {
                projectId: decodeURIComponent(rest.slice(0, sep)),
                rawScopeId: rest.slice(sep + 2)
            };
        }
    }
    return { rawScopeId: scopeId };
}

function namespaceNodeDTOs(nodes: ScopeNodeDTO[], projectId: string, projectName?: string): ScopeNodeDTO[] {
    return nodes.map(node => ({
        ...node,
        name: node.name || node.id,
        id: encodeProjectScopeId(projectId, node.id),
        projectId,
        projectName: projectName || node.projectName,
        children: node.children ? namespaceNodeDTOs(node.children, projectId, projectName) : []
    }));
}

export class CustomRequestsService {
    constructor(
        private stateStore: DocumentStateStore,
        private graphManager: IncludeGraphManager,
        private docs: DocumentRepository,
        private client: import('../ports/clientGateway').ClientGateway,
        private resolveIncludePath: (currentPath: string, includeName: string) => string | null
    ) {}

    private getFallbackScopeManager(uri?: string, projectId?: string): ScopeManager {
        if (projectId) {
            const proj = this.stateStore.projectRegistry.getProject(projectId);
            if (proj) return proj.scopeManager;
        }
        if (uri) {
            const doc = this.docs.get(uri);
            return this.stateStore.getScopeManager(uri, doc?.languageId);
        }
        const firstProject = this.stateStore.getAllProjectContexts()[0];
        if (firstProject) return firstProject.scopeManager;
        return new ScopeManager(this.stateStore.globalStore, 'global');
    }

    public async getProjectsForUri(params: { uri?: string }): Promise<{ projects: ProjectSummaryDTO[]; activeProjectId?: string }> {
        if (!params.uri) {
            const all = this.stateStore.getAllProjectContexts();
            return {
                projects: all.map(p => ({
                    id: p.id,
                    name: p.name,
                    kind: p.kind,
                    tpjUri: p.tpjUri,
                    workspaceFolderUri: p.workspaceFolderUri
                })),
                activeProjectId: all[0]?.id
            };
        }
        const doc = this.docs.get(params.uri);
        return this.stateStore.projectRegistry.getProjectSummariesForUri(params.uri, doc?.languageId);
    }

    public async setActiveProjectForUri(params: { uri: string; projectId: string }): Promise<{ ok: boolean }> {
        const ok = this.stateStore.projectRegistry.setActiveProjectForUri(params.uri, params.projectId);
        if (ok) {
            this.graphManager.invalidateCache();
            this.client.refreshSemanticTokens();
            this.client.refreshCodeLens();
            this.graphManager.scheduleScopeDidChange(params.uri, params.projectId);
        }
        return { ok };
    }

    public async getScopeTreeDebug(params: { uri?: string }) {
        const uri = params.uri || '';
        const doc = uri ? this.docs.get(uri) : undefined;
        const activeMgr = uri ? this.stateStore.getScopeManager(uri, doc?.languageId) : this.getFallbackScopeManager();
        const globalNode = activeMgr.viewer.serializeScopeTree(uri)[0];
        globalNode.name = 'Global Scope (Immutable)';

        const allProjects = this.stateStore.getAllProjectContexts();
        if (allProjects.length === 0) {
            return [globalNode, activeMgr.viewer.serializeScopeTree(uri)[1]];
        }

        // Order active project first, followed by remaining projects
        const ordered = [
            ...allProjects.filter(p => p.id === activeMgr.projectId),
            ...allProjects.filter(p => p.id !== activeMgr.projectId)
        ];

        const projectNodes: ScopeNodeDTO[] = ordered.map(proj => {
            const rawProjNode = proj.scopeManager.viewer.serializeScopeTree(uri)[1];
            const isActive = proj.id === activeMgr.projectId;
            return {
                ...rawProjNode,
                id: encodeProjectScopeId(proj.id, rawProjNode.id),
                name: `Project: ${proj.name}${isActive ? ' (Active)' : ''}`,
                projectId: proj.id,
                projectName: proj.name
            };
        });

        return [globalNode, ...projectNodes];
    }

    public async getScopeChildren(params: { uri?: string; scopeId: string; projectId?: string }) {
        const decoded = decodeProjectScopeId(params.scopeId);
        const projectId = decoded.projectId || params.projectId;
        const scopeMgr = this.getFallbackScopeManager(params.uri, projectId);
        const children = scopeMgr.viewer.getScopeChildren(decoded.rawScopeId);
        if (projectId) {
            const proj = this.stateStore.projectRegistry.getProject(projectId);
            return namespaceNodeDTOs(children, projectId, proj?.name);
        }
        return children;
    }

    public async getScopeNode(params: { uri?: string; scopeId: string; projectId?: string }) {
        const decoded = decodeProjectScopeId(params.scopeId);
        const projectId = decoded.projectId || params.projectId;
        const scopeMgr = this.getFallbackScopeManager(params.uri, projectId);
        const node = scopeMgr.viewer.getScopeNode(decoded.rawScopeId);
        if (node && projectId) {
            const proj = this.stateStore.projectRegistry.getProject(projectId);
            return namespaceNodeDTOs([node], projectId, proj?.name)[0];
        }
        return node;
    }

    public async getScopeSymbols(params: { uri?: string; scopeId: string; kind: string; page: number; limit: number; query?: string; projectId?: string }) {
        const decoded = decodeProjectScopeId(params.scopeId);
        const projectId = decoded.projectId || params.projectId;
        const scopeMgr = this.getFallbackScopeManager(params.uri, projectId);
        return scopeMgr.viewer.getSymbolsPaginated(decoded.rawScopeId, params.kind, params.page, params.limit, params.query);
    }

    public async getScopeDetails(params: { uri?: string; scopeId: string; projectId?: string }) {
        const decoded = decodeProjectScopeId(params.scopeId);
        const projectId = decoded.projectId || params.projectId;
        const scopeMgr = this.getFallbackScopeManager(params.uri, projectId);
        const details = scopeMgr.viewer.getScopeDetails(
            decoded.rawScopeId,
            projectId,
            (u: string) => this.stateStore.get(u)?.sourceFile
        );
        if (details && projectId) {
            const proj = this.stateStore.projectRegistry.getProject(projectId);
            details.projectId = projectId;
            details.projectName = proj?.name;
        }
        return details;
    }

    public async resolveGlobalSymbol(params: {
        uri?: string;
        projectId?: string;
        name: string;
        expectedType: string;
    }): Promise<ResolveGlobalSymbolResponseDTO> {
        const decoded = decodeProjectScopeId(params.name);
        const projectId = decoded.projectId || params.projectId;
        const rawTarget = decoded.rawScopeId;
        const colonIdx = rawTarget.indexOf(':');
        const symbolName = colonIdx !== -1 ? rawTarget.slice(colonIdx + 1) : rawTarget;
        const expectedType = (colonIdx !== -1 && (!params.expectedType || params.expectedType === 'Unknown'))
            ? rawTarget.slice(0, colonIdx)
            : (params.expectedType || 'Definition');

        const scopeMgr = this.getFallbackScopeManager(params.uri, projectId);
        const projectScope = params.uri ? this.graphManager.getProjectNodes(params.uri, projectId) : undefined;
        const resolved = scopeMgr.resolveTarget(symbolName, expectedType, scopeMgr.projectScope, projectScope);

        const rawItems: any[] = [];
        if (Array.isArray(resolved)) {
            rawItems.push(...resolved);
        } else if (resolved) {
            rawItems.push(resolved);
        }

        if (rawItems.length === 0 && (expectedType === 'Unknown' || expectedType === 'Use' || expectedType === 'Definition')) {
            rawItems.push(...scopeMgr.findGlobalSymbolsByName(symbolName, projectScope));
        }

        const key = scopeMgr.normalizeScopeId(`${expectedType}:${symbolName}`);
        const mods = scopeMgr.getModifierContributions(key);
        for (const m of mods) {
            const def = (m.scope as any)?.definition;
            if (def) {
                rawItems.push({ ...def, modifierKind: m.modifierKind });
            } else {
                rawItems.push({
                    name: symbolName,
                    definitionType: expectedType,
                    uri: m.uri,
                    start: m.range.start,
                    end: m.range.end,
                    modifierKind: m.modifierKind
                });
            }
        }

        const locations: ResolvedSymbolLocationDTO[] = [];
        const seen = new Set<string>();
        for (const item of rawItems) {
            if (!item || !item.uri) continue;
            const start = typeof item.start === 'number' ? item.start : 0;
            const end = typeof item.end === 'number' ? item.end : 0;
            const dedup = `${item.uri}::${start}::${end}::${item.name}`;
            if (seen.has(dedup)) continue;
            seen.add(dedup);
            locations.push({
                name: item.name || symbolName,
                definitionType: item.definitionType || expectedType,
                uri: item.uri,
                start,
                end,
                isBaseTdl: item.uri.startsWith('basetdl://'),
                isMetadataOnly: item.uri === 'global:metadata',
                projectId,
                modifierKind: item.modifierKind
            });
        }

        return { locations };
    }

    public async searchExplorer(params: ExplorerSearchQueryDTO): Promise<ExplorerSearchResultDTO> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        const resolvedProjectId = params.projectId || scopeMgr.projectId;
        return scopeMgr.viewer.searchExplorer(
            params.query || '',
            params.categories,
            params.limitPerCategory ?? 10,
            resolvedProjectId
        );
    }

    public async getActiveHierarchy(params: {
        uri: string;
        position: { line: number; character: number };
        direction?: 'downstream' | 'upstream';
        projectId?: string;
    }): Promise<ActiveHierarchyDTO> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        const doc = this.docs.get(params.uri);
        const docState = this.stateStore.get(params.uri);
        if (!doc || !docState?.sourceFile) {
            return {
                direction: params.direction || 'downstream',
                structural: [],
                inheritance: [],
                modifiers: [],
                projectId: params.projectId || scopeMgr.projectId
            };
        }
        const offset = doc.offsetAt(params.position);
        return scopeMgr.viewer.getActiveHierarchy(
            docState.sourceFile,
            params.uri,
            offset,
            params.direction || 'downstream',
            params.projectId || scopeMgr.projectId
        );
    }

    public async getSchemaForContext(params: {
        uri?: string;
        position?: { line: number; character: number };
        projectId?: string;
    }): Promise<ContextSchemaDTO> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        if (!params.uri || !params.position) {
            return { projectId: params.projectId || scopeMgr.projectId };
        }
        const doc = this.docs.get(params.uri);
        if (!doc) {
            return { projectId: params.projectId || scopeMgr.projectId };
        }
        const offset = doc.offsetAt(params.position);
        return scopeMgr.viewer.getSchemaForContext(params.uri, offset, params.projectId || scopeMgr.projectId);
    }

    public async getEffectiveDefinition(params: {
        uri?: string;
        projectId?: string;
        scopeId: string;
    }): Promise<EffectiveDefinitionDTO | null> {
        const decoded = decodeProjectScopeId(params.scopeId);
        const projectId = decoded.projectId || params.projectId;
        const scopeMgr = this.getFallbackScopeManager(params.uri, projectId);
        const result = scopeMgr.viewer.getEffectiveDefinition(
            decoded.rawScopeId,
            (u: string) => this.stateStore.get(u)?.sourceFile,
            projectId || scopeMgr.projectId
        );
        return result ?? null;
    }

    public async getSchemaPropertiesPaginated(params: {
        schemaName: string;
        page?: number;
        limit?: number;
        query?: string;
        uri?: string;
        projectId?: string;
    }): Promise<PaginatedListDTO<SchemaPropertyDetailDTO>> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        return scopeMgr.viewer.getSchemaPropertiesPaginated(
            params.schemaName,
            params.page ?? 1,
            params.limit ?? 50,
            params.query
        );
    }

    public async getProjectIndex(params: { uri?: string; projectId?: string }): Promise<ProjectIndexDTO> {
        const scopeMgr = this.getFallbackScopeManager(params?.uri, params?.projectId);
        const projInfo = await this.getProjectsForUri({ uri: params?.uri });
        const allProjects = this.stateStore.getAllProjectContexts().map(p => ({
            id: p.id,
            name: p.name,
            kind: p.kind,
            tpjUri: p.tpjUri,
            workspaceFolderUri: p.workspaceFolderUri
        }));
        const projects = allProjects.length > 0 ? allProjects : projInfo.projects;
        const activeProj = projects.find(p => p.id === scopeMgr.projectId);
        return scopeMgr.viewer.getProjectIndex(
            scopeMgr.projectId,
            activeProj?.name || scopeMgr.projectId,
            projects
        );
    }

    public async getBaseTdlIndex(params?: { uri?: string; projectId?: string }): Promise<BaseTdlIndexDTO> {
        const scopeMgr = this.getFallbackScopeManager(params?.uri, params?.projectId);
        return scopeMgr.viewer.getBaseTdlIndex();
    }

    public async getDocsIndex(): Promise<DocsIndexDTO> {
        const scopeMgr = this.getFallbackScopeManager();
        return scopeMgr.viewer.getDocsIndex();
    }

    public async getBaseTdlPreview(params: { scopeId?: string; uri?: string; projectId?: string }): Promise<{ text: string }> {
        const decoded = params.scopeId ? decodeProjectScopeId(params.scopeId) : { rawScopeId: '' };
        const scopeMgr = this.getFallbackScopeManager(params.uri, decoded.projectId || params.projectId);
        const target = decoded.rawScopeId || params.uri || '';
        return {
            text: scopeMgr.viewer.getBaseTdlPreview(
                target,
                (u: string) => this.stateStore.get(u)?.sourceFile
            )
        };
    }

    public async getGlobalList(params: {
        category: 'functions' | 'actions' | 'attributes' | 'basetdl';
        subCategory?: string;
        page?: number;
        limit?: number;
        query?: string;
        onlyOverridden?: boolean;
        uri?: string;
        projectId?: string;
    }): Promise<PaginatedListDTO<SlimSymbolDTO>> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        return scopeMgr.viewer.getGlobalSlimList(
            params.category,
            params.subCategory,
            params.page ?? 1,
            params.limit ?? 50,
            params.query,
            params.onlyOverridden
        );
    }

    public async convertToXml(params: { uri: string }) {
        const doc = this.docs.get(params.uri);
        const docState = this.stateStore.get(params.uri);
        if (!doc || !docState || !docState.sourceFile) return null;
        return await generateXml(docState.sourceFile, doc.getText(), URI.parse(params.uri).fsPath, this.resolveIncludePath);
    }

    public async buildCustomLibraryCache(params: { folderPath: string }) {
        try {
            const cacheFile = await buildCustomLibraryCache(params.folderPath);
            this.client.showInformationMessage(`Successfully generated custom library cache at: ${cacheFile}. You can add this path to 'tallyTDL.externalLibraries' in your settings.`);
        } catch (err) {
            this.client.showErrorMessage(`Failed to build custom library cache: ${err}`);
        }
    }

    public async getPlaygroundSuggestions(params: PlaygroundSuggestionQueryDTO): Promise<PlaygroundSuggestionsDTO> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        const projectScope = params.uri ? this.graphManager.getProjectNodes(params.uri, params.projectId) : undefined;
        const category = params.category || 'definitionType';
        const query = params.query || '';
        const limit = params.limit || 500;

        const itemsMap = new Map<string, string>();

        const getLabel = (item: import('vscode-languageserver/node').CompletionItem): string => {
            return typeof item.label === 'string' ? item.label : (item.label as any)?.label || '';
        };

        const addItem = (label: string, forceLabel?: string): boolean => {
            if (!label) return false;
            const key = label.toLowerCase().trim();
            if (!key) return false;
            if (!itemsMap.has(key)) {
                itemsMap.set(key, forceLabel || label);
                return true;
            }
            return false;
        };

        if (category === 'definitionType') {
            const defTypes = scopeMgr.getDefinitionTypes();
            const completions = provideDefinitionTypeCompletions(query, false, defTypes, scopeMgr);
            for (const item of completions) {
                const label = getLabel(item);
                if (label && !['#', '!', '*', 'System : Formula', 'System : Variable'].includes(label) && !label.startsWith('System :')) {
                    addItem(label);
                    if (itemsMap.size >= limit) break;
                }
            }
            for (const dt of defTypes) {
                const formatted = scopeMgr.definitionTypeLabels?.get(dt) || (dt.charAt(0).toUpperCase() + dt.slice(1).toLowerCase());
                if (!query || formatted.toLowerCase().includes(query.toLowerCase())) {
                    addItem(formatted);
                    if (itemsMap.size >= limit) break;
                }
            }
        } else if (category === 'schemaType') {
            const primaryList = scopeMgr.getAllPrimarySchemas();
            for (const sName of primaryList) {
                const schemaSym = scopeMgr.resolveSchema(sName);
                const originalName = schemaSym?.name || sName;
                if (!query || originalName.toLowerCase().includes(query.toLowerCase())) {
                    addItem(originalName);
                    if (itemsMap.size >= limit) break;
                }
            }
        } else if (category === 'definitionName' || category === 'collection' || category === 'report') {
            const targetDefType = category === 'definitionName' ? (params.defType || 'Collection') : category;
            if (targetDefType.toLowerCase().trim() === 'system') {
                const canonicalSubtypes = ['Formulae', 'Variables', 'Events', 'UDF', 'Notification', 'Numbering', 'Form Keys', 'Menu Keys'];
                for (const st of canonicalSubtypes) {
                    if (!query || st.toLowerCase().includes(query.toLowerCase())) {
                        addItem(st);
                        if (itemsMap.size >= limit) break;
                    }
                }
            } else {
                const completions = getSuggestionsForDefinitionType(targetDefType, query, scopeMgr, true, projectScope);
                completions.sort((a, b) => (a.sortText || a.label).localeCompare(b.sortText || b.label, undefined, { sensitivity: 'base' }));
                for (const item of completions) {
                    const label = getLabel(item);
                    if (label) {
                        addItem(label);
                        if (itemsMap.size >= limit) break;
                    }
                }
            }
        } else if (category === 'staticVariable') {
            const standardStaticVars = [
                'SVCURRENTCOMPANY', 'SVEXPORTFORMAT', 'SVFROMDATE', 'SVTODATE',
                'SVMSTIMPORTFORMAT', 'EXPLODEFLAG', 'SVINVENTORY', 'SVACCOUNTS',
                'SVCOMPANY', 'SVVOUCHERTYPE', 'SVCOSTCENTRE', 'SVGODOWN',
                'SVVIEWNAME', 'SVPRINTING', 'SVEXPORT'
            ];
            for (const sv of standardStaticVars) {
                if (!query || sv.toLowerCase().includes(query.toLowerCase())) {
                    addItem(sv, sv);
                    if (itemsMap.size >= limit) break;
                }
            }
            const vars = getSuggestionsForDefinitionType('variable', query, scopeMgr, true, projectScope);
            for (const item of vars) {
                const label = getLabel(item);
                if (label) {
                    const formatted = label.toUpperCase().startsWith('SV') ? label.toUpperCase() : label;
                    addItem(label, formatted);
                    if (itemsMap.size >= limit) break;
                }
            }
        } else if (category === 'attributeValue') {
            const defType = params.defType || 'Collection';
            const attrName = params.attributeName || '';

            if (defType.toLowerCase().trim() === 'system') {
                const sysSubtype = (params.currentDefinition?.name || 'Formulae').toLowerCase().trim();
                if (sysSubtype.startsWith('var')) {
                    const varTypes = ['String', 'Logical', 'Number', 'Date', 'Amount', 'Quantity', 'Logical : Yes', 'Logical : No', 'String : ""', 'Number : 0'];
                    for (const vt of varTypes) {
                        if (!query || vt.toLowerCase().includes(query.toLowerCase())) {
                            addItem(vt);
                        }
                    }
                } else if (sysSubtype.startsWith('udf')) {
                    const udfTypes = ['String : 1001', 'Amount : 1002', 'Number : 1003', 'Date : 1004', 'Logical : 1005', 'Quantity : 1006'];
                    for (const ut of udfTypes) {
                        if (!query || ut.toLowerCase().includes(query.toLowerCase())) {
                            addItem(ut);
                        }
                    }
                } else if (sysSubtype.startsWith('event')) {
                    const eventHooks = ['Form Accept : Yes : Form Accept', 'Line Focus : Yes : Line Focus', 'Button Action : Yes : Call'];
                    for (const eh of eventHooks) {
                        if (!query || eh.toLowerCase().includes(query.toLowerCase())) {
                            addItem(eh);
                        }
                    }
                } else {
                    const formulaExamples = [
                        '$$SysInfo:SystemDate', '$$SysInfo:SystemTimeHMS', '$$String:...',
                        '$$InWords:$Amount + " Only"', '$$IsEmpty:...', '$$LocaleString:...',
                        '$$CollAmtTotal:...', 'NOT $$IsEmpty:...', 'if $$IsEmpty:... then "" else ...'
                    ];
                    for (const fe of formulaExamples) {
                        if (!query || fe.toLowerCase().includes(query.toLowerCase())) {
                            addItem(fe);
                        }
                    }
                    for (const fn of scopeMgr.getAllFunctions()) {
                        if (!query || fn.name.toLowerCase().includes(query.toLowerCase())) {
                            addItem(`$$${fn.name}`);
                            if (itemsMap.size >= limit) break;
                        }
                    }
                }
            } else {
                let objectScopeName: string | undefined;
                if (params.currentDefinition && params.currentDefinition.attributes) {
                    const typeAttr = params.currentDefinition.attributes.find(a =>
                        a.name.toLowerCase().trim() === 'type' || a.name.toLowerCase().trim() === 'object'
                    );
                    if (typeAttr && typeAttr.values && typeAttr.values.length > 0) {
                        objectScopeName = typeAttr.values[0].trim();
                    }
                }

                const currentScope: any = objectScopeName ? { objectScope: objectScopeName } : undefined;

                let valueParts: string[] = [];
                if (params.currentDefinition && params.currentDefinition.attributes) {
                    const currentAttr = params.currentDefinition.attributes.find(a =>
                        a.name.toLowerCase().trim() === attrName.toLowerCase().trim()
                    );
                    if (currentAttr && currentAttr.values) {
                        valueParts = currentAttr.values;
                    }
                }

                const mockDefNode: any = params.currentDefinition ? {
                    kind: 0,
                    type: { text: defType },
                    name: { text: params.currentDefinition.name || '' },
                    attributes: (params.currentDefinition.attributes || []).map(a => ({
                        name: { text: a.name },
                        value: (a.values || []).map(v => ({ text: v, value: v }))
                    }))
                } : undefined;

                const completionCtx: CompletionContext = {
                    type: 'attribute_value',
                    hasModifier: false,
                    defType,
                    attributeName: attrName,
                    paramIndex: params.paramIndex ?? 0,
                    partial: query,
                    valueParts
                };

                const completions = provideAttributeValueCompletions(
                    scopeMgr,
                    defType,
                    completionCtx,
                    projectScope,
                    currentScope,
                    mockDefNode
                );

                completions.sort((a, b) => (a.sortText || a.label).localeCompare(b.sortText || b.label, undefined, { sensitivity: 'base' }));

                for (const item of completions) {
                    const label = getLabel(item);
                    if (label) {
                        addItem(label);
                        if (itemsMap.size >= limit) break;
                    }
                }

                const normAttr = attrName.toLowerCase().trim();
                if (itemsMap.size === 0) {
                    if (normAttr === 'form') {
                        for (const item of getSuggestionsForDefinitionType('form', query, scopeMgr, true, projectScope)) {
                            addItem(getLabel(item));
                        }
                    } else if (normAttr === 'part' || normAttr === 'parts') {
                        for (const item of getSuggestionsForDefinitionType('part', query, scopeMgr, true, projectScope)) {
                            addItem(getLabel(item));
                        }
                    } else if (normAttr === 'line' || normAttr === 'lines') {
                        for (const item of getSuggestionsForDefinitionType('line', query, scopeMgr, true, projectScope)) {
                            addItem(getLabel(item));
                        }
                    } else if (normAttr === 'field' || normAttr === 'fields' || normAttr === 'rightfield' || normAttr === 'leftfield') {
                        for (const item of getSuggestionsForDefinitionType('field', query, scopeMgr, true, projectScope)) {
                            addItem(getLabel(item));
                        }
                    } else if (normAttr === 'collection' || normAttr === 'sourcecollection' || normAttr === 'childof') {
                        for (const item of getSuggestionsForDefinitionType('collection', query, scopeMgr, true, projectScope)) {
                            addItem(getLabel(item));
                        }
                    } else if (normAttr === 'type' && defType.toLowerCase() === 'collection') {
                        for (const item of provideSchemaTypeCompletions(scopeMgr, query)) {
                            addItem(getLabel(item));
                        }
                    }
                }
            }
        }

        const items = Array.from(itemsMap.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

        return {
            category,
            items,
            defType: params.defType || (category === 'definitionName' ? 'Collection' : undefined),
            attributeName: params.attributeName,
            paramIndex: params.paramIndex
        };
    }

    public async parseEnvelopeXml(params: { xml: string; uri?: string; projectId?: string }): Promise<PlaygroundStateDTO> {
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        return parseXmlEnvelopeToPlaygroundState(params.xml, scopeMgr);
    }

    public async getAttributesForDefType(params: { defType: string; uri?: string; projectId?: string }): Promise<DefTypeAttributeDTO[]> {
        if (!params || !params.defType) return [];
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        const norm = params.defType.replace(/\s+/g, '').toLowerCase();

        if (norm === 'system') {
            return [];
        }

        const canonical = scopeMgr.getCanonicalTypeName ? scopeMgr.getCanonicalTypeName(norm) : norm;

        const attrMap = scopeMgr.globalScope.attributes.get(canonical) || scopeMgr.globalScope.attributes.get(norm);
        if (!attrMap) return [];

        const results: DefTypeAttributeDTO[] = [];
        const seen = new Set<string>();

        for (const attr of attrMap.values()) {
            const key = attr.name.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                results.push({
                    name: attr.name,
                    description: attr.description,
                    type: attr.type,
                    isDiscrete: attr.isDiscrete,
                    parameters: attr.parameters
                });
            }
        }

        return results.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    public async getSchemaProperties(params: { schemaType: string; uri?: string; projectId?: string }): Promise<SchemaPropertyDTO[]> {
        if (!params || !params.schemaType) return [];
        const scopeMgr = this.getFallbackScopeManager(params.uri, params.projectId);
        const schema = scopeMgr.resolveSchema(params.schemaType);

        if (!schema || !schema.properties) return [];

        const results: SchemaPropertyDTO[] = [];
        for (const prop of schema.properties.values()) {
            results.push({
                name: prop.Name,
                isComplex: prop.IsComplex,
                isRepeated: prop.IsRepeated,
                dataType: prop.DataType,
                objectName: prop.ObjectName
            });
        }

        return results.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }
}
