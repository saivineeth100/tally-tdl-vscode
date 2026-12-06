import { ScopeManager } from './index';
import { inferDeclarativeDataContext } from './contextInference';
import { computeEffectiveDefinition, formatExtendedModifierSummary, readAttributesFromAstOrScope } from './effectiveDefinition';
import {
    Scope, ScopeKind, ScopeNodeDTO, ScopeTreeDTO,
    PaginatedSymbolsDTO, ScopeDetailsDTO, ScopeDetailVariable, ScopeDetailFormula, ScopeDetailChild,
    hasFunctionsAndActions, hasAttributes, hasSchemas, hasDefinitions, DefinitionScope
} from './types';
import {
    ActiveHierarchyDTO,
    ActiveHierarchyNodeDTO,
    BaseTdlIndexDTO,
    ContextSchemaDTO,
    DocsDefTypeSummaryDTO,
    DocsIndexDTO,
    EffectiveDefinitionDTO,
    ExplorerCategory,
    ExplorerSearchGroupDTO,
    ExplorerSearchHitDTO,
    ExplorerSearchResultDTO,
    PaginatedListDTO,
    ProjectIndexDTO,
    ProjectSummaryDTO,
    SchemaPropertyDetailDTO,
    ScopeModifierContributorDTO,
    SlimSymbolDTO,
    SymbolInfo,
    SymbolKind
} from 'tally-tdl-shared';
import { SourceFile } from '../../core/ast/ast';
import { findDefinitionAtOffset } from '../../core/ast/astQuery';
import { normalizeTypeName } from '../../utils/normalizeUtils';

const PROJ_SCOPE_PREFIX = '::proj::';

export function encodeProjectScopeId(projectId: string | undefined, rawScopeId: string): string {
    if (!projectId || !rawScopeId) return rawScopeId;
    if (
        rawScopeId === 'global' ||
        rawScopeId.startsWith('global_') ||
        rawScopeId.startsWith(PROJ_SCOPE_PREFIX)
    ) {
        return rawScopeId;
    }
    return `${PROJ_SCOPE_PREFIX}${encodeURIComponent(projectId)}::${rawScopeId}`;
}

interface CachedSymbolEntry {
    symbol: SymbolInfo;
    nameLower: string;
    searchKey: string;
}

export class ScopeViewerService {
    private manager: ScopeManager;
    private cachedScopeVersion = -1;
    private projectSortedCache = new Map<string, CachedSymbolEntry[]>();
    private globalSortedCache = new Map<string, CachedSymbolEntry[]>();
    private globalSignature = '';
    private schemaPropsCache = new Map<string, SchemaPropertyDetailDTO[]>();
    private cachedSchemaVersion = -1;

    constructor(manager: ScopeManager) {
        this.manager = manager;
    }

    private ensureCachesFresh(): void {
        if (this.cachedScopeVersion !== this.manager.scopeVersion) {
            this.projectSortedCache.clear();
            this.cachedScopeVersion = this.manager.scopeVersion;
        }
        if (this.cachedSchemaVersion !== this.manager.scopeVersion) {
            this.schemaPropsCache.clear();
            this.cachedSchemaVersion = this.manager.scopeVersion;
        }
        const gs = this.manager.globalScope;
        const sig = `${gs.functions.size}:${gs.actions.size}:${gs.schemas.size}:${gs.attributes.size}:${gs.definitions.size}`;
        if (sig !== this.globalSignature) {
            this.globalSortedCache.clear();
            this.globalSignature = sig;
        }
    }

    private buildSearchKey(sym: SymbolInfo): string {
        const parts: string[] = [];
        if (sym.name) parts.push(sym.name.toLowerCase());
        if (sym.definitionType) parts.push(sym.definitionType.toLowerCase());
        if ((sym as any).category) parts.push(String((sym as any).category).toLowerCase());
        if ((sym as any).description) parts.push(String((sym as any).description).toLowerCase());
        if ((sym as any).returnType) parts.push(String((sym as any).returnType).toLowerCase());
        if ((sym as any).aliases) parts.push(String((sym as any).aliases).toLowerCase());
        if ('serializedProperties' in (sym as any) && Array.isArray((sym as any).serializedProperties)) {
            for (const p of (sym as any).serializedProperties) {
                if (p?.name) parts.push(String(p.name).toLowerCase());
                if (p?.DataType) parts.push(String(p.DataType).toLowerCase());
                if (p?.ObjectName) parts.push(String(p.ObjectName).toLowerCase());
            }
        }
        if ('serializedComplexProperties' in (sym as any) && Array.isArray((sym as any).serializedComplexProperties)) {
            for (const p of (sym as any).serializedComplexProperties) {
                if (p?.name) parts.push(String(p.name).toLowerCase());
                if (p?.type) parts.push(String(p.type).toLowerCase());
            }
        }
        return parts.join(' ');
    }

    private getSortedBucket(scope: Scope, scopeIdKey: string, kind: string): CachedSymbolEntry[] {
        this.ensureCachesFresh();
        const isGlobal = scope.kind === ScopeKind.Global;
        const cache = isGlobal ? this.globalSortedCache : this.projectSortedCache;
        const cacheKey = `${scopeIdKey}::${kind.toLowerCase()}`;
        const cached = cache.get(cacheKey);
        if (cached) return cached;

        const raw = this.collectSymbols(scope, kind);
        const entries: CachedSymbolEntry[] = raw
            .filter((s): s is SymbolInfo => Boolean(s))
            .map(s => ({
                symbol: s,
                nameLower: (s.name || '').toLowerCase(),
                searchKey: this.buildSearchKey(s)
            }));

        entries.sort((a, b) => (a.symbol.name || '').localeCompare(b.symbol.name || ''));
        cache.set(cacheKey, entries);
        return entries;
    }

    /**
     * Serialize the entire scope hierarchy relevant to a file for debugging/visualization
     */
    public serializeScopeTree(_uri: string): ScopeTreeDTO {
        return [
            this.serializeNode(this.manager.globalScope, 0, 0),
            this.serializeNode(this.manager.projectScope, 0, 0)
        ];
    }

    public getScopeChildren(scopeId: string): ScopeNodeDTO[] {
        if (scopeId === 'project_Files') {
            return this.manager.projectScope.childScopes.map(c => this.serializeNode(c, 0, 0));
        }

        const target =
            this.manager.getScopeById(scopeId) ||
            (scopeId === 'global' ? this.manager.globalScope : undefined) ||
            (scopeId === 'project' ? this.manager.projectScope : undefined);

        if (target) {
            const serialized = this.serializeNode(target, 0, 1);
            return serialized.children;
        }
        return [];
    }

    public getScopeChildrenPaginated(scopeId: string, page = 1, limit = 50): PaginatedListDTO<ScopeNodeDTO> {
        const all = this.getScopeChildren(scopeId);
        const safePage = Math.max(1, page);
        const safeLimit = Math.max(1, Math.min(limit, 500));
        const start = (safePage - 1) * safeLimit;
        const items = all.slice(start, start + safeLimit);
        return {
            items,
            totalCount: all.length,
            page: safePage,
            limit: safeLimit,
            hasMore: start + items.length < all.length
        };
    }

    public getScopeNode(scopeId: string): ScopeNodeDTO | undefined {
        const target =
            this.manager.getScopeById(scopeId) ||
            (scopeId === 'global' ? this.manager.globalScope : undefined) ||
            (scopeId === 'project' ? this.manager.projectScope : undefined);

        if (target) {
            return this.serializeNode(target, 0, 0);
        }
        return undefined;
    }

