import * as fsasync from 'fs/promises';
import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../logger';
import { deserializeCacheBuffer, hydrateBaseTdlCache } from './cacheCodec';
import {
    ScopeManager,
    GlobalScopeStore,
    ExternalLibraryLayer,
    Scope,
    ScopeKind,
    DefinitionScope,
    FunctionScope,
    definitionTypeToSymbolKind
} from './scopeManager/index';
import {
    SymbolKind,
    FunctionSymbol,
    ActionSymbol,
    AttributeSymbol,
    SchemaSymbol,
    TDLParameter,
    TDLSchemaProperty,
    DefinitionSymbol
} from 'tally-tdl-shared';
import { normalizeTypeName } from '../utils/normalizeUtils';

type MetadataTarget = GlobalScopeStore | ScopeManager;

interface CachedExternalLayer {
    mtimeMs: number;
    layer: ExternalLibraryLayer;
}

const externalLibraryCache = new Map<string, CachedExternalLayer>();

export function clearExternalLibraryCache(): void {
    externalLibraryCache.clear();
}

function getTargetStore(target: MetadataTarget): GlobalScopeStore {
    return target instanceof GlobalScopeStore ? target : target.globalStore;
}

function createEmptyExternalLibraryLayer(id: string): ExternalLibraryLayer {
    return {
        id,
        definitions: new Map(),
        scopeIndex: new Map(),
        nameIndex: new Map(),
        variables: new Map(),
        formulas: new Map(),
        functions: new Map(),
        udfs: new Map(),
        systemItems: new Map(),
        schemas: new Map(),
        schemaAliases: new Map(),
        objectExtensions: new Map(),
        parentDefinitions: new Map(),
        childDefinitions: new Map(),
        useInheritance: new Map(),
        inUseInheritance: new Map(),
        modifierContributions: new Map(),
        accessNames: new Map(),
        explodeOwners: new Map(),
        fileMap: new Map(),
        definitionTypeLabels: new Map()
    };
}

async function loadJsonSafe<T>(filePath: string): Promise<T | null> {
    return fs.existsSync(filePath) ? JSON.parse(await fsasync.readFile(filePath, 'utf-8')) : null;
}

