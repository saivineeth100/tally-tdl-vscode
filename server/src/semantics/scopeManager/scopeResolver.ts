import {
    SymbolInfo,
    SymbolKind,
    FunctionSymbol,
    VariableSymbol,
    FormulaSymbol,
    DefinitionSymbol,
    AttributeSymbol,
    ActionSymbol,
    SchemaSymbol,
    UdfSymbol
} from 'tally-tdl-shared';
import { Scope, ScopeKind, hasAttributes, GlobalScope, ProjectScope, ModifierContribution, DefinitionScope, FunctionScope } from './types';
import { ExternalLibraryLayer, GlobalScopeStore } from './globalScopeStore';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { normalizeUri } from '../../utils/uri';

export interface IScopeResolverState {
    useInheritance: Map<string, Set<string>>;
    inUseInheritance: Map<string, Set<string>>;
    parentDefinitions: Map<string, Set<string>>;
    childDefinitions: Map<string, Set<string>>;
    globalScope: GlobalScope;
    projectScope: ProjectScope;
    metadata?: any;

    modifierContributions?: Map<string, ModifierContribution[]>;
    definitionsInScopeCache?: Map<string, SymbolInfo[]>;
    globalStore?: GlobalScopeStore;

    findDefinitionScope(id: string): Scope | undefined;
    findGlobalSymbolsByName(name: string, projectScope?: Set<string>): SymbolInfo[];
    getCanonicalTypeName(normalizedType: string): string;
    normalizeScopeId(id: string): string;
    getProjectDefinition(defType: string, name: string): DefinitionSymbol[];
    getWorkspaceDefinition(defType: string, name: string): DefinitionSymbol[];

    // Optional layered accessors implemented by ScopeManager (fall back gracefully for plain test states)
    getModifierContributions?(defId: string): ModifierContribution[];
    getChildDefinitions?(defId: string): Set<string> | undefined;
    getParentDefinitions?(defId: string): Set<string> | undefined;
    getUseInheritance?(defId: string): Set<string> | undefined;
    getInUseInheritance?(defId: string): Set<string> | undefined;
    getEffectiveSchema?(name: string): SchemaSymbol | undefined;
    getAllExternalLayers?(): ExternalLibraryLayer[];
    getObjectExtensionVariables?(objectName: string): VariableSymbol[];
}

export interface ResolutionContext {
    visitedScopes: Set<string>;
    state: IScopeResolverState;
    initialScope: Scope;
    caller?: ResolutionContext;
    invocationKind?: 'function' | 'report' | 'collection' | 'action' | 'block' | 'root';
    visitedDefinitions?: Set<string>;
}

type SearchStrategy<T> = (scope: Scope) => T | undefined;
type VisitorStrategy = (scope: Scope) => void;

function readUseInheritance(state: IScopeResolverState, scopeId: string): Set<string> | undefined {
    return state.getUseInheritance ? state.getUseInheritance(scopeId) : state.useInheritance.get(scopeId.toLowerCase());
}

function readInUseInheritance(state: IScopeResolverState, scopeId: string): Set<string> | undefined {
    return state.getInUseInheritance ? state.getInUseInheritance(scopeId) : state.inUseInheritance.get(scopeId.toLowerCase());
}

function readParentDefinitions(state: IScopeResolverState, scopeId: string): Set<string> | undefined {
    return state.getParentDefinitions ? state.getParentDefinitions(scopeId) : state.parentDefinitions.get(scopeId.toLowerCase());
}

function readChildDefinitions(state: IScopeResolverState, scopeId: string): Set<string> | undefined {
    return state.getChildDefinitions ? state.getChildDefinitions(scopeId) : state.childDefinitions.get(scopeId.toLowerCase());
}

function readModifierContributions(state: IScopeResolverState, scopeId: string): ModifierContribution[] | undefined {
    if (state.getModifierContributions) {
        const list = state.getModifierContributions(scopeId);
        return list.length > 0 ? list : undefined;
    }
    return state.modifierContributions?.get(scopeId.toLowerCase());
}

/**
 * Core traversal engine that walks up the lexical and structural scope chains.
 */
