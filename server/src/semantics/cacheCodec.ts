import * as v8 from 'v8';
import * as zlib from 'zlib';
import {
    DefinitionSymbol,
    FormulaSymbol,
    FunctionSymbol,
    SymbolInfo,
    SymbolKind,
    UdfSymbol,
    VariableSymbol
} from 'tally-tdl-shared';
import { ReferenceIndex } from './symbols/referenceIndex';
import {
    DefinitionScope,
    FunctionScope,
    ModifierContribution,
    OffsetRange,
    Scope,
    ScopeKind
} from './scopeManager/types';

const BROTLI_MAGIC = Buffer.from('TBR1', 'ascii');
const CACHE_FORMAT_VERSION = 2;

const EMPTY_MAP = new Map<never, never>();
const EMPTY_SET = new Set<never>();
const EMPTY_ARRAY: readonly Scope[] = Object.freeze([]);

export interface BaseTdlCacheInput {
    globalScope: {
        definitions?: Map<string, Map<string, DefinitionSymbol>>;
        variables: Map<string, VariableSymbol>;
        formulas: Map<string, FormulaSymbol>;
        functions: Map<string, FunctionSymbol>;
        udfs: Map<string, UdfSymbol>;
        systemItems: Map<string, Map<string, SymbolInfo>>;
        referenceIndex?: ReferenceIndex;
    };
    childDefinitions: Map<string, Set<string>>;
    parentDefinitions?: Map<string, Set<string>>;
    useInheritance: Map<string, Set<string>>;
    inUseInheritance: Map<string, Set<string>>;
    scopeIndex: Map<string, Map<string, Scope[]>>;
    modifierContributions: Map<string, ModifierContribution[]>;
    nameIndex?: Map<string, DefinitionSymbol[]>;
}

interface CompactSymbolRecord extends Record<string, unknown> {
    u?: number;
}

interface CompactScopeRecord extends Record<string, unknown> {
    id: string;
    kind: ScopeKind;
    u?: number;
    range?: OffsetRange;
    childScopes?: CompactScopeRecord[];
    variables?: Map<string, CompactSymbolRecord>;
    formulas?: Map<string, CompactSymbolRecord>;
    uses?: Set<string>;
    definition?: CompactSymbolRecord;
}

interface CompactModifierRecord extends Record<string, unknown> {
    targetDefinitionId: string;
    modifierKind: '#' | '!' | '*';
    u?: number;
    range: OffsetRange;
    scope: CompactScopeRecord;
    order: number;
    deletedChildren?: Map<string, Set<string>>;
}

export interface CompactBaseTdlSnapshot {
    v: number;
    uris: string[];
    childDefinitions: Map<string, Set<string>>;
    extraParentDefinitions?: Map<string, Set<string>>;
    useInheritance: Map<string, Set<string>>;
    inUseInheritance: Map<string, Set<string>>;
    scopeIndex: Map<string, Map<string, CompactScopeRecord[]>>;
    modifierContributions: Map<string, CompactModifierRecord[]>;
    globalScope: {
        variables: Map<string, CompactSymbolRecord>;
        formulas: Map<string, CompactSymbolRecord>;
        functions: Map<string, CompactSymbolRecord>;
        udfs: Map<string, CompactSymbolRecord>;
        systemItems: Map<string, Map<string, CompactSymbolRecord>>;
    };
}

export interface HydratedBaseTdlResult {
    definitions: Map<string, Map<string, DefinitionSymbol>>;
    variables: Map<string, VariableSymbol>;
    formulas: Map<string, FormulaSymbol>;
    functions: Map<string, FunctionSymbol>;
    udfs: Map<string, UdfSymbol>;
    systemItems: Map<string, Map<string, SymbolInfo>>;
    referenceIndex?: ReferenceIndex;
    baseChildDefinitions: Map<string, Set<string>>;
    baseParentDefinitions: Map<string, Set<string>>;
    baseUseInheritance: Map<string, Set<string>>;
    baseInUseInheritance: Map<string, Set<string>>;
    baseNameIndex: Map<string, DefinitionSymbol[]>;
    baseScopeIndex: Map<string, Map<string, Scope[]>>;
    baseModifierContributions: Map<string, ModifierContribution[]>;
}

/**
 * Serializes a cache payload with V8 structured clone encoding and optional Brotli compression.
 */