export async function loadMetadata(
    basePath: string,
    version: string,
    target: MetadataTarget,
    forceRebuild = false,
    loadBaseTdl = true
) {
    const globalStore = getTargetStore(target);
    const versionPath = path.join(basePath, version);
    const metaBinPath = path.join(basePath, `${version}_metadata.bin`);
    const baseBinPath = path.join(basePath, `${version}_basetdl.bin`);

    const hasBins = fs.existsSync(metaBinPath) && (!loadBaseTdl || fs.existsSync(baseBinPath));

    if (!forceRebuild && hasBins) {
        try {
            logger.info(`[Cache] Loading cache for version ${version}...`);

            logger.debug(`[Cache] Loading metadata from ${version}_metadata.bin...`);
            const metaBuffer = await fsasync.readFile(metaBinPath);
            const metaDeserialized = deserializeCacheBuffer(metaBuffer) as any;
            const metaGlobal = metaDeserialized.globalScope || metaDeserialized.globalStore?.globalScope;

            if (metaGlobal) {
                globalStore.globalScope.functions = metaGlobal.functions || new Map();
                globalStore.globalScope.actions = metaGlobal.actions || new Map();
                globalStore.globalScope.schemas = metaGlobal.schemas || new Map();
                globalStore.globalScope.schemaAliases = metaGlobal.schemaAliases || new Map();
                globalStore.globalScope.attributes = metaGlobal.attributes || new Map();
                globalStore.globalScope.interchangeableTypesMap = metaGlobal.interchangeableTypesMap || new Map();
                globalStore.globalScope.interchangeableAttributesMap = metaGlobal.interchangeableAttributesMap || new Map();
                globalStore.globalScope.interchangeableTypesAliasesMap = metaGlobal.interchangeableTypesAliasesMap || new Map();
            }

            globalStore.keywordSets = metaDeserialized.keywordSets || metaDeserialized.globalStore?.keywordSets || new Map();
            globalStore.primarySchemaNames = metaDeserialized.primarySchemaNames || metaDeserialized.globalStore?.primarySchemaNames || [];
            globalStore.definitionTypeLabels = metaDeserialized.definitionTypeLabels || metaDeserialized.globalStore?.definitionTypeLabels || new Map();
            globalStore.definitionTypeMeta = metaDeserialized.definitionTypeMeta || metaDeserialized.globalStore?.definitionTypeMeta || new Map();

            if (loadBaseTdl) {
                logger.debug(`[Cache] Loading base TDL structures from ${version}_basetdl.bin...`);
                const baseBuffer = await fsasync.readFile(baseBinPath);
                const baseDeserialized = deserializeCacheBuffer(baseBuffer);
                const hydrated = hydrateBaseTdlCache(baseDeserialized);

                globalStore.globalScope.definitions = hydrated.definitions;
                globalStore.globalScope.variables = hydrated.variables;
                globalStore.globalScope.formulas = hydrated.formulas;
                globalStore.globalScope.udfs = hydrated.udfs;
                globalStore.globalScope.systemItems = hydrated.systemItems;

                for (const [fnKey, fnSym] of hydrated.functions.entries()) {
                    if (!globalStore.globalScope.functions.has(fnKey)) {
                        globalStore.globalScope.functions.set(fnKey, fnSym);
                    }
                }

                if (hydrated.referenceIndex) {
                    globalStore.globalScope.referenceIndex = hydrated.referenceIndex;
                }

                globalStore.baseChildDefinitions = hydrated.baseChildDefinitions;
                globalStore.baseParentDefinitions = hydrated.baseParentDefinitions;
                globalStore.baseUseInheritance = hydrated.baseUseInheritance;
                globalStore.baseInUseInheritance = hydrated.baseInUseInheritance;
                globalStore.baseAccessNames = hydrated.baseAccessNames;
                globalStore.baseExplodeOwners = hydrated.baseExplodeOwners;
                globalStore.baseObjectExtensions = hydrated.baseObjectExtensions;
                globalStore.baseNameIndex = hydrated.baseNameIndex;
                globalStore.baseScopeIndex = hydrated.baseScopeIndex;
                globalStore.baseModifierContributions = hydrated.baseModifierContributions;
                globalStore.baseExtendedModifiers = hydrated.baseExtendedModifiers;

                // Extract Base TDL user functions ([Function: ...]) so expression/arity/completion find them in globalScopeStore
                const baseFunctionScopes = globalStore.baseScopeIndex.get('function');
                if (baseFunctionScopes) {
                    for (const [fnKey, syms] of baseFunctionScopes.entries()) {
                        for (const sym of syms) {
                            if ((sym.kind === ScopeKind.Function || sym.kind === ScopeKind.Definition) && (sym as FunctionScope).definition) {
                                const fnDef = (sym as FunctionScope).definition as FunctionSymbol;
                                if (!globalStore.globalScope.functions.has(fnKey)) {
                                    globalStore.globalScope.functions.set(fnKey, fnDef);
                                }
                            }
                        }
                    }
                }

                let baseCount = 0;
                for (const typeMap of globalStore.baseScopeIndex.values()) {
                    baseCount += typeMap.size;
                }
                logger.debug(`[Cache] base TDL structures loaded - ${baseCount} symbols`);
            }

            ensureHardcodedActions(globalStore);
            logger.info(`[Cache] Cache data loaded successfully.`);
            return;
        } catch (error) {
            logger.error(`Failed to load binary caches for version ${version}: ${error}`);
        }
    }

    if (!globalStore.keywordSets) globalStore.keywordSets = new Map();
    if (!globalStore.primarySchemaNames) globalStore.primarySchemaNames = [];

    await loadDefinitionAliases(versionPath, globalStore);
    await loadFunctions(versionPath, globalStore);
    await loadActions(versionPath, globalStore);
    await loadDefinitionAttributes(versionPath, globalStore);
    await loadSchemas(versionPath, globalStore);
    await loadExistingDefinitions(versionPath, globalStore);
    ensureHardcodedActions(globalStore);
}

