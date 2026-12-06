import {
    SymbolInfo,
    SymbolKind,
    VariableSymbol,
    FormulaSymbol,
    DefinitionSymbol,
    FunctionSymbol,
    ActionSymbol,
    SchemaSymbol,
    UdfSymbol,
    TDLSchemaProperty
} from 'tally-tdl-shared';
import { SourceFile } from '../../core/ast/ast';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import {
    Scope,
    ScopeKind,
    OffsetRange,
    ModifierContribution,
    ExtendedModifierContributor,
    ObjectExtensionContribution,
    GlobalScope,
    ProjectScope,
    WorkspaceScope,
    FileScope,
    DefinitionScope,
    FunctionScope,
    BlockScope
} from './types';
import { GlobalScopeStore, ExternalLibraryLayer } from './globalScopeStore';
import { ScopeViewerService } from './scopeViewerService';
import { IScopeManager, buildFileScope } from './scopeBuilder';
import {
    IScopeResolverState,
    resolveVariable,
    resolveFormula,
    resolveFunction,
    resolveAction,
    resolveDefinition,
    resolveAttribute,
    resolveSchema,
    resolveUdf,
    getAllVariablesInScope,
    getAllFormulasInScope,
    getReachableChildren,
    getDefinitionsInScope,
    ResolutionContext
} from './scopeResolver';
import { ReferenceIndex } from '../symbols/referenceIndex';
import { normalizeUri } from '../../utils/uri';

export * from './types';
export * from './globalScopeStore';
export * from './scopeBuilder';
export * from './scopeResolver';
export * from './contextInference';

export interface UriGraphContribution {
    parentDefs: Set<string>;
    childDefs: Set<string>;
    useInherit: Set<string>;
    inUseInherit: Set<string>;
    removedParentDefs: Set<string>;
    removedChildDefs: Set<string>;
    removedUseInherit: Set<string>;
    removedInUseInherit: Set<string>;
    reinitializedDefs: Set<string>;
    includes: Set<string>;
    modifiers: Set<string>;
    extendedModifiers: Set<string>;
    variables: Set<string>;
    formulas: Set<string>;
    functions: Set<string>;
    udfs: Set<string>;
    schemas: Set<string>;
    systemItems: Set<string>; // `${subType}::${key}`
    objectExtensions: Set<string>;
    accessNames: Set<string>;
    explodeOwners: Set<string>;
}

/**
 * Project-scoped manager sharing a single immutable GlobalScopeStore.
 * Each instance tracks one isolated Project Scope (or non-included workspace index)
 * and never mutates GlobalScopeStore.
 */
export class ScopeManager implements IScopeManager, IScopeResolverState {
    public readonly globalStore: GlobalScopeStore;
    public readonly projectId: string;
    public readonly projectScope: ProjectScope;
    public readonly workspaceScope: WorkspaceScope;
    public fileMap = new Map<string, Scope>(); // URI -> FileScope
    private lowerFileUriToKey = new Map<string, string>(); // lower(URI) -> fileMap key
    public metadata: any;

    // Forwarding getters/setters to shared GlobalScopeStore metadata
    public get globalScope(): GlobalScope {
        return this.globalStore.globalScope;
    }

    public set globalScope(val: GlobalScope) {
        // Replace underlying global scope properties if assigned in tests
        Object.assign(this.globalStore.globalScope, val);
    }

    public get definitionTypeLabels(): Map<string, string> {
        return this.globalStore.definitionTypeLabels;
    }
    public set definitionTypeLabels(val: Map<string, string>) {
        this.globalStore.definitionTypeLabels = val;
    }

    public get keywordSets(): Map<string, string[]> {
        return this.globalStore.keywordSets;
    }
    public set keywordSets(val: Map<string, string[]>) {
        this.globalStore.keywordSets = val;
    }

    public get primarySchemaNames(): string[] {
        return this.globalStore.primarySchemaNames;
    }
    public set primarySchemaNames(val: string[]) {
        this.globalStore.primarySchemaNames = val;
    }

    // Project-local definition & symbol indices
    public scopeIndex = new Map<string, Map<string, Scope[]>>();
    public workspaceIndex = new Map<string, Map<string, Scope[]>>();
    public nameIndex = new Map<string, DefinitionSymbol[]>();
    private nestedScopeIndex = new Map<string, Scope>(); // O(1) lookup for block: and modifier: scopes

    private _viewer?: ScopeViewerService;
    public get viewer(): ScopeViewerService {
        if (!this._viewer) {
            this._viewer = new ScopeViewerService(this);
        }
        return this._viewer;
    }

    // Project-local structural & inheritance graph additions
    public parentDefinitions = new Map<string, Set<string>>();
    public childDefinitions = new Map<string, Set<string>>();
    public useInheritance = new Map<string, Set<string>>();
    public inUseInheritance = new Map<string, Set<string>>();
    public accessNames = new Map<string, Set<string>>();
    public explodeOwners = new Map<string, Set<string>>();

    // Project-local graph removals (from Delete / Replace on inherited or global definitions)
    public removedParentDefinitions = new Map<string, Set<string>>();
    public removedChildDefinitions = new Map<string, Set<string>>();
    public removedUseInheritance = new Map<string, Set<string>>();
    public removedInUseInheritance = new Map<string, Set<string>>();

    // Definitions reinitialized with [*] in this project (e.g. [*Report: Day Book])
    public reinitializedDefinitions = new Set<string>();

    // Explicitly included files across this project
    public includedFiles = new Set<string>();

    // Caches scoped strictly to this project
    public definitionsInScopeCache = new Map<string, SymbolInfo[]>();
    public effectiveSchemaCache = new Map<string, SchemaSymbol>();
    public isBulkRevalidating = false;

    // URI -> contributions owned by that URI within this project
    public uriGraphContributions = new Map<string, UriGraphContribution>();

    // Project-local modifier contributions indexed by target definition ID
    public modifierContributions = new Map<string, ModifierContribution[]>();
    public extendedModifiers = new Map<string, ExtendedModifierContributor[]>();
    public scopeVersion = 0;

    // Folder/project-scoped external libraries (loaded only for this project)
    public projectExternalLayers: ExternalLibraryLayer[] = [];

    constructor(globalStore?: GlobalScopeStore, projectId: string = 'project') {
        this.globalStore = globalStore || new GlobalScopeStore();
        this.projectId = projectId;
        this.projectScope = this.createProjectScope(projectId, this.globalStore.globalScope);
        this.workspaceScope = this.createWorkspaceScope('workspace', this.globalStore.globalScope);
    }

    public setProjectExternalLayers(layers: ExternalLibraryLayer[]): void {
        this.projectExternalLayers = layers;
        this.effectiveSchemaCache.clear();
        this.definitionsInScopeCache.clear();
        this.scopeVersion++;
    }

    public getAllExternalLayers(): ExternalLibraryLayer[] {
        if (this.projectExternalLayers.length === 0) {
            return this.globalStore.externalLibraryLayers;
        }
        if (this.globalStore.externalLibraryLayers.length === 0) {
            return this.projectExternalLayers;
        }
        return [...this.projectExternalLayers, ...this.globalStore.externalLibraryLayers];
    }

    public getProjectDefinition(defType: string, name: string): DefinitionSymbol[] {
        return this.getDefinitionFromIndex(this.scopeIndex, defType, name);
    }

    public getWorkspaceDefinition(defType: string, name: string): DefinitionSymbol[] {
        return this.getDefinitionFromIndex(this.workspaceIndex, defType, name);
    }

    private getAliasesForType(defType: string): string[] {
        const normalizedType = normalizeTypeName(defType);
        const canonicalType = this.getCanonicalTypeName(normalizedType);
        return this.globalScope.interchangeableTypesAliasesMap?.get(canonicalType) || [normalizedType];
    }

    private getDefinitionFromIndex(index: Map<string, Map<string, Scope[]>>, defType: string, name: string): DefinitionSymbol[] {
        const targetTypes = this.getAliasesForType(defType);
        const results: DefinitionSymbol[] = [];
        const normalizedName = normalizeTypeName(name);

        for (const type of targetTypes) {
            const defs = index.get(type);
            if (defs) {
                const syms = defs.get(normalizedName);
                if (syms && syms.length > 0) {
                    const matched = syms
                        .map(s => (s as DefinitionScope | FunctionScope).definition)
                        .filter((d): d is DefinitionSymbol => !!d);
                    results.push(...matched);
                }
            }
        }
        return results;
    }

    public getCanonicalTypeName(normalizedType: string): string {
        const canonical = this.globalScope.interchangeableTypesMap?.get(normalizedType);
        return canonical || normalizedType;
    }