    /**
     * Get a comprehensive breakdown of a scope for definition-level inspection
     */
    public getScopeDetails(
        scopeId: string,
        projectId?: string,
        getAst?: (uri: string) => SourceFile | undefined
    ): ScopeDetailsDTO | undefined {
        let realScopeId = scopeId;
        if (realScopeId.endsWith('_Attributes')) realScopeId = realScopeId.replace('_Attributes', '');
        if (realScopeId.endsWith('_Schemas')) realScopeId = realScopeId.replace('_Schemas', '');
        if (realScopeId.endsWith('_Definitions')) realScopeId = realScopeId.replace('_Definitions', '');

        const target =
            this.manager.getScopeById(realScopeId) ||
            (realScopeId === 'global' ? this.manager.globalScope : undefined) ||
            (realScopeId === 'project' ? this.manager.projectScope : undefined) ||
            this.findScopeById(this.manager.globalScope, realScopeId) ||
            this.findScopeById(this.manager.projectScope, realScopeId);

        if (!target) return undefined;

        const defSymbol = (target as any).definition;
        const parts = target.id.split(':');
        const defaultType = parts.length > 1 ? parts[0] : target.kind;
        const defaultName = parts.length > 1 ? parts.slice(1).join(':') : target.id;

        const name = defSymbol?.name || defaultName;
        const definitionType = defSymbol?.definitionType || defaultType;
        const nameLower = name.toLowerCase();
        const idLower = target.id.toLowerCase();

        // 1. Variables
        const variables: ScopeDetailVariable[] = [];
        for (const v of target.variables.values()) {
            variables.push({
                name: v.name,
                dataType: (v as any).dataType || (v as any).valueType,
                value: (v as any).value,
                isSystemVariable: (v as any).isSystemVariable,
                description: v.description,
                range: (v as any).start !== undefined && (v as any).end !== undefined ? { start: (v as any).start, end: (v as any).end } : undefined
            });
        }
        variables.sort((a, b) => a.name.localeCompare(b.name));

        // 2. Formulas
        const formulas: ScopeDetailFormula[] = [];
        for (const f of target.formulas.values()) {
            formulas.push({
                name: f.name,
                value: (f as any).value || (f as any).expression,
                parameters: (f as any).parameters,
                range: (f as any).start !== undefined && (f as any).end !== undefined ? { start: (f as any).start, end: (f as any).end } : undefined
            });
        }
        formulas.sort((a, b) => a.name.localeCompare(b.name));

        // 3. Fetched and Computed Fields, Object/Collection Scopes
        let fetchedFields: string[] = [];
        let computedFields: string[] = [];
        let objectScope: string | undefined;
        let collectionScope: string | undefined;
        let accessName: string | undefined;

        if (target.kind === ScopeKind.Definition) {
            const defNode = target as DefinitionScope;
            if (defNode.fetchedFields) fetchedFields = Array.from(defNode.fetchedFields);
            if (defNode.computedFields) computedFields = Array.from(defNode.computedFields);
            objectScope = defNode.objectScope;
            collectionScope = defNode.collectionScope;
            accessName = defNode.accessName;
        } else if (target.kind === ScopeKind.Function) {
            const fnNode = target as any;
            objectScope = fnNode.objectScope;
            collectionScope = fnNode.collectionScope;
        }

        const inferredObjectScope = inferDeclarativeDataContext(this.manager, target).sourceSchemaStack[0];

        // 4. Parents & Uses & Modifiers
        const parentIds = this.manager.getParentDefinitions(idLower) || this.manager.getParentDefinitions(nameLower);
        const structuralParents = parentIds
            ? Array.from(parentIds).map(p => encodeProjectScopeId(projectId, p))
            : undefined;

        const useIds =
            this.manager.getUseInheritance(idLower) ||
            this.manager.getUseInheritance(nameLower) ||
            ((target as any).uses ? (target as any).uses : undefined);
        const usedDefinitions: string[] = useIds
            ? (Array.from(useIds) as string[]).map(u => encodeProjectScopeId(projectId, u))
            : [];

        const contributors = this.manager.getAllModifierContributors(idLower);
        const modifiers: ScopeModifierContributorDTO[] = contributors.map(c => ({
            targetId: encodeProjectScopeId(projectId, c.targetDefinitionId),
            modifierKind: c.modifierKind,
            uri: c.uri,
            start: c.range.start,
            end: c.range.end,
            condition: c.condition,
            summary: formatExtendedModifierSummary(c),
            projectId
        }));
        const modifiersCount = modifiers.length;

        // 5. Structural Children Grouped by Type
        const childrenByType: Record<string, ScopeDetailChild[]> = {};

        const addChild = (
            childType: string,
            childName: string,
            childId: string,
            childUri?: string,
            childStart?: number,
            childEnd?: number,
            childDesc?: string
        ) => {
            const normalizedChildType = childType ? childType.charAt(0).toUpperCase() + childType.slice(1) : 'Unknown';
            if (!childrenByType[normalizedChildType]) {
                childrenByType[normalizedChildType] = [];
            }
            const namespacedChildId = encodeProjectScopeId(projectId, childId);
            if (
                !childrenByType[normalizedChildType].some(
                    c => c.id.toLowerCase() === namespacedChildId.toLowerCase() || c.name.toLowerCase() === childName.toLowerCase()
                )
            ) {
                const childChildIds = this.manager.getChildDefinitions(childId.toLowerCase()) || this.manager.getChildDefinitions(childName.toLowerCase());
                const childCount = childChildIds ? childChildIds.size : undefined;

                childrenByType[normalizedChildType].push({
                    name: childName,
                    id: namespacedChildId,
                    definitionType: normalizedChildType,
                    description: childDesc,
                    uri: childUri,
                    start: childStart,
                    end: childEnd,
                    childCount
                });
            }
        };

        // Source A: childDefinitions map from manager (Base + Project + Modifiers)
        const managerChildIds = this.manager.getChildDefinitions(idLower) || this.manager.getChildDefinitions(nameLower);
        if (managerChildIds) {
            for (const childId of managerChildIds) {
                const childScope = this.manager.getScopeById(childId);
                const cParts = childId.split(':');
                const cType = (childScope as any)?.definition?.definitionType || (cParts.length > 1 ? cParts[0] : 'Child');
                const cName = (childScope as any)?.definition?.name || (cParts.length > 1 ? cParts.slice(1).join(':') : childId);
                const cUri = childScope?.uri || (childScope as any)?.definition?.uri;
                const cStart = childScope?.range?.start ?? (childScope as any)?.definition?.start;
                const cEnd = childScope?.range?.end ?? (childScope as any)?.definition?.end;
                const cDesc = (childScope as any)?.definition?.description;
                addChild(cType, cName, childId, cUri, cStart, cEnd, cDesc);
            }
        }

        // Source B: DefinitionScope.structuralChildren map
        if (target.kind === ScopeKind.Definition) {
            const defScope = target as DefinitionScope;
            if (defScope.structuralChildren) {
                for (const [type, names] of defScope.structuralChildren.entries()) {
                    for (const childName of names) {
                        const childId = `${type}:${childName}`;
                        const childScope = this.manager.getScopeById(childId);
                        const cUri = childScope?.uri || (childScope as any)?.definition?.uri;
                        const cStart = childScope?.range?.start ?? (childScope as any)?.definition?.start;
                        const cEnd = childScope?.range?.end ?? (childScope as any)?.definition?.end;
                        const cDesc = (childScope as any)?.definition?.description;
                        addChild(type, childName, childId, cUri, cStart, cEnd, cDesc);
                    }
                }
            }
        }

        // Source C: direct childScopes
        if (target.childScopes && target.childScopes.length > 0) {
            for (const cs of target.childScopes) {
                if (cs.kind === ScopeKind.Definition || cs.kind === ScopeKind.Function) {
                    const csDef = (cs as any).definition;
                    const csParts = cs.id.split(':');
                    const csType = csDef?.definitionType || (csParts.length > 1 ? csParts[0] : cs.kind);
                    const csName = csDef?.name || (csParts.length > 1 ? csParts.slice(1).join(':') : cs.id);
                    addChild(csType, csName, cs.id, cs.uri || csDef?.uri, cs.range?.start ?? csDef?.start, cs.range?.end ?? csDef?.end, csDef?.description);
                }
            }
        }

        for (const type of Object.keys(childrenByType)) {
            childrenByType[type].sort((a, b) => a.name.localeCompare(b.name));
        }

        const { records: extractedAttrs } = readAttributesFromAstOrScope(target, this.manager, getAst);
        const rawAttributes = extractedAttrs.length > 0
            ? extractedAttrs.map(a => ({
                  name: a.name,
                  rawValue: a.rawValue,
                  modifierKind: a.modifierKind,
                  values: a.values,
                  start: a.start,
                  end: a.end
              }))
            : undefined;

        return {
            id: encodeProjectScopeId(projectId, target.id),
            name,
            kind: target.kind,
            projectId,
            definitionType,
            objectScope,
            collectionScope,
            accessName,
            inferredObjectScope,
            structuralParents,
            childrenByType,
            variables,
            formulas,
            fetchedFields,
            computedFields,
            usedDefinitions,
            modifiersCount,
            modifiers,
            rawAttributes,
            uri: target.uri || defSymbol?.uri,
            start: target.range?.start ?? defSymbol?.start,
            end: target.range?.end ?? defSymbol?.end
        };
    }

    private findScopeById(node: Scope, id: string): Scope | undefined {
        if (node.id.toLowerCase() === id.toLowerCase()) return node;
        for (const child of node.childScopes) {
            const found = this.findScopeById(child, id);
            if (found) return found;
        }
        return undefined;
    }