function mergeSetMap(src: Map<string, Set<string>> | undefined, dest: Map<string, Set<string>>): void {
    if (!src) return;
    for (const [key, set] of src.entries()) {
        let existing = dest.get(key);
        if (!existing) {
            existing = new Set();
            dest.set(key, existing);
        }
        for (const item of set) existing.add(item);
    }
}

function deserializeExternalLibraryLayer(id: string, deserialized: any): ExternalLibraryLayer {
    const layer = createEmptyExternalLibraryLayer(id);

    if (deserialized.definitionTypeLabels) {
        for (const [k, v] of deserialized.definitionTypeLabels.entries()) {
            layer.definitionTypeLabels.set(k, v);
        }
    }

    const srcScopeIndex: Map<string, Map<string, Scope[]>> | undefined = deserialized.scopeIndex;
    if (srcScopeIndex) {
        for (const [defType, defMap] of srcScopeIndex.entries()) {
            layer.scopeIndex.set(defType, defMap);
            let layerDefMap = layer.definitions.get(defType);
            if (!layerDefMap) {
                layerDefMap = new Map();
                layer.definitions.set(defType, layerDefMap);
            }
            for (const [name, syms] of defMap.entries()) {
                const scopes = Array.isArray(syms) ? syms : [syms as unknown as Scope];
                for (const sym of scopes) {
                    if ((sym.kind === ScopeKind.Definition || sym.kind === ScopeKind.Function) && (sym as DefinitionScope).definition) {
                        const def = (sym as DefinitionScope).definition as DefinitionSymbol;
                        layerDefMap.set(name, def);
                        const normName = normalizeTypeName(def.name);
                        let nameList = layer.nameIndex.get(normName);
                        if (!nameList) {
                            nameList = [];
                            layer.nameIndex.set(normName, nameList);
                        }
                        if (!nameList.some(d => d.uri === def.uri && d.start === def.start && d.definitionType === def.definitionType)) {
                            nameList.push(def);
                        }
                        if (defType === 'function' && def.kind === SymbolKind.Function) {
                            layer.functions.set(name, def as FunctionSymbol);
                        }
                    }
                }
            }
        }
    }

    if (deserialized.nameIndex) {
        for (const [k, defs] of deserialized.nameIndex.entries()) {
            layer.nameIndex.set(k, [...defs]);
        }
    }

    const projScope = deserialized.projectScope;
    const globScope = deserialized.globalScope;

    if (projScope?.variables) {
        for (const [k, v] of projScope.variables.entries()) layer.variables.set(k, v);
    } else if (globScope?.variables) {
        for (const [k, v] of globScope.variables.entries()) layer.variables.set(k, v);
    }

    if (projScope?.formulas) {
        for (const [k, v] of projScope.formulas.entries()) layer.formulas.set(k, v);
    } else if (globScope?.formulas) {
        for (const [k, v] of globScope.formulas.entries()) layer.formulas.set(k, v);
    }

    if (projScope?.functions) {
        for (const [k, v] of projScope.functions.entries()) layer.functions.set(k, v);
    }
    if (projScope?.udfs) {
        for (const [k, v] of projScope.udfs.entries()) layer.udfs.set(k, v);
    }
    if (projScope?.systemItems) {
        for (const [subType, items] of projScope.systemItems.entries()) {
            layer.systemItems.set(subType, new Map(items));
        }
    }
    if (projScope?.schemas) {
        for (const [k, v] of projScope.schemas.entries()) layer.schemas.set(k, v);
    }
    if (projScope?.schemaAliases) {
        for (const [k, v] of projScope.schemaAliases.entries()) layer.schemaAliases.set(k, v);
    }
    if (projScope?.objectExtensions) {
        for (const [k, v] of projScope.objectExtensions.entries()) {
            layer.objectExtensions.set(k, [...v]);
        }
    }

    mergeSetMap(deserialized.childDefinitions, layer.childDefinitions);
    mergeSetMap(deserialized.parentDefinitions, layer.parentDefinitions);
    mergeSetMap(deserialized.useInheritance, layer.useInheritance);
    mergeSetMap(deserialized.inUseInheritance, layer.inUseInheritance);
    mergeSetMap(deserialized.accessNames, layer.accessNames);
    mergeSetMap(deserialized.explodeOwners, layer.explodeOwners);

    if (deserialized.modifierContributions) {
        for (const [key, contributions] of deserialized.modifierContributions.entries()) {
            layer.modifierContributions.set(key, [...contributions]);
        }
    }

    if (deserialized.fileMap) {
        for (const [uri, fileScope] of deserialized.fileMap.entries()) {
            layer.fileMap.set(uri, fileScope);
        }
    }

    return layer;
}