function traverseScopes<T>(context: ResolutionContext, strategy: SearchStrategy<T>): T | undefined {
    const { visitedScopes, state, initialScope } = context;

    const searchScopeAndParents = (scope: Scope, isUseChain: boolean = false): T | undefined => {
        const visitKey = `${scope.id}|${isUseChain}`;
        if (visitedScopes.has(visitKey)) return undefined;
        visitedScopes.add(visitKey);

        const result = strategy(scope);
        if (result !== undefined) return result;

        // Check Use inheritance
        const uses = readUseInheritance(state, scope.id);
        if (uses) {
            for (const useId of uses) {
                const useScope = state.findDefinitionScope(useId);
                if (useScope) {
                    const res = searchScopeAndParents(useScope, true);
                    if (res !== undefined) return res;
                }
            }
        }

        // Check InUse inheritance
        const inUses = readInUseInheritance(state, scope.id);
        if (inUses) {
            for (const useId of inUses) {
                const useScope = state.findDefinitionScope(useId);
                if (useScope) {
                    const res = searchScopeAndParents(useScope, true);
                    if (res !== undefined) return res;
                }
            }
        }

        // Check Modifier contributions (strictly Global + Current Project)
        const modifiers = readModifierContributions(state, scope.id);
        if (modifiers) {
            const sortedMods = [...modifiers].sort((a, b) => a.order - b.order);
            for (const mod of sortedMods) {
                const res = searchScopeAndParents(mod.scope, isUseChain);
                if (res !== undefined) return res;
            }
        }

        // Check collectionScope link
        if ('collectionScope' in scope && scope.collectionScope) {
            const collId = `collection:${scope.collectionScope}`.toLowerCase();
            const collScope = state.findDefinitionScope(collId);
            if (collScope) {
                const res = searchScopeAndParents(collScope, isUseChain);
                if (res !== undefined) return res;
            }
        }

        // Structurally search upwards (only when not inside a Use chain)
        if (!isUseChain && scope.kind === ScopeKind.Definition) {
            const parentIds = readParentDefinitions(state, scope.id);
            if (parentIds) {
                for (const pid of parentIds) {
                    const parentScope = state.findDefinitionScope(pid);
                    if (parentScope) {
                        const res = searchScopeAndParents(parentScope, false);
                        if (res !== undefined) return res;
                    }
                }
            }
        }
        return undefined;
    };

    let current: Scope | undefined = initialScope;
    while (current) {
        if (current.kind === ScopeKind.Definition) {
            const result = searchScopeAndParents(current);
            if (result !== undefined) return result;
        } else {
            const result = strategy(current);
            if (result !== undefined) return result;
        }
        current = current.parent;
    }

    if (context.caller) {
        return traverseScopes(context.caller, strategy);
    }

    return undefined;
}

const STRUCTURAL_UI_TYPES = new Set(['report', 'form', 'part', 'line', 'field']);

/**
 * Valid downward structural containment child types for TDL UI definitions.
 * Prevents drilldown/reference edges (e.g. Field -> Report, Report -> Variable/Collection/Object)
 * from pulling thousands of unrelated Base TDL definitions into a single UI scope.
 */
const STRUCTURAL_UI_CHILDREN: Record<string, ReadonlySet<string>> = {
    report: new Set(['report', 'form', 'part', 'line', 'field']),
    form: new Set(['form', 'part', 'line', 'field']),
    part: new Set(['part', 'line', 'field']),
    line: new Set(['part', 'line', 'field']), // 'part' via Explode
    field: new Set(['field']),
    menu: new Set(['menu'])
};

/**
 * Valid upward structural containment parent types for TDL UI definitions.
 * Report is always a UI root (never climb above Report into Menu/Button/Key/Field/Collection).
 */
const STRUCTURAL_UI_PARENTS: Record<string, ReadonlySet<string>> = {
    field: new Set(['field', 'line', 'part', 'form', 'report']),
    line: new Set(['line', 'part', 'form', 'report']),
    part: new Set(['form', 'part', 'line', 'report']), // 'part'/'line' via Explode
    form: new Set(['form', 'report']),
    report: new Set(['report'])
};

const MAX_UPWARD_TEMPLATE_FANOUT = 30;

function extractScopeType(scopeId: string): string {
    const colonIdx = scopeId.indexOf(':');
    return colonIdx !== -1 ? scopeId.slice(0, colonIdx).toLowerCase() : scopeId.toLowerCase();
}

/**
 * Resolves all available definitions of a specific type that are "in scope" for a given context.
 * When `downwardOnly` is true (e.g. `Local : Field : ...` modifier validation/completion),
 * traverses strictly downward from the starting definition without climbing to roots.
 */