    public getCanonicalAttributeName(normalizedAttributeName: string): string | undefined {
        return this.globalScope.interchangeableAttributesMap?.get(normalizedAttributeName);
    }

    initializeGlobalScope(): void {
        // Handled by GlobalScopeStore / metadataLoader
    }

    createGlobalScope(id: string): GlobalScope {
        return GlobalScopeStore.createEmptyGlobalScope(id);
    }

    createProjectScope(id: string, parent: GlobalScope): ProjectScope {
        return {
            id,
            kind: ScopeKind.Project,
            parent,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            functions: new Map(),
            udfs: new Map(),
            systemItems: new Map(),
            schemas: new Map(),
            schemaAliases: new Map(),
            objectExtensions: new Map(),
            referenceIndex: new ReferenceIndex()
        };
    }

    createWorkspaceScope(id: string, parent: GlobalScope): WorkspaceScope {
        return {
            id,
            kind: ScopeKind.Workspace,
            parent,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            referenceIndex: new ReferenceIndex()
        };
    }

    public getDefinitionTypes(): string[] {
        const types = new Set<string>();
        for (const type of this.globalScope.definitions.keys()) types.add(type);
        for (const type of this.scopeIndex.keys()) types.add(type);
        for (const type of this.definitionTypeLabels.values()) types.add(type);
        for (const layer of this.getAllExternalLayers()) {
            for (const type of layer.definitions.keys()) types.add(type);
            for (const type of layer.definitionTypeLabels.values()) types.add(type);
        }
        return Array.from(types);
    }

    public isKnownDefinitionType(defType: string): boolean {
        const normalizedType = normalizeTypeName(defType);
        if (
            this.globalScope.definitions.has(normalizedType) ||
            this.globalScope.attributes.has(normalizedType) ||
            this.definitionTypeLabels.has(normalizedType) ||
            this.globalScope.interchangeableTypesMap.has(normalizedType) ||
            this.scopeIndex.has(normalizedType)
        ) {
            return true;
        }
        for (const layer of this.getAllExternalLayers()) {
            if (layer.definitions.has(normalizedType) || layer.scopeIndex.has(normalizedType)) {
                return true;
            }
        }
        return this.getEffectiveSchema(normalizedType) !== undefined;
    }

    createFileScope(id: string, parent: ProjectScope, range: OffsetRange, uri: string): FileScope {
        const scope: FileScope = {
            id,
            kind: ScopeKind.File,
            parent,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            range,
            uri
        };
        parent.childScopes.push(scope);
        this.lowerFileUriToKey.set(normalizeUri(uri).toLowerCase(), normalizeUri(uri));
        return scope;
    }

    createDefinitionScope(id: string, parent: Scope, range: OffsetRange, uri: string): DefinitionScope {
        const scope: DefinitionScope = {
            id,
            kind: ScopeKind.Definition,
            parent,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            structuralChildren: new Map(),
            uses: new Set(),
            range,
            uri
        };
        parent.childScopes.push(scope);
        if (id.toLowerCase().startsWith('modifier:')) {
            this.nestedScopeIndex.set(id.toLowerCase(), scope);
        }
        return scope;
    }

    createFunctionScope(id: string, parent: Scope, range: OffsetRange, uri: string): FunctionScope {
        const scope: FunctionScope = {
            id,
            kind: ScopeKind.Function,
            parent,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            range,
            uri
        };
        parent.childScopes.push(scope);
        if (id.toLowerCase().startsWith('modifier:')) {
            this.nestedScopeIndex.set(id.toLowerCase(), scope);
        }
        return scope;
    }

    createBlockScope(id: string, parent: Scope, range: OffsetRange, uri: string): BlockScope {
        const scope: BlockScope = {
            id,
            kind: ScopeKind.Block,
            parent,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            range,
            uri
        };
        parent.childScopes.push(scope);
        this.nestedScopeIndex.set(id.toLowerCase(), scope);
        return scope;
    }

    private ensureUriContribution(uri: string): UriGraphContribution {
        let contrib = this.uriGraphContributions.get(uri);
        if (!contrib) {
            contrib = {
                parentDefs: new Set<string>(),
                childDefs: new Set<string>(),
                useInherit: new Set<string>(),
                inUseInherit: new Set<string>(),
                removedParentDefs: new Set<string>(),
                removedChildDefs: new Set<string>(),
                removedUseInherit: new Set<string>(),
                removedInUseInherit: new Set<string>(),
                reinitializedDefs: new Set<string>(),
                includes: new Set<string>(),
                modifiers: new Set<string>(),
                extendedModifiers: new Set<string>(),
                variables: new Set<string>(),
                formulas: new Set<string>(),
                functions: new Set<string>(),
                udfs: new Set<string>(),
                schemas: new Set<string>(),
                systemItems: new Set<string>(),
                objectExtensions: new Set<string>(),
                accessNames: new Set<string>(),
                explodeOwners: new Set<string>()
            };
            this.uriGraphContributions.set(uri, contrib);
        }
        return contrib;
    }

