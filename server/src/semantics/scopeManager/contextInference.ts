import {
    BlockStatementNode,
    ComplexMethodReferenceNode,
    DefinitionNode,
    DoIfNode,
    ForNode,
    FunctionCallNode,
    IdentifierNode,
    IfNode,
    LiteralNode,
    MethodReferenceNode,
    Node,
    StartBlockNode,
    StatementNode,
    SwitchNode,
    SyntaxKind,
    WalkNode,
    WhileNode
} from '../../core/ast/ast';
import { SchemaSymbol, SymbolInfo, TDLSchemaProperty, UdfSymbol } from 'tally-tdl-shared';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { getSetTargetDotsCount } from '../../utils/blockUtils';
import { ScopeManager } from './index';
import { DefinitionScope, FunctionScope, LocalContextOverride, Scope, ScopeKind } from './types';

export interface InferredRuntimeContext {
    /** Active Data Object schema stack: [0] = current, [1] = owner, ..., [last] = baseOwner */
    sourceSchemaStack: string[];
    /** Active Target Object schema stack (inside [Function], [Object Map], or Set Value) */
    targetSchemaStack: string[];
    /** Active Interface Object scope (switched by $$AccessObj, $$ExplodeOwner, $$PrevLine) */
    interfaceScope?: Scope;
    /** Enclosing Report and Line Data Object schemas (for $$ReportObject / $$LineObject) */
    reportSchema?: string;
    lineSchema?: string;
    /** Source collection / loop collection / requestor schemas */
    collSrcSchema?: string;
    loopCollSchema?: string;
    reqObjectSchema?: string;
    /** Computed & fetched methods contributed by active Collection(s) in scope */
    collectionComputedMethods: Set<string>;
}

export interface ProceduralStatementState {
    statement: StatementNode;
    contextBefore: InferredRuntimeContext;
    contextAfter: InferredRuntimeContext;
}

export interface ResolvedSchemaMember {
    schema?: SchemaSymbol;
    prop?: TDLSchemaProperty;
    targetSchemaName?: string;
    isComputed?: boolean;
    udf?: UdfSymbol;
}

export interface MergedDefinitionAttributes {
    accessName?: string;
    objectScope?: string;
    parentObjectScope?: string;
    objectExScope?: string;
    targetObjectScope?: string;
    collectionScope?: string;
    sourceCollections: string[];
    walkPaths: string[];
    walkExCollections: string[];
    tableCollection?: string;
    storageName?: string;
    repeatBindings: Map<string, string>;
    explodeTargets: string[];
    computedFields: Set<string>;
    fetchedFields: Set<string>;
}

const UI_HIERARCHY_TYPES = new Set(['report', 'form', 'part', 'line', 'field']);
const STRUCTURAL_UI_PARENTS: Record<string, ReadonlySet<string>> = {
    field: new Set(['field', 'line', 'part', 'form', 'report']),
    line: new Set(['line', 'part', 'form', 'report']),
    part: new Set(['form', 'part', 'line', 'report']),
    form: new Set(['form', 'report']),
    report: new Set(['report'])
};
const MAX_UI_FANOUT = 30;

function extractScopeType(scopeId: string): string {
    const colonIdx = scopeId.indexOf(':');
    return colonIdx !== -1 ? scopeId.slice(0, colonIdx).toLowerCase() : scopeId.toLowerCase();
}

function getEnclosingDefinitionScope(scope: Scope | undefined): DefinitionScope | FunctionScope | undefined {
    let curr: Scope | undefined = scope;
    while (curr) {
        if (curr.kind === ScopeKind.Definition || curr.kind === ScopeKind.Function) {
            return curr;
        }
        curr = curr.parent;
    }
    return undefined;
}

export function cloneRuntimeContext(ctx: InferredRuntimeContext): InferredRuntimeContext {
    return {
        sourceSchemaStack: [...ctx.sourceSchemaStack],
        targetSchemaStack: [...ctx.targetSchemaStack],
        interfaceScope: ctx.interfaceScope,
        reportSchema: ctx.reportSchema,
        lineSchema: ctx.lineSchema,
        collSrcSchema: ctx.collSrcSchema,
        loopCollSchema: ctx.loopCollSchema,
        reqObjectSchema: ctx.reqObjectSchema,
        collectionComputedMethods: new Set(ctx.collectionComputedMethods)
    };
}

function mergeOverrideIntoAttributes(
    acc: MergedDefinitionAttributes,
    src: Partial<DefinitionScope & LocalContextOverride>
): void {
    if (src.accessName !== undefined) acc.accessName = src.accessName;
    if (src.objectScope !== undefined) acc.objectScope = src.objectScope;
    if (src.parentObjectScope !== undefined) acc.parentObjectScope = src.parentObjectScope;
    if (src.objectExScope !== undefined) acc.objectExScope = src.objectExScope;
    if (src.targetObjectScope !== undefined) acc.targetObjectScope = src.targetObjectScope;
    if (src.collectionScope !== undefined) acc.collectionScope = src.collectionScope;
    if (src.tableCollection !== undefined) acc.tableCollection = src.tableCollection;
    if (src.storageName !== undefined) acc.storageName = src.storageName;
    if (src.sourceCollections) {
        for (const s of src.sourceCollections) {
            if (!acc.sourceCollections.includes(s)) acc.sourceCollections.push(s);
        }
    }
    if (src.walkPaths) {
        for (const w of src.walkPaths) {
            if (!acc.walkPaths.includes(w)) acc.walkPaths.push(w);
        }
    }
    if (src.walkExCollections) {
        for (const wx of src.walkExCollections) {
            if (!acc.walkExCollections.includes(wx)) acc.walkExCollections.push(wx);
        }
    }
    if (src.repeatBindings) {
        for (const [k, v] of src.repeatBindings.entries()) {
            acc.repeatBindings.set(k, v);
        }
    }
    if (src.explodeTargets) {
        for (const t of src.explodeTargets) {
            if (!acc.explodeTargets.includes(t)) acc.explodeTargets.push(t);
        }
    }
    if (src.computedFields) {
        for (const c of src.computedFields) acc.computedFields.add(c);
    }
    if (src.fetchedFields) {
        for (const f of src.fetchedFields) acc.fetchedFields.add(f);
    }
}

/**
 * Merges attributes for a definition across Use inheritance, base definition,
 * attached `#` modifiers, and any scoped `Local:` overrides from ancestor definitions.
 */