export function getDefinitionsInScope(
    context: ResolutionContext,
    targetDefType: string,
    _globalScope?: GlobalScope,
    _projectScope?: ProjectScope,
    downwardOnly: boolean = false
): SymbolInfo[] {
    const t0 = Date.now();
    const { state, initialScope } = context;
    const definitions = new Map<string, SymbolInfo>();

    let currentDefId = '';
    let currentScope: Scope | undefined = initialScope;
    while (currentScope && currentScope.kind !== ScopeKind.Definition) {
        currentScope = currentScope.parent;
    }

    if (currentScope && currentScope.kind === ScopeKind.Definition) {
        currentDefId = state.normalizeScopeId(currentScope.id);
    }

    if (currentDefId) {
        const targetTypeNorm = targetDefType.toLowerCase();
        const targetDefTypeLower = targetTypeNorm + ':';

        // Fast O(1) cache lookup by starting definition BEFORE running findRoots
        const directCacheKey = `${downwardOnly ? 'down' : 'def'}:${currentDefId}::${targetDefTypeLower}`;
        if (state.definitionsInScopeCache) {
            const directCached = state.definitionsInScopeCache.get(directCacheKey);
            if (directCached) {
                return directCached;
            }
        }

        const roots = new Set<string>();
        if (downwardOnly) {
            roots.add(currentDefId);
        } else {
            const visitedParents = new Set<string>();
            const findRoots = (id: string, path: Set<string> = new Set()) => {
                if (path.has(id)) {
                    roots.add(id);
                    return;
                }
                if (visitedParents.has(id)) return;
                visitedParents.add(id);

                const nodeType = extractScopeType(id);
                const isUiNode = STRUCTURAL_UI_TYPES.has(nodeType);
                if (isUiNode && nodeType === 'report') {
                    roots.add(id);
                    return;
                }

                path.add(id);
                const parents = readParentDefinitions(state, id);
                const allowedParentTypes = isUiNode ? STRUCTURAL_UI_PARENTS[nodeType] : undefined;

                let validParents: string[] | undefined;
                if (parents && parents.size > 0) {
                    if (isUiNode && parents.size > MAX_UPWARD_TEMPLATE_FANOUT) {
                        // Reusable Base TDL template (e.g. Simple Field, Long Prompt): only climb
                        // project-local parents rather than thousands of unrelated Base TDL reports.
                        const projParents = state.parentDefinitions.get(id);
                        if (projParents && projParents.size > 0 && projParents.size <= MAX_UPWARD_TEMPLATE_FANOUT) {
                            validParents = [];
                            for (const pid of projParents) {
                                if (!allowedParentTypes || allowedParentTypes.has(extractScopeType(pid))) {
                                    validParents.push(pid);
                                }
                            }
                        }
                    } else {
                        validParents = [];
                        for (const pid of parents) {
                            if (!allowedParentTypes || allowedParentTypes.has(extractScopeType(pid))) {
                                validParents.push(pid);
                            }
                        }
                    }
                }

                if (!validParents || validParents.length === 0) {
                    roots.add(id);
                } else {
                    for (const parentId of validParents) {
                        findRoots(parentId, path);
                    }
                }
                path.delete(id);
            };

            findRoots(currentDefId);
        }

        const rootsArray = Array.from(roots).sort();
        const rootsCacheKey = `${downwardOnly ? 'down-roots' : 'roots'}:${rootsArray.join(',')}::${targetDefTypeLower}`;

        if (state.definitionsInScopeCache) {
            const cached = state.definitionsInScopeCache.get(rootsCacheKey);
            if (cached) {
                state.definitionsInScopeCache.set(directCacheKey, cached);
                return cached;
            }
        }

        const visitedChildren = new Set<string>();
        const collectDefinitions = (id: string) => {
            if (visitedChildren.has(id)) return;
            visitedChildren.add(id);

            const nodeType = extractScopeType(id);
            const matchesTarget = id.startsWith(targetDefTypeLower);

            // Only resolve the full Scope object when needed (matches target or collection lookup)
            if (matchesTarget) {
                const defScope = state.findDefinitionScope(id);
                if (defScope && defScope.kind === ScopeKind.Definition && (defScope as DefinitionScope).definition) {
                    definitions.set(id, (defScope as DefinitionScope).definition!);
                }
            }

            // Constrain downward child edges for ALL target types:
            // - From UI nodes: traverse monotonic UI containment children + direct targetTypeNorm children
            // - From non-UI nodes (e.g. Collection, Button, Key): only follow targetTypeNorm (never jump into Reports/Objects)
            const allowedUiChildren = STRUCTURAL_UI_CHILDREN[nodeType];
            const isAllowedChild = (childType: string): boolean => {
                if (allowedUiChildren) {
                    return allowedUiChildren.has(childType) || childType === targetTypeNorm;
                }
                return childType === targetTypeNorm;
            };

            const children = readChildDefinitions(state, id);
            if (children) {
                for (const childId of children) {
                    if (visitedChildren.has(childId)) continue;
                    if (!isAllowedChild(extractScopeType(childId))) {
                        continue;
                    }
                    collectDefinitions(childId);
                }
            }

            const uses = readUseInheritance(state, id);
            if (uses) {
                for (const useId of uses) {
                    if (visitedChildren.has(useId)) continue;
                    if (extractScopeType(useId) !== nodeType) {
                        continue;
                    }
                    collectDefinitions(useId);
                }
            }

            const inUses = readInUseInheritance(state, id);
            if (inUses) {
                for (const useId of inUses) {
                    if (visitedChildren.has(useId)) continue;
                    if (extractScopeType(useId) !== nodeType) {
                        continue;
                    }
                    collectDefinitions(useId);
                }
            }

            const modifiers = readModifierContributions(state, id);
            if (modifiers) {
                for (const mod of modifiers) {
                    const modScopeId = state.normalizeScopeId(mod.scope.id);
                    if (!visitedChildren.has(modScopeId)) {
                        visitedChildren.add(modScopeId);
                        if (modScopeId.startsWith(targetDefTypeLower)) {
                            if (mod.scope.kind === ScopeKind.Definition && (mod.scope as DefinitionScope).definition) {
                                definitions.set(modScopeId, (mod.scope as DefinitionScope).definition!);
                            }
                        }
                        const modChildren = readChildDefinitions(state, modScopeId);
                        if (modChildren) {
                            for (const childId of modChildren) {
                                if (visitedChildren.has(childId)) continue;
                                if (!isAllowedChild(extractScopeType(childId))) {
                                    continue;
                                }
                                collectDefinitions(childId);
                            }
                        }
                    }
                }
            }

            if (targetTypeNorm === 'collection' && allowedUiChildren) {
                const defScope = state.findDefinitionScope(id);
                if (defScope && 'collectionScope' in defScope && defScope.collectionScope) {
                    const collId = `collection:${defScope.collectionScope}`.toLowerCase();
                    collectDefinitions(collId);
                }
            }
        };

        for (const root of roots) {
            collectDefinitions(root);
        }

        const resultArray = Array.from(definitions.values());
        if (state.definitionsInScopeCache) {
            state.definitionsInScopeCache.set(rootsCacheKey, resultArray);
            state.definitionsInScopeCache.set(directCacheKey, resultArray);
        }
        const t1 = Date.now();
        if (t1 - t0 > 100) {
            import('../../logger').then(m => m.logger.trace(`[Perf] getDefinitionsInScope for ${targetDefType} starting from ${currentDefId} took ${t1 - t0}ms`));
        }
        return resultArray;
    }

    const t1 = Date.now();
    if (t1 - t0 > 100) {
        import('../../logger').then(m => m.logger.trace(`[Perf] getDefinitionsInScope for ${targetDefType} starting from ${currentDefId} took ${t1 - t0}ms`));
    }
    return Array.from(definitions.values());
}