    /**
     * Remove scopes and project-level contributions owned by a file.
     * Never mutates GlobalScopeStore.
     */
    public removeFileScope(uri: string, onlyIfTracked: boolean = false): void {
        uri = normalizeUri(uri);
        const lowerUri = uri.toLowerCase();
        const mappedKey = this.lowerFileUriToKey.get(lowerUri);
        const directFileScope = this.fileMap.get(uri) || (mappedKey ? this.fileMap.get(mappedKey) : undefined);
        const contributions = this.uriGraphContributions.get(uri);

        if (onlyIfTracked && !directFileScope && !contributions) {
            return;
        }

        if (!this.isBulkRevalidating) {
            this.definitionsInScopeCache.clear();
        }

        const fileScopeKeysToRemove: string[] = [];
        if (directFileScope) {
            fileScopeKeysToRemove.push(mappedKey || uri);
        } else if (!onlyIfTracked && this.fileMap.size > 0) {
            for (const k of this.fileMap.keys()) {
                if (k.toLowerCase() === lowerUri) fileScopeKeysToRemove.push(k);
            }
        }

        for (const scopeUri of fileScopeKeysToRemove) {
            const fileScope = this.fileMap.get(scopeUri);
            if (fileScope) {
                if (fileScope.childScopes) {
                    for (const c of fileScope.childScopes) {
                        if (c.kind === ScopeKind.Definition || c.kind === ScopeKind.Function) {
                            const defScope = c as DefinitionScope;
                            if (defScope.definition && defScope.definition.name) {
                                const name = normalizeTypeName(defScope.definition.name);
                                const arr = this.nameIndex.get(name);
                                if (arr) {
                                    const filtered = arr.filter(s => !s.uri || normalizeUri(s.uri).toLowerCase() !== lowerUri);
                                    if (filtered.length === 0) this.nameIndex.delete(name);
                                    else this.nameIndex.set(name, filtered);
                                }
                            }
                        }
                    }
                }

                this.unindexScope(fileScope);
                const projIdx = this.projectScope.childScopes.indexOf(fileScope);
                if (projIdx !== -1) this.projectScope.childScopes.splice(projIdx, 1);
                const wsIdx = this.workspaceScope.childScopes.indexOf(fileScope);
                if (wsIdx !== -1) this.workspaceScope.childScopes.splice(wsIdx, 1);
                this.fileMap.delete(scopeUri);
                this.lowerFileUriToKey.delete(lowerUri);
            }
        }

        let schemaAffected = false;

        if (contributions) {
            const removeTrackedKeys = (map: Map<string, any>, keys: Set<string>) => {
                for (const key of keys) {
                    const sym = map.get(key);
                    if (sym?.uri && normalizeUri(sym.uri).toLowerCase() === lowerUri) {
                        map.delete(key);
                    }
                }
            };

            removeTrackedKeys(this.projectScope.variables, contributions.variables);
            removeTrackedKeys(this.projectScope.formulas, contributions.formulas);
            removeTrackedKeys(this.projectScope.functions, contributions.functions);
            removeTrackedKeys(this.projectScope.udfs, contributions.udfs);
            removeTrackedKeys(this.projectScope.schemas, contributions.schemas);

            for (const pair of contributions.systemItems) {
                const sep = pair.indexOf('::');
                if (sep === -1) continue;
                const subType = pair.slice(0, sep);
                const itemKey = pair.slice(sep + 2);
                const subMap = this.projectScope.systemItems.get(subType);
                if (subMap) {
                    const sym = subMap.get(itemKey);
                    if (sym?.uri && normalizeUri(sym.uri).toLowerCase() === lowerUri) {
                        subMap.delete(itemKey);
                        if (subMap.size === 0) this.projectScope.systemItems.delete(subType);
                    }
                }
            }

            for (const objKey of contributions.objectExtensions) {
                const exts = this.projectScope.objectExtensions.get(objKey);
                if (exts) {
                    const filtered = exts.filter(e => normalizeUri(e.uri).toLowerCase() !== lowerUri);
                    if (filtered.length !== exts.length) {
                        schemaAffected = true;
                        if (filtered.length === 0) {
                            this.projectScope.objectExtensions.delete(objKey);
                        } else {
                            this.projectScope.objectExtensions.set(objKey, filtered);
                        }
                    }
                }
            }
        } else if (!directFileScope && !onlyIfTracked) {
            // Fallback for direct removeFileScope calls on manually-populated maps in unit tests
            const clearFlatMapByUri = (map: Map<string, any>) => {
                for (const [key, sym] of map.entries()) {
                    if (sym?.uri && normalizeUri(sym.uri).toLowerCase() === lowerUri) map.delete(key);
                }
            };
            const clearNestedMapByUri = (outerMap: Map<string, Map<string, any>>) => {
                for (const [outerKey, innerMap] of outerMap.entries()) {
                    for (const [innerKey, sym] of innerMap.entries()) {
                        if (sym?.uri && normalizeUri(sym.uri).toLowerCase() === lowerUri) innerMap.delete(innerKey);
                    }
                    if (innerMap.size === 0) outerMap.delete(outerKey);
                }
            };

            clearFlatMapByUri(this.projectScope.variables);
            clearFlatMapByUri(this.projectScope.formulas);
            clearFlatMapByUri(this.projectScope.functions);
            clearFlatMapByUri(this.projectScope.udfs);
            clearFlatMapByUri(this.projectScope.schemas);
            clearNestedMapByUri(this.projectScope.systemItems);
            clearNestedMapByUri(this.scopeIndex);
            clearNestedMapByUri(this.workspaceIndex);

            for (const [objKey, exts] of this.projectScope.objectExtensions.entries()) {
                const filtered = exts.filter(e => normalizeUri(e.uri).toLowerCase() !== lowerUri);
                if (filtered.length !== exts.length) {
                    schemaAffected = true;
                    if (filtered.length === 0) {
                        this.projectScope.objectExtensions.delete(objKey);
                    } else {
                        this.projectScope.objectExtensions.set(objKey, filtered);
                    }
                }
            }
        }

        const deleteEdgePairs = (targetMap: Map<string, Set<string>>, pairs: Set<string>) => {
            for (const item of pairs) {
                const sepIdx = item.indexOf('::');
                if (sepIdx === -1) continue;
                const key = item.slice(0, sepIdx);
                const val = item.slice(sepIdx + 2);
                const set = targetMap.get(key);
                if (set) {
                    set.delete(val);
                    if (set.size === 0) targetMap.delete(key);
                }
            }
        };

        if (contributions) {
            deleteEdgePairs(this.parentDefinitions, contributions.parentDefs);
            deleteEdgePairs(this.childDefinitions, contributions.childDefs);
            deleteEdgePairs(this.useInheritance, contributions.useInherit);
            deleteEdgePairs(this.inUseInheritance, contributions.inUseInherit);
            deleteEdgePairs(this.removedParentDefinitions, contributions.removedParentDefs);
            deleteEdgePairs(this.removedChildDefinitions, contributions.removedChildDefs);
            deleteEdgePairs(this.removedUseInheritance, contributions.removedUseInherit);
            deleteEdgePairs(this.removedInUseInheritance, contributions.removedInUseInherit);
            deleteEdgePairs(this.accessNames, contributions.accessNames);
            deleteEdgePairs(this.explodeOwners, contributions.explodeOwners);

            for (const defId of contributions.reinitializedDefs) {
                this.reinitializedDefinitions.delete(defId);
            }
            for (const inc of contributions.includes) {
                this.includedFiles.delete(inc);
            }
            for (const targetDefId of contributions.modifiers) {
                const existing = this.modifierContributions.get(targetDefId);
                if (existing) {
                    const filtered = existing.filter(c => normalizeUri(c.uri).toLowerCase() !== lowerUri);
                    if (filtered.length > 0) {
                        this.modifierContributions.set(targetDefId, filtered);
                    } else {
                        this.modifierContributions.delete(targetDefId);
                    }
                }
            }
            for (const targetDefId of contributions.extendedModifiers) {
                const existing = this.extendedModifiers.get(targetDefId);
                if (existing) {
                    const filtered = existing.filter(c => normalizeUri(c.uri).toLowerCase() !== lowerUri);
                    if (filtered.length > 0) {
                        this.extendedModifiers.set(targetDefId, filtered);
                    } else {
                        this.extendedModifiers.delete(targetDefId);
                    }
                }
            }
            if (contributions.udfs.size > 0 || contributions.schemas.size > 0 || contributions.objectExtensions.size > 0) {
                schemaAffected = true;
            }
            this.uriGraphContributions.delete(uri);
        }

        if (schemaAffected) {
            this.effectiveSchemaCache.clear();
        }
        this.scopeVersion++;
    }

    public registerModifierContribution(contribution: ModifierContribution): void {
        const key = this.normalizeScopeId(contribution.targetDefinitionId);
        const existing = this.modifierContributions.get(key) || [];
        existing.push(contribution);
        this.modifierContributions.set(key, existing);
        this.recordGraphContribution(normalizeUri(contribution.uri), 'modifier', key);
    }

    public registerExtendedModifierContributor(contributor: ExtendedModifierContributor): void {
        const key = this.normalizeScopeId(contributor.targetDefinitionId);
        const existing = this.extendedModifiers.get(key) || [];
        existing.push({ ...contributor, targetDefinitionId: key });
        this.extendedModifiers.set(key, existing);
        this.ensureUriContribution(normalizeUri(contributor.uri)).extendedModifiers.add(key);
    }

    public registerReinitializedDefinition(defId: string, uri: string): void {
        const normId = this.normalizeScopeId(defId);
        this.reinitializedDefinitions.add(normId);
        this.ensureUriContribution(normalizeUri(uri)).reinitializedDefs.add(normId);
    }

    public registerStructuralRemoval(uri: string, parentDefId: string, childDefId: string): void {
        const normParent = this.normalizeScopeId(parentDefId);
        const normChild = this.normalizeScopeId(childDefId);

        let removedChildren = this.removedChildDefinitions.get(normParent);
        if (!removedChildren) {
            removedChildren = new Set<string>();
            this.removedChildDefinitions.set(normParent, removedChildren);
        }
        removedChildren.add(normChild);

        let removedParents = this.removedParentDefinitions.get(normChild);
        if (!removedParents) {
            removedParents = new Set<string>();
            this.removedParentDefinitions.set(normChild, removedParents);
        }
        removedParents.add(normParent);

        const contrib = this.ensureUriContribution(normalizeUri(uri));
        contrib.removedChildDefs.add(`${normParent}::${normChild}`);
        contrib.removedParentDefs.add(`${normChild}::${normParent}`);
    }

    public registerProjectVariable(symbol: VariableSymbol, uri: string): void {
        const key = normalizeTypeName(symbol.name);
        this.projectScope.variables.set(key, symbol);
        this.ensureUriContribution(normalizeUri(uri)).variables.add(key);
    }

    public registerProjectFormula(symbol: FormulaSymbol, uri: string): void {
        const key = normalizeTypeName(symbol.name);
        this.projectScope.formulas.set(key, symbol);
        this.ensureUriContribution(normalizeUri(uri)).formulas.add(key);
    }

    public registerProjectFunction(symbol: FunctionSymbol, uri: string): void {
        const key = normalizeTypeName(symbol.name);
        this.projectScope.functions.set(key, symbol);
        this.ensureUriContribution(normalizeUri(uri)).functions.add(key);
    }

    public registerProjectUdf(symbol: UdfSymbol, uri: string): void {
        const key = normalizeTypeName(symbol.name);
        this.projectScope.udfs.set(key, symbol);
        this.ensureUriContribution(normalizeUri(uri)).udfs.add(key);
        this.effectiveSchemaCache.clear();
    }

    public registerProjectSystemItem(subType: string, symbol: SymbolInfo, uri: string): void {
        const normSub = normalizeTypeName(subType);
        const key = normalizeTypeName(symbol.name);
        let subMap = this.projectScope.systemItems.get(normSub);
        if (!subMap) {
            subMap = new Map();
            this.projectScope.systemItems.set(normSub, subMap);
        }
        subMap.set(key, symbol);
        this.ensureUriContribution(normalizeUri(uri)).systemItems.add(`${normSub}::${key}`);
    }