export function getMergedDefinitionAttributes(
    scopeManager: ScopeManager,
    defId: string,
    localOverrides: LocalContextOverride[] = []
): MergedDefinitionAttributes {
    const acc: MergedDefinitionAttributes = {
        sourceCollections: [],
        walkPaths: [],
        walkExCollections: [],
        repeatBindings: new Map(),
        explodeTargets: [],
        computedFields: new Set(),
        fetchedFields: new Set()
    };

    const visited = new Set<string>();
    const normRootId = scopeManager.normalizeScopeId(defId);

    const applyScopeLayer = (id: string) => {
        const normId = scopeManager.normalizeScopeId(id);
        if (visited.has(normId)) return;
        visited.add(normId);

        // STAGE 2a: Use / InUse inheritance first
        const uses = scopeManager.getUseInheritance(normId);
        if (uses) {
            for (const useId of uses) {
                applyScopeLayer(useId);
            }
        }
        const inUses = scopeManager.getInUseInheritance(normId);
        if (inUses) {
            for (const useId of inUses) {
                applyScopeLayer(useId);
            }
        }

        // STAGE 2b: Original definition attributes
        const defScope = scopeManager.getScopeById(normId);
        if (defScope && (defScope.kind === ScopeKind.Definition || defScope.kind === ScopeKind.Function)) {
            mergeOverrideIntoAttributes(acc, defScope as DefinitionScope);
        }

        // STAGE 3: Attached `#` modifiers in load/source order
        const mods = scopeManager.getModifierContributions(normId);
        if (mods && mods.length > 0) {
            const sortedMods = [...mods].sort((a, b) => a.order - b.order);
            for (const mod of sortedMods) {
                if (mod.scope.kind === ScopeKind.Definition || mod.scope.kind === ScopeKind.Function) {
                    mergeOverrideIntoAttributes(acc, mod.scope as DefinitionScope);
                }
            }
        }
    };

    applyScopeLayer(normRootId);

    for (const override of localOverrides) {
        mergeOverrideIntoAttributes(acc, override);
    }

    return acc;
}

/**
 * Resolves a property, sub-collection, collection-computed method, or UDF on a schema.
 */
export function resolveSchemaMember(
    scopeManager: ScopeManager,
    schemaName: string,
    memberName: string,
    computedMethods?: ReadonlySet<string>
): ResolvedSchemaMember | undefined {
    const normMember = normalizeTypeName(memberName);
    if (!normMember) return undefined;

    const schema = scopeManager.resolveSchema(schemaName);
    if (schema) {
        let matchedProp: TDLSchemaProperty | undefined = schema.properties.get(normMember);
        if (!matchedProp) {
            for (const [k, prop] of schema.properties.entries()) {
                if (normalizeTypeName(prop.Name || k) === normMember) {
                    matchedProp = prop;
                    break;
                }
            }
        }

        let targetSchemaName: string | undefined = matchedProp?.ObjectName;
        if (!targetSchemaName && schema.complexProperties) {
            for (const [k, val] of schema.complexProperties.entries()) {
                const normK = normalizeTypeName(k).replace(/\.list$/, '');
                if (normK === normMember || normK === normMember + 'list') {
                    targetSchemaName = val;
                    break;
                }
            }
        }

        if (matchedProp || targetSchemaName) {
            return {
                schema,
                prop: matchedProp,
                targetSchemaName
            };
        }
    }

    const udf = scopeManager.resolveUdf(memberName);
    if (udf) {
        return {
            schema,
            prop: {
                Name: udf.name,
                IsComplex: !!udf.isAggregate,
                IsRepeated: !!udf.isRepeated,
                DataType: udf.dataType,
                IsExtension: true,
                UdfId: udf.udfId,
                Uri: udf.uri,
                Start: udf.start,
                End: udf.end
            },
            udf
        };
    }

    if (computedMethods?.has(memberName.toLowerCase()) || computedMethods?.has(normMember)) {
        return {
            schema,
            isComputed: true
        };
    }

    return undefined;
}

function pushSchemaStack(stack: string[], newSchema: string | undefined): string[] {
    if (!newSchema) return stack;
    const normNew = normalizeTypeName(newSchema);
    if (stack.length > 0 && normalizeTypeName(stack[0]) === normNew) {
        return stack;
    }
    return [newSchema, ...stack];
}

function resolveSubPathOnStack(
    scopeManager: ScopeManager,
    baseStack: string[],
    pathText: string
): string[] {
    const segments = pathText
        .split('.')
        .map(s => s.replace(/\[[^\]]*\]$/, '').trim())
        .filter(Boolean);
    if (segments.length === 0) return baseStack;

    let stack = [...baseStack];
    let startIdx = 0;

    // Prefer sub-object traversal on current baseStack[0] so parent remains available for $$Owner / $..
    const currentTop = stack[0];
    const topMember = currentTop ? resolveSchemaMember(scopeManager, currentTop, segments[0]) : undefined;
    if (topMember?.targetSchemaName) {
        stack = pushSchemaStack(stack, topMember.targetSchemaName);
        startIdx = 1;
    } else {
        const firstAsSchema = scopeManager.resolveSchema(segments[0]);
        if (firstAsSchema) {
            stack = [firstAsSchema.name];
            startIdx = 1;
        }
    }

    for (let i = startIdx; i < segments.length; i++) {
        const seg = segments[i];
        const current = stack[0];
        if (!current) break;

        const member = resolveSchemaMember(scopeManager, current, seg);
        if (member?.targetSchemaName) {
            stack = pushSchemaStack(stack, member.targetSchemaName);
        } else {
            const directSchema = scopeManager.resolveSchema(seg);
            if (directSchema) {
                stack = pushSchemaStack(stack, directSchema.name);
            } else {
                break;
            }
        }
    }

    return stack;
}

export interface CollectionSchemaResult {
    schemaName?: string;
    collSrcSchema?: string;
    computedMethods: Set<string>;
}

/**
 * Infers the element Data Object schema of a [Collection] definition.
 */
