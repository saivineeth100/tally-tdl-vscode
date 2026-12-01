import { beforeAll } from 'vitest';
import { ScopeManager, GlobalScopeStore } from '../semantics/scopeManager/index';
import * as path from 'path';
import { loadMetadata } from '../semantics/metadataLoader';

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
    try {
        const metadataPath = path.join(__dirname, '..', '..', 'data');

        testGlobalStore = new GlobalScopeStore();
        testScopeManager = new ScopeManager(testGlobalStore, 'test-global');

        // Pass false so that it loads the metadata from the downloaded binary cache
        await loadMetadata(metadataPath, '7.0', testGlobalStore, false, false);

        testGlobalStore.globalScope.formulas.set('dspmstnamestylestr', {
            name: 'DSPMSTNameStyleStr',
            uri: 'global:metadata',
            start: 0,
            end: 0,
            definitionType: 'Formula'
        } as any);
    } catch (error) {
        console.error('Test Setup Error:', error);
    }
}, 60000);

let isBaseTdlLoaded = false;

/**
 * Loads Base TDL definitions if not already loaded.
 * Tests that require base TDL should call this in their beforeAll.
 */
export async function ensureBaseTdlLoaded() {
    if (isBaseTdlLoaded || !testGlobalStore) return;

    try {
        const metadataPath = path.join(__dirname, '..', '..', 'data');
        await loadMetadata(metadataPath, '7.0', testGlobalStore, false, true);
        isBaseTdlLoaded = true;
    } catch (error) {
        console.error('Failed to load Base TDL in test:', error);
    }
}

/**
 * Populates GlobalScopeStore metadata & base TDL graphs on a ServerTestHarness or StateStore.
 */
export function populateMetadata(harness: any) {
    if (!testGlobalStore) return;

    const targetStore: GlobalScopeStore | undefined =
        harness?.runtime?.services?.documentStateStore?.globalStore ||
        harness?.globalStore;

    if (!targetStore) return;

    Object.assign(targetStore.globalScope, testGlobalStore.globalScope);
    targetStore.keywordSets = testGlobalStore.keywordSets;
    targetStore.primarySchemaNames = testGlobalStore.primarySchemaNames;
    targetStore.definitionTypeLabels = testGlobalStore.definitionTypeLabels;
    targetStore.baseScopeIndex = testGlobalStore.baseScopeIndex;
    targetStore.baseNameIndex = testGlobalStore.baseNameIndex;
    targetStore.baseParentDefinitions = testGlobalStore.baseParentDefinitions;
    targetStore.baseChildDefinitions = testGlobalStore.baseChildDefinitions;
    targetStore.baseUseInheritance = testGlobalStore.baseUseInheritance;
    targetStore.baseInUseInheritance = testGlobalStore.baseInUseInheritance;
    targetStore.baseModifierContributions = testGlobalStore.baseModifierContributions;
}