    public registerProjectSchema(schema: SchemaSymbol, uri: string): void {
        const key = normalizeTypeName(schema.name);
        this.projectScope.schemas.set(key, schema);
        this.ensureUriContribution(normalizeUri(uri)).schemas.add(key);
        this.effectiveSchemaCache.clear();
    }

    public registerObjectExtension(ext: ObjectExtensionContribution, uri: string): void {
        const key = ext.targetObjectName;
        const list = this.projectScope.objectExtensions.get(key) || [];
        list.push(ext);
        this.projectScope.objectExtensions.set(key, list);
        this.ensureUriContribution(normalizeUri(uri)).objectExtensions.add(key);
        this.effectiveSchemaCache.clear();
    }

    public registerAccessName(uri: string, defTypeNorm: string, accessName: string, defId: string): void {
        const normType = this.getCanonicalTypeName(normalizeTypeName(defTypeNorm));
        const accessKey = `${normType}:${normalizeTypeName(accessName)}`;
        const normDefId = this.normalizeScopeId(defId);
        let targets = this.accessNames.get(accessKey);
        if (!targets) {
            targets = new Set<string>();
            this.accessNames.set(accessKey, targets);
        }
        targets.add(normDefId);
        this.recordGraphContribution(uri, 'accessName', accessKey, normDefId);
    }

    public registerExplodeOwner(uri: string, partName: string, lineDefId: string): void {
        const partKey = this.normalizeScopeId(`part:${partName}`);
        const normLineId = this.normalizeScopeId(lineDefId);
        let owners = this.explodeOwners.get(partKey);
        if (!owners) {
            owners = new Set<string>();
            this.explodeOwners.set(partKey, owners);
        }
        owners.add(normLineId);
        this.recordGraphContribution(uri, 'explodeOwner', partKey, normLineId);
    }

    public recordGraphContribution(
        uri: string,
        type: 'parentDef' | 'childDef' | 'useInherit' | 'inUseInherit' | 'include' | 'modifier' | 'accessName' | 'explodeOwner',
        key1: string,
        key2?: string
    ): void {
        const contrib = this.ensureUriContribution(normalizeUri(uri));
        if (type === 'parentDef' && key2) contrib.parentDefs.add(`${key1}::${key2}`);
        if (type === 'childDef' && key2) contrib.childDefs.add(`${key1}::${key2}`);
        if (type === 'useInherit' && key2) contrib.useInherit.add(`${key1}::${key2}`);
        if (type === 'inUseInherit' && key2) contrib.inUseInherit.add(`${key1}::${key2}`);
        if (type === 'include') contrib.includes.add(key1);
        if (type === 'modifier') contrib.modifiers.add(key1);
        if (type === 'accessName' && key2) contrib.accessNames.add(`${key1}::${key2}`);
        if (type === 'explodeOwner' && key2) contrib.explodeOwners.add(`${key1}::${key2}`);
    }

    buildFileScope(uri: string, sourceFile: SourceFile, isWorkspace: boolean = false): Scope {
        const result = buildFileScope(this, uri, sourceFile, undefined, isWorkspace ? this.workspaceScope : this.projectScope);
        this.scopeVersion++;
        return result;
    }

    public isFileWorkspaceScope(uri: string): boolean {
        const scope = this.fileMap.get(normalizeUri(uri));
        if (!scope) return false;
        return this.getRootKind(scope) === ScopeKind.Workspace;
    }

    getScopeAt(uri: string, offset: number): Scope | undefined {
        const fileScope = this.fileMap.get(normalizeUri(uri));
        if (!fileScope) return undefined;
        return this.findScopeRecursive(fileScope, offset);
    }

    private findScopeRecursive(scope: Scope, offset: number): Scope {
        if (scope.kind === ScopeKind.File) {
            const sortedChildren = [...scope.childScopes]
                .filter(c => c.range)
                .sort((a, b) => a.range!.start - b.range!.start);

            for (let i = 0; i < sortedChildren.length; i++) {
                const child = sortedChildren[i];
                const start = child.range!.start;
                const nextStart = i < sortedChildren.length - 1 ? sortedChildren[i + 1].range!.start : Infinity;

                if (offset >= start && offset < nextStart) {
                    return this.findScopeRecursive(child, offset);
                }
            }
            return scope;
        }

        for (const child of scope.childScopes) {
            if (child.range && offset >= child.range.start && offset <= child.range.end) {
                return this.findScopeRecursive(child, offset);
            }
        }
        return scope;
    }

    public normalizeScopeId(id: string): string {
        const colonIdx = id.indexOf(':');
        if (colonIdx !== -1) {
            const defType = normalizeTypeName(id.slice(0, colonIdx));
            const defName = normalizeTypeName(id.slice(colonIdx + 1));
            return `${defType}:${defName}`;
        }
        return id.toLowerCase();
    }

    private getRootKind(scope: Scope): ScopeKind {
        let current = scope;
        while (
            current.parent &&
            current.kind !== ScopeKind.Project &&
            current.kind !== ScopeKind.Workspace &&
            current.kind !== ScopeKind.Global
        ) {
            current = current.parent;
        }
        return current.kind;
    }

    public indexScope(scope: Scope): void {
        const isWorkspace = this.getRootKind(scope) === ScopeKind.Workspace;
        const targetIndex = isWorkspace ? this.workspaceIndex : this.scopeIndex;

        if (scope.kind === ScopeKind.Definition || scope.kind === ScopeKind.Function) {
            const defScope = scope as DefinitionScope;
            const normalizedId = this.normalizeScopeId(scope.id);
            const isReinit = Boolean(defScope.definition?.isModifier && this.reinitializedDefinitions.has(normalizedId));
            if ((!defScope.definition?.isModifier || isReinit) && !scope.id.includes('anonymous') && !scope.id.includes('unnamed')) {
                const parts = normalizedId.split(':');
                const type = parts.length > 1 ? parts[0] : 'unknown';
                const name = parts.length > 1 ? parts.slice(1).join(':') : normalizedId;

                let typeMap = targetIndex.get(type);
                if (!typeMap) {
                    typeMap = new Map<string, Scope[]>();
                    targetIndex.set(type, typeMap);
                }
                const arr = typeMap.get(name) || [];
                arr.push(scope);
                typeMap.set(name, arr);
            }
        }

        if (scope.childScopes) {
            for (const c of scope.childScopes) {
                this.indexScope(c);
            }
        }
    }

    public unindexScope(scope: Scope): void {
        const lowerId = scope.id.toLowerCase();
        if (this.nestedScopeIndex.get(lowerId) === scope) {
            this.nestedScopeIndex.delete(lowerId);
        }

        const isWorkspace = this.getRootKind(scope) === ScopeKind.Workspace;
        const targetIndex = isWorkspace ? this.workspaceIndex : this.scopeIndex;

        if (scope.kind === ScopeKind.Definition || scope.kind === ScopeKind.Function) {
            if (!scope.id.includes('anonymous') && !scope.id.includes('unnamed')) {
                const normalizedId = this.normalizeScopeId(scope.id);
                const parts = normalizedId.split(':');
                const type = parts.length > 1 ? parts[0] : 'unknown';
                const name = parts.length > 1 ? parts.slice(1).join(':') : normalizedId;

                const typeMap = targetIndex.get(type);
                if (typeMap) {
                    const arr = typeMap.get(name);
                    if (arr) {
                        const filtered = arr.filter(s => s !== scope);
                        if (filtered.length === 0) {
                            typeMap.delete(name);
                        } else {
                            typeMap.set(name, filtered);
                        }
                    }
                    if (typeMap.size === 0) {
                        targetIndex.delete(type);
                    }
                }
            }
        }

        if (scope.childScopes) {
            for (const c of scope.childScopes) {
                this.unindexScope(c);
            }
        }
    }

    // ---- LAYERED GRAPH & OVERLAY QUERIES (Project -> External Libs -> GlobalStore) ----