    private serializeNode(node: Scope, currentDepth: number, maxDepth: number): ScopeNodeDTO {
        const symbolGroups: { kind: string; count: number }[] = [];
        this.addBasicGroups(node, symbolGroups);
        this.addDefinitionGroups(node, symbolGroups);

        const children: ScopeNodeDTO[] = [];

        const childIds = this.manager.getChildDefinitions(node.id.toLowerCase());
        const structuralChildren = childIds ? Array.from(childIds) : undefined;
        const hasStructuralChildrenNode = structuralChildren && structuralChildren.length > 0;

        const hasRealChildren = node.childScopes.length > 0;
        const hasAttributesNode = hasAttributes(node);
        const hasSchemasNode = hasSchemas(node);
        const hasDefinitionsNode = hasDefinitions(node);
        const hasChildren = hasRealChildren || hasAttributesNode || hasSchemasNode || hasDefinitionsNode || !!hasStructuralChildrenNode;

        if (currentDepth < maxDepth) {
            this.addAttributeGroups(node, children);
            this.addSchemaGroups(node, children);
            this.addDefinitionsGroups(node, children);
            if (structuralChildren) {
                const structuralChildNodes = structuralChildren
                    .map(id => this.manager.getScopeById(id))
                    .filter((s): s is Scope => s !== undefined);

                if (structuralChildNodes.length > 0) {
                    children.push({
                        id: `${node.id}_Structural`,
                        name: 'Structural Hierarchy',
                        kind: 'Structural Hierarchy',
                        range: undefined,
                        children: structuralChildNodes.map(c => this.serializeNode(c, currentDepth + 1, maxDepth)),
                        hasChildren: true,
                        _childrenLoaded: true,
                        symbolGroups: []
                    } as any);
                }
            }

            const rawChildren = node.childScopes;
            if (node.kind === ScopeKind.Project && rawChildren.length > 0) {
                children.push({
                    id: `${node.id}_Files`,
                    kind: 'FilesCategory',
                    name: 'Files',
                    range: undefined,
                    children: [],
                    hasChildren: true,
                    _childrenLoaded: false,
                    symbolGroups: []
                } as any);
            } else {
                children.push(...rawChildren.map(c => this.serializeNode(c, currentDepth + 1, maxDepth)));
            }
        }

        const parentIds = this.manager.getParentDefinitions(node.id.toLowerCase());
        const structuralParents = parentIds ? Array.from(parentIds) : undefined;

        const useIds = this.manager.getUseInheritance(node.id.toLowerCase());
        const usedDefinitions = useIds ? Array.from(useIds) : undefined;

        let objectScope: string | undefined;
        let collectionScope: string | undefined;
        let accessName: string | undefined;
        let inferredObjectScope: string | undefined;
        if (node.kind === ScopeKind.Definition) {
            const defNode = node as DefinitionScope;
            objectScope = defNode.objectScope;
            collectionScope = defNode.collectionScope;
            accessName = defNode.accessName;
            inferredObjectScope = inferDeclarativeDataContext(this.manager, node).sourceSchemaStack[0];
        } else if (node.kind === ScopeKind.Function) {
            inferredObjectScope = inferDeclarativeDataContext(this.manager, node).sourceSchemaStack[0];
        }

        const displayName =
            node.kind === ScopeKind.Global
                ? 'Global Scope'
                : node.kind === ScopeKind.Project
                    ? `Project (${this.manager.projectId})`
                    : node.id;

        return {
            id: node.id,
            name: displayName,
            kind: node.kind,
            range: node.range,
            structuralParents,
            structuralChildren,
            usedDefinitions,
            objectScope,
            collectionScope,
            accessName,
            inferredObjectScope,
            symbolGroups,
            children,
            hasChildren
        };
    }

    private addBasicGroups(node: Scope, symbolGroups: { kind: string; count: number }[]) {
        if (node.variables.size > 0) symbolGroups.push({ kind: 'Variables', count: node.variables.size });
        if (node.formulas.size > 0) symbolGroups.push({ kind: 'Formulas', count: node.formulas.size });
        if ('functions' in node && (node as any).functions?.size > 0) {
            symbolGroups.push({ kind: 'Functions', count: (node as any).functions.size });
        }
        if ('actions' in node && (node as any).actions?.size > 0) {
            symbolGroups.push({ kind: 'Actions', count: (node as any).actions.size });
        }
        if ('udfs' in node && (node as any).udfs?.size > 0) {
            symbolGroups.push({ kind: 'UDFs', count: (node as any).udfs.size });
        }
    }

    private addDefinitionGroups(node: Scope, symbolGroups: { kind: string; count: number }[]) {
        if (node.kind === ScopeKind.Definition) {
            const defNode = node as DefinitionScope;
            if (defNode.uses && defNode.uses.size > 0) symbolGroups.push({ kind: 'Uses', count: defNode.uses.size });
            if (defNode.fetchedFields && defNode.fetchedFields.size > 0) {
                symbolGroups.push({ kind: 'FetchedFields', count: defNode.fetchedFields.size });
            }
            if (defNode.computedFields && defNode.computedFields.size > 0) {
                symbolGroups.push({ kind: 'ComputedFields', count: defNode.computedFields.size });
            }
        }
    }

    private addAttributeGroups(node: Scope, children: ScopeNodeDTO[]) {
        if (hasAttributes(node)) {
            const attrGroups: { kind: string; count: number }[] = [];
            for (const [defType, attrMap] of node.attributes.entries()) {
                if (attrMap.size > 0) {
                    attrGroups.push({ kind: `Attribute_${defType}`, count: attrMap.size });
                }
            }
            if (attrGroups.length > 0) {
                children.push({
                    id: `${node.id}_Attributes`,
                    kind: 'AttributesCategory',
                    range: undefined,
                    children: [],
                    symbolGroups: attrGroups
                } as any);
            }
        }
    }

    private addSchemaGroups(node: Scope, children: ScopeNodeDTO[]) {
        if (hasSchemas(node) && node.schemas.size > 0) {
            const schemaGroups: { kind: string; count: number }[] = [];
            for (const [, schemaObj] of node.schemas.entries()) {
                if (schemaObj.isPrimary) {
                    const propCount = schemaObj.properties.size + (schemaObj.complexProperties?.size || 0);
                    schemaGroups.push({ kind: `Schema_${schemaObj.name}`, count: propCount });
                }
            }
            children.push({
                id: `${node.id}_Schemas`,
                kind: 'SchemasCategory',
                range: undefined,
                children: [],
                symbolGroups: schemaGroups
            } as any);
        }
    }

    private addDefinitionsGroups(node: Scope, children: ScopeNodeDTO[]) {
        if (hasDefinitions(node)) {
            const defGroups: { kind: string; count: number }[] = [];
            for (const [defType, defMap] of node.definitions.entries()) {
                if (defMap.size > 0) {
                    defGroups.push({ kind: defType, count: defMap.size });
                }
            }
            if (defGroups.length > 0) {
                children.push({
                    id: `${node.id}_Definitions`,
                    kind: 'DefinitionsCategory',
                    range: undefined,
                    children: [],
                    symbolGroups: defGroups
                } as any);
            }
        }
    }

    /**
     * Get paginated symbols for a specific scope and kind using lazy sorted index caches.
     */
    public getSymbolsPaginated(scopeId: string, kind: string, page: number, limit: number, query?: string): PaginatedSymbolsDTO {
        let realScopeId = scopeId;
        if (realScopeId.endsWith('_Attributes')) realScopeId = realScopeId.replace('_Attributes', '');
        if (realScopeId.endsWith('_Schemas')) realScopeId = realScopeId.replace('_Schemas', '');
        if (realScopeId.endsWith('_Definitions')) realScopeId = realScopeId.replace('_Definitions', '');

        const scope =
            this.manager.getScopeById(realScopeId) ||
            (realScopeId === 'global' ? this.manager.globalScope : this.manager.projectScope);

        const safePage = Math.max(1, page || 1);
        const safeLimit = Math.max(1, Math.min(limit || 50, 500));
        const lowerKind = kind.toLowerCase();

        if (!scope) {
            return { symbols: [], totalCount: 0, page: safePage, limit: safeLimit, kind };
        }

        const cachedEntries = this.getSortedBucket(scope, realScopeId, kind);

        let symbols: SymbolInfo[];
        if (query && query.trim().length > 0) {
            const lowerQuery = query.trim().toLowerCase();
            if (lowerKind.startsWith('schema_')) {
                symbols = this.filterSchemaEntries(cachedEntries, lowerQuery);
            } else {
                symbols = cachedEntries.filter(e => e.searchKey.includes(lowerQuery)).map(e => e.symbol);
            }
        } else {
            const startIndex = (safePage - 1) * safeLimit;
            const totalCount = cachedEntries.length;
            let paginatedSymbols = cachedEntries.slice(startIndex, startIndex + safeLimit).map(e => e.symbol);

            if (this.shouldEnrichKind(kind, lowerKind)) {
                paginatedSymbols = this.enrichSymbols(paginatedSymbols);
            }

            return {
                symbols: paginatedSymbols,
                totalCount,
                page: safePage,
                limit: safeLimit,
                kind
            };
        }

        const totalCount = symbols.length;
        const startIndex = (safePage - 1) * safeLimit;
        let paginatedSymbols = symbols.slice(startIndex, startIndex + safeLimit);

        if (this.shouldEnrichKind(kind, lowerKind)) {
            paginatedSymbols = this.enrichSymbols(paginatedSymbols);
        }

        return {
            symbols: paginatedSymbols,
            totalCount,
            page: safePage,
            limit: safeLimit,
            kind
        };
    }