export async function buildExternalLibraryLayers(libraryPaths: string[]): Promise<ExternalLibraryLayer[]> {
    if (!libraryPaths || libraryPaths.length === 0) return [];

    const layers: ExternalLibraryLayer[] = [];
    for (const libPath of libraryPaths) {
        const resolved = path.resolve(libPath);
        if (!fs.existsSync(resolved)) {
            logger.warn(`External library not found: ${libPath}`);
            continue;
        }
        try {
            const stat = await fsasync.stat(resolved);
            const cached = externalLibraryCache.get(resolved);
            if (cached && cached.mtimeMs === stat.mtimeMs) {
                layers.push(cached.layer);
                continue;
            }
            const buffer = await fsasync.readFile(resolved);
            const deserialized = deserializeCacheBuffer(buffer) as any;
            const layer = deserializeExternalLibraryLayer(resolved, deserialized);
            externalLibraryCache.set(resolved, { mtimeMs: stat.mtimeMs, layer });
            layers.push(layer);
        } catch (error) {
            logger.error(`Failed to load external library ${libPath}: ${error}`);
        }
    }
    return layers;
}

export async function loadExternalLibraries(libraryPaths: string[], target: MetadataTarget) {
    const layers = await buildExternalLibraryLayers(libraryPaths || []);
    if (target instanceof GlobalScopeStore) {
        target.setExternalLibraryLayers(layers);
    } else {
        target.setProjectExternalLayers(layers);
    }
}

async function loadDefinitionAliases(versionPath: string, manager: MetadataTarget) {
    if (!manager.globalScope.interchangeableTypesAliasesMap) {
        manager.globalScope.interchangeableTypesAliasesMap = new Map();
    }

    const definitionMetaFile = path.join(versionPath, "Definition", "Definition.json");
    if (fs.existsSync(definitionMetaFile)) {
        const defMetaData = await loadJsonSafe<any>(definitionMetaFile);
        if (defMetaData) {
            for (const defType of Object.keys(defMetaData)) {
                const canonicalType = normalizeTypeName(defType);
                const meta = defMetaData[defType].meta;
                if (meta && meta.Aliases) {
                    const aliases = meta.Aliases.split(',').map((a: string) => a.trim());
                    const normalizedAliases = aliases.map((a: string) => normalizeTypeName(a));
                    for (const alias of normalizedAliases) {
                        manager.globalScope.interchangeableTypesMap.set(alias, canonicalType);
                        manager.globalScope.interchangeableAttributesMap.set(alias, defType); // Original casing for attributes
                    }
                    manager.globalScope.interchangeableTypesAliasesMap.set(canonicalType, normalizedAliases);
                    // Also map the canonical type to itself for consistency
                    manager.globalScope.interchangeableTypesMap.set(canonicalType, canonicalType);
                } else {
                    manager.globalScope.interchangeableTypesAliasesMap.set(canonicalType, [canonicalType]);
                }
                manager.definitionTypeLabels.set(canonicalType, defType);
                if (manager instanceof GlobalScopeStore) {
                    manager.definitionTypeMeta.set(canonicalType, {
                        name: defType,
                        description: defMetaData[defType].desc,
                        category: meta?.Category,
                        aliases: meta?.Aliases
                    });
                } else {
                    manager.globalStore.definitionTypeMeta.set(canonicalType, {
                        name: defType,
                        description: defMetaData[defType].desc,
                        category: meta?.Category,
                        aliases: meta?.Aliases
                    });
                }
            }
        }
    }

    // Ensure variables and formulae aliases are correctly interchangeable
    manager.globalScope.interchangeableTypesMap.set('variables', 'variable');
    manager.globalScope.interchangeableAttributesMap.set('variables', 'Variable');
    let varAliases = manager.globalScope.interchangeableTypesAliasesMap.get('variable');
    if (!varAliases) {
        varAliases = ['variable'];
        manager.globalScope.interchangeableTypesAliasesMap.set('variable', varAliases);
    }
    if (!varAliases.includes('variables')) {
        varAliases.push('variables');
    }

    manager.globalScope.interchangeableTypesMap.set('formulae', 'formula');
    manager.globalScope.interchangeableTypesMap.set('formulas', 'formula');
    manager.globalScope.interchangeableAttributesMap.set('formulae', 'Formula');
    manager.globalScope.interchangeableAttributesMap.set('formulas', 'Formula');
    let formAliases = manager.globalScope.interchangeableTypesAliasesMap.get('formula');
    if (!formAliases) {
        formAliases = ['formula'];
        manager.globalScope.interchangeableTypesAliasesMap.set('formula', formAliases);
    }
    if (!formAliases.includes('formulae')) formAliases.push('formulae');
    if (!formAliases.includes('formulas')) formAliases.push('formulas');
}