export function serializeCacheBuffer(value: unknown, compress = true): Buffer {
    const raw = v8.serialize(value);
    if (!compress) {
        return raw;
    }

    const compressed = zlib.brotliCompressSync(raw, {
        params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 9
        }
    });
    return Buffer.concat([BROTLI_MAGIC, compressed]);
}

/**
 * Decodes a cache buffer supporting Brotli (`TBR1`), gzip (`0x1f 0x8b`), and uncompressed V8 payloads.
 */
export function deserializeCacheBuffer(buffer: Buffer): unknown {
    if (
        buffer.length >= 4 &&
        buffer[0] === BROTLI_MAGIC[0] &&
        buffer[1] === BROTLI_MAGIC[1] &&
        buffer[2] === BROTLI_MAGIC[2] &&
        buffer[3] === BROTLI_MAGIC[3]
    ) {
        const decompressed = zlib.brotliDecompressSync(buffer.subarray(4));
        return v8.deserialize(decompressed);
    }

    if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
        return v8.deserialize(zlib.gunzipSync(buffer));
    }

    return v8.deserialize(buffer);
}

function copyDefinedProperties(
    source: Record<string, unknown>,
    omitKeys: ReadonlySet<string>
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(source)) {
        if (val !== undefined && !omitKeys.has(key)) {
            out[key] = val;
        }
    }
    return out;
}

const COMPACT_SYMBOL_OMIT_KEYS = new Set<string>(['uri']);
const COMPACT_SCOPE_OMIT_KEYS = new Set<string>([
    'uri',
    'parent',
    'structuralChildren',
    'childScopes',
    'variables',
    'formulas',
    'uses',
    'definition',
    'range'
]);

/**
 * Produces a compact, non-destructive Base TDL snapshot suitable for cache serialization.
 * Strips unused reference indices, reconstructible inverse maps, empty collections, and repeated URI strings.
 */