    private getMergedEdgeSet(
        defId: string,
        projectAdditions: Map<string, Set<string>>,
        projectRemovals: Map<string, Set<string>>,
        extSelector: (layer: ExternalLibraryLayer) => Map<string, Set<string>>,
        globalBaseMap: Map<string, Set<string>>,
        respectReinit: boolean = true
    ): Set<string> | undefined {
        const normId = this.normalizeScopeId(defId);
        const isReinit = respectReinit && this.reinitializedDefinitions.has(normId);
        const baseSet = isReinit ? undefined : globalBaseMap.get(normId);
        const projSet = projectAdditions.get(normId);
        const removedSet = projectRemovals.get(normId);
        const layers = this.getAllExternalLayers();

        // Fast zero-allocation paths when no cross-layer merging or removals apply
        if (layers.length === 0 && (!removedSet || removedSet.size === 0)) {
            if (!projSet || projSet.size === 0) {
                return baseSet && baseSet.size > 0 ? baseSet : undefined;
            }
            if (!baseSet || baseSet.size === 0) {
                return projSet;
            }
        }

        let result: Set<string> | undefined;
        const ensureResult = (): Set<string> => {
            if (!result) {
                result = baseSet ? new Set<string>(baseSet) : new Set<string>();
            }
            return result;
        };

        if (layers.length > 0) {
            for (const layer of layers) {
                const extSet = extSelector(layer).get(normId);
                if (extSet && extSet.size > 0) {
                    const target = ensureResult();
                    for (const item of extSet) target.add(item);
                }
            }
        }

        if (projSet && projSet.size > 0) {
            if (!result && (!baseSet || baseSet.size === 0) && (!removedSet || removedSet.size === 0)) {
                return projSet;
            }
            const target = ensureResult();
            for (const item of projSet) target.add(item);
        }

        if (removedSet && removedSet.size > 0 && (result || (baseSet && baseSet.size > 0))) {
            const target = ensureResult();
            for (const item of removedSet) target.delete(item);
        }

        const finalSet = result ?? baseSet;
        return finalSet && finalSet.size > 0 ? finalSet : undefined;
    }

    public getChildDefinitions(defId: string): Set<string> | undefined {
        return this.getMergedEdgeSet(
            defId,
            this.childDefinitions,
            this.removedChildDefinitions,
            l => l.childDefinitions,
            this.globalStore.baseChildDefinitions,
            true
        );
    }

    public getParentDefinitions(defId: string): Set<string> | undefined {
        return this.getMergedEdgeSet(
            defId,
            this.parentDefinitions,
            this.removedParentDefinitions,
            l => l.parentDefinitions,
            this.globalStore.baseParentDefinitions,
            false
        );
    }

    public getUseInheritance(defId: string): Set<string> | undefined {
        return this.getMergedEdgeSet(
            defId,
            this.useInheritance,
            this.removedUseInheritance,
            l => l.useInheritance,
            this.globalStore.baseUseInheritance,
            true
        );
    }

    public getInUseInheritance(defId: string): Set<string> | undefined {
        return this.getMergedEdgeSet(
            defId,
            this.inUseInheritance,
            this.removedInUseInheritance,
            l => l.inUseInheritance,
            this.globalStore.baseInUseInheritance,
            true
        );
    }

    public getAccessNameTargets(defType: string, accessName: string): Set<string> | undefined {
        const normType = this.getCanonicalTypeName(normalizeTypeName(defType));
        const accessKey = `${normType}:${normalizeTypeName(accessName)}`;
        const merged = new Set<string>();

        const baseSet = this.globalStore.baseAccessNames.get(accessKey);
        if (baseSet) {
            for (const id of baseSet) {
                if (!this.reinitializedDefinitions.has(id)) {
                    merged.add(id);
                }
            }
        }
        for (const layer of this.getAllExternalLayers()) {
            const extSet = layer.accessNames.get(accessKey);
            if (extSet) {
                for (const id of extSet) merged.add(id);
            }
        }
        const projSet = this.accessNames.get(accessKey);
        if (projSet) {
            for (const id of projSet) merged.add(id);
        }
        return merged.size > 0 ? merged : undefined;
    }

    public getAllAccessNames(defType?: string): Array<{ defType: string; accessName: string; defIds: string[] }> {
        const filterType = defType ? this.getCanonicalTypeName(normalizeTypeName(defType)) : undefined;
        const grouped = new Map<string, { defType: string; accessName: string; defIds: Set<string> }>();

        const collectFromMap = (map: Map<string, Set<string>>) => {
            for (const [accessKey, ids] of map.entries()) {
                const sep = accessKey.indexOf(':');
                if (sep === -1) continue;
                const entryType = accessKey.slice(0, sep);
                if (filterType && entryType !== filterType) continue;
                let bucket = grouped.get(accessKey);
                if (!bucket) {
                    let displayAccess = accessKey.slice(sep + 1);
                    for (const defId of ids) {
                        const scope = this.getScopeById(defId);
                        if (scope?.kind === ScopeKind.Definition && (scope as DefinitionScope).accessName) {
                            displayAccess = (scope as DefinitionScope).accessName!;
                            break;
                        }
                    }
                    bucket = { defType: entryType, accessName: displayAccess, defIds: new Set<string>() };
                    grouped.set(accessKey, bucket);
                }
                for (const defId of ids) {
                    bucket.defIds.add(defId);
                }
            }
        };

        collectFromMap(this.accessNames);
        for (const layer of this.getAllExternalLayers()) {
            collectFromMap(layer.accessNames);
        }
        collectFromMap(this.globalStore.baseAccessNames);

        return Array.from(grouped.values()).map(entry => ({
            defType: entry.defType,
            accessName: entry.accessName,
            defIds: Array.from(entry.defIds)
        }));
    }

    public getExplodeOwners(partDefId: string): Set<string> | undefined {
        const normPartId = this.normalizeScopeId(partDefId);
        const merged = new Set<string>();
        const baseSet = this.globalStore.baseExplodeOwners.get(normPartId);
        if (baseSet) {
            for (const id of baseSet) merged.add(id);
        }
        for (const layer of this.getAllExternalLayers()) {
            const extSet = layer.explodeOwners.get(normPartId);
            if (extSet) {
                for (const id of extSet) merged.add(id);
            }
        }
        const projSet = this.explodeOwners.get(normPartId);
        if (projSet) {
            for (const id of projSet) merged.add(id);
        }
        return merged.size > 0 ? merged : undefined;
    }

    private static readonly EMPTY_MODIFIERS: ModifierContribution[] = [];

    public getModifierContributions(defId: string): ModifierContribution[] {
        const normId = this.normalizeScopeId(defId);
        const isReinit = this.reinitializedDefinitions.has(normId);
        const baseMods = isReinit ? undefined : this.globalStore.baseModifierContributions.get(normId);
        const projMods = this.modifierContributions.get(normId);
        const layers = this.getAllExternalLayers();

        // Zero-allocation fast paths
        if (layers.length === 0) {
            if (!projMods || projMods.length === 0) {
                return baseMods && baseMods.length > 0 ? baseMods : ScopeManager.EMPTY_MODIFIERS;
            }
            if (!baseMods || baseMods.length === 0) {
                return projMods;
            }
        }

        const results: ModifierContribution[] = [];
        if (baseMods) results.push(...baseMods);

        if (!isReinit && layers.length > 0) {
            for (const layer of layers) {
                const extMods = layer.modifierContributions.get(normId);
                if (extMods) results.push(...extMods);
            }
        }

        if (projMods) results.push(...projMods);

        return results;
    }

    public getAllModifierContributors(defId: string): ExtendedModifierContributor[] {
        const normId = this.normalizeScopeId(defId);
        const results: ExtendedModifierContributor[] = [];
        const seen = new Set<string>();

        const pushUnique = (entry: ExtendedModifierContributor) => {
            const key = `${entry.modifierKind}::${entry.uri}::${entry.range.start}::${entry.targetDefinitionId}::${entry.summary || ''}`;
            if (seen.has(key)) return;
            seen.add(key);
            results.push(entry);
        };

        const baseMods = this.globalStore.baseModifierContributions.get(normId);
        if (baseMods) {
            for (const m of baseMods) {
                pushUnique({
                    targetDefinitionId: normId,
                    modifierKind: m.modifierKind,
                    uri: m.uri,
                    range: m.range,
                    summary: `${m.modifierKind} modifier`
                });
            }
        }
        const baseExt = this.globalStore.baseExtendedModifiers.get(normId);
        if (baseExt) {
            for (const e of baseExt) pushUnique(e);
        }

        const projMods = this.modifierContributions.get(normId);
        if (projMods) {
            for (const m of projMods) {
                pushUnique({
                    targetDefinitionId: normId,
                    modifierKind: m.modifierKind,
                    uri: m.uri,
                    range: m.range,
                    summary: `${m.modifierKind} modifier`
                });
            }
        }

        const projExt = this.extendedModifiers.get(normId);
        if (projExt) {
            for (const e of projExt) pushUnique(e);
        }

        return results;
    }

    public getAllProjectModifierContributors(): ExtendedModifierContributor[] {
        const results: ExtendedModifierContributor[] = [];
        const seen = new Set<string>();
        const pushUnique = (entry: ExtendedModifierContributor) => {
            const key = `${entry.modifierKind}::${entry.uri}::${entry.range.start}::${entry.targetDefinitionId}`;
            if (seen.has(key)) return;
            seen.add(key);
            results.push(entry);
        };
        for (const [targetId, list] of this.modifierContributions.entries()) {
            for (const m of list) {
                pushUnique({
                    targetDefinitionId: targetId,
                    modifierKind: m.modifierKind,
                    uri: m.uri,
                    range: m.range,
                    summary: `${m.modifierKind} modifier`
                });
            }
        }
        for (const list of this.extendedModifiers.values()) {
            for (const e of list) pushUnique(e);
        }
        return results;
    }