/**
 * Resolves all available Fields (and schema / #Object / UDF methods) that are "in scope".
 */
export function getFieldsInScope(
    context: ResolutionContext,
    globalScope?: GlobalScope,
    projectScope?: ProjectScope
): SymbolInfo[] {
    const { state, initialScope } = context;
    const fieldsArray = getDefinitionsInScope(context, 'field', globalScope, projectScope);
    const fields = new Map<string, SymbolInfo>();

    for (const field of fieldsArray) {
        fields.set(`field:${field.name.toLowerCase()}`, field);
    }

    traverseScopes(context, scope => {
        if ('objectScope' in scope && scope.objectScope) {
            const schema = resolveSchema(state, scope.objectScope, initialScope, undefined, context);
            if (schema) {
                const isFetched = (fieldName: string, fetchedFields?: Set<string>, computedFields?: Set<string>) => {
                    if (!fetchedFields && !computedFields) return true;
                    const norm = fieldName.toLowerCase();
                    if (computedFields?.has(norm)) return true;
                    if (fetchedFields?.has(norm)) return true;
                    if (fetchedFields) {
                        for (const f of fetchedFields) {
                            if (f === '*') return true;
                            if (f.endsWith('.*') && norm.startsWith(f.substring(0, f.length - 2).toLowerCase())) {
                                return true;
                            }
                        }
                    }
                    return false;
                };

                for (const [propName, prop] of schema.properties.entries()) {
                    if (
                        isFetched(prop.Name, (scope as any).fetchedFields, (scope as any).computedFields) ||
                        isFetched('$' + prop.Name, (scope as any).fetchedFields, (scope as any).computedFields)
                    ) {
                        fields.set(`schema:${normalizeTypeName(propName)}`, {
                            name: '$' + prop.Name,
                            kind: prop.UdfId !== undefined ? SymbolKind.UDF : SymbolKind.Field,
                            uri: prop.Uri || schema.uri,
                            start: prop.Start ?? schema.start,
                            end: prop.End ?? schema.end,
                            definitionType: prop.IsExtension ? 'ObjectExtension' : 'SchemaProperty'
                        });
                    }
                }
            }

            if (state.getObjectExtensionVariables) {
                for (const v of state.getObjectExtensionVariables(scope.objectScope)) {
                    fields.set(`objExtVar:${normalizeTypeName(v.name)}`, v);
                }
            }
        }
        return undefined;
    });

    return Array.from(fields.values());
}