    private shouldEnrichKind(kind: string, lowerKind: string): boolean {
        return (
            kind !== 'Variables' &&
            kind !== 'Functions' &&
            kind !== 'Actions' &&
            kind !== 'Attributes' &&
            kind !== 'Schemas' &&
            kind !== 'PrimarySchemas' &&
            !lowerKind.startsWith('attribute_') &&
            !lowerKind.startsWith('schema_')
        );
    }

    private filterSchemaEntries(entries: CachedSymbolEntry[], lowerQuery: string): SymbolInfo[] {
        const results: SymbolInfo[] = [];
        for (const entry of entries) {
            const schema = entry.symbol as any;
            const scalarProps = Array.isArray(schema.serializedProperties) ? schema.serializedProperties : [];
            const complexProps = Array.isArray(schema.serializedComplexProperties) ? schema.serializedComplexProperties : [];

            const matchingScalar = scalarProps.filter((p: any) =>
                (p.name && p.name.toLowerCase().includes(lowerQuery)) ||
                (p.DataType && p.DataType.toLowerCase().includes(lowerQuery)) ||
                (p.ObjectName && p.ObjectName.toLowerCase().includes(lowerQuery))
            );
            const matchingComplex = complexProps.filter((p: any) =>
                (p.name && p.name.toLowerCase().includes(lowerQuery)) ||
                (p.type && p.type.toLowerCase().includes(lowerQuery)) ||
                (p.type && this.nestedSchemaMatchesQuery(p.type, lowerQuery, new Set([normalizeTypeName(schema.name || '')])))
            );

            if (
                matchingScalar.length > 0 ||
                matchingComplex.length > 0 ||
                entry.nameLower.includes(lowerQuery)
            ) {
                results.push({
                    ...schema,
                    serializedProperties: matchingScalar.length > 0 || matchingComplex.length > 0 ? matchingScalar : scalarProps,
                    serializedComplexProperties: matchingScalar.length > 0 || matchingComplex.length > 0 ? matchingComplex : complexProps
                });
            }
        }
        return results;
    }

    private nestedSchemaMatchesQuery(schemaName: string, lowerQuery: string, visited: Set<string>, depth = 0): boolean {
        if (depth >= 3) return false;
        const norm = normalizeTypeName(schemaName);
        if (!norm || visited.has(norm)) return false;
        visited.add(norm);

        const targetSchema = this.manager.getEffectiveSchema(schemaName);
        if (!targetSchema) return false;

        for (const prop of targetSchema.properties.values()) {
            if (
                prop.Name.toLowerCase().includes(lowerQuery) ||
                prop.DataType?.toLowerCase().includes(lowerQuery) ||
                prop.ObjectName?.toLowerCase().includes(lowerQuery)
            ) {
                return true;
            }
        }
        for (const [cName, cTarget] of targetSchema.complexProperties.entries()) {
            if (cName.toLowerCase().includes(lowerQuery) || cTarget.toLowerCase().includes(lowerQuery)) {
                return true;
            }
            if (this.nestedSchemaMatchesQuery(cTarget, lowerQuery, visited, depth + 1)) {
                return true;
            }
        }
        return false;
    }

