import { beforeAll } from 'vitest';
import { ScopeManager, GlobalScopeStore } from '../semantics/scopeManager/index';
import * as path from 'path';
import { loadMetadata } from '../semantics/metadataLoader';
import { SymbolKind, FormulaSymbol } from 'tally-tdl-shared';
import type { ServerTestHarness } from './harness/serverTestHarness';
import type { DocumentStateStore } from '../services/documentStateStore';

/**
 * Shared GlobalScopeStore and default ScopeManager wrapper for tests.
 */
export let testGlobalStore: GlobalScopeStore | undefined;
export let testScopeManager: ScopeManager | undefined;

/**
 * Creates an isolated project ScopeManager backed by the shared testGlobalStore.
 */
export function createTestScopeManager(projectId: string = 'test-project'): ScopeManager {
    if (testGlobalStore) {
        return new ScopeManager(testGlobalStore, projectId);
    }
    return new ScopeManager(undefined, projectId);
}

/**
 * Setup runs once before all tests
 * Loads TDL metadata for use in tests
 */
beforeAll(async () => {
    const metadataPath = path.join(__dirname, '..', '..', 'data');

    testGlobalStore = new GlobalScopeStore();
    testScopeManager = new ScopeManager(testGlobalStore, 'test-global');

    // Pass false so that it loads the metadata from the downloaded binary cache
    await loadMetadata(metadataPath, '7.0', testGlobalStore, false, false);

    const dspFormula: FormulaSymbol = {
        name: 'DSPMSTNameStyleStr',
        kind: SymbolKind.Formula,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        definitionType: 'Formula'
    };
    testGlobalStore.globalScope.formulas.set('dspmstnamestylestr', dspFormula);
}, 60000);

let isBaseTdlLoaded = false;

/**
 * Loads Base TDL definitions if not already loaded.
 * Tests that require base TDL should call this in their beforeAll.
 */
export async function ensureBaseTdlLoaded() {
    if (isBaseTdlLoaded || !testGlobalStore) return;

    const metadataPath = path.join(__dirname, '..', '..', 'data');
    await loadMetadata(metadataPath, '7.0', testGlobalStore, false, true);
    isBaseTdlLoaded = true;
}

function cloneNestedMap<K1, K2, V>(source: Map<K1, Map<K2, V>>): Map<K1, Map<K2, V>> {
    const copy = new Map<K1, Map<K2, V>>();
    for (const [k, inner] of source.entries()) {
        copy.set(k, new Map(inner));
    }
    return copy;
}

type MetadataTargetHost = ServerTestHarness | DocumentStateStore | { globalStore: GlobalScopeStore };

/**
 * Populates GlobalScopeStore metadata & base TDL graphs on a ServerTestHarness or StateStore.
 * Clones mutable globalScope maps so individual test mutations cannot leak across tests.
 */
export function populateMetadata(harness: MetadataTargetHost) {
    if (!testGlobalStore) return;

    let targetStore: GlobalScopeStore | undefined;
    if ('runtime' in harness && harness.runtime?.services?.documentStateStore?.globalStore) {
        targetStore = harness.runtime.services.documentStateStore.globalStore;
        harness.runtime.services.documentStateStore.isMetadataLoaded = true;
    } else if ('globalStore' in harness) {
        targetStore = harness.globalStore;
        if ('isMetadataLoaded' in harness) {
            harness.isMetadataLoaded = true;
        }
    }

    if (!targetStore) return;

    const src = testGlobalStore.globalScope;
    const dst = targetStore.globalScope;
    dst.variables = new Map(src.variables);
    dst.formulas = new Map(src.formulas);
    dst.functions = new Map(src.functions);
    dst.actions = new Map(src.actions);
    dst.attributes = cloneNestedMap(src.attributes);
    dst.schemas = new Map(src.schemas);
    dst.schemaAliases = src.schemaAliases ? new Map(src.schemaAliases) : new Map();
    dst.definitions = cloneNestedMap(src.definitions);
    dst.udfs = new Map(src.udfs);
    dst.systemItems = cloneNestedMap(src.systemItems);
    dst.interchangeableTypesMap = new Map(src.interchangeableTypesMap);
    dst.interchangeableAttributesMap = new Map(src.interchangeableAttributesMap);
    dst.interchangeableTypesAliasesMap = new Map(
        Array.from(src.interchangeableTypesAliasesMap.entries(), ([k, v]) => [k, [...v]])
    );

    targetStore.keywordSets = new Map(
        Array.from(testGlobalStore.keywordSets.entries(), ([k, v]) => [k, [...v]])
    );
    targetStore.primarySchemaNames = [...testGlobalStore.primarySchemaNames];
    targetStore.definitionTypeLabels = new Map(testGlobalStore.definitionTypeLabels);
    targetStore.definitionTypeMeta = new Map(testGlobalStore.definitionTypeMeta);
    targetStore.baseScopeIndex = testGlobalStore.baseScopeIndex;
    targetStore.baseNameIndex = testGlobalStore.baseNameIndex;
    targetStore.baseParentDefinitions = testGlobalStore.baseParentDefinitions;
    targetStore.baseChildDefinitions = testGlobalStore.baseChildDefinitions;
    targetStore.baseUseInheritance = testGlobalStore.baseUseInheritance;
    targetStore.baseInUseInheritance = testGlobalStore.baseInUseInheritance;
    targetStore.baseAccessNames = testGlobalStore.baseAccessNames;
    targetStore.baseExplodeOwners = testGlobalStore.baseExplodeOwners;
    targetStore.baseObjectExtensions = testGlobalStore.baseObjectExtensions;
    targetStore.baseModifierContributions = testGlobalStore.baseModifierContributions;
    targetStore.baseExtendedModifiers = testGlobalStore.baseExtendedModifiers;
}