/**
 * Core traversal engine for aggregations (collecting all matches).
 */
function visitScopes(context: ResolutionContext, visitor: VisitorStrategy, localOnly: boolean = false): void {
    const { visitedScopes, state, initialScope } = context;

    const walkScopeAndParents = (scope: Scope, isUseChain: boolean = false): void => {
        const visitKey = `${scope.id}|${isUseChain}`;
        if (visitedScopes.has(visitKey)) return;
        visitedScopes.add(visitKey);

        visitor(scope);

        if (localOnly) return;

        const uses = readUseInheritance(state, scope.id);
        if (uses) {
            for (const useId of uses) {
                const useScope = state.findDefinitionScope(useId);
                if (useScope) {
                    walkScopeAndParents(useScope, true);
                }
            }
        }

        const inUses = readInUseInheritance(state, scope.id);
        if (inUses) {
            for (const useId of inUses) {
                const useScope = state.findDefinitionScope(useId);
                if (useScope) {
                    walkScopeAndParents(useScope, true);
                }
            }
        }

        const modifiers = readModifierContributions(state, scope.id);
        if (modifiers) {
            const sortedMods = [...modifiers].sort((a, b) => a.order - b.order);
            for (const mod of sortedMods) {
                walkScopeAndParents(mod.scope, isUseChain);
            }
        }

        if (!isUseChain && scope.kind === ScopeKind.Definition) {
            const parentIds = readParentDefinitions(state, scope.id);
            if (parentIds) {
                for (const pid of parentIds) {
                    const parentScope = state.findDefinitionScope(pid);
                    if (parentScope) {
                        walkScopeAndParents(parentScope, false);
                    }
                }
            }
        }
    };

    let current: Scope | undefined = initialScope;
    while (current) {
        if (localOnly && (current.kind === ScopeKind.File || current.kind === ScopeKind.Project || current.kind === ScopeKind.Global)) {
            break;
        }
        if (current.kind === ScopeKind.Global) {
            break;
        }
        if (current.kind === ScopeKind.Definition) {
            walkScopeAndParents(current);
        } else {
            visitor(current);
        }
        current = current.parent;
    }

    if (context.caller) {
        visitScopes(context.caller, visitor);
    }
}

// ---- SPECIFIC RESOLVERS (Strict 2-Tier: Project -> External Libs -> Global Scope) ----

export function resolveVariable(
    state: IScopeResolverState,
    name: string,
    initialScope: Scope,
    projectScope?: Set<string>,
    callerContext?: ResolutionContext
): VariableSymbol | undefined {
    const normalizedName = normalizeTypeName(name);
    const context: ResolutionContext = { visitedScopes: new Set(), state, initialScope, caller: callerContext };

    const isFetched = (fieldName: string, fetchedFields?: Set<string>, computedFields?: Set<string>) => {
        if (!fetchedFields && !computedFields) return true;
        const lower = fieldName.toLowerCase();
        if (computedFields?.has(lower)) return true;
        if (fetchedFields?.has(lower)) return true;
        if (fetchedFields) {
            for (const f of fetchedFields) {
                if (f === '*') return true;
                if (f.endsWith('.*') && lower.startsWith(f.substring(0, f.length - 2).toLowerCase())) {
                    return true;
                }
            }
        }
        return false;
    };

    // 1. Traverse structured lexical/parent/modifier scopes
    const match = traverseScopes(context, scope => {
        const sym = scope.variables.get(normalizedName);
        if (sym) return sym;

        if ('objectScope' in scope && scope.objectScope) {
            const fieldNameWithoutDollar = normalizedName.startsWith('$') ? normalizedName.substring(1) : normalizedName;

            if (
                isFetched(fieldNameWithoutDollar, (scope as any).fetchedFields, (scope as any).computedFields) ||
                isFetched(normalizedName, (scope as any).fetchedFields, (scope as any).computedFields)
            ) {
                // Schema properties + project #Object methods + project System: UDFs
                const schema = resolveSchema(state, scope.objectScope, initialScope, projectScope, callerContext);
                if (schema) {
                    const prop = findSchemaProperty(schema, fieldNameWithoutDollar);
                    if (prop) {
                        return {
                            name,
                            kind: prop.UdfId !== undefined ? SymbolKind.UDF : SymbolKind.Field,
                            uri: prop.Uri || schema.uri,
                            start: prop.Start ?? schema.start,
                            end: prop.End ?? schema.end,
                            definitionType: prop.IsExtension ? 'ObjectExtension' : 'SchemaProperty'
                        } as VariableSymbol;
                    }
                }

                // Variables declared directly inside [#Object: ...] / [Object: ...]
                if (state.getObjectExtensionVariables) {
                    const objVar = state.getObjectExtensionVariables(scope.objectScope).find(
                        v => normalizeTypeName(v.name) === normalizedName
                    );
                    if (objVar) return objVar;
                }
            }
        }
        return undefined;
    });
    if (match) return match;

    // 2. Project-level [System: Variable] / [Variable: ...]
    const projSysVar = state.projectScope.variables.get(normalizedName);
    if (projSysVar && (!projectScope || !projSysVar.uri || projectScope.has(normalizeUri(projSysVar.uri)))) {
        return projSysVar;
    }

    const canonicalVarType = state.getCanonicalTypeName('variable');
    const projectVarDef = state.findGlobalSymbolsByName(name, projectScope).find(s => {
        if (s.kind !== SymbolKind.Variable) return false;
        if (s.definitionType) {
            return canonicalVarType === state.getCanonicalTypeName(normalizeTypeName(s.definitionType));
        }
        return true;
    }) as VariableSymbol | undefined;
    if (projectVarDef) return projectVarDef;

    // 3. External Libraries (Project External -> Global External)
    const layers = state.getAllExternalLayers ? state.getAllExternalLayers() : [];
    for (const layer of layers) {
        const extVar = layer.variables.get(normalizedName);
        if (extVar) return extVar;
    }

    // 4. Global Scope (Metadata & Base TDL)
    const typesToCheck = [canonicalVarType, 'system_variable', 'system_variables'];
    for (const t of typesToCheck) {
        const typeSet = state.globalScope.definitions.get(t);
        if (typeSet && typeSet.has(normalizedName)) {
            return typeSet.get(normalizedName) as VariableSymbol;
        }
    }
    if (state.globalScope.variables?.has(normalizedName)) {
        return state.globalScope.variables.get(normalizedName);
    }

    return undefined;
}