async function loadFunctions(versionPath: string, manager: MetadataTarget) {
    const functionsPath = path.join(versionPath, "Function");
    if (!fs.existsSync(functionsPath)) return;

    const functionFiles = await fsasync.readdir(functionsPath);
    for (const functionFile of functionFiles) {
        if (functionFile == "index.json" || functionFile === "AllFunctions.json" || !functionFile.endsWith('.json')) continue;

        const functions = await loadJsonSafe<any>(path.join(functionsPath, functionFile));
        if (functions) {
            const fallbackCategory = functionFile.replace('.json', '');
            for (const funcName of Object.keys(functions)) {
                const json = functions[funcName];
                const symbol: FunctionSymbol = {
                    name: json.Name,
                    kind: SymbolKind.Function,
                    uri: 'global:metadata',
                    start: 0, end: 0,
                    definitionType: 'Function',
                    description: json.Description,
                    category: json.Meta?.Category || fallbackCategory,
                    parameters: (json.Parameters || []).map((p: any) => parseParameter(p)),
                    returnType: json.Meta?.["Return Type"],
                    aliases: json.Meta?.Aliases
                };
                manager.globalScope.functions.set(normalizeTypeName(symbol.name), symbol);

                if (symbol.aliases) {
                    for (const alias of symbol.aliases.split(',')) {
                        const normalized = normalizeTypeName(alias);
                        if (normalized) manager.globalScope.functions.set(normalized, symbol);
                    }
                }
            }
        }
    }
    initializeListFunctions(manager);
}