export function compactBaseTdlCache(source: BaseTdlCacheInput): CompactBaseTdlSnapshot {
    const uris: string[] = [];
    const uriToId = new Map<string, number>();

    const internUri = (uri?: string): number | undefined => {
        if (!uri) return undefined;
        let id = uriToId.get(uri);
        if (id === undefined) {
            id = uris.length;
            uris.push(uri);
            uriToId.set(uri, id);
        }
        return id;
    };

    const compactSymbol = (
        sym: SymbolInfo,
        defaultKind?: SymbolKind,
        defaultDefinitionType?: string,
        parentUri?: string
    ): CompactSymbolRecord => {
        const out = copyDefinedProperties(sym as unknown as Record<string, unknown>, COMPACT_SYMBOL_OMIT_KEYS) as CompactSymbolRecord;
        if (sym.uri && sym.uri !== parentUri) {
            out.u = internUri(sym.uri);
        }
        if (defaultKind && out.kind === defaultKind) {
            delete out.kind;
        }
        if (defaultDefinitionType && out.definitionType === defaultDefinitionType) {
            delete out.definitionType;
        }
        if (out.isModifier === false) {
            delete out.isModifier;
        }
        if (out.isOptional === false) {
            delete out.isOptional;
        }
        return out;
    };

    const compactScope = (scope: Scope): CompactScopeRecord => {
        const scopeRecord = scope as unknown as Record<string, unknown>;
        const out = copyDefinedProperties(scopeRecord, COMPACT_SCOPE_OMIT_KEYS) as CompactScopeRecord;

        const uriId = internUri(scope.uri);
        if (uriId !== undefined) {
            out.u = uriId;
        }

        if (scope.childScopes && scope.childScopes.length > 0) {
            out.childScopes = scope.childScopes.map(child => compactScope(child));
        }

        if (scope.variables && scope.variables.size > 0) {
            const compactedVars = new Map<string, CompactSymbolRecord>();
            for (const [k, v] of scope.variables.entries()) {
                compactedVars.set(k, compactSymbol(v, SymbolKind.Variable, 'Variable', scope.uri));
            }
            out.variables = compactedVars;
        }

        if (scope.formulas && scope.formulas.size > 0) {
            const compactedFormulas = new Map<string, CompactSymbolRecord>();
            for (const [k, f] of scope.formulas.entries()) {
                compactedFormulas.set(k, compactSymbol(f, SymbolKind.Formula, 'Formula', scope.uri));
            }
            out.formulas = compactedFormulas;
        }

        const defScope = scope as DefinitionScope;
        if (defScope.uses && defScope.uses.size > 0) {
            out.uses = defScope.uses;
        }

        const defSym = (scope as DefinitionScope | FunctionScope).definition;
        if (defSym) {
            out.definition = compactSymbol(defSym, undefined, undefined, scope.uri);
            if (
                scope.range &&
                (scope.range.start !== defSym.start || scope.range.end !== defSym.end)
            ) {
                out.range = scope.range;
            }
        } else if (scope.range) {
            out.range = scope.range;
        }

        return out;
    };

    const compactScopeIndex = new Map<string, Map<string, CompactScopeRecord[]>>();
    for (const [defType, typeMap] of source.scopeIndex.entries()) {
        const compactedTypeMap = new Map<string, CompactScopeRecord[]>();
        for (const [key, scopes] of typeMap.entries()) {
            compactedTypeMap.set(key, scopes.map(s => compactScope(s)));
        }
        compactScopeIndex.set(defType, compactedTypeMap);
    }

    const compactModifiers = new Map<string, CompactModifierRecord[]>();
    for (const [key, mods] of source.modifierContributions.entries()) {
        compactModifiers.set(
            key,
            mods.map(mod => ({
                targetDefinitionId: mod.targetDefinitionId,
                modifierKind: mod.modifierKind,
                u: internUri(mod.uri),
                range: mod.range,
                scope: compactScope(mod.scope),
                order: mod.order,
                ...(mod.deletedChildren ? { deletedChildren: mod.deletedChildren } : {})
            }))
        );
    }

    const compactVars = new Map<string, CompactSymbolRecord>();
    for (const [k, v] of source.globalScope.variables.entries()) {
        compactVars.set(k, compactSymbol(v, SymbolKind.Variable, 'Variable'));
    }

    const compactFormulas = new Map<string, CompactSymbolRecord>();
    for (const [k, f] of source.globalScope.formulas.entries()) {
        compactFormulas.set(k, compactSymbol(f, SymbolKind.Formula, 'Formula'));
    }

    const compactFunctions = new Map<string, CompactSymbolRecord>();
    for (const [k, fn] of source.globalScope.functions.entries()) {
        compactFunctions.set(k, compactSymbol(fn));
    }

    const compactUdfs = new Map<string, CompactSymbolRecord>();
    for (const [k, u] of source.globalScope.udfs.entries()) {
        compactUdfs.set(k, compactSymbol(u, SymbolKind.UDF, 'UDF'));
    }

    const compactSystemItems = new Map<string, Map<string, CompactSymbolRecord>>();
    for (const [subType, items] of source.globalScope.systemItems.entries()) {
        const compactedItems = new Map<string, CompactSymbolRecord>();
        for (const [k, item] of items.entries()) {
            compactedItems.set(k, compactSymbol(item));
        }
        compactSystemItems.set(subType, compactedItems);
    }

    // Parent edges are almost always the exact transpose of childDefinitions; only persist asymmetric extras.
    const extraParentDefinitions = new Map<string, Set<string>>();
    if (source.parentDefinitions) {
        for (const [childId, parents] of source.parentDefinitions.entries()) {
            for (const parentId of parents) {
                if (!source.childDefinitions.get(parentId)?.has(childId)) {
                    let extras = extraParentDefinitions.get(childId);
                    if (!extras) {
                        extras = new Set();
                        extraParentDefinitions.set(childId, extras);
                    }
                    extras.add(parentId);
                }
            }
        }
    }

    return {
        v: CACHE_FORMAT_VERSION,
        uris,
        childDefinitions: source.childDefinitions,
        ...(extraParentDefinitions.size > 0 ? { extraParentDefinitions } : {}),
        useInheritance: source.useInheritance,
        inUseInheritance: source.inUseInheritance,
        scopeIndex: compactScopeIndex,
        modifierContributions: compactModifiers,
        globalScope: {
            variables: compactVars,
            formulas: compactFormulas,
            functions: compactFunctions,
            udfs: compactUdfs,
            systemItems: compactSystemItems
        }
    };
}