export function resolveCollectionSchema(
    scopeManager: ScopeManager,
    collectionName: string,
    parentSchemas: string[] = [],
    visited: Set<string> = new Set()
): CollectionSchemaResult {
    const collId = scopeManager.normalizeScopeId(`collection:${collectionName}`);
    const computedMethods = new Set<string>();

    if (visited.has(collId)) {
        return { computedMethods };
    }
    visited.add(collId);

    const attrs = getMergedDefinitionAttributes(scopeManager, collId);
    for (const c of attrs.computedFields) computedMethods.add(c);

    // 1. Object Ex on Collection
    if (attrs.objectExScope) {
        const resolved = resolveSubPathOnStack(scopeManager, parentSchemas, attrs.objectExScope);
        if (resolved[0]) {
            return { schemaName: resolved[0], computedMethods };
        }
    }

    // 2. Type : SubColl : ParentObj
    if (attrs.parentObjectScope && attrs.objectScope) {
        const parentSchema = scopeManager.resolveSchema(attrs.parentObjectScope);
        if (parentSchema) {
            const member = resolveSchemaMember(scopeManager, parentSchema.name, attrs.objectScope);
            if (member?.targetSchemaName) {
                return { schemaName: member.targetSchemaName, computedMethods };
            }
        }
    }

    // 3. Type : PrimaryObj (or SubColl relative to parent UI schema)
    if (attrs.objectScope) {
        const direct = scopeManager.resolveSchema(attrs.objectScope);
        if (direct) {
            return { schemaName: direct.name, computedMethods };
        }
        if (parentSchemas.length > 0) {
            const member = resolveSchemaMember(scopeManager, parentSchemas[0], attrs.objectScope);
            if (member?.targetSchemaName) {
                return { schemaName: member.targetSchemaName, computedMethods };
            }
        }
    }

    // 4. Source Collection (+ optional Walk / WalkEx)
    if (attrs.sourceCollections.length > 0) {
        const srcRes = resolveCollectionSchema(scopeManager, attrs.sourceCollections[0], parentSchemas, visited);
        for (const c of srcRes.computedMethods) computedMethods.add(c);

        let walkedSchema = srcRes.schemaName;
        if (walkedSchema && attrs.walkPaths.length > 0) {
            for (const walkPath of attrs.walkPaths) {
                const subStack = resolveSubPathOnStack(scopeManager, [walkedSchema], walkPath);
                if (subStack[0]) {
                    walkedSchema = subStack[0];
                }
            }
        } else if (attrs.walkExCollections.length > 0) {
            const wxRes = resolveCollectionSchema(scopeManager, attrs.walkExCollections[0], walkedSchema ? [walkedSchema] : parentSchemas, visited);
            for (const c of wxRes.computedMethods) computedMethods.add(c);
            if (wxRes.schemaName) walkedSchema = wxRes.schemaName;
        }

        return {
            schemaName: walkedSchema,
            collSrcSchema: srcRes.schemaName,
            computedMethods
        };
    }

    // 5. Fallback Collection attribute chaining
    if (attrs.collectionScope) {
        const inner = resolveCollectionSchema(scopeManager, attrs.collectionScope, parentSchemas, visited);
        for (const c of inner.computedMethods) computedMethods.add(c);
        return {
            schemaName: inner.schemaName,
            collSrcSchema: inner.collSrcSchema,
            computedMethods
        };
    }

    return { computedMethods };
}

function collectEnclosingReportReachableIds(
    scopeManager: ScopeManager,
    startScope: Scope
): Set<string> | undefined {
    const defScope = getEnclosingDefinitionScope(startScope);
    if (!defScope) return undefined;

    const reportRoots: string[] = [];
    const visitedUp = new Set<string>();
    const climb = (id: string) => {
        const normId = scopeManager.normalizeScopeId(id);
        if (visitedUp.has(normId)) return;
        visitedUp.add(normId);

        const type = extractScopeType(normId);
        if (type === 'report') {
            reportRoots.push(normId);
            return;
        }
        if (!UI_HIERARCHY_TYPES.has(type)) return;

        const parents = scopeManager.getParentDefinitions(normId);
        if (parents && parents.size <= MAX_UI_FANOUT) {
            for (const pid of parents) {
                if (STRUCTURAL_UI_PARENTS[type]?.has(extractScopeType(pid))) {
                    climb(pid);
                }
            }
        }
    };
    climb(defScope.id);

    if (reportRoots.length === 0) return undefined;

    const reachable = new Set<string>();
    const queue = [...reportRoots];
    while (queue.length > 0) {
        const curr = queue.shift()!;
        if (reachable.has(curr)) continue;
        reachable.add(curr);

        const children = scopeManager.getChildDefinitions(curr);
        if (children) {
            for (const cid of children) {
                if (UI_HIERARCHY_TYPES.has(extractScopeType(cid)) && !reachable.has(cid)) {
                    queue.push(cid);
                }
            }
        }
    }
    return reachable;
}

/**
 * Resolves a Part or Line scope by its Access Name (or fallback definition name).
 * Prioritizes targets reachable within the enclosing Report UI hierarchy.
 */