export function resolveFormula(
    state: IScopeResolverState,
    name: string,
    initialScope: Scope,
    projectScope?: Set<string>,
    callerContext?: ResolutionContext
): FormulaSymbol | undefined {
    const normalizedName = normalizeTypeName(name);
    const context: ResolutionContext = { visitedScopes: new Set(), state, initialScope, caller: callerContext };

    // 1. Traverse structured lexical/parent/modifier scopes
    const match = traverseScopes(context, scope => {
        if ('formulas' in scope) {
            const sym = scope.formulas.get(normalizedName);
            if (sym) return sym;
        }
        return undefined;
    });
    if (match) return match;

    // 2. Project-level [System: Formula]
    const projFormula = state.projectScope.formulas.get(normalizedName);
    if (projFormula && (!projectScope || !projFormula.uri || projectScope.has(normalizeUri(projFormula.uri)))) {
        return projFormula;
    }

    const canonicalFormType = state.getCanonicalTypeName('formula');
    const projectFormulaMatch = state.findGlobalSymbolsByName(name, projectScope).find(s => {
        if (s.kind !== SymbolKind.Formula) return false;
        if (s.definitionType) {
            return canonicalFormType === state.getCanonicalTypeName(normalizeTypeName(s.definitionType));
        }
        return true;
    }) as FormulaSymbol | undefined;
    if (projectFormulaMatch) return projectFormulaMatch;

    // 3. External Libraries
    const layers = state.getAllExternalLayers ? state.getAllExternalLayers() : [];
    for (const layer of layers) {
        const extFormula = layer.formulas.get(normalizedName);
        if (extFormula) return extFormula;
    }

    // 4. Global Scope (Base TDL & Metadata)
    const typesToCheckF = [canonicalFormType, 'system_formula', 'system_formulae', 'system_formulas'];
    for (const t of typesToCheckF) {
        const typeSet = state.globalScope.definitions.get(t);
        if (typeSet && typeSet.has(normalizedName)) {
            return typeSet.get(normalizedName) as FormulaSymbol;
        }
    }
    if (state.globalScope.formulas?.has(normalizedName)) {
        return state.globalScope.formulas.get(normalizedName);
    }

    return undefined;
}

export function resolveFunction(
    state: IScopeResolverState,
    name: string,
    _initialScope: Scope,
    projectScope?: Set<string>,
    _callerContext?: ResolutionContext
): FunctionSymbol | undefined {
    const normalizedName = normalizeTypeName(name);

    // 1. Current Project [Function: ...]
    if (state.projectScope.functions) {
        const projFn = state.projectScope.functions.get(normalizedName);
        if (projFn && (!projectScope || !projFn.uri || projectScope.has(normalizeUri(projFn.uri)))) {
            return projFn;
        }
    }

    let syms = state.getProjectDefinition('function', name);
    if (projectScope && syms.length > 0) {
        syms = syms.filter(s => s.uri && projectScope.has(normalizeUri(s.uri)));
    }
    if (syms && syms.length > 0) return syms[0] as unknown as FunctionSymbol;

    // 2. External Libraries
    const layers = state.getAllExternalLayers ? state.getAllExternalLayers() : [];
    for (const layer of layers) {
        const extFn = layer.functions.get(normalizedName);
        if (extFn) return extFn;
    }

    // 3. Global Scope (Base TDL & Built-in Metadata Functions)
    if (state.globalScope.functions?.has(normalizedName)) {
        return state.globalScope.functions.get(normalizedName);
    }

    return undefined;
}