function hydrateSymbol(
    record: CompactSymbolRecord,
    uris: string[],
    fallbackUri?: string,
    defaultKind?: SymbolKind,
    defaultDefinitionType?: string
): SymbolInfo {
    if (record.u !== undefined) {
        record.uri = uris[record.u];
        delete record.u;
    } else if (record.uri === undefined && fallbackUri !== undefined) {
        record.uri = fallbackUri;
    }

    if (defaultKind && record.kind === undefined) {
        record.kind = defaultKind;
    }
    if (defaultDefinitionType && record.definitionType === undefined) {
        record.definitionType = defaultDefinitionType;
    }
    return record as unknown as SymbolInfo;
}

function hydrateScope(record: CompactScopeRecord, uris: string[]): Scope {
    if (record.u !== undefined) {
        record.uri = uris[record.u];
        delete record.u;
    }

    const scopeUri = typeof record.uri === 'string' ? record.uri : undefined;
    const scope = record as unknown as Record<string, unknown>;

    if (!record.childScopes) {
        scope.childScopes = EMPTY_ARRAY as Scope[];
    } else {
        for (const child of record.childScopes) {
            hydrateScope(child, uris);
        }
    }

    if (!record.variables) {
        scope.variables = EMPTY_MAP;
    } else {
        for (const v of record.variables.values()) {
            hydrateSymbol(v, uris, scopeUri, SymbolKind.Variable, 'Variable');
        }
    }

    if (!record.formulas) {
        scope.formulas = EMPTY_MAP;
    } else {
        for (const f of record.formulas.values()) {
            hydrateSymbol(f, uris, scopeUri, SymbolKind.Formula, 'Formula');
        }
    }

    if (record.kind === ScopeKind.Definition) {
        if (!record.uses) {
            scope.uses = EMPTY_SET;
        }
        scope.structuralChildren = EMPTY_MAP;
    }

    if (record.definition) {
        const def = hydrateSymbol(record.definition, uris, scopeUri) as DefinitionSymbol;
        def.isModifier = Boolean(def.isModifier);
        def.isOptional = Boolean(def.isOptional);
        if (!record.range && def.start !== undefined && def.end !== undefined) {
            record.range = { start: def.start, end: def.end };
        }
    }

    return record as unknown as Scope;
}

function rebuildParentDefinitions(
    childDefinitions: Map<string, Set<string>>,
    extraParentDefinitions?: Map<string, Set<string>>
): Map<string, Set<string>> {
    const parentDefinitions = new Map<string, Set<string>>();
    for (const [parentId, children] of childDefinitions.entries()) {
        for (const childId of children) {
            let parents = parentDefinitions.get(childId);
            if (!parents) {
                parents = new Set();
                parentDefinitions.set(childId, parents);
            }
            parents.add(parentId);
        }
    }

    if (extraParentDefinitions) {
        for (const [childId, parents] of extraParentDefinitions.entries()) {
            let dest = parentDefinitions.get(childId);
            if (!dest) {
                dest = new Set();
                parentDefinitions.set(childId, dest);
            }
            for (const p of parents) {
                dest.add(p);
            }
        }
    }

    return parentDefinitions;
}

/**
 * Hydrates either a legacy (v1) or compact (v2) Base TDL cache payload into full runtime structures.
 */