function initializeListFunctions(manager: MetadataTarget) {
    const listFuncs: FunctionSymbol[] = [
        {
            name: '$$ListKey',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Returns the key at a given index in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Index', DataType: 'Number', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'String'
        },
        {
            name: '$$ListIndex',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Returns the 1-based index of a key in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Key', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'Number'
        },
        {
            name: '$$ListCount',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Returns the number of elements in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'Number'
        },
        {
            name: '$$ListFind',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Checks whether a given key exists in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Key', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'Logical'
        },
        {
            name: '$$ListValueFind',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Checks whether a value exists at an index or member in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Index', DataType: 'Number', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Value', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Member', DataType: 'String', IsConstant: false, IsMandatory: false, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'Logical'
        },
        {
            name: '$$ListValue',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Returns the value corresponding to a key or member in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Key', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Member', DataType: 'String', IsConstant: false, IsMandatory: false, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'Any'
        },
        {
            name: '$$ListValueEx',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Function',
            category: 'Variable',
            description: 'Returns the value at a given numeric index in a List Variable.',
            parameters: [
                { ParameterType: 'Variable', DataType: 'String', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Index', DataType: 'Number', IsConstant: false, IsMandatory: true, IsList: false, IsVariableArgument: false, DimensionExpression: false },
                { ParameterType: 'Member', DataType: 'String', IsConstant: false, IsMandatory: false, IsList: false, IsVariableArgument: false, DimensionExpression: false }
            ],
            returnType: 'Any'
        }
    ];

    for (const f of listFuncs) {
        manager.globalScope.functions.set(normalizeTypeName(f.name), f);
    }
}

async function loadActions(versionPath: string, manager: MetadataTarget) {
    const actionsPath = path.join(versionPath, "Action");
    if (!fs.existsSync(actionsPath)) return;

    const actionFiles = await fsasync.readdir(actionsPath);
    for (const actionFile of actionFiles) {
        if (actionFile == "index.json" || actionFile === "AllActions.json" || !actionFile.endsWith('.json')) continue;

        const actions = await loadJsonSafe<any>(path.join(actionsPath, actionFile));
        if (actions) {
            for (const actionName of Object.keys(actions)) {
                const json = actions[actionName];
                const symbol: ActionSymbol = {
                    name: json.Name,
                    kind: SymbolKind.Function, // Actions act like functions syntactically
                    uri: 'global:metadata',
                    start: 0, end: 0,
                    definitionType: 'Action',
                    description: json.Description,
                    parameters: (json.Parameters || []).map((p: any) => parseParameter(p)),
                    aliases: json.Meta?.Aliases,
                    totalParameters: parseInt(json.Meta?.["Total Parameters"]) || 0,
                    totalMandatoryParameters: parseInt(json.Meta?.["Total Mandatory Parameters"]) || 0,
                    category: json.Meta?.Category,
                    mode: json.Meta?.Mode,
                    returnType: json.Meta?.["Return Type"]
                };
                manager.globalScope.actions.set(normalizeTypeName(symbol.name), symbol);

                if (symbol.aliases) {
                    for (const alias of symbol.aliases.split(',')) {
                        const normalized = normalizeTypeName(alias);
                        if (normalized) manager.globalScope.actions.set(normalized, symbol);
                    }
                }
            }
        }
    }

    ensureHardcodedActions(manager);
}

function ensureHardcodedActions(manager: MetadataTarget) {
    if (!manager.globalScope.actions) {
        manager.globalScope.actions = new Map();
    }

    // 1. Restart Application
    if (!manager.globalScope.actions.has('restartapplication')) {
        const restartAppAction: ActionSymbol = {
            name: 'Restart Application',
            kind: SymbolKind.Function,
            uri: 'global:metadata',
            start: 0, end: 0,
            definitionType: 'Action',
            description: 'Restarts the Tally application.',
            parameters: [],
            totalParameters: 0,
            totalMandatoryParameters: 0,
            category: 'System',
            mode: 'Both'
        };
        manager.globalScope.actions.set(normalizeTypeName(restartAppAction.name), restartAppAction);
    }

    // 2. Toggle Select
    if (!manager.globalScope.actions.has('toggleselect')) {
        const toggleSelection = manager.globalScope.actions.get('toggleselection');
        if (toggleSelection) {
            manager.globalScope.actions.set('toggleselect', toggleSelection);
        } else {
            const toggleSelectAction: ActionSymbol = {
                name: 'Toggle Select',
                kind: SymbolKind.Function,
                uri: 'global:metadata',
                start: 0, end: 0,
                definitionType: 'Action',
                description: 'This action is used to select or deselect a line.',
                parameters: [],
                totalParameters: 0,
                totalMandatoryParameters: 0,
                category: 'User Interface',
                mode: 'Display',
                aliases: 'Toggle Selection'
            };
            manager.globalScope.actions.set(normalizeTypeName(toggleSelectAction.name), toggleSelectAction);
        }
    }

    // 3. Modify Variable as alias of Modify Variables
    const modifyVariables = manager.globalScope.actions.get('modifyvariables');
    if (modifyVariables && !manager.globalScope.actions.has('modifyvariable')) {
        manager.globalScope.actions.set('modifyvariable', modifyVariables);
    }
}

async function loadDefinitionAttributes(versionPath: string, manager: MetadataTarget) {
    const definitionsPath = path.join(versionPath, "Definition");
    if (!fs.existsSync(definitionsPath)) return;

    const definitionFiles = await fsasync.readdir(definitionsPath);
    for (const definitionFile of definitionFiles) {
        if (definitionFile == "index.json" || definitionFile === "AllDefinitions.json" || definitionFile === "Definition.json" || !definitionFile.endsWith('.json')) continue;

        const defType = definitionFile.replace('.json', '');
        const definitionsData = await loadJsonSafe<any>(path.join(definitionsPath, definitionFile));
        if (definitionsData) {
            // Transform split attributes
            const keys = Object.keys(definitionsData);
            for (const key of keys) {
                if (key.indexOf('/') !== -1) {
                    const originalDef = definitionsData[key];
                    const parts = key.split('/');
                    delete definitionsData[key];

                    const escapedParts = parts.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                    const anyPart = `(?:${escapedParts.join('|')})`;
                    const regexPattern = Array(parts.length).fill(anyPart).join('[/]');
                    const sharedRegex = new RegExp(regexPattern, 'gi');

                    for (const part of parts) {
                        let newDesc = originalDef.Description || '';
                        newDesc = newDesc.replace(sharedRegex, part);
                        definitionsData[part] = {
                            ...originalDef,
                            Name: part,
                            Description: newDesc,
                            Parameters: originalDef.Parameters ? [...originalDef.Parameters] : []
                        };
                    }
                }
            }

            const normalizedDefType = normalizeTypeName(defType);
            let attrMap = manager.globalScope.attributes.get(normalizedDefType);
            if (!attrMap) {
                attrMap = new Map();
                manager.globalScope.attributes.set(normalizedDefType, attrMap);
            }

            for (const defName of Object.keys(definitionsData)) {
                const json = definitionsData[defName];
                const name = json.Name || defName;
                const parameters = (json.Parameters || []).map((p: any) => parseParameter(p));

                const symbol: AttributeSymbol = {
                    name: name,
                    kind: SymbolKind.Unknown, // Attributes don't strictly fit a single kind, they are definition properties
                    uri: 'global:metadata',
                    start: 0, end: 0,
                    definitionType: defType,
                    description: json.Description,
                    parameters: parameters,
                    aliases: json.Meta?.Aliases,
                    type: json.Meta?.Type,
                    isDiscrete: json.Meta?.["Is Discrete"] === "Yes"
                };

                const attrName = normalizeTypeName(symbol.name);
                let targetDefType: string | undefined;

                if (symbol.parameters && symbol.parameters.length > 0) {
                    const refersTo = symbol.parameters[0].RefersTo;
                    if (refersTo) {
                        targetDefType = normalizeTypeName(refersTo);
                    }
                }

                if (!targetDefType && manager.globalScope.interchangeableTypesMap?.has(attrName)) {
                    targetDefType = attrName;
                }

                if (targetDefType) {
                    manager.globalScope.interchangeableAttributesMap?.set(attrName, targetDefType);
                }

                attrMap.set(attrName, symbol);

                if (symbol.aliases) {
                    for (const alias of symbol.aliases.split(',')) {
                        const normalized = normalizeTypeName(alias);
                        if (normalized) {
                            attrMap.set(normalized, symbol);
                            if (targetDefType) {
                                manager.globalScope.interchangeableAttributesMap?.set(normalized, targetDefType);
                            }
                        }
                    }
                }

                // Cache Keyword Sets
                for (const param of symbol.parameters) {
                    if (param.KeywordSet && param.Keywords) {
                        const normalizedKey = normalizeTypeName(param.KeywordSet);
                        if (!manager.keywordSets.has(normalizedKey)) {
                            manager.keywordSets.set(normalizedKey, param.Keywords.map((k: string) => k.trim()));
                        }
                    }
                }
            }

            // Also copy the attribute map to all aliases of this definition type
            const aliases = manager.globalScope.interchangeableTypesAliasesMap?.get(normalizedDefType);
            if (aliases) {
                for (const alias of aliases) {
                    if (alias !== normalizedDefType) {
                        manager.globalScope.attributes.set(alias, attrMap);
                    }
                }
            }
        }
    }
}

async function loadSchemas(versionPath: string, manager: MetadataTarget) {
    const schemasPath = path.join(versionPath, "Schema");
    if (!fs.existsSync(schemasPath)) return;

    const schemaFiles = await fsasync.readdir(schemasPath);
    for (const schemaFile of schemaFiles) {
        if (schemaFile == "index.json" || schemaFile === "AllSchemas.json" || !schemaFile.endsWith('.json')) continue;

        const schemaName = schemaFile.replace('.json', '');
        const json = await loadJsonSafe<any>(path.join(schemasPath, schemaFile));
        if (json) {
            const properties = new Map<string, TDLSchemaProperty>();
            if (json.Properties) {
                for (const propName of Object.keys(json.Properties)) {
                    const pJson = json.Properties[propName];
                    properties.set(propName, {
                        Name: pJson.Name,
                        IsComplex: pJson.IsComplex === true,
                        IsRepeated: pJson.Meta?.["Is Repeated"] === "Yes",
                        DataType: pJson.Meta?.Datatype,
                        ObjectName: pJson.Meta?.["Object Name"]
                    });
                }
            }

            const complexProperties = new Map<string, string>();
            if (json.ComplexProperties) {
                for (const propName of Object.keys(json.ComplexProperties)) {
                    complexProperties.set(propName, json.ComplexProperties[propName]);
                }
            }

            const isPrimary = json.Meta?.["Is Primary"] === "Yes";
            const symbol: SchemaSymbol = {
                name: schemaName,
                kind: SymbolKind.Object,
                uri: 'global:metadata',
                start: 0, end: 0,
                definitionType: 'Schema',
                properties: properties,
                isPrimary: isPrimary,
                complexProperties: complexProperties
            };

            const normalizedSchemaKey = normalizeTypeName(schemaName);
            manager.globalScope.schemas.set(normalizedSchemaKey, symbol);
            if (isPrimary) {
                manager.primarySchemaNames.push(schemaName);
            }

            if (json.Meta?.Aliases) {
                if (!manager.globalScope.schemaAliases) {
                    manager.globalScope.schemaAliases = new Map();
                }
                for (const alias of String(json.Meta.Aliases).split(',')) {
                    const normalizedAlias = normalizeTypeName(alias);
                    if (normalizedAlias && normalizedAlias !== normalizedSchemaKey && !manager.globalScope.schemaAliases.has(normalizedAlias)) {
                        manager.globalScope.schemaAliases.set(normalizedAlias, normalizedSchemaKey);
                    }
                }
            }
        }
    }
}


function parseParameter(json: any): TDLParameter {
    return {
        Description: json.Description,
        ParameterType: json["Parameter Type"],
        IsConstant: json["Is Constant"] === "Yes",
        DataType: (json.Datatype || json.DataType || '').trim(),
        IsMandatory: json["Is Mandatory"] === "Yes",
        RefersTo: (json["Refers To"] || '').trim(),
        KeywordSet: normalizeTypeName(json["Keyword Set"] || ''),
        Keywords: json.Keywords?.split(","),
        IsList: json["Is List"] === "Yes",
        IsVariableArgument: json["Variable Argument"] === "Yes",
        DimensionExpression: json["Dimension Expression"] === "Yes"
    };
}

async function loadExistingDefinitions(versionPath: string, manager: MetadataTarget) {
    const existingPath = path.join(versionPath, "ExistingDefinitions");
    if (!fs.existsSync(existingPath)) return;

    const existingFiles = await fsasync.readdir(existingPath);
    for (const existingFile of existingFiles) {
        if (!existingFile.endsWith('.json')) continue;

        const defType = existingFile.replace('.json', '');
        const defData = await loadJsonSafe<string[]>(path.join(existingPath, existingFile));
        if (defData && Array.isArray(defData)) {
            const normalizedDefType = normalizeTypeName(defType);
            let globalDefMap = manager.globalScope.definitions.get(normalizedDefType);
            if (!globalDefMap) {
                globalDefMap = new Map();
                manager.globalScope.definitions.set(normalizedDefType, globalDefMap);
            }
            for (const defName of defData) {
                if (defName.includes(',')) {
                    for (const part of defName.split(',')) {
                        globalDefMap.set(normalizeTypeName(part), {
                            name: part.trim(),
                            kind: (defType),
                            uri: 'global:metadata',
                            start: 0, end: 0,
                            definitionType: defType
                        } as any);
                    }
                } else {
                    globalDefMap.set(normalizeTypeName(defName), {
                        name: defName.trim(),
                        kind: (defType),
                        uri: 'global:metadata',
                        start: 0, end: 0,
                        definitionType: defType
                    } as any);
                }
            }

            manager.definitionTypeLabels.set(normalizedDefType, defType);
        }
    }
}