    public getEffectiveSchema(name: string): SchemaSymbol | undefined {
        const normName = normalizeTypeName(name);
        if (!normName) return undefined;

        const cached = this.effectiveSchemaCache.get(normName);
        if (cached) return cached;

        // Resolve canonical schema alias across project -> external -> global
        const layers = this.getAllExternalLayers();
        let canonicalKey = this.projectScope.schemaAliases.get(normName);
        if (!canonicalKey) {
            for (const layer of layers) {
                const extAlias = layer.schemaAliases.get(normName);
                if (extAlias) {
                    canonicalKey = extAlias;
                    break;
                }
            }
        }
        if (!canonicalKey) {
            canonicalKey = this.globalScope.schemaAliases?.get(normName) || normName;
        }

        // Locate base schema definition
        let baseSchema: SchemaSymbol | undefined =
            this.projectScope.schemas.get(canonicalKey) || this.projectScope.schemas.get(normName);
        if (!baseSchema) {
            for (const layer of layers) {
                baseSchema = layer.schemas.get(canonicalKey) || layer.schemas.get(normName);
                if (baseSchema) break;
            }
        }
        if (!baseSchema) {
            baseSchema = this.globalScope.schemas.get(canonicalKey) || this.globalScope.schemas.get(normName);
        }

        // Collect all ObjectExtensions targeting this schema (including inherited Use chain)
        const collectedExtensions: ObjectExtensionContribution[] = [];
        const visitedObjNames = new Set<string>();
        const collectExtensionsFor = (objKey: string) => {
            if (visitedObjNames.has(objKey)) return;
            visitedObjNames.add(objKey);

            const extsForKey: ObjectExtensionContribution[] = [];
            const baseExts = this.globalStore.baseObjectExtensions.get(objKey);
            if (baseExts) extsForKey.push(...baseExts);
            // Reverse loop external layers so global ext applies before project ext
            for (let i = layers.length - 1; i >= 0; i--) {
                const extList = layers[i].objectExtensions.get(objKey);
                if (extList) extsForKey.push(...extList);
            }
            const projExts = this.projectScope.objectExtensions.get(objKey);
            if (projExts) extsForKey.push(...projExts);

            for (const ext of extsForKey) {
                for (const useName of ext.uses) {
                    collectExtensionsFor(useName);
                }
                collectedExtensions.push(ext);
            }
        };
        collectExtensionsFor(canonicalKey);
        if (normName !== canonicalKey) {
            collectExtensionsFor(normName);
        }

        // Collect UDFs (Global -> External -> Project)
        const allUdfs: UdfSymbol[] = [];
        if (this.globalScope.udfs.size > 0) {
            allUdfs.push(...this.globalScope.udfs.values());
        }
        for (let i = layers.length - 1; i >= 0; i--) {
            if (layers[i].udfs.size > 0) {
                allUdfs.push(...layers[i].udfs.values());
            }
        }
        if (this.projectScope.udfs.size > 0) {
            allUdfs.push(...this.projectScope.udfs.values());
        }

        if (!baseSchema && collectedExtensions.length === 0) {
            return undefined;
        }

        // Fast zero-allocation path when nothing extends the base schema
        if (baseSchema && collectedExtensions.length === 0 && allUdfs.length === 0) {
            return baseSchema;
        }

        // Merge into a project-scoped SchemaSymbol view
        const mergedProps = new Map<string, TDLSchemaProperty>(baseSchema ? baseSchema.properties : []);
        const mergedComplex = new Map<string, string>(baseSchema ? baseSchema.complexProperties : []);

        for (const ext of collectedExtensions) {
            if (ext.modifierKind === '*') {
                // Reinitialized in project: clear previously merged extension members
                for (const [k, v] of mergedProps.entries()) {
                    if (v.IsExtension) mergedProps.delete(k);
                }
            }
            for (const delKey of ext.deletedMembers) {
                for (const [k] of mergedProps.entries()) {
                    if (normalizeTypeName(k) === delKey) mergedProps.delete(k);
                }
                for (const [k] of mergedComplex.entries()) {
                    if (normalizeTypeName(k) === delKey) mergedComplex.delete(k);
                }
            }
            for (const [k, prop] of ext.storages.entries()) {
                mergedProps.set(prop.Name || k, prop);
            }
            for (const [k, entry] of ext.collections.entries()) {
                mergedProps.set(entry.prop.Name || k, entry.prop);
                mergedComplex.set(entry.prop.Name || k, entry.targetObject);
            }
            for (const [k, formula] of ext.methods.entries()) {
                mergedProps.set(formula.name || k, {
                    Name: formula.name || k,
                    IsComplex: false,
                    IsRepeated: false,
                    DataType: 'String',
                    IsExtension: true,
                    Uri: formula.uri,
                    Start: formula.start,
                    End: formula.end
                });
            }
        }

        for (const udf of allUdfs) {
            mergedProps.set(udf.name, {
                Name: udf.name,
                IsComplex: !!udf.isAggregate,
                IsRepeated: !!udf.isRepeated,
                DataType: udf.dataType,
                IsExtension: true,
                UdfId: udf.udfId,
                Uri: udf.uri,
                Start: udf.start,
                End: udf.end
            });
        }

        const effective: SchemaSymbol = {
            name: baseSchema?.name || collectedExtensions[0]?.originalObjectName || name,
            kind: SymbolKind.Object,
            uri: baseSchema?.uri || collectedExtensions[0]?.uri || 'global:metadata',
            start: baseSchema?.start ?? 0,
            end: baseSchema?.end ?? 0,
            definitionType: baseSchema?.definitionType || 'Schema',
            properties: mergedProps,
            complexProperties: mergedComplex,
            isPrimary: baseSchema ? baseSchema.isPrimary : true,
            baseSchemaName: baseSchema?.name,
            sourceProjectId: this.projectId
        };

        this.effectiveSchemaCache.set(normName, effective);
        if (canonicalKey !== normName) {
            this.effectiveSchemaCache.set(canonicalKey, effective);
        }
        return effective;
    }

    public getAllPrimarySchemas(): string[] {
        const result = new Set<string>(this.primarySchemaNames);
        for (const layer of this.getAllExternalLayers()) {
            for (const schema of layer.schemas.values()) {
                if (schema.isPrimary) result.add(schema.name);
            }
        }
        for (const schema of this.projectScope.schemas.values()) {
            if (schema.isPrimary) result.add(schema.name);
        }
        return Array.from(result);
    }

    public getAllSchemas(): SchemaSymbol[] {
        const merged = new Map<string, SchemaSymbol>();
        for (const [key, schema] of this.globalScope.schemas.entries()) {
            merged.set(key, this.getEffectiveSchema(schema.name) || schema);
        }
        for (const layer of this.getAllExternalLayers()) {
            for (const [key, schema] of layer.schemas.entries()) {
                merged.set(key, this.getEffectiveSchema(schema.name) || schema);
            }
        }
        for (const [key, schema] of this.projectScope.schemas.entries()) {
            merged.set(key, this.getEffectiveSchema(schema.name) || schema);
        }
        return Array.from(merged.values());
    }

    public getAllFunctions(): FunctionSymbol[] {
        const merged = new Map<string, FunctionSymbol>();
        for (const [k, fn] of this.globalScope.functions.entries()) merged.set(k, fn);
        const layers = this.getAllExternalLayers();
        for (let i = layers.length - 1; i >= 0; i--) {
            for (const [k, fn] of layers[i].functions.entries()) merged.set(k, fn);
        }
        for (const [k, fn] of this.projectScope.functions.entries()) merged.set(k, fn);
        return Array.from(merged.values());
    }

    public getAllFormulas(): FormulaSymbol[] {
        const merged = new Map<string, FormulaSymbol>();
        for (const [k, f] of this.globalScope.formulas.entries()) merged.set(k, f);
        const layers = this.getAllExternalLayers();
        for (let i = layers.length - 1; i >= 0; i--) {
            for (const [k, f] of layers[i].formulas.entries()) merged.set(k, f);
        }
        for (const [k, f] of this.projectScope.formulas.entries()) merged.set(k, f);
        return Array.from(merged.values());
    }