    public getSchemaPropertiesPaginated(
        schemaName: string,
        page = 1,
        limit = 50,
        query?: string
    ): PaginatedListDTO<SchemaPropertyDetailDTO> {
        this.ensureCachesFresh();
        const safePage = Math.max(1, page);
        const safeLimit = Math.max(1, Math.min(limit, 500));
        const normKey = normalizeTypeName(schemaName);
        let allProps = this.schemaPropsCache.get(normKey);

        if (!allProps) {
            const schema = this.manager.getEffectiveSchema(schemaName);
            if (!schema) {
                return { items: [], totalCount: 0, page: safePage, limit: safeLimit, hasMore: false };
            }
            const merged = new Map<string, SchemaPropertyDetailDTO>();
            for (const prop of schema.properties.values()) {
                merged.set(normalizeTypeName(prop.Name), {
                    name: prop.Name,
                    isComplex: prop.IsComplex,
                    isRepeated: prop.IsRepeated,
                    dataType: prop.DataType,
                    objectName: prop.ObjectName,
                    isExtension: prop.IsExtension,
                    udfId: prop.UdfId,
                    uri: prop.Uri,
                    start: prop.Start,
                    end: prop.End
                });
            }
            for (const [cName, cTarget] of schema.complexProperties.entries()) {
                const cKey = normalizeTypeName(cName);
                const existing = merged.get(cKey);
                if (existing) {
                    if (!existing.isComplex) existing.isComplex = true;
                    if (!existing.objectName) existing.objectName = cTarget;
                } else {
                    merged.set(cKey, {
                        name: cName,
                        isComplex: true,
                        isRepeated: cName.toUpperCase().endsWith('.LIST'),
                        objectName: cTarget
                    });
                }
            }
            allProps = Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name));
            this.schemaPropsCache.set(normKey, allProps);
        }

        const q = query?.trim().toLowerCase();
        const filtered = q
            ? allProps.filter(
                  p =>
                      p.name.toLowerCase().includes(q) ||
                      (p.dataType && p.dataType.toLowerCase().includes(q)) ||
                      (p.objectName && p.objectName.toLowerCase().includes(q))
              )
            : allProps;

        const start = (safePage - 1) * safeLimit;
        const items = filtered.slice(start, start + safeLimit);
        return {
            items,
            totalCount: filtered.length,
            page: safePage,
            limit: safeLimit,
            hasMore: start + items.length < filtered.length
        };
    }

    private collectSymbols(scope: Scope, kind: string): SymbolInfo[] {
        const lowerKind = kind.toLowerCase();
        const symbols: SymbolInfo[] = [];

        if (lowerKind === 'variables') {
            symbols.push(...Array.from(scope.variables.values()));
        } else if (lowerKind === 'formulas') {
            symbols.push(...Array.from(scope.formulas.values()));
        } else if (lowerKind === 'uses' && scope.kind === ScopeKind.Definition) {
            const defScope = scope as DefinitionScope;
            if (defScope.uses) {
                for (const useId of defScope.uses) {
                    const parts = useId.split(':');
                    if (parts.length >= 2) {
                        const typeLower = parts[0];
                        const nameLower = parts.slice(1).join(':');
                        const mapMatch = this.manager.scopeIndex.get(typeLower);
                        if (mapMatch) {
                            const defScopes = mapMatch.get(nameLower);
                            if (defScopes) {
                                for (const ds of defScopes) {
                                    if (ds.kind === ScopeKind.Definition && (ds as DefinitionScope).definition) {
                                        symbols.push((ds as DefinitionScope).definition!);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else if (lowerKind === 'structuralchildren' && scope.kind === ScopeKind.Definition) {
            const defScope = scope as DefinitionScope;
            if (defScope.structuralChildren) {
                for (const [type, set] of defScope.structuralChildren.entries()) {
                    const mapMatch = this.manager.scopeIndex.get(type.toLowerCase());
                    if (mapMatch) {
                        for (const childName of set) {
                            const defScopes = mapMatch.get(childName.toLowerCase());
                            if (defScopes) {
                                for (const ds of defScopes) {
                                    if (ds.kind === ScopeKind.Definition && (ds as DefinitionScope).definition) {
                                        symbols.push((ds as DefinitionScope).definition!);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else if (lowerKind === 'fetchedfields' && scope.kind === ScopeKind.Definition) {
            const defScope = scope as DefinitionScope;
            if (defScope.fetchedFields) {
                for (const field of defScope.fetchedFields) {
                    symbols.push({ name: field, kind: SymbolKind.Field, uri: scope.uri || '', start: 0, end: 0, definitionType: 'Field' });
                }
            }
        } else if (lowerKind === 'computedfields' && scope.kind === ScopeKind.Definition) {
            const defScope = scope as DefinitionScope;
            if (defScope.computedFields) {
                for (const field of defScope.computedFields) {
                    symbols.push({ name: field, kind: SymbolKind.Field, uri: scope.uri || '', start: 0, end: 0, definitionType: 'Field' });
                }
            }
        } else if (lowerKind === 'functions' && 'functions' in scope && (scope as any).functions) {
            if (scope.kind === ScopeKind.Global) {
                const dedup = new Map<string, SymbolInfo>();
                for (const fn of (scope as any).functions.values() as Iterable<SymbolInfo>) {
                    dedup.set((fn.name || '').toLowerCase(), fn);
                }
                symbols.push(...dedup.values());
            } else {
                symbols.push(...(Array.from((scope as any).functions.values()) as SymbolInfo[]));
            }
        } else if (lowerKind === 'udfs' && 'udfs' in scope && (scope as any).udfs) {
            symbols.push(...(Array.from((scope as any).udfs.values()) as SymbolInfo[]));
        } else if (lowerKind === 'actions' && hasFunctionsAndActions(scope)) {
            const dedup = new Map<string, SymbolInfo>();
            for (const act of scope.actions.values()) {
                dedup.set((act.name || '').toLowerCase(), act);
            }
            symbols.push(...dedup.values());
        } else if ((lowerKind === 'attributes' || lowerKind === 'attributescategory') && hasAttributes(scope)) {
            for (const [defType, attrMap] of scope.attributes.entries()) {
                if (attrMap.size > 0) {
                    symbols.push({
                        name: this.manager.definitionTypeLabels.get(defType) || defType,
                        kind: SymbolKind.Unknown,
                        definitionType: 'Definition Type',
                        description: `${attrMap.size} attributes`
                    } as any);
                }
            }
        } else if (lowerKind.startsWith('attribute_') && hasAttributes(scope)) {
            const defType = kind.substring(10).trim();
            const attrMap = Array.from(scope.attributes.entries()).find(([k]) => k.toLowerCase().trim() === normalizeTypeName(defType))?.[1];
            if (attrMap) {
                const dedup = new Map<string, SymbolInfo>();
                for (const a of attrMap.values()) dedup.set(a.name.toLowerCase(), a);
                symbols.push(...dedup.values());
            }
        } else if ((lowerKind === 'schemas' || lowerKind === 'schemascategory') && hasSchemas(scope)) {
            symbols.push(...Array.from(scope.schemas.values()));
        } else if (lowerKind === 'primaryschemas' && hasSchemas(scope)) {
            const primarySet = new Set(this.manager.primarySchemaNames.map(n => n.toLowerCase()));
            for (const schema of scope.schemas.values()) {
                if ((schema as any).isPrimary || primarySet.has((schema.name || '').toLowerCase())) {
                    symbols.push(schema);
                }
            }
        } else if (lowerKind.startsWith('schema_') && hasSchemas(scope)) {
            const schemaName = kind.substring(7).trim();
            const schema =
                this.manager.getEffectiveSchema(schemaName) ||
                Array.from(scope.schemas.values()).find(s => s.name.toLowerCase().trim() === schemaName.toLowerCase());
            if (schema) {
                symbols.push({
                    ...schema,
                    serializedProperties: Array.from(schema.properties.entries()).map((entry: any) => ({ name: entry[0], ...entry[1] })),
                    serializedComplexProperties: Array.from(schema.complexProperties.entries()).map((entry: any) => ({ name: entry[0], type: entry[1] }))
                } as any);
            }
        } else if (hasDefinitions(scope) && scope.definitions) {
            const normTarget = normalizeTypeName(kind);
            const defMap = scope.definitions.get(normTarget) || Array.from(scope.definitions.entries()).find(([k]) => k.toLowerCase() === lowerKind)?.[1];
            if (defMap) {
                symbols.push(...defMap.values());
            }
        } else if (scope.kind === ScopeKind.Project) {
            const normTarget = normalizeTypeName(kind);
            for (const [defType, defMap] of this.manager.scopeIndex.entries()) {
                if (defType.toLowerCase() === lowerKind || defType === kind || defType === normTarget) {
                    for (const defScopes of defMap.values()) {
                        for (const defScope of defScopes) {
                            if (defScope.kind === ScopeKind.Definition || defScope.kind === ScopeKind.Function) {
                                const ds = defScope as DefinitionScope;
                                if (ds.definition) symbols.push(ds.definition);
                            }
                        }
                    }
                }
            }
        }

        return symbols;
    }

    private enrichSymbols(symbols: SymbolInfo[]): SymbolInfo[] {
        return symbols.map(s => {
            if (!s || !s.name) return s;
            const idKey = s.definitionType
                ? this.manager.normalizeScopeId(`${s.definitionType}:${s.name}`)
                : s.name.toLowerCase();
            const nameLower = s.name.toLowerCase();
            const children = this.manager.getChildDefinitions(idKey) || this.manager.getChildDefinitions(nameLower);
            const parents = this.manager.getParentDefinitions(idKey) || this.manager.getParentDefinitions(nameLower);
            const uses = this.manager.getUseInheritance(idKey) || this.manager.getUseInheritance(nameLower);
            const mods = this.manager.getAllModifierContributors(idKey);

            return {
                ...s,
                structuralChildren: children ? Array.from(children) : undefined,
                structuralParents: parents ? Array.from(parents) : undefined,
                usedDefinitions: uses ? Array.from(uses) : undefined,
                modifiersCount: mods.length
            } as any;
        });
    }

    // ---- EXPLORER, SEARCH, HIERARCHY & REFERENCE PROJECTIONS ----

    public searchExplorer(
        query: string,
        categories?: ExplorerCategory[],
        limitPerCategory = 10,
        projectId?: string
    ): ExplorerSearchResultDTO {
        const t0 = Date.now();
        const cleanQuery = (query || '').trim();
        const lowerQuery = cleanQuery.toLowerCase();
        const activeCategories = new Set<ExplorerCategory>(
            categories && categories.length > 0
                ? categories
                : ['project', 'basetdl', 'schemas', 'functions', 'actions', 'attributes']
        );

        const scoreMatch = (name: string, extraText?: string): number => {
            if (!lowerQuery) return 10;
            const lowerName = name.toLowerCase();
            if (lowerName === lowerQuery) return 100;
            if (lowerName.startsWith(lowerQuery)) return 80;
            const tokens = lowerQuery.split(/\s+/).filter(Boolean);
            if (tokens.length > 1 && tokens.every(t => lowerName.includes(t))) return 65;
            if (lowerName.includes(lowerQuery)) return 50;
            if (extraText && extraText.toLowerCase().includes(lowerQuery)) return 25;
            return 0;
        };

        const groups: ExplorerSearchGroupDTO[] = [];

        if (activeCategories.has('project')) {
            const hits: ExplorerSearchHitDTO[] = [];
            let totalCount = 0;
            const seen = new Set<string>();
            const pushProjectSym = (sym: SymbolInfo, scopeId: string) => {
                const key = `${scopeId.toLowerCase()}::${sym.uri}::${sym.start}`;
                if (seen.has(key)) return;
                const score = scoreMatch(sym.name, sym.definitionType);
                if (score <= 0) return;
                seen.add(key);
                totalCount++;
                hits.push({
                    id: encodeProjectScopeId(projectId, scopeId),
                    name: sym.name,
                    category: 'project',
                    kind: String(sym.kind),
                    definitionType: sym.definitionType,
                    detail: sym.definitionType,
                    score,
                    scopeId: encodeProjectScopeId(projectId, scopeId),
                    projectId,
                    uri: sym.uri,
                    start: sym.start,
                    end: sym.end,
                    isBaseTdl: false
                });
            };

            for (const [defType, defMap] of this.manager.scopeIndex.entries()) {
                for (const scopes of defMap.values()) {
                    for (const sc of scopes) {
                        const def = (sc as DefinitionScope).definition;
                        if (def) pushProjectSym(def, `${def.definitionType || defType}:${def.name}`);
                    }
                }
            }
            for (const v of this.manager.projectScope.variables.values()) pushProjectSym(v, `Variable:${v.name}`);
            for (const f of this.manager.projectScope.formulas.values()) pushProjectSym(f, `Formula:${f.name}`);
            for (const fn of this.manager.projectScope.functions.values()) pushProjectSym(fn, `Function:${fn.name}`);
            for (const u of this.manager.projectScope.udfs.values()) pushProjectSym(u, `UDF:${u.name}`);

            hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
            groups.push({ category: 'project', label: 'Project Definitions & UDFs', totalCount, items: hits.slice(0, limitPerCategory) });
        }

        if (activeCategories.has('basetdl')) {
            const hits: ExplorerSearchHitDTO[] = [];
            let totalCount = 0;
            for (const [defType, defMap] of this.manager.globalScope.definitions.entries()) {
                const labelType = this.manager.definitionTypeLabels.get(defType) || defType;
                for (const def of defMap.values()) {
                    const score = scoreMatch(def.name, def.definitionType || labelType);
                    if (score <= 0) continue;
                    totalCount++;
                    const scopeId = `${def.definitionType || labelType}:${def.name}`;
                    hits.push({
                        id: scopeId,
                        name: def.name,
                        category: 'basetdl',
                        kind: String(def.kind),
                        definitionType: def.definitionType || labelType,
                        detail: def.definitionType || labelType,
                        score,
                        scopeId,
                        uri: def.uri,
                        start: def.start,
                        end: def.end,
                        isBaseTdl: true
                    });
                }
            }
            hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
            groups.push({ category: 'basetdl', label: 'Base TDL Definitions', totalCount, items: hits.slice(0, limitPerCategory) });
        }

        if (activeCategories.has('schemas')) {
            const hits: ExplorerSearchHitDTO[] = [];
            let totalCount = 0;
            for (const schema of this.manager.getAllSchemas()) {
                let matchedPropSummary: string | undefined;
                let score = scoreMatch(schema.name);
                if (score === 0 && lowerQuery) {
                    for (const p of schema.properties.values()) {
                        if (p.Name.toLowerCase().includes(lowerQuery)) {
                            matchedPropSummary = `$${p.Name}${p.DataType ? ` (${p.DataType})` : ''}`;
                            score = 35;
                            break;
                        }
                    }
                    if (score === 0) {
                        for (const [cName, cTarget] of schema.complexProperties.entries()) {
                            if (cName.toLowerCase().includes(lowerQuery) || cTarget.toLowerCase().includes(lowerQuery)) {
                                matchedPropSummary = `${cName} -> ${cTarget}`;
                                score = 35;
                                break;
                            }
                        }
                    }
                }
                if (score <= 0) continue;
                totalCount++;
                hits.push({
                    id: `Schema_${schema.name}`,
                    name: schema.name,
                    category: 'schemas',
                    kind: 'Schema',
                    definitionType: 'Schema',
                    detail: matchedPropSummary || `${schema.properties.size} props`,
                    score,
                    scopeId: encodeProjectScopeId(projectId, 'project'),
                    projectId,
                    uri: schema.uri,
                    start: schema.start,
                    end: schema.end
                });
            }
            hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
            groups.push({ category: 'schemas', label: 'Schemas & Properties', totalCount, items: hits.slice(0, limitPerCategory) });
        }

        if (activeCategories.has('functions')) {
            const hits: ExplorerSearchHitDTO[] = [];
            let totalCount = 0;
            const seen = new Set<string>();
            for (const fn of this.manager.getAllFunctions()) {
                const key = fn.name.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                const score = scoreMatch(fn.name, `${fn.category || ''} ${fn.description || ''}`);
                if (score <= 0) continue;
                totalCount++;
                hits.push({
                    id: `Function:${fn.name}`,
                    name: fn.name,
                    category: 'functions',
                    kind: 'Function',
                    definitionType: 'Function',
                    detail: fn.category ? `${fn.category}${fn.returnType ? ` -> ${fn.returnType}` : ''}` : fn.returnType,
                    score,
                    uri: fn.uri,
                    start: fn.start,
                    end: fn.end
                });
            }
            hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
            groups.push({ category: 'functions', label: 'Functions ($$)', totalCount, items: hits.slice(0, limitPerCategory) });
        }

        if (activeCategories.has('actions')) {
            const hits: ExplorerSearchHitDTO[] = [];
            let totalCount = 0;
            const seen = new Set<string>();
            for (const act of this.manager.globalScope.actions.values()) {
                const key = act.name.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                const score = scoreMatch(act.name, `${act.category || ''} ${act.description || ''}`);
                if (score <= 0) continue;
                totalCount++;
                hits.push({
                    id: `Action:${act.name}`,
                    name: act.name,
                    category: 'actions',
                    kind: 'Action',
                    definitionType: 'Action',
                    detail: [act.category, act.mode].filter(Boolean).join(' • '),
                    score,
                    uri: act.uri,
                    start: act.start,
                    end: act.end
                });
            }
            hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
            groups.push({ category: 'actions', label: 'Actions', totalCount, items: hits.slice(0, limitPerCategory) });
        }

        if (activeCategories.has('attributes')) {
            const hits: ExplorerSearchHitDTO[] = [];
            let totalCount = 0;
            const seen = new Set<string>();
            for (const [defType, attrMap] of this.manager.globalScope.attributes.entries()) {
                const defLabel = this.manager.definitionTypeLabels.get(defType) || defType;
                for (const attr of attrMap.values()) {
                    const key = `${defLabel}::${attr.name.toLowerCase()}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const score = scoreMatch(attr.name, `${defLabel} ${attr.description || ''}`);
                    if (score <= 0) continue;
                    totalCount++;
                    hits.push({
                        id: `Attribute_${defLabel}:${attr.name}`,
                        name: attr.name,
                        category: 'attributes',
                        kind: 'Attribute',
                        definitionType: defLabel,
                        detail: `${defLabel} • ${attr.type || 'Attribute'}`,
                        score,
                        uri: attr.uri,
                        start: attr.start,
                        end: attr.end
                    });
                }
            }
            hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
            groups.push({ category: 'attributes', label: 'Definition Attributes', totalCount, items: hits.slice(0, limitPerCategory) });
        }

        return {
            query: cleanQuery,
            groups,
            elapsedMs: Date.now() - t0
        };
    }

    public getActiveHierarchy(
        sourceFile: SourceFile | undefined,
        uri: string | undefined,
        offset: number,
        direction: 'downstream' | 'upstream' = 'downstream',
        projectId?: string
    ): ActiveHierarchyDTO {
        if (!sourceFile || !uri) {
            return { direction, structural: [], inheritance: [], modifiers: [], projectId };
        }

        const defNode = findDefinitionAtOffset(sourceFile, offset);
        if (!defNode || !defNode.type?.text) {
            return { direction, structural: [], inheritance: [], modifiers: [], projectId };
        }

        const defType = defNode.type.text;
        const defName = defNode.name?.text || 'anonymous';
        const rawId = `${defType}:${defName}`;
        const normId = this.manager.normalizeScopeId(rawId);

        const buildStructuralTree = (id: string, depth: number, visited: Set<string>): ActiveHierarchyNodeDTO[] => {
            if (depth >= 4) return [];
            const edges =
                direction === 'downstream'
                    ? this.manager.getChildDefinitions(id)
                    : this.manager.getParentDefinitions(id);
            if (!edges || edges.size === 0) return [];

            // Avoid excessive template fanout in upstream mode by prioritizing project-local parents
            let edgeList = Array.from(edges);
            if (direction === 'upstream' && edgeList.length > 40) {
                const projParents = this.manager.parentDefinitions.get(id);
                if (projParents && projParents.size > 0) {
                    edgeList = Array.from(projParents);
                } else {
                    edgeList = edgeList.slice(0, 40);
                }
            } else if (edgeList.length > 60) {
                edgeList = edgeList.slice(0, 60);
            }

            const nodes: ActiveHierarchyNodeDTO[] = [];
            for (const targetId of edgeList) {
                if (visited.has(targetId)) continue;
                const nextVisited = new Set(visited);
                nextVisited.add(targetId);

                const sc = this.manager.getScopeById(targetId);
                const def = (sc as DefinitionScope | undefined)?.definition;
                const parts = targetId.split(':');
                const tType = def?.definitionType || (parts.length > 1 ? parts[0] : 'Definition');
                const tName = def?.name || (parts.length > 1 ? parts.slice(1).join(':') : targetId);
                const tUri = sc?.uri || def?.uri;
                const children = buildStructuralTree(targetId, depth + 1, nextVisited);

                nodes.push({
                    id: targetId,
                    name: tName,
                    definitionType: tType,
                    uri: tUri,
                    start: sc?.range?.start ?? def?.start,
                    end: sc?.range?.end ?? def?.end,
                    isBaseTdl: Boolean(tUri?.startsWith('basetdl://') || tUri === 'global:metadata'),
                    hasChildren: children.length > 0,
                    children
                });
            }
            return nodes.sort((a, b) => a.definitionType.localeCompare(b.definitionType) || a.name.localeCompare(b.name));
        };

        const structural = buildStructuralTree(normId, 0, new Set([normId]));

        // Inheritance & Variants: multi-level Use, Option/Switch, Collection/SourceCollection
        const inheritance: ActiveHierarchyNodeDTO[] = [];
        const buildUseNodes = (id: string, depth: number, visited: Set<string>): ActiveHierarchyNodeDTO[] => {
            if (depth >= 4) return [];
            const uses = this.manager.getUseInheritance(id);
            if (!uses || uses.size === 0) return [];
            const result: ActiveHierarchyNodeDTO[] = [];
            for (const useId of uses) {
                if (visited.has(useId)) continue;
                const nextVisited = new Set(visited);
                nextVisited.add(useId);
                const sc = this.manager.getScopeById(useId);
                const def = (sc as DefinitionScope | undefined)?.definition;
                const parts = useId.split(':');
                const tType = def?.definitionType || parts[0] || defType;
                const tName = def?.name || parts.slice(1).join(':') || useId;
                const tUri = sc?.uri || def?.uri;
                const children = buildUseNodes(useId, depth + 1, nextVisited);
                result.push({
                    id: useId,
                    name: tName,
                    definitionType: tType,
                    relation: 'Use',
                    uri: tUri,
                    start: sc?.range?.start ?? def?.start,
                    end: sc?.range?.end ?? def?.end,
                    isBaseTdl: Boolean(tUri?.startsWith('basetdl://') || tUri === 'global:metadata'),
                    hasChildren: children.length > 0,
                    children
                });
            }
            return result;
        };

        inheritance.push(...buildUseNodes(normId, 0, new Set([normId])));

        const currentScope = this.manager.getScopeById(normId) as DefinitionScope | undefined;
        if (currentScope?.collectionScope) {
            const collId = this.manager.normalizeScopeId(`collection:${currentScope.collectionScope}`);
            const collScope = this.manager.getScopeById(collId);
            const collDef = (collScope as DefinitionScope | undefined)?.definition;
            inheritance.push({
                id: collId,
                name: collDef?.name || currentScope.collectionScope,
                definitionType: 'Collection',
                relation: 'Collection',
                uri: collScope?.uri || collDef?.uri,
                start: collScope?.range?.start ?? collDef?.start,
                end: collScope?.range?.end ?? collDef?.end,
                isBaseTdl: Boolean(collScope?.uri?.startsWith('basetdl://'))
            });
        }
        if (currentScope?.sourceCollections) {
            for (const srcColl of currentScope.sourceCollections) {
                const collId = this.manager.normalizeScopeId(`collection:${srcColl}`);
                const collScope = this.manager.getScopeById(collId);
                const collDef = (collScope as DefinitionScope | undefined)?.definition;
                inheritance.push({
                    id: collId,
                    name: collDef?.name || srcColl,
                    definitionType: 'Collection',
                    relation: 'Source Collection',
                    uri: collScope?.uri || collDef?.uri,
                    start: collScope?.range?.start ?? collDef?.start,
                    end: collScope?.range?.end ?? collDef?.end,
                    isBaseTdl: Boolean(collScope?.uri?.startsWith('basetdl://'))
                });
            }
        }

        const allContributors = this.manager.getAllModifierContributors(normId);
        for (const c of allContributors) {
            if (c.modifierKind === 'Option' || c.modifierKind === 'Switch') {
                inheritance.push({
                    id: `${c.targetDefinitionId}:${c.range.start}`,
                    name: c.summary || c.modifierKind,
                    definitionType: c.modifierKind,
                    relation: c.condition ? `Condition: ${c.condition}` : c.modifierKind,
                    uri: c.uri,
                    start: c.range.start,
                    end: c.range.end,
                    isBaseTdl: Boolean(c.uri?.startsWith('basetdl://'))
                });
            }
        }

        const modifiers: ScopeModifierContributorDTO[] = allContributors
            .filter(c => c.modifierKind === '#' || c.modifierKind === '*' || c.modifierKind === 'Local')
            .map(c => ({
                targetId: c.targetDefinitionId,
                modifierKind: c.modifierKind,
                uri: c.uri,
                start: c.range.start,
                end: c.range.end,
                condition: c.condition,
                summary: c.summary,
                projectId
            }));

        return {
            enclosingDef: {
                id: normId,
                name: defName,
                definitionType: defType,
                uri,
                start: defNode.start,
                end: defNode.end
            },
            direction,
            structural,
            inheritance,
            modifiers,
            projectId
        };
    }

    public getSchemaForContext(uri: string | undefined, offset: number, projectId?: string): ContextSchemaDTO {
        if (!uri) {
            return { projectId };
        }
        const scope = this.manager.getScopeAt(uri, offset);
        if (!scope) {
            return { projectId };
        }
        const ctx = inferDeclarativeDataContext(this.manager, scope);
        const pinnedSchema = ctx.sourceSchemaStack[0];
        const defScope = scope as DefinitionScope;
        let sourceReason: string | undefined;
        if (defScope.collectionScope) {
            sourceReason = `Collection: ${defScope.collectionScope}`;
        } else if (defScope.objectScope) {
            sourceReason = `Object/Type: ${defScope.objectScope}`;
        } else if (pinnedSchema) {
            sourceReason = `Inferred from ${scope.id}`;
        }
        return {
            pinnedSchema,
            sourceReason,
            collectionName: defScope.collectionScope,
            projectId
        };
    }

    public getProjectIndex(projectId: string, projectName: string, projects: ProjectSummaryDTO[]): ProjectIndexDTO {
        const typeCounts = new Map<string, { label: string; count: number }>();
        let totalDefs = 0;

        for (const [defTypeLower, defMap] of this.manager.scopeIndex.entries()) {
            const label = this.manager.definitionTypeLabels.get(defTypeLower) || (defTypeLower.charAt(0).toUpperCase() + defTypeLower.slice(1));
            let count = 0;
            for (const arr of defMap.values()) {
                count += arr.length;
            }
            if (count > 0) {
                totalDefs += count;
                typeCounts.set(label, { label, count });
            }
        }

        const activeOverridesRaw = this.manager.getAllProjectModifierContributors();
        const activeOverrides: ScopeModifierContributorDTO[] = activeOverridesRaw.map(c => ({
            targetId: encodeProjectScopeId(projectId, c.targetDefinitionId),
            modifierKind: c.modifierKind,
            uri: c.uri,
            start: c.range.start,
            end: c.range.end,
            condition: c.condition,
            summary: formatExtendedModifierSummary(c),
            projectId
        }));

        const files = this.manager.projectScope.childScopes.map(c => ({
            ...this.serializeNode(c, 0, 0),
            id: encodeProjectScopeId(projectId, c.id),
            projectId,
            projectName
        }));

        const definitionTypes = Array.from(typeCounts.values())
            .map(v => ({ defType: v.label, count: v.count }))
            .sort((a, b) => a.defType.localeCompare(b.defType));

        return {
            projectId,
            projectName,
            projects,
            definitionTypes,
            activeOverrides,
            files,
            summaryCounts: {
                variables: this.manager.projectScope.variables.size,
                formulas: this.manager.projectScope.formulas.size,
                functions: this.manager.projectScope.functions.size,
                udfs: this.manager.projectScope.udfs.size,
                schemas: this.manager.projectScope.schemas.size,
                definitions: totalDefs,
                overrides: activeOverrides.length
            }
        };
    }

    public getBaseTdlIndex(): BaseTdlIndexDTO {
        const types: { defType: string; count: number; overriddenCount: number }[] = [];
        let totalCount = 0;

        for (const [defTypeLower, defMap] of this.manager.globalScope.definitions.entries()) {
            if (defMap.size === 0) continue;
            const label = this.manager.definitionTypeLabels.get(defTypeLower) || (defTypeLower.charAt(0).toUpperCase() + defTypeLower.slice(1));
            let overriddenCount = 0;
            for (const nameLower of defMap.keys()) {
                const defId = `${defTypeLower}:${nameLower}`;
                if (
                    this.manager.modifierContributions.has(defId) ||
                    this.manager.reinitializedDefinitions.has(defId) ||
                    this.manager.extendedModifiers.has(defId)
                ) {
                    overriddenCount++;
                }
            }
            totalCount += defMap.size;
            types.push({ defType: label, count: defMap.size, overriddenCount });
        }

        types.sort((a, b) => a.defType.localeCompare(b.defType));
        return { definitionTypes: types, totalCount };
    }

    public getDocsIndex(): DocsIndexDTO {
        const fnCats = new Map<string, number>();
        const seenFns = new Set<string>();
        for (const fn of this.manager.globalScope.functions.values()) {
            const key = fn.name.toLowerCase();
            if (seenFns.has(key)) continue;
            seenFns.add(key);
            const cat = fn.category || 'General';
            fnCats.set(cat, (fnCats.get(cat) || 0) + 1);
        }

        const actCats = new Map<string, number>();
        const seenActs = new Set<string>();
        for (const act of this.manager.globalScope.actions.values()) {
            const key = act.name.toLowerCase();
            if (seenActs.has(key)) continue;
            seenActs.add(key);
            const cat = act.category || 'General';
            actCats.set(cat, (actCats.get(cat) || 0) + 1);
        }

        const attrDefTypes: DocsDefTypeSummaryDTO[] = [];
        const seenDefTypes = new Set<string>();
        for (const [defTypeKey, attrMap] of this.manager.globalScope.attributes.entries()) {
            if (attrMap.size === 0) continue;
            const canonical = this.manager.getCanonicalTypeName(defTypeKey);
            if (seenDefTypes.has(canonical)) continue;
            seenDefTypes.add(canonical);
            const meta = this.manager.globalStore.definitionTypeMeta.get(canonical);
            const label = meta?.name || this.manager.definitionTypeLabels.get(canonical) || defTypeKey;
            attrDefTypes.push({
                name: label,
                count: attrMap.size,
                description: meta?.description,
                category: meta?.category,
                aliases: meta?.aliases
            });
        }
        attrDefTypes.sort((a, b) => a.name.localeCompare(b.name));

        return {
            functions: {
                categories: Array.from(fnCats.entries())
                    .map(([name, count]) => ({ name, count }))
                    .sort((a, b) => a.name.localeCompare(b.name)),
                totalCount: seenFns.size
            },
            actions: {
                categories: Array.from(actCats.entries())
                    .map(([name, count]) => ({ name, count }))
                    .sort((a, b) => a.name.localeCompare(b.name)),
                totalCount: seenActs.size
            },
            attributes: {
                defTypes: attrDefTypes,
                totalCount: attrDefTypes.length
            }
        };
    }

    public getBaseTdlPreview(scopeIdOrUri: string, getAst?: (uri: string) => SourceFile | undefined): string {
        const target = this.manager.getScopeById(scopeIdOrUri);
        const lines: string[] = [
            '/* Base TDL Read-Only Summary (Reconstructed from Base TDL Cache) */',
            ''
        ];

        if (!target) {
            lines.push(`;; Target URI / Scope: ${scopeIdOrUri}`);
            lines.push(';; Physical Tally Base TDL source is indexed in 7.0_basetdl.bin.');
            return lines.join('\n');
        }

        const defSym = (target as DefinitionScope).definition;
        const parts = target.id.split(':');
        const defType = defSym?.definitionType || parts[0] || 'Definition';
        const defName = defSym?.name || parts.slice(1).join(':') || target.id;

        lines.push(`;; Source: ${target.uri || 'global:metadata'}`);
        lines.push(`[${defType}: ${defName}]`);

        const { records: rawAttrs } = readAttributesFromAstOrScope(target, this.manager, getAst);
        if (rawAttrs.length > 0) {
            for (const a of rawAttrs) {
                lines.push(`    ${a.name} : ${a.rawValue}`);
            }
        }

        if (target.variables.size > 0) {
            lines.push('');
            lines.push('    ;; Variables');
            for (const v of target.variables.values()) {
                lines.push(`    Variable : ${v.name}${v.dataType ? ` : ${v.dataType}` : ''}`);
            }
        }
        if (target.formulas.size > 0) {
            lines.push('');
            lines.push('    ;; Local Formulas');
            for (const f of target.formulas.values()) {
                lines.push(`    ${f.name} : ${f.expression || ''}`);
            }
        }

        const projectMods = this.manager.modifierContributions.get(this.manager.normalizeScopeId(target.id));
        if (projectMods && projectMods.length > 0) {
            lines.push('');
            lines.push(`;; Active Project Modifiers (${projectMods.length}):`);
            for (const m of projectMods) {
                lines.push(`;;   [${m.modifierKind}${defType}: ${defName}] in ${m.uri}`);
            }
        }

        return lines.join('\n');
    }

    public getEffectiveDefinition(
        scopeId: string,
        getAst?: (uri: string) => SourceFile | undefined,
        projectId?: string
    ): EffectiveDefinitionDTO | undefined {
        return computeEffectiveDefinition(this.manager, scopeId, getAst, projectId);
    }

    public getGlobalSlimList(
        category: 'functions' | 'actions' | 'attributes' | 'basetdl',
        subCategory: string | undefined,
        page = 1,
        limit = 50,
        query?: string
    ): PaginatedListDTO<SlimSymbolDTO> {
        const safePage = Math.max(1, page);
        const safeLimit = Math.max(1, Math.min(limit, 500));
        const q = query?.trim().toLowerCase();
        const items: SlimSymbolDTO[] = [];

        if (category === 'functions') {
            const seen = new Set<string>();
            for (const fn of this.manager.globalScope.functions.values()) {
                const key = fn.name.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                if (subCategory && subCategory !== 'All' && (fn.category || 'General').toLowerCase() !== subCategory.toLowerCase()) continue;
                if (q && !key.includes(q) && !(fn.description || '').toLowerCase().includes(q) && !(fn.category || '').toLowerCase().includes(q)) continue;
                items.push({
                    id: `Function:${fn.name}`,
                    name: fn.name,
                    kind: 'Function',
                    definitionType: 'Function',
                    category: fn.category,
                    returnType: fn.returnType,
                    aliases: fn.aliases,
                    description: fn.description,
                    parameters: fn.parameters
                });
            }
        } else if (category === 'actions') {
            const seen = new Set<string>();
            for (const act of this.manager.globalScope.actions.values()) {
                const key = act.name.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                if (subCategory && subCategory !== 'All' && (act.category || 'General').toLowerCase() !== subCategory.toLowerCase()) continue;
                if (q && !key.includes(q) && !(act.description || '').toLowerCase().includes(q) && !(act.category || '').toLowerCase().includes(q)) continue;
                items.push({
                    id: `Action:${act.name}`,
                    name: act.name,
                    kind: 'Action',
                    definitionType: 'Action',
                    category: act.category,
                    mode: act.mode,
                    returnType: act.returnType,
                    aliases: act.aliases,
                    description: act.description,
                    parameters: act.parameters
                });
            }
        } else if (category === 'attributes') {
            const targetDefType = subCategory || 'Report';
            const normTarget = this.manager.getCanonicalTypeName(normalizeTypeName(targetDefType));
            const attrMap = this.manager.globalScope.attributes.get(normTarget);
            if (attrMap) {
                const seen = new Set<string>();
                for (const attr of attrMap.values()) {
                    const key = attr.name.toLowerCase();
                    if (seen.has(key)) continue;
                    seen.add(key);
                    if (q && !key.includes(q) && !(attr.description || '').toLowerCase().includes(q)) continue;
                    items.push({
                        id: `Attribute_${targetDefType}:${attr.name}`,
                        name: attr.name,
                        kind: 'Attribute',
                        definitionType: targetDefType,
                        type: attr.type,
                        isDiscrete: attr.isDiscrete,
                        aliases: attr.aliases,
                        description: attr.description,
                        parameters: attr.parameters
                    });
                }
            }
        } else if (category === 'basetdl') {
            const targetDefType = subCategory || 'Report';
            const normTarget = this.manager.getCanonicalTypeName(normalizeTypeName(targetDefType));
            const defMap = this.manager.globalScope.definitions.get(normTarget);
            if (defMap) {
                for (const def of defMap.values()) {
                    if (q && !def.name.toLowerCase().includes(q)) continue;
                    const normDefId = this.manager.normalizeScopeId(`${normTarget}:${def.name}`);
                    const hasProjectOverride =
                        this.manager.modifierContributions.has(normDefId) ||
                        this.manager.reinitializedDefinitions.has(normDefId) ||
                        this.manager.extendedModifiers.has(normDefId);
                    items.push({
                        id: `${def.definitionType || targetDefType}:${def.name}`,
                        name: def.name,
                        kind: String(def.kind),
                        definitionType: def.definitionType || targetDefType,
                        uri: def.uri,
                        start: def.start,
                        end: def.end,
                        isBaseTdl: true,
                        hasProjectOverride
                    });
                }
            }
        }

        items.sort((a, b) => a.name.localeCompare(b.name));
        const start = (safePage - 1) * safeLimit;
        const pageItems = items.slice(start, start + safeLimit);
        return {
            items: pageItems,
            totalCount: items.length,
            page: safePage,
            limit: safeLimit,
            hasMore: start + pageItems.length < items.length
        };
    }
}