export function resolveAction(
    state: IScopeResolverState,
    name: string,
    _initialScope: Scope,
    projectScope?: Set<string>,
    _callerContext?: ResolutionContext
): ActionSymbol | undefined {
    const normalizedName = normalizeTypeName(name);

    let syms = state.getProjectDefinition('action', name);
    if (projectScope && syms.length > 0) {
        syms = syms.filter(s => s.uri && projectScope.has(normalizeUri(s.uri)));
    }
    if (syms && syms.length > 0) return syms[0] as unknown as ActionSymbol;

    if (state.globalScope.actions?.has(normalizedName)) {
        return state.globalScope.actions.get(normalizedName);
    }

    return undefined;
}

export function resolveUdf(state: IScopeResolverState, name: string): UdfSymbol | undefined {
    const normalizedName = normalizeTypeName(name);
    if (state.projectScope.udfs?.has(normalizedName)) {
        return state.projectScope.udfs.get(normalizedName);
    }
    const layers = state.getAllExternalLayers ? state.getAllExternalLayers() : [];
    for (const layer of layers) {
        if (layer.udfs.has(normalizedName)) {
            return layer.udfs.get(normalizedName);
        }
    }
    if (state.globalScope.udfs?.has(normalizedName)) {
        return state.globalScope.udfs.get(normalizedName);
    }
    return undefined;
}

export function resolveDefinition(
    state: IScopeResolverState,
    name: string,
    defType: string,
    _initialScope: Scope,
    projectScope?: Set<string>,
    _callerContext?: ResolutionContext
): DefinitionSymbol[] {
    const normalizedName = normalizeTypeName(name);
    const normalizedType = normalizeTypeName(defType);
    const canonicalType = state.getCanonicalTypeName(normalizedType);

    // 1. Current Project Definitions (strictly filtered if projectScope provided)
    let syms = state.getProjectDefinition(canonicalType, normalizedName);
    if (projectScope && syms.length > 0) {
        syms = syms.filter(s => s.uri && projectScope.has(normalizeUri(s.uri)));
    }
    if (syms && syms.length > 0) return syms;

    // 2. External Libraries (Project External -> Global External)
    const layers = state.getAllExternalLayers ? state.getAllExternalLayers() : [];
    const targetTypes = state.globalScope.interchangeableTypesAliasesMap?.get(canonicalType) || [canonicalType];
    for (const layer of layers) {
        for (const t of targetTypes) {
            const extMap = layer.definitions.get(t);
            if (extMap && extMap.has(normalizedName)) {
                return [extMap.get(normalizedName)!];
            }
        }
    }

    // 3. Global Scope (Base TDL & Metadata)
    for (const t of targetTypes) {
        const typeSet = state.globalScope.definitions.get(t);
        if (typeSet && typeSet.has(normalizedName)) {
            return [typeSet.get(normalizedName) as DefinitionSymbol];
        }
    }

    if (canonicalType === state.getCanonicalTypeName('function')) {
        const fn = resolveFunction(state, name, _initialScope, projectScope);
        if (fn) return [fn as unknown as DefinitionSymbol];
    }
    if (canonicalType === state.getCanonicalTypeName('action')) {
        if (state.globalScope.actions?.has(normalizedName)) {
            return [state.globalScope.actions.get(normalizedName) as unknown as DefinitionSymbol];
        }
    }
    if (canonicalType === state.getCanonicalTypeName('formula')) {
        if (state.projectScope.formulas?.has(normalizedName)) {
            return [state.projectScope.formulas.get(normalizedName) as unknown as DefinitionSymbol];
        }
        if (state.globalScope.formulas?.has(normalizedName)) {
            return [state.globalScope.formulas.get(normalizedName) as unknown as DefinitionSymbol];
        }
    }
    if (canonicalType === 'udf') {
        const udf = resolveUdf(state, name);
        if (udf) return [udf as unknown as DefinitionSymbol];
    }
    if (canonicalType === state.getCanonicalTypeName('variable')) {
        if (state.projectScope.variables?.has(normalizedName)) {
            return [state.projectScope.variables.get(normalizedName) as unknown as DefinitionSymbol];
        }
        if (state.globalScope.variables?.has(normalizedName)) {
            return [state.globalScope.variables.get(normalizedName) as unknown as DefinitionSymbol];
        }
    }

    // Strict project isolation: NO fallback to unfiltered scopeIndex or loose workspaceIndex!
    return [];
}