    public getAllGlobalVariables(): VariableSymbol[] {
        const merged = new Map<string, VariableSymbol>();
        for (const [k, v] of this.globalScope.variables.entries()) merged.set(k, v);
        const layers = this.getAllExternalLayers();
        for (let i = layers.length - 1; i >= 0; i--) {
            for (const [k, v] of layers[i].variables.entries()) merged.set(k, v);
        }
        for (const [k, v] of this.projectScope.variables.entries()) merged.set(k, v);
        return Array.from(merged.values());
    }

    public getAllUdfs(): UdfSymbol[] {
        const merged = new Map<string, UdfSymbol>();
        for (const [k, u] of this.globalScope.udfs.entries()) merged.set(k, u);
        const layers = this.getAllExternalLayers();
        for (let i = layers.length - 1; i >= 0; i--) {
            for (const [k, u] of layers[i].udfs.entries()) merged.set(k, u);
        }
        for (const [k, u] of this.projectScope.udfs.entries()) merged.set(k, u);
        return Array.from(merged.values());
    }

    public getObjectExtensionVariables(objectName: string): VariableSymbol[] {
        const normName = normalizeTypeName(objectName);
        const vars: VariableSymbol[] = [];
        for (const layer of this.getAllExternalLayers()) {
            const exts = layer.objectExtensions.get(normName);
            if (exts) {
                for (const ext of exts) vars.push(...ext.variables.values());
            }
        }
        const projExts = this.projectScope.objectExtensions.get(normName);
        if (projExts) {
            for (const ext of projExts) vars.push(...ext.variables.values());
        }
        return vars;
    }

    public getScopeById(id: string): Scope | undefined {
        if (!id) return undefined;
        const lowerId = id.toLowerCase();

        // 1. Check fileMap directly for file scopes
        if (lowerId.startsWith('file:')) {
            const rawUri = id.substring(5);
            const normalized = normalizeUri(rawUri);
            const foundFile =
                this.fileMap.get(rawUri) ||
                this.fileMap.get(normalized) ||
                this.fileMap.get(id) ||
                Array.from(this.fileMap.values()).find(
                    f =>
                        f.id.toLowerCase() === lowerId ||
                        (f.uri && normalizeUri(f.uri).toLowerCase() === normalized.toLowerCase()) ||
                        (f.uri && f.uri.toLowerCase() === rawUri.toLowerCase())
                );
            if (foundFile) return foundFile;
        }

        const directFile = this.fileMap.get(id) || this.fileMap.get(normalizeUri(id));
        if (directFile) return directFile;

        // O(1) lookup for block: and modifier: scopes
        const directNested = this.nestedScopeIndex.get(lowerId);
        if (directNested) return directNested;

        // 2. Definition lookup across Project -> External -> Global Base TDL -> Global Metadata -> Workspace
        const normalizedId = this.normalizeScopeId(id);
        const colonIdx = normalizedId.indexOf(':');
        const type = colonIdx !== -1 ? normalizedId.slice(0, colonIdx) : 'unknown';
        const name = colonIdx !== -1 ? normalizedId.slice(colonIdx + 1) : normalizedId;

        const targetTypes = this.getAliasesForType(type);

        for (const t of targetTypes) {
            const projMap = this.scopeIndex.get(t);
            if (projMap) {
                const arr = projMap.get(name);
                if (arr && arr.length > 0) return arr[0];
            }
        }

        // Check manual direct non-File children of projectScope (e.g. unit test fixtures) without scanning file trees
        if (this.projectScope && this.projectScope.childScopes) {
            for (const child of this.projectScope.childScopes) {
                if (child.kind !== ScopeKind.File) {
                    const found = this.findScopeInTree(child, lowerId, type, name);
                    if (found) return found;
                }
            }
        }

        // Check External Libraries
        for (const layer of this.getAllExternalLayers()) {
            for (const t of targetTypes) {
                const extMap = layer.scopeIndex.get(t);
                if (extMap) {
                    const arr = extMap.get(name);
                    if (arr && arr.length > 0) return arr[0];
                }
            }
        }

        // Check Base TDL scopes (unless reinitialized with [*] in this project)
        if (!this.reinitializedDefinitions.has(normalizedId)) {
            for (const t of targetTypes) {
                const baseMap = this.globalStore.baseScopeIndex.get(t);
                if (baseMap) {
                    const arr = baseMap.get(name);
                    if (arr && arr.length > 0) return arr[0];
                }
            }
        }

        // Check Global Metadata / Global Definitions fallback
        if (lowerId.includes(':') && this.globalScope) {
            for (const t of targetTypes) {
                const typeMap = this.globalScope.definitions.get(t);
                if (typeMap) {
                    const sym = typeMap.get(name);
                    if (sym) {
                        return {
                            id: lowerId,
                            kind: ScopeKind.Definition,
                            parent: this.globalScope,
                            childScopes: [],
                            variables: new Map(),
                            formulas: new Map(),
                            structuralChildren: new Map(),
                            uses: new Set(),
                            uri: sym.uri,
                            range: { start: sym.start, end: sym.end },
                            definition: sym
                        } as unknown as Scope;
                    }
                }
            }
        }

        // Check Workspace-scoped files in O(1) plus any manual direct non-File test scopes
        for (const t of targetTypes) {
            const wsMap = this.workspaceIndex.get(t);
            if (wsMap) {
                const arr = wsMap.get(name);
                if (arr && arr.length > 0) return arr[0];
            }
        }

        if (this.workspaceScope && this.workspaceScope.childScopes) {
            for (const child of this.workspaceScope.childScopes) {
                if (child.kind !== ScopeKind.File) {
                    const found = this.findScopeInTree(child, lowerId, type, name);
                    if (found) return found;
                }
            }
        }

        return undefined;
    }

    private findScopeInTree(root: Scope, targetLowerId: string, targetType: string, targetName: string): Scope | undefined {
        if (root.id.toLowerCase() === targetLowerId) return root;
        const normalized = this.normalizeScopeId(root.id);
        const parts = normalized.split(':');
        const type = parts.length > 1 ? parts[0] : 'unknown';
        const name = parts.length > 1 ? parts.slice(1).join(':') : normalized;
        if (type === targetType && name === targetName) return root;

        for (const child of root.childScopes) {
            const found = this.findScopeInTree(child, targetLowerId, targetType, targetName);
            if (found) return found;
        }
        return undefined;
    }

    public findDefinitionScope(id: string): Scope | undefined {
        return this.getScopeById(id);
    }

    public findGlobalSymbolsByName(name: string, projectScope?: Set<string>): SymbolInfo[] {
        const normalizedName = normalizeTypeName(name);
        const symbols = this.nameIndex.get(normalizedName) || [];
        if (projectScope) {
            return symbols.filter(s => s.uri && projectScope.has(normalizeUri(s.uri)));
        }
        return symbols;
    }

    public getSymbolCount(): number {
        let count = 0;
        for (const typeMap of this.scopeIndex.values()) {
            count += typeMap.size;
        }
        return count;
    }

    public getSymbolsInDocument(uri: string): SymbolInfo[] {
        const results: SymbolInfo[] = [];
        const fileScope = this.fileMap.get(normalizeUri(uri));
        if (fileScope && fileScope.childScopes) {
            for (const child of fileScope.childScopes) {
                if ((child.kind === ScopeKind.Definition || child.kind === ScopeKind.Function) && child.definition) {
                    results.push(child.definition);
                }
            }
        }
        return results;
    }

    public resolveVariable(name: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): VariableSymbol | undefined {
        return resolveVariable(this, name, initialScope, projectScope, callerContext);
    }

    public resolveFormula(name: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): FormulaSymbol | undefined {
        return resolveFormula(this, name, initialScope, projectScope, callerContext);
    }

    public resolveFunction(name: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): FunctionSymbol | undefined {
        return resolveFunction(this, name, initialScope, projectScope, callerContext);
    }

    public resolveAction(name: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): ActionSymbol | undefined {
        return resolveAction(this, name, initialScope, projectScope, callerContext);
    }

    public resolveDefinition(name: string, defType: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): DefinitionSymbol[] {
        return resolveDefinition(this, name, defType, initialScope, projectScope, callerContext);
    }

    public resolveUdf(name: string): UdfSymbol | undefined {
        return resolveUdf(this, name);
    }