export function resolveAccessNameScopes(
    scopeManager: ScopeManager,
    defType: string,
    accessName: string,
    initialScope?: Scope
): Scope[] {
    const normType = scopeManager.getCanonicalTypeName(normalizeTypeName(defType));
    if (normType !== 'part' && normType !== 'line') return [];

    const cleanAccess = accessName.replace(/^["']|["']$/g, '').trim();
    if (!cleanAccess) return [];

    const targets = scopeManager.getAccessNameTargets(normType, cleanAccess);
    const reachableInReport = initialScope ? collectEnclosingReportReachableIds(scopeManager, initialScope) : undefined;

    const matchedScopes: Scope[] = [];
    const prioritized: Scope[] = [];

    if (targets && targets.size > 0) {
        for (const defId of targets) {
            const scope = scopeManager.getScopeById(defId);
            if (!scope) continue;
            if (reachableInReport?.has(scopeManager.normalizeScopeId(defId))) {
                prioritized.push(scope);
            } else {
                matchedScopes.push(scope);
            }
        }
    }

    if (prioritized.length > 0) return prioritized;
    if (matchedScopes.length > 0) return matchedScopes;

    // Tally runtime also accepts a Part/Line's definition name if no explicit Access Name matches
    const directScope = scopeManager.getScopeById(`${normType}:${cleanAccess}`);
    return directScope ? [directScope] : [];
}

function findUiParentPath(
    scopeManager: ScopeManager,
    startDefId: string
): string[] {
    const normStart = scopeManager.normalizeScopeId(startDefId);
    const startType = extractScopeType(normStart);
    if (!UI_HIERARCHY_TYPES.has(startType)) {
        return [normStart];
    }

    // BFS upwards to nearest Report (or top-most UI ancestor), preferring project-local parents
    const queue: Array<{ id: string; path: string[] }> = [{ id: normStart, path: [normStart] }];
    const visited = new Set<string>([normStart]);
    let bestPath: string[] = [normStart];

    while (queue.length > 0) {
        const curr = queue.shift()!;
        const currType = extractScopeType(curr.id);

        if (currType === 'report') {
            return [...curr.path].reverse();
        }

        if (curr.path.length > bestPath.length) {
            bestPath = curr.path;
        }

        const allParents = scopeManager.getParentDefinitions(curr.id);
        const explodeOwners = currType === 'part' ? scopeManager.getExplodeOwners(curr.id) : undefined;
        const candidateParents: string[] = [];

        if (explodeOwners) {
            for (const owner of explodeOwners) candidateParents.push(owner);
        }

        if (allParents && allParents.size > 0) {
            if (allParents.size > MAX_UI_FANOUT) {
                const projParents = scopeManager.parentDefinitions.get(curr.id);
                if (projParents && projParents.size <= MAX_UI_FANOUT) {
                    for (const pid of projParents) candidateParents.push(pid);
                }
            } else {
                // Sort project-local parents before Base TDL parents for deterministic resolution
                const projParents = scopeManager.parentDefinitions.get(curr.id);
                const ordered = Array.from(allParents).sort((a, b) => {
                    const aProj = projParents?.has(a) ? 0 : 1;
                    const bProj = projParents?.has(b) ? 0 : 1;
                    return aProj - bProj;
                });
                for (const pid of ordered) candidateParents.push(pid);
            }
        }

        for (const pid of candidateParents) {
            const pType = extractScopeType(pid);
            if (!STRUCTURAL_UI_PARENTS[currType]?.has(pType)) continue;
            if (visited.has(pid)) continue;
            visited.add(pid);
            queue.push({ id: pid, path: [...curr.path, pid] });
        }
    }

    return [...bestPath].reverse();
}

export interface DeclarativeStepTracker {
    activeLocalOverrides: Map<string, LocalContextOverride[]>;
    prevRepeatBindings?: Map<string, string>;
}

export function createDeclarativeStepTracker(): DeclarativeStepTracker {
    return {
        activeLocalOverrides: new Map(),
        prevRepeatBindings: undefined
    };
}

export function applyDeclarativeContextStep(
    scopeManager: ScopeManager,
    currId: string,
    result: InferredRuntimeContext,
    tracker: DeclarativeStepTracker
): MergedDefinitionAttributes {
    const normCurrId = scopeManager.normalizeScopeId(currId);
    const currType = extractScopeType(normCurrId);
    const currName = normCurrId.includes(':') ? normCurrId.slice(normCurrId.indexOf(':') + 1) : normCurrId;
    const currScope = scopeManager.getScopeById(normCurrId);

    if (currScope?.kind === ScopeKind.Definition && (currScope as DefinitionScope).localContextOverrides) {
        for (const [targetId, override] of (currScope as DefinitionScope).localContextOverrides!.entries()) {
            const existing = tracker.activeLocalOverrides.get(targetId);
            tracker.activeLocalOverrides.set(targetId, existing ? [...existing, override] : [override]);
        }
    }

    const overridesForCurr = tracker.activeLocalOverrides.get(normCurrId) || [];
    const attrs = getMergedDefinitionAttributes(scopeManager, normCurrId, overridesForCurr);

    // Apply Repeat binding passed down from parent Part -> Line or Line -> Field
    if (tracker.prevRepeatBindings) {
        const boundColl = tracker.prevRepeatBindings.get(normalizeTypeName(currName));
        if (boundColl) {
            const collRes = resolveCollectionSchema(scopeManager, boundColl, result.sourceSchemaStack);
            if (collRes.schemaName) {
                result.sourceSchemaStack = pushSchemaStack(result.sourceSchemaStack, collRes.schemaName);
            }
            if (collRes.collSrcSchema) result.collSrcSchema = collRes.collSrcSchema;
            for (const c of collRes.computedMethods) result.collectionComputedMethods.add(c);
        }
    }

    if (attrs.objectExScope) {
        result.sourceSchemaStack = resolveSubPathOnStack(scopeManager, result.sourceSchemaStack, attrs.objectExScope);
    } else if (attrs.objectScope) {
        if (currType === 'report') {
            const schema = scopeManager.resolveSchema(attrs.objectScope);
            result.sourceSchemaStack = [schema?.name || attrs.objectScope];
        } else {
            result.sourceSchemaStack = resolveSubPathOnStack(scopeManager, result.sourceSchemaStack, attrs.objectScope);
        }
    } else if (attrs.collectionScope) {
        const collRes = resolveCollectionSchema(scopeManager, attrs.collectionScope, result.sourceSchemaStack);
        if (collRes.schemaName) {
            result.sourceSchemaStack = currType === 'report'
                ? [collRes.schemaName]
                : pushSchemaStack(result.sourceSchemaStack, collRes.schemaName);
        }
        if (collRes.collSrcSchema) result.collSrcSchema = collRes.collSrcSchema;
        for (const c of collRes.computedMethods) result.collectionComputedMethods.add(c);
    } else if (currType === 'report' && result.sourceSchemaStack.length === 0) {
        // TDL Runtime default: [Report] without explicit Object or Collection defaults to Company
        const companySchema = scopeManager.resolveSchema('Company');
        if (companySchema) {
            result.sourceSchemaStack = [companySchema.name];
        }
    }

    if (currType === 'report' && result.sourceSchemaStack[0]) {
        result.reportSchema = result.sourceSchemaStack[0];
    } else if (currType === 'line' && result.sourceSchemaStack[0]) {
        result.lineSchema = result.sourceSchemaStack[0];
    }

    tracker.prevRepeatBindings = attrs.repeatBindings.size > 0 ? attrs.repeatBindings : undefined;
    return attrs;
}

/**
 * Infers the declarative Data Object and Interface Object context at a scope.
 * Propagates schemas downward along Report -> Form -> Part -> Line -> Field.
 */
export function inferDeclarativeDataContext(
    scopeManager: ScopeManager,
    initialScope: Scope | undefined,
    stopBeforeSelf: boolean = false
): InferredRuntimeContext {
    const result: InferredRuntimeContext = {
        sourceSchemaStack: [],
        targetSchemaStack: [],
        interfaceScope: initialScope,
        collectionComputedMethods: new Set()
    };

    const defScope = getEnclosingDefinitionScope(initialScope);
    if (!defScope) return result;
    result.interfaceScope = defScope;

    const normDefId = scopeManager.normalizeScopeId(defScope.id);
    const defType = extractScopeType(normDefId);

    if (defType === 'function') {
        const attrs = getMergedDefinitionAttributes(scopeManager, normDefId);
        if (attrs.objectScope) {
            const schema = scopeManager.resolveSchema(attrs.objectScope);
            result.sourceSchemaStack = [schema?.name || attrs.objectScope];
        } else if (attrs.collectionScope) {
            const collRes = resolveCollectionSchema(scopeManager, attrs.collectionScope);
            if (collRes.schemaName) result.sourceSchemaStack = [collRes.schemaName];
            result.collSrcSchema = collRes.collSrcSchema;
            for (const c of collRes.computedMethods) result.collectionComputedMethods.add(c);
        }
        return result;
    }

    if (defType === 'collection') {
        const collName = normDefId.slice('collection:'.length);
        const collRes = resolveCollectionSchema(scopeManager, collName);
        if (collRes.schemaName) result.sourceSchemaStack = [collRes.schemaName];
        result.collSrcSchema = collRes.collSrcSchema;
        for (const c of collRes.computedMethods) result.collectionComputedMethods.add(c);
        return result;
    }

    if (defType === 'object') {
        const objName = defScope.definition?.name || normDefId.slice('object:'.length);
        const schema = scopeManager.resolveSchema(objName);
        result.sourceSchemaStack = [schema?.name || objName];
        return result;
    }

    if (defType === 'objectmap') {
        const attrs = getMergedDefinitionAttributes(scopeManager, normDefId);
        if (attrs.objectScope) {
            const schema = scopeManager.resolveSchema(attrs.objectScope);
            result.sourceSchemaStack = [schema?.name || attrs.objectScope];
        }
        if (attrs.targetObjectScope) {
            const tgtSchema = scopeManager.resolveSchema(attrs.targetObjectScope);
            if (tgtSchema) {
                result.targetSchemaStack = [tgtSchema.name];
            } else {
                const collRes = resolveCollectionSchema(scopeManager, attrs.targetObjectScope);
                if (collRes.schemaName) result.targetSchemaStack = [collRes.schemaName];
            }
        }
        return result;
    }

    if (!UI_HIERARCHY_TYPES.has(defType)) {
        return result;
    }

    const pathIds = findUiParentPath(scopeManager, normDefId);
    const tracker = createDeclarativeStepTracker();
    const loopEnd = stopBeforeSelf ? Math.max(0, pathIds.length - 1) : pathIds.length;
    for (let i = 0; i < loopEnd; i++) {
        applyDeclarativeContextStep(scopeManager, pathIds[i], result, tracker);
    }

    return result;
}

function getSimpleArgText(node: Node | undefined): string {
    if (!node) return '';
    if (node.kind === SyntaxKind.Identifier) return (node as IdentifierNode).text.trim();
    if (node.kind === SyntaxKind.Literal) {
        const lit = node as LiteralNode;
        return String(lit.value ?? lit.token?.Text ?? '').replace(/^["']|["']$/g, '').trim();
    }
    return '';
}

function applySingleStatementEffect(
    scopeManager: ScopeManager,
    stmt: StatementNode,
    state: InferredRuntimeContext
): void {
    const actionNorm = normalizeTypeName(stmt.action?.text || '');
    const args = stmt.args || [];

    if (actionNorm === 'newobject') {
        const objType = getSimpleArgText(args[0]);
        if (objType) {
            const schema = scopeManager.resolveSchema(objType);
            state.targetSchemaStack = [schema?.name || objType];
        }
        return;
    }

    if (actionNorm === 'insertcollectionobject') {
        const subColl = getSimpleArgText(args[0]);
        if (subColl) {
            if (state.targetSchemaStack.length > 0) {
                const member = resolveSchemaMember(scopeManager, state.targetSchemaStack[0], subColl);
                if (member?.targetSchemaName) {
                    state.targetSchemaStack = pushSchemaStack(state.targetSchemaStack, member.targetSchemaName);
                    return;
                }
            }
            const collRes = resolveCollectionSchema(scopeManager, subColl, state.targetSchemaStack);
            if (collRes.schemaName) {
                state.targetSchemaStack = pushSchemaStack(state.targetSchemaStack, collRes.schemaName);
            }
        }
        return;
    }

    if (actionNorm === 'settarget') {
        if (args.length === 0) {
            state.targetSchemaStack = [...state.sourceSchemaStack];
            return;
        }
        const dotsCount = getSetTargetDotsCount(stmt);
        if (dotsCount > 0) {
            const pops = Math.max(1, dotsCount - 1);
            state.targetSchemaStack = state.targetSchemaStack.slice(pops);
            return;
        }
        const arg0 = args[0];
        if (arg0 instanceof ComplexMethodReferenceNode) {
            const path = [
                arg0.primaryObject.type.text,
                ...(arg0.pathSpecs || []).map(p => p.collectionName.text),
                ...(arg0.methodName ? [arg0.methodName.text] : [])
            ].join('.');
            state.targetSchemaStack = resolveSubPathOnStack(scopeManager, state.targetSchemaStack, path);
        } else {
            const specText = getSimpleArgText(arg0);
            if (specText) {
                state.targetSchemaStack = resolveSubPathOnStack(scopeManager, state.targetSchemaStack, specText);
            }
        }
        return;
    }

    if (actionNorm === 'setobject') {
        if (args.length === 0) {
            state.sourceSchemaStack = [...state.targetSchemaStack];
            return;
        }
        const arg0Text = getSimpleArgText(args[0]);
        if (/^\.+$/.test(arg0Text)) {
            const pops = Math.max(1, arg0Text.length - 1);
            state.sourceSchemaStack = state.sourceSchemaStack.slice(pops);
            return;
        }
        const arg0 = args[0];
        if (arg0 instanceof ComplexMethodReferenceNode) {
            const path = [
                arg0.primaryObject.type.text,
                ...(arg0.pathSpecs || []).map(p => p.collectionName.text),
                ...(arg0.methodName ? [arg0.methodName.text] : [])
            ].join('.');
            state.sourceSchemaStack = resolveSubPathOnStack(scopeManager, state.sourceSchemaStack, path);
        } else if (arg0Text) {
            state.sourceSchemaStack = resolveSubPathOnStack(scopeManager, state.sourceSchemaStack, arg0Text);
        }
    }
}

/**
 * Walks procedural statements in a [Function] definition, collecting `(contextBefore, contextAfter)`
 * for every statement and resolving the active `(SourceSchema, TargetSchema)` stack at `targetOffset`.
 */
export function walkProceduralFunctionContexts(
    scopeManager: ScopeManager,
    fnDef: DefinitionNode,
    fnScope: Scope,
    targetOffset?: number
): {
    statementContexts: Map<StatementNode, ProceduralStatementState>;
    contextAtOffset: InferredRuntimeContext;
} {
    const statementContexts = new Map<StatementNode, ProceduralStatementState>();
    let currentState = inferDeclarativeDataContext(scopeManager, fnScope);
    let capturedAtOffset: InferredRuntimeContext | undefined;

    const visitStatements = (stmts: StatementNode[]) => {
        for (const stmt of stmts) {
            const actionNorm = normalizeTypeName(stmt.action?.text || '');
            const contextBefore = cloneRuntimeContext(currentState);

            if (targetOffset !== undefined && capturedAtOffset === undefined && targetOffset < stmt.start) {
                capturedAtOffset = cloneRuntimeContext(currentState);
            }

            if (stmt instanceof StartBlockNode || actionNorm === 'startblock') {
                const blockStmt = stmt as BlockStatementNode;
                const saved = cloneRuntimeContext(currentState);
                statementContexts.set(stmt, { statement: stmt, contextBefore, contextAfter: cloneRuntimeContext(currentState) });
                visitStatements(blockStmt.statements || []);
                if (targetOffset !== undefined && capturedAtOffset === undefined && targetOffset <= stmt.end) {
                    capturedAtOffset = cloneRuntimeContext(currentState);
                }
                currentState = saved;
                if (blockStmt.endStatement) {
                    statementContexts.set(blockStmt.endStatement, {
                        statement: blockStmt.endStatement,
                        contextBefore: cloneRuntimeContext(currentState),
                        contextAfter: cloneRuntimeContext(currentState)
                    });
                }
                continue;
            }

            if (stmt instanceof WalkNode || actionNorm === 'walkcollection' || actionNorm === 'walk' ||
                (stmt instanceof ForNode && (actionNorm === 'forcoll' || actionNorm === 'forcollection'))) {
                const loopStmt = stmt as BlockStatementNode;
                const saved = cloneRuntimeContext(currentState);
                const collArg = stmt instanceof WalkNode
                    ? stmt.collectionName
                    : (stmt instanceof ForNode ? stmt.collectionName : stmt.args[0]);
                const collName = getSimpleArgText(collArg);
                if (collName) {
                    const collRes = resolveCollectionSchema(scopeManager, collName, currentState.sourceSchemaStack);
                    if (collRes.schemaName) {
                        currentState.sourceSchemaStack = pushSchemaStack(currentState.sourceSchemaStack, collRes.schemaName);
                        currentState.loopCollSchema = collRes.schemaName;
                    }
                    if (collRes.collSrcSchema) currentState.collSrcSchema = collRes.collSrcSchema;
                    for (const c of collRes.computedMethods) currentState.collectionComputedMethods.add(c);
                }

                const contextAfterEntry = cloneRuntimeContext(currentState);
                statementContexts.set(stmt, { statement: stmt, contextBefore, contextAfter: contextAfterEntry });

                visitStatements(loopStmt.statements || []);
                if (targetOffset !== undefined && capturedAtOffset === undefined && targetOffset <= stmt.end) {
                    capturedAtOffset = cloneRuntimeContext(currentState);
                }

                currentState = saved;
                if (loopStmt.endStatement) {
                    statementContexts.set(loopStmt.endStatement, {
                        statement: loopStmt.endStatement,
                        contextBefore: cloneRuntimeContext(currentState),
                        contextAfter: cloneRuntimeContext(currentState)
                    });
                }
                continue;
            }

            if (stmt instanceof IfNode) {
                statementContexts.set(stmt, { statement: stmt, contextBefore, contextAfter: cloneRuntimeContext(currentState) });
                visitStatements(stmt.statements || []);
                if (stmt.elseStatements && stmt.elseStatements.length > 0) {
                    visitStatements(stmt.elseStatements);
                }
                if (stmt.endStatement) {
                    statementContexts.set(stmt.endStatement, {
                        statement: stmt.endStatement,
                        contextBefore: cloneRuntimeContext(currentState),
                        contextAfter: cloneRuntimeContext(currentState)
                    });
                }
                continue;
            }

            if (stmt instanceof WhileNode || stmt instanceof SwitchNode) {
                statementContexts.set(stmt, { statement: stmt, contextBefore, contextAfter: cloneRuntimeContext(currentState) });
                if (stmt instanceof SwitchNode) {
                    for (const c of stmt.cases || []) visitStatements(c.statements || []);
                    if (stmt.defaultCase) visitStatements(stmt.defaultCase.statements || []);
                } else {
                    visitStatements(stmt.statements || []);
                }
                if (stmt.endStatement) {
                    statementContexts.set(stmt.endStatement, {
                        statement: stmt.endStatement,
                        contextBefore: cloneRuntimeContext(currentState),
                        contextAfter: cloneRuntimeContext(currentState)
                    });
                }
                continue;
            }

            if (stmt instanceof DoIfNode && stmt.actionStatement) {
                applySingleStatementEffect(scopeManager, stmt.actionStatement, currentState);
                const contextAfter = cloneRuntimeContext(currentState);
                statementContexts.set(stmt, { statement: stmt, contextBefore, contextAfter });
                statementContexts.set(stmt.actionStatement, { statement: stmt.actionStatement, contextBefore, contextAfter });
                if (targetOffset !== undefined && capturedAtOffset === undefined && targetOffset <= stmt.end) {
                    capturedAtOffset = cloneRuntimeContext(contextBefore);
                }
                continue;
            }

            applySingleStatementEffect(scopeManager, stmt, currentState);
            const contextAfter = cloneRuntimeContext(currentState);
            statementContexts.set(stmt, { statement: stmt, contextBefore, contextAfter });

            if (targetOffset !== undefined && capturedAtOffset === undefined && targetOffset <= stmt.end) {
                capturedAtOffset = cloneRuntimeContext(contextBefore);
            }
        }
    };

    visitStatements(fnDef.statements || []);
    return {
        statementContexts,
        contextAtOffset: capturedAtOffset || currentState
    };
}

/**
 * Transitions an InferredRuntimeContext when entering an argument of a context-changing $$Function.
 */
export function applyFunctionCallArgumentContext(
    scopeManager: ScopeManager,
    funcCall: FunctionCallNode,
    argIndex: number,
    outerContext: InferredRuntimeContext
): InferredRuntimeContext {
    const fnName = normalizeTypeName(funcCall.functionName?.text?.replace(/^\$\$/, '') || '');
    const args = funcCall.arguments || [];
    const next = cloneRuntimeContext(outerContext);

    if (fnName === 'tgtobject' && argIndex === 0) {
        next.sourceSchemaStack = [...outerContext.targetSchemaStack];
        return next;
    }

    if (fnName === 'owner' && argIndex === 0) {
        next.sourceSchemaStack = outerContext.sourceSchemaStack.length > 1
            ? outerContext.sourceSchemaStack.slice(1)
            : [];
        return next;
    }

    if (fnName === 'baseowner' && argIndex === 0) {
        const last = outerContext.sourceSchemaStack[outerContext.sourceSchemaStack.length - 1];
        next.sourceSchemaStack = last ? [last] : [];
        return next;
    }

    if (fnName === 'reportobject' && argIndex === 0) {
        next.sourceSchemaStack = outerContext.reportSchema ? [outerContext.reportSchema] : [];
        return next;
    }

    if (fnName === 'lineobject' && argIndex === 0) {
        next.sourceSchemaStack = outerContext.lineSchema ? [outerContext.lineSchema] : [];
        return next;
    }

    if (fnName === 'collsrcobj' && argIndex === 0) {
        next.sourceSchemaStack = outerContext.collSrcSchema ? [outerContext.collSrcSchema] : [];
        return next;
    }

    if (fnName === 'loopcollobj' && argIndex === 0) {
        next.sourceSchemaStack = outerContext.loopCollSchema ? [outerContext.loopCollSchema] : [];
        return next;
    }

    if (fnName === 'reqobject' && argIndex === 0) {
        next.sourceSchemaStack = outerContext.reqObjectSchema ? [outerContext.reqObjectSchema] : [];
        return next;
    }

    if (fnName === 'asreqobj' && argIndex === 0) {
        next.reqObjectSchema = outerContext.sourceSchemaStack[0];
        return next;
    }

    if (fnName === 'accessobj' && argIndex >= 2) {
        const defType = getSimpleArgText(args[0]);
        const accessName = getSimpleArgText(args[1]);
        if (defType && accessName) {
            const targets = resolveAccessNameScopes(scopeManager, defType, accessName, outerContext.interfaceScope);
            if (targets.length > 0) {
                next.interfaceScope = targets[0];
            }
        }
        return next;
    }

    if (fnName === 'objectof' && argIndex >= 2) {
        const defType = getSimpleArgText(args[0]);
        const accessName = getSimpleArgText(args[1]);
        if (defType && accessName) {
            const targets = resolveAccessNameScopes(scopeManager, defType, accessName, outerContext.interfaceScope);
            if (targets.length > 0) {
                const targetCtx = inferDeclarativeDataContext(scopeManager, targets[0]);
                next.sourceSchemaStack = targetCtx.sourceSchemaStack;
                next.collectionComputedMethods = targetCtx.collectionComputedMethods;
            }
        }
        return next;
    }

    if ((fnName === 'explodeowner' || fnName === 'currenttableitemexplodeowner') && argIndex === 0) {
        const defScope = getEnclosingDefinitionScope(outerContext.interfaceScope);
        if (defScope) {
            const owners = scopeManager.getExplodeOwners(defScope.id);
            if (owners && owners.size > 0) {
                const ownerId = Array.from(owners)[0];
                const ownerScope = scopeManager.getScopeById(ownerId);
                if (ownerScope) {
                    const ownerCtx = inferDeclarativeDataContext(scopeManager, ownerScope);
                    next.interfaceScope = ownerScope;
                    next.sourceSchemaStack = ownerCtx.sourceSchemaStack;
                    next.lineSchema = ownerCtx.lineSchema || ownerCtx.sourceSchemaStack[0];
                }
            }
        }
        return next;
    }

    if ((fnName === 'table' || fnName === 'tableobj') && argIndex >= 1) {
        const fieldName = getSimpleArgText(args[0]).replace(/^#/, '');
        if (fieldName) {
            const fieldScope = scopeManager.getScopeById(`field:${fieldName}`);
            if (fieldScope) {
                const attrs = getMergedDefinitionAttributes(scopeManager, fieldScope.id);
                if (attrs.tableCollection) {
                    const collRes = resolveCollectionSchema(scopeManager, attrs.tableCollection, outerContext.sourceSchemaStack);
                    if (collRes.schemaName) {
                        next.sourceSchemaStack = pushSchemaStack(outerContext.sourceSchemaStack, collRes.schemaName);
                    }
                    for (const c of collRes.computedMethods) next.collectionComputedMethods.add(c);
                }
            }
        }
        return next;
    }

    if (
        ['collamttotal', 'collamttotalex', 'collnumtotal', 'collnumtotalex', 'collqtytotal', 'collqtytotalex'].includes(fnName) &&
        argIndex === 1
    ) {
        const collName = getSimpleArgText(args[0]);
        if (collName) {
            const collRes = resolveCollectionSchema(scopeManager, collName, outerContext.sourceSchemaStack);
            if (collRes.schemaName) next.sourceSchemaStack = [collRes.schemaName];
            for (const c of collRes.computedMethods) next.collectionComputedMethods.add(c);
        }
        return next;
    }

    if (
        ['filteramttotal', 'filteramttotalex', 'filternumtotal', 'filternumtotalex', 'filterqtytotal', 'filterqtytotalex'].includes(fnName) &&
        argIndex === 2
    ) {
        const collName = getSimpleArgText(args[0]);
        if (collName) {
            const collRes = resolveCollectionSchema(scopeManager, collName, outerContext.sourceSchemaStack);
            if (collRes.schemaName) next.sourceSchemaStack = [collRes.schemaName];
            for (const c of collRes.computedMethods) next.collectionComputedMethods.add(c);
        }
        return next;
    }

    if (fnName === 'filtervalue' && argIndex === 0) {
        const collName = getSimpleArgText(args[1]);
        next.reqObjectSchema = outerContext.sourceSchemaStack[0];
        if (collName) {
            const collRes = resolveCollectionSchema(scopeManager, collName, outerContext.sourceSchemaStack);
            if (collRes.schemaName) next.sourceSchemaStack = [collRes.schemaName];
            for (const c of collRes.computedMethods) next.collectionComputedMethods.add(c);
        }
        return next;
    }

    if ((fnName === 'collectionfield' || fnName === 'collectionfieldbykey') && argIndex === 0) {
        const collName = getSimpleArgText(args[2]);
        if (collName) {
            const collRes = resolveCollectionSchema(scopeManager, collName, outerContext.sourceSchemaStack);
            if (collRes.schemaName) next.sourceSchemaStack = [collRes.schemaName];
            for (const c of collRes.computedMethods) next.collectionComputedMethods.add(c);
        }
        return next;
    }

    return next;
}

/**
 * Infers runtime context from raw `textBefore` cursor line for live auto-completion,
 * tracking enclosing `$$TgtObject:`, `$$Owner:`, `$$ObjectOf:`, `$$AccessObj:`, `$$Table:`, etc.
 */
export function inferContextFromTextBeforeCursor(
    scopeManager: ScopeManager,
    uri: string,
    offset: number,
    textBefore: string,
    currentDef?: DefinitionNode
): InferredRuntimeContext {
    const scope = scopeManager.getScopeAt(uri, offset) || scopeManager.projectScope;
    let ctx: InferredRuntimeContext;

    if (currentDef && normalizeTypeName(currentDef.type?.text || '') === 'function') {
        const walked = walkProceduralFunctionContexts(scopeManager, currentDef, scope, offset);
        ctx = walked.contextAtOffset;

        // Inside `01 : Set Value : <Method> : <Expr>`, param 0 targets TargetSchema
        const colonParts = textBefore.split(':');
        if (colonParts.length === 3) {
            const actionNorm = normalizeTypeName(colonParts[1] || '');
            if (actionNorm === 'setvalue' || actionNorm === 'settarget' || actionNorm === 'insertcollectionobject') {
                ctx = cloneRuntimeContext(ctx);
                ctx.sourceSchemaStack = [...ctx.targetSchemaStack];
            }
        }
    } else {
        ctx = inferDeclarativeDataContext(scopeManager, scope);
    }

    // Apply any open context-changing `$$Func:...` prefixes left-to-right on the current line
    const fnCallRegex = /\$\$([A-Za-z_][A-Za-z0-9_]*)\s*:/g;
    let match: RegExpExecArray | null;
    while ((match = fnCallRegex.exec(textBefore)) !== null) {
        const fnName = normalizeTypeName(match[1]);
        const rest = textBefore.slice(match.index + match[0].length);
        const colonSegments = rest.split(':').map(s => s.replace(/^["']|["']$/g, '').trim());

        if (fnName === 'tgtobject') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = [...ctx.targetSchemaStack];
        } else if (fnName === 'owner') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = ctx.sourceSchemaStack.length > 1 ? ctx.sourceSchemaStack.slice(1) : [];
        } else if (fnName === 'baseowner') {
            ctx = cloneRuntimeContext(ctx);
            const last = ctx.sourceSchemaStack[ctx.sourceSchemaStack.length - 1];
            ctx.sourceSchemaStack = last ? [last] : [];
        } else if (fnName === 'reportobject') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = ctx.reportSchema ? [ctx.reportSchema] : [];
        } else if (fnName === 'lineobject') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = ctx.lineSchema ? [ctx.lineSchema] : [];
        } else if (fnName === 'collsrcobj') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = ctx.collSrcSchema ? [ctx.collSrcSchema] : [];
        } else if (fnName === 'loopcollobj') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = ctx.loopCollSchema ? [ctx.loopCollSchema] : [];
        } else if (fnName === 'reqobject') {
            ctx = cloneRuntimeContext(ctx);
            ctx.sourceSchemaStack = ctx.reqObjectSchema ? [ctx.reqObjectSchema] : [];
        } else if (fnName === 'accessobj' && colonSegments.length >= 3) {
            const targets = resolveAccessNameScopes(scopeManager, colonSegments[0], colonSegments[1], ctx.interfaceScope);
            if (targets.length > 0) {
                ctx = cloneRuntimeContext(ctx);
                ctx.interfaceScope = targets[0];
            }
        } else if (fnName === 'objectof' && colonSegments.length >= 3) {
            const targets = resolveAccessNameScopes(scopeManager, colonSegments[0], colonSegments[1], ctx.interfaceScope);
            if (targets.length > 0) {
                const targetCtx = inferDeclarativeDataContext(scopeManager, targets[0]);
                ctx = cloneRuntimeContext(ctx);
                ctx.sourceSchemaStack = targetCtx.sourceSchemaStack;
                ctx.collectionComputedMethods = targetCtx.collectionComputedMethods;
            }
        } else if ((fnName === 'explodeowner' || fnName === 'currenttableitemexplodeowner')) {
            const defScope = getEnclosingDefinitionScope(ctx.interfaceScope);
            if (defScope) {
                const owners = scopeManager.getExplodeOwners(defScope.id);
                if (owners && owners.size > 0) {
                    const ownerScope = scopeManager.getScopeById(Array.from(owners)[0]);
                    if (ownerScope) {
                        const ownerCtx = inferDeclarativeDataContext(scopeManager, ownerScope);
                        ctx = cloneRuntimeContext(ctx);
                        ctx.interfaceScope = ownerScope;
                        ctx.sourceSchemaStack = ownerCtx.sourceSchemaStack;
                        ctx.lineSchema = ownerCtx.lineSchema || ownerCtx.sourceSchemaStack[0];
                    }
                }
            }
        } else if ((fnName === 'table' || fnName === 'tableobj') && colonSegments.length >= 2) {
            const fieldName = colonSegments[0].replace(/^#/, '');
            if (fieldName) {
                const fieldScope = scopeManager.getScopeById(`field:${fieldName}`);
                if (fieldScope) {
                    const attrs = getMergedDefinitionAttributes(scopeManager, fieldScope.id);
                    if (attrs.tableCollection) {
                        const collRes = resolveCollectionSchema(scopeManager, attrs.tableCollection, ctx.sourceSchemaStack);
                        if (collRes.schemaName) {
                            ctx = cloneRuntimeContext(ctx);
                            ctx.sourceSchemaStack = pushSchemaStack(ctx.sourceSchemaStack, collRes.schemaName);
                            for (const c of collRes.computedMethods) ctx.collectionComputedMethods.add(c);
                        }
                    }
                }
            }
        } else if (
            ['collamttotal', 'collamttotalex', 'collnumtotal', 'collnumtotalex', 'collqtytotal', 'collqtytotalex'].includes(fnName) &&
            colonSegments.length >= 2
        ) {
            const collRes = resolveCollectionSchema(scopeManager, colonSegments[0], ctx.sourceSchemaStack);
            if (collRes.schemaName) {
                ctx = cloneRuntimeContext(ctx);
                ctx.sourceSchemaStack = [collRes.schemaName];
                for (const c of collRes.computedMethods) ctx.collectionComputedMethods.add(c);
            }
        } else if (
            ['filteramttotal', 'filteramttotalex', 'filternumtotal', 'filternumtotalex', 'filterqtytotal', 'filterqtytotalex'].includes(fnName) &&
            colonSegments.length >= 3
        ) {
            const collRes = resolveCollectionSchema(scopeManager, colonSegments[0], ctx.sourceSchemaStack);
            if (collRes.schemaName) {
                ctx = cloneRuntimeContext(ctx);
                ctx.sourceSchemaStack = [collRes.schemaName];
                for (const c of collRes.computedMethods) ctx.collectionComputedMethods.add(c);
            }
        }
    }

    return ctx;
}

/**
 * Computes the effective Data Object schema for an AST node inside a definition,
 * walking ancestor FunctionCallNodes from root down to `targetNode`.
 */
export function inferContextAtNode(
    scopeManager: ScopeManager,
    def: DefinitionNode,
    rootNodes: Node[],
    targetNode: Node,
    baseContext: InferredRuntimeContext
): InferredRuntimeContext {
    let resolved: InferredRuntimeContext | undefined;

    const walk = (node: Node | undefined, ctx: InferredRuntimeContext): boolean => {
        if (!node) return false;
        if (node === targetNode) {
            resolved = ctx;
            return true;
        }
        if (targetNode.start < node.start || targetNode.end > node.end) {
            return false;
        }

        if (node instanceof FunctionCallNode) {
            for (let i = 0; i < node.arguments.length; i++) {
                const arg = node.arguments[i];
                const nextCtx = applyFunctionCallArgumentContext(scopeManager, node, i, ctx);
                if (walk(arg, nextCtx)) return true;
            }
            return false;
        }

        if (node.kind === SyntaxKind.List) {
            for (const item of (node as import('../../core/ast/ast').ListNode).values || []) {
                if (walk(item, ctx)) return true;
            }
        } else if (node instanceof ComplexMethodReferenceNode) {
            if (node.primaryObject?.identifier && walk(node.primaryObject.identifier, ctx)) return true;
            for (const spec of node.pathSpecs || []) {
                if (spec.index && walk(spec.index, ctx)) return true;
                if (spec.condition && walk(spec.condition, ctx)) return true;
            }
        } else if (node instanceof MethodReferenceNode) {
            for (const spec of node.pathSpecs || []) {
                if (spec.index && walk(spec.index, ctx)) return true;
                if (spec.condition && walk(spec.condition, ctx)) return true;
            }
            if (node.formula && walk(node.formula, ctx)) return true;
        } else if (node.kind === SyntaxKind.ConditionalExpression) {
            const cond = node as import('../../core/ast/ast').ConditionalExpressionNode;
            if (walk(cond.condition, ctx)) return true;
            if (walk(cond.thenBranch, ctx)) return true;
            if (cond.elseBranch && walk(cond.elseBranch, ctx)) return true;
        } else if ('operator' in node && 'left' in node && 'right' in node) {
            const bin = node as import('../../core/ast/ast').BinaryExpressionNode;
            if (walk(bin.left, ctx)) return true;
            if (walk(bin.right, ctx)) return true;
        } else if ('operator' in node && 'right' in node) {
            const un = node as import('../../core/ast/ast').UnaryExpressionNode;
            if (walk(un.right, ctx)) return true;
        }

        return false;
    };

    for (const root of rootNodes) {
        if (walk(root, baseContext)) break;
    }

    return resolved || baseContext;
}