export function hydrateBaseTdlCache(deserialized: unknown): HydratedBaseTdlResult {
    const raw = deserialized as Record<string, unknown> | undefined;
    if (!raw || raw.v !== CACHE_FORMAT_VERSION) {
        const legacy = (raw || {}) as any;
        const legacyGlobal = legacy.globalScope || legacy.globalStore?.globalScope || {};
        let referenceIndex: ReferenceIndex | undefined;
        if (legacyGlobal.referenceIndex) {
            referenceIndex = new ReferenceIndex();
            referenceIndex.identifierToUris = legacyGlobal.referenceIndex.identifierToUris;
        }
        return {
            definitions: legacyGlobal.definitions || new Map(),
            variables: legacyGlobal.variables || new Map(),
            formulas: legacyGlobal.formulas || new Map(),
            functions: legacyGlobal.functions || new Map(),
            udfs: legacyGlobal.udfs || new Map(),
            systemItems: legacyGlobal.systemItems || new Map(),
            referenceIndex,
            baseChildDefinitions: legacy.baseChildDefinitions || legacy.childDefinitions || new Map(),
            baseParentDefinitions: legacy.baseParentDefinitions || legacy.parentDefinitions || new Map(),
            baseUseInheritance: legacy.baseUseInheritance || legacy.useInheritance || new Map(),
            baseInUseInheritance: legacy.baseInUseInheritance || legacy.inUseInheritance || new Map(),
            baseNameIndex: legacy.baseNameIndex || legacy.nameIndex || new Map(),
            baseScopeIndex: legacy.baseScopeIndex || legacy.scopeIndex || new Map(),
            baseModifierContributions: legacy.baseModifierContributions || legacy.modifierContributions || new Map()
        };
    }

    const snap = raw as unknown as CompactBaseTdlSnapshot;
    const uris = snap.uris || [];
    const definitions = new Map<string, Map<string, DefinitionSymbol>>();
    const baseScopeIndex = new Map<string, Map<string, Scope[]>>();

    for (const [defType, typeMap] of snap.scopeIndex.entries()) {
        const hydratedTypeMap = new Map<string, Scope[]>();
        const globalDefMap = new Map<string, DefinitionSymbol>();

        for (const [name, records] of typeMap.entries()) {
            const scopes: Scope[] = [];
            for (const record of records) {
                const scope = hydrateScope(record, uris);
                scopes.push(scope);
                if (scope.kind === ScopeKind.Definition && (scope as DefinitionScope).definition) {
                    globalDefMap.set(name, (scope as DefinitionScope).definition as DefinitionSymbol);
                }
            }
            hydratedTypeMap.set(name, scopes);
        }

        baseScopeIndex.set(defType, hydratedTypeMap);
        if (globalDefMap.size > 0 || !definitions.has(defType)) {
            definitions.set(defType, globalDefMap);
        }
    }

    const baseModifierContributions = new Map<string, ModifierContribution[]>();
    for (const [key, modRecords] of snap.modifierContributions.entries()) {
        const hydratedMods: ModifierContribution[] = [];
        for (const mod of modRecords) {
            const uri = mod.u !== undefined ? uris[mod.u] : ((mod as unknown as ModifierContribution).uri || '');
            hydratedMods.push({
                targetDefinitionId: mod.targetDefinitionId,
                modifierKind: mod.modifierKind,
                uri,
                range: mod.range,
                scope: hydrateScope(mod.scope, uris),
                order: mod.order,
                ...(mod.deletedChildren ? { deletedChildren: mod.deletedChildren } : {})
            });
        }
        baseModifierContributions.set(key, hydratedMods);
    }

    const variables = new Map<string, VariableSymbol>();
    for (const [k, v] of snap.globalScope.variables.entries()) {
        variables.set(k, hydrateSymbol(v, uris, undefined, SymbolKind.Variable, 'Variable') as VariableSymbol);
    }

    const formulas = new Map<string, FormulaSymbol>();
    for (const [k, f] of snap.globalScope.formulas.entries()) {
        formulas.set(k, hydrateSymbol(f, uris, undefined, SymbolKind.Formula, 'Formula') as FormulaSymbol);
    }

    const functions = new Map<string, FunctionSymbol>();
    for (const [k, fn] of snap.globalScope.functions.entries()) {
        functions.set(k, hydrateSymbol(fn, uris) as FunctionSymbol);
    }

    const udfs = new Map<string, UdfSymbol>();
    for (const [k, u] of snap.globalScope.udfs.entries()) {
        udfs.set(k, hydrateSymbol(u, uris, undefined, SymbolKind.UDF, 'UDF') as UdfSymbol);
    }

    const systemItems = new Map<string, Map<string, SymbolInfo>>();
    for (const [subType, itemMap] of snap.globalScope.systemItems.entries()) {
        const hydratedSubMap = new Map<string, SymbolInfo>();
        for (const [k, item] of itemMap.entries()) {
            hydratedSubMap.set(k, hydrateSymbol(item, uris));
        }
        systemItems.set(subType, hydratedSubMap);
    }

    const baseChildDefinitions = snap.childDefinitions || new Map<string, Set<string>>();
    const baseParentDefinitions = rebuildParentDefinitions(baseChildDefinitions, snap.extraParentDefinitions);

    return {
        definitions,
        variables,
        formulas,
        functions,
        udfs,
        systemItems,
        baseChildDefinitions,
        baseParentDefinitions,
        baseUseInheritance: snap.useInheritance || new Map(),
        baseInUseInheritance: snap.inUseInheritance || new Map(),
        baseNameIndex: new Map(),
        baseScopeIndex,
        baseModifierContributions
    };
}