    public resolveTarget(name: string, expectedType: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): any {
        const expectedTypeLower = expectedType.toLowerCase();
        if (expectedTypeLower.startsWith('accessname:')) {
            const targetDefType = expectedType.slice('accessname:'.length).trim() || 'Part';
            const targets = this.getAccessNameTargets(targetDefType, name);
            if (targets && targets.size > 0) {
                const defs: DefinitionSymbol[] = [];
                for (const defId of targets) {
                    const scope = this.getScopeById(defId);
                    if (scope && (scope.kind === ScopeKind.Definition || scope.kind === ScopeKind.Function) && (scope as DefinitionScope).definition) {
                        const def = (scope as DefinitionScope).definition!;
                        if (!projectScope || def.uri.startsWith('basetdl://') || projectScope.has(normalizeUri(def.uri))) {
                            defs.push(def);
                        }
                    }
                }
                if (defs.length > 0) return defs;
            }
            return this.resolveDefinition(name, targetDefType, initialScope, projectScope, callerContext);
        }
        if (expectedTypeLower.startsWith('schemaproperty:')) {
            const schemaName = expectedType.slice('schemaproperty:'.length).trim();
            const schema = this.resolveSchema(schemaName, initialScope, projectScope, callerContext);
            if (schema) {
                const normProp = normalizeTypeName(name);
                for (const prop of schema.properties.values()) {
                    if (normalizeTypeName(prop.Name) === normProp && prop.Uri && prop.Start !== undefined && prop.End !== undefined) {
                        return {
                            name: prop.Name,
                            kind: prop.UdfId !== undefined ? SymbolKind.UDF : SymbolKind.Field,
                            uri: prop.Uri,
                            start: prop.Start,
                            end: prop.End,
                            definitionType: prop.IsExtension ? 'ObjectExtension' : 'SchemaProperty'
                        };
                    }
                }
            }
            return this.resolveUdf(name);
        }
        switch (expectedTypeLower) {
            case 'variable':
            case 'method':
            case 'system variable':
                return this.resolveVariable(name, initialScope, projectScope, callerContext);
            case 'formula':
            case 'system formulae':
            case 'formulae':
                return this.resolveFormula(name, initialScope, projectScope, callerContext);
            case 'function':
                return this.resolveFunction(name, initialScope, projectScope, callerContext);
            case 'action':
                return this.resolveAction(name, initialScope, projectScope, callerContext);
            case 'udf':
                return this.resolveUdf(name);
            default:
                return this.resolveDefinition(name, expectedType, initialScope, projectScope, callerContext);
        }
    }

    public resolveAttribute(name: string, defType: string, initialScope: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext) {
        return resolveAttribute(this, name, defType, initialScope, projectScope, callerContext);
    }

    public resolveSchema(name: string, initialScope?: Scope, projectScope?: Set<string>, callerContext?: ResolutionContext): SchemaSymbol | undefined {
        return resolveSchema(this, name, initialScope || this.projectScope, projectScope, callerContext);
    }

    public getAllVariablesInScope(initialScope: Scope, callerContext?: ResolutionContext): Map<string, VariableSymbol> {
        return getAllVariablesInScope(this, initialScope, callerContext);
    }

    public getAllFormulasInScope(initialScope: Scope, callerContext?: ResolutionContext, localOnly?: boolean): Map<string, FormulaSymbol> {
        return getAllFormulasInScope(this, initialScope, callerContext, localOnly);
    }

    public getReachableChildren(scope: Scope, targetType: string): SymbolInfo[] {
        return getReachableChildren(this, scope, targetType);
    }

    public getDefinitionsInScope(
        initialScope: Scope,
        targetDefType: string,
        callerContext?: ResolutionContext,
        downwardOnly: boolean = false
    ): SymbolInfo[] {
        const context: ResolutionContext = { visitedScopes: new Set(), state: this, initialScope, caller: callerContext };
        return getDefinitionsInScope(context, targetDefType, undefined, undefined, downwardOnly);
    }

    /**
     * Get all definitions available strictly within (Global Scope + External Libraries + Current Project).
     * Never leaks non-included or sibling-project symbols.
     */
    public getGlobalDefinitionsByType(defType: string, isActive: boolean = true): DefinitionSymbol[] {
        const results = new Map<string, DefinitionSymbol>();
        const targetTypes = this.getAliasesForType(defType);

        for (const type of targetTypes) {
            // 1. Base TDL & Metadata Definitions (Global Scope)
            const globalDefs = this.globalScope.definitions.get(type);
            if (globalDefs) {
                for (const [lowerName, sym] of globalDefs.entries()) {
                    results.set(lowerName, sym);
                }
            }

            // 2. External Library Definitions (Global -> Project)
            const layers = this.getAllExternalLayers();
            for (let i = layers.length - 1; i >= 0; i--) {
                const extDefs = layers[i].definitions.get(type);
                if (extDefs) {
                    for (const [lowerName, sym] of extDefs.entries()) {
                        results.set(lowerName, sym);
                    }
                }
            }

            // 3. Current Project Scope Definitions
            if (isActive) {
                const projectDefs = this.scopeIndex.get(type);
                if (projectDefs) {
                    for (const [lowerName, syms] of projectDefs.entries()) {
                        for (const sym of syms) {
                            if (sym.kind === ScopeKind.Definition || sym.kind === ScopeKind.Function) {
                                const ds = sym as DefinitionScope | FunctionScope;
                                if (ds.definition) {
                                    results.set(lowerName, ds.definition);
                                }
                            }
                        }
                    }
                }
            }
        }

        return Array.from(results.values());
    }

    /**
     * Search for symbols strictly within Current Project + External Libraries + Global Scope.
     */
    public searchWorkspaceSymbols(
        query: string,
        typeFilter?: string,
        maxResults: number = 100,
        scope?: Set<string>,
        sourceFilter: 'all' | 'base' | 'project' = 'all'
    ): SymbolInfo[] {
        const result: SymbolInfo[] = [];
        const normalizedTokens = query
            ? query.trim().split(/\s+/).map(t => normalizeTypeName(t)).filter(Boolean)
            : [];
        const canonicalFilter = typeFilter ? this.getCanonicalTypeName(normalizeTypeName(typeFilter)) : undefined;
        const targetTypes = canonicalFilter ? this.getAliasesForType(canonicalFilter) : undefined;

        const processTypeMap = (typeMap: Map<string, Scope[]>, checkScope: boolean) => {
            for (const [name, defScopes] of typeMap.entries()) {
                if (normalizedTokens.length === 0 || normalizedTokens.every(tok => name.includes(tok))) {
                    for (const defScope of defScopes) {
                        if (defScope.kind === ScopeKind.Global || defScope.kind === ScopeKind.Project || defScope.kind === ScopeKind.Workspace) {
                            continue;
                        }
                        if ((defScope.kind === ScopeKind.Definition || defScope.kind === ScopeKind.Function) && (defScope as DefinitionScope).definition) {
                            const def = (defScope as DefinitionScope).definition!;
                            const isBase = def.uri.startsWith('basetdl://') || def.uri === 'global:metadata';
                            if (sourceFilter === 'base' && !isBase) continue;
                            if (sourceFilter === 'project' && isBase) continue;

                            if (!checkScope || !scope || scope.has(normalizeUri(def.uri)) || isBase) {
                                result.push(def);
                                if (result.length >= maxResults) {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            return false;
        };

        const searchIndex = (index: Map<string, Map<string, Scope[]>>, checkScope: boolean) => {
            if (targetTypes) {
                for (const t of targetTypes) {
                    const typeMap = index.get(t);
                    if (typeMap && processTypeMap(typeMap, checkScope)) return true;
                }
            } else {
                for (const typeMap of index.values()) {
                    if (processTypeMap(typeMap, checkScope)) return true;
                }
            }
            return false;
        };

        // 1. Current Project Scope Index
        if (searchIndex(this.scopeIndex, true)) return result;

        // 2. External Library Layers
        for (const layer of this.getAllExternalLayers()) {
            if (searchIndex(layer.scopeIndex, false)) return result;
        }

        // 3. Base TDL Scope Index
        if (sourceFilter !== 'project') {
            if (searchIndex(this.globalStore.baseScopeIndex, false)) return result;
        }

        // 4. Global Scope Attributes
        if (!canonicalFilter || canonicalFilter === 'attribute') {
            for (const attrMap of this.globalScope.attributes.values()) {
                for (const [name, sym] of attrMap.entries()) {
                    const normAttr = normalizeTypeName(name);
                    if (normalizedTokens.length === 0 || normalizedTokens.every(tok => normAttr.includes(tok))) {
                        result.push(sym);
                        if (result.length >= maxResults) return result;
                    }
                }
            }
        }

        // 5. Effective Schemas (Global + Project extensions)
        if (!canonicalFilter || canonicalFilter === 'schema') {
            for (const schema of this.getAllSchemas()) {
                const normSchema = normalizeTypeName(schema.name);
                if (normalizedTokens.length === 0 || normalizedTokens.every(tok => normSchema.includes(tok))) {
                    result.push(schema);
                    if (result.length >= maxResults) return result;
                }
            }
        }

        return result;
    }
}