export function resolveAttribute(
    state: IScopeResolverState,
    name: string,
    defType: string,
    initialScope: Scope,
    _projectScope?: Set<string>,
    callerContext?: ResolutionContext
): AttributeSymbol | undefined {
    const normalizedName = normalizeTypeName(name);
    const normalizedType = normalizeTypeName(defType);
    const canonicalType = state.getCanonicalTypeName(normalizedType);

    const context: ResolutionContext = { visitedScopes: new Set(), state, initialScope, caller: callerContext };

    const match = traverseScopes(context, scope => {
        if (hasAttributes(scope)) {
            const sym = scope.attributes.get(canonicalType)?.get(normalizedName);
            if (sym) return sym;
        }
        return undefined;
    });
    if (match) return match;

    const globalTypeSet = state.globalScope.attributes?.get(canonicalType);
    if (globalTypeSet && globalTypeSet.has(normalizedName)) {
        return globalTypeSet.get(normalizedName);
    }

    return undefined;
}

function findSchemaProperty(schema: SchemaSymbol, normalizedPropName: string) {
    const direct = schema.properties.get(normalizedPropName);
    if (direct) return direct;
    for (const [key, prop] of schema.properties.entries()) {
        if (normalizeTypeName(prop.Name || key) === normalizedPropName) {
            return prop;
        }
    }
    return undefined;
}

export function resolveSchema(
    state: IScopeResolverState,
    name: string,
    _initialScope: Scope,
    _projectScope?: Set<string>,
    _callerContext?: ResolutionContext
): SchemaSymbol | undefined {
    if (state.getEffectiveSchema) {
        return state.getEffectiveSchema(name);
    }
    const normalizedName = normalizeTypeName(name);
    if (state.globalScope.schemas?.has(normalizedName)) {
        return state.globalScope.schemas.get(normalizedName);
    }
    const aliasTarget = state.globalScope.schemaAliases?.get(normalizedName);
    if (aliasTarget && state.globalScope.schemas?.has(aliasTarget)) {
        return state.globalScope.schemas.get(aliasTarget);
    }
    return undefined;
}

export function getAllVariablesInScope(
    state: IScopeResolverState,
    initialScope: Scope,
    callerContext?: ResolutionContext
): Map<string, VariableSymbol> {
    const variables = new Map<string, VariableSymbol>();
    const context: ResolutionContext = { visitedScopes: new Set(), state, initialScope, caller: callerContext };

    visitScopes(context, scope => {
        for (const [key, sym] of scope.variables) {
            if (!variables.has(key)) {
                variables.set(key, sym);
            }
        }
    });

    return variables;
}

export function getAllFormulasInScope(
    state: IScopeResolverState,
    initialScope: Scope,
    callerContext?: ResolutionContext,
    localOnly: boolean = false
): Map<string, FormulaSymbol> {
    const formulas = new Map<string, FormulaSymbol>();
    const context: ResolutionContext = { visitedScopes: new Set(), state, initialScope, caller: callerContext };

    visitScopes(
        context,
        scope => {
            if ('formulas' in scope) {
                for (const [key, sym] of scope.formulas) {
                    if (!formulas.has(key)) {
                        formulas.set(key, sym);
                    }
                }
            }
        },
        localOnly
    );

    return formulas;
}

export function getReachableChildren(state: IScopeResolverState, scope: Scope, targetType: string): SymbolInfo[] {
    const results: SymbolInfo[] = [];
    const visitedScopes = new Set<string>();
    const targetTypeLower = targetType.toLowerCase();

    const collectChildren = (currentScope: Scope) => {
        if (visitedScopes.has(currentScope.id)) return;
        visitedScopes.add(currentScope.id);

        const currentDefType = state.getCanonicalTypeName(currentScope.id.split(':')[0].toLowerCase());
        const targetCanonical = state.getCanonicalTypeName(targetTypeLower);
        if (currentDefType === targetCanonical) {
            const defName = currentScope.id.substring(currentScope.id.indexOf(':') + 1);
            results.push({
                name: defName,
                kind: SymbolKind.Object,
                uri: currentScope.uri || '',
                start: currentScope.range?.start || 0,
                end: currentScope.range?.end || 0,
                definitionType: targetType
            });
        }

        const uses = readUseInheritance(state, currentScope.id);
        if (uses) {
            for (const useId of uses) {
                const useScope = state.findDefinitionScope(useId);
                if (useScope) {
                    collectChildren(useScope);
                }
            }
        }

        const childIds = readChildDefinitions(state, currentScope.id);
        if (childIds) {
            for (const cid of childIds) {
                const childScope = state.findDefinitionScope(cid);
                if (childScope) {
                    collectChildren(childScope);
                }
            }
        }
    };

    collectChildren(scope);
    return results;
}
