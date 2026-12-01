/**
 * Tests for the generated built-in C/C++ Action dataset parsed from tdlserver.dll
 * and loaded through metadataLoader and testScopeManager.
 * Validates inclusion of previously hidden internal Actions (e.g. Restart Application,
 * InstallGatewayServer, Save Report View, Exchange Data Simple, Debug Break),
 * alias indexing, Client Exchange category, and AllActions.json/index.json consistency.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect, beforeAll } from 'vitest';
import { ScopeManager } from '../../semantics/scopeManager';
import { loadMetadata } from '../../semantics/metadataLoader';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { testScopeManager } from '../test-setup';

describe('Tally Built-in Action Dataset', () => {
    const dataPath = path.join(__dirname, '..', '..', '..', 'data');
    const actionDir = path.join(dataPath, '7.0', 'Action');
    let jsonLoadedManager: ScopeManager;

    beforeAll(async () => {
        jsonLoadedManager = new ScopeManager();
        await loadMetadata(dataPath, '7.0', jsonLoadedManager, true, false);
    }, 30000);

    it('should load all 525 extracted actions and their aliases', () => {
        const allActions = JSON.parse(
            fs.readFileSync(path.join(actionDir, 'AllActions.json'), 'utf8')
        ) as string[];
        expect(allActions.length).toBe(525);

        for (const actionName of allActions) {
            expect(
                jsonLoadedManager.globalScope.actions.has(normalizeTypeName(actionName)),
                `Missing action '${actionName}' in jsonLoadedManager`
            ).toBe(true);
            expect(
                testScopeManager?.globalScope.actions.has(normalizeTypeName(actionName)),
                `Missing action '${actionName}' in cached testScopeManager`
            ).toBe(true);
        }

        // Alias lookup from Meta.Aliases ("Create, Execute" -> both resolve)
        expect(jsonLoadedManager.globalScope.actions.get('execute')?.name).toBe('Create');
        expect(jsonLoadedManager.globalScope.actions.get('savetarget')?.name).toBe('Accept Object');
    });

    it('should include internal Actions previously hidden by Tally Developer', () => {
        const expectedHidden = [
            'restartapplication',
            'installgatewayserver',
            'savereportview',
            'exchangedatasimple',
            'connectbank',
            'debugbreak',
            'fieldtablematch',
            'formreturn',
            'displaylineobject',
        ];

        for (const key of expectedHidden) {
            expect(jsonLoadedManager.globalScope.actions.has(key), `Missing hidden action '${key}'`).toBe(true);
            expect(testScopeManager?.globalScope.actions.has(key), `Missing cached hidden action '${key}'`).toBe(true);
        }

        const exchangeSimple = jsonLoadedManager.globalScope.actions.get('exchangedatasimple');
        expect(exchangeSimple?.category).toBe('Client Exchange');
        expect(exchangeSimple?.parameters?.length).toBeGreaterThan(0);

        const multiSet = jsonLoadedManager.globalScope.actions.get('multiset');
        expect(multiSet?.parameters?.length).toBe(3);

        const subAction = jsonLoadedManager.globalScope.actions.get('subaction');
        expect(subAction?.parameters?.[0].KeywordSet).toBe('tdlactions');
        expect(subAction?.parameters?.[0].Keywords?.map((k) => k.trim())).toContain('Restart Application');

        const formatExcelSheet = jsonLoadedManager.globalScope.actions.get('formatexcelsheet');
        expect(formatExcelSheet?.parameters?.[0].KeywordSet).toBe('excelsheetproperties');
        expect(formatExcelSheet?.parameters?.[0].Keywords?.map((k) => k.trim())).toEqual(['CellTextWrap', 'ColumnWidth']);
    });

    it('should keep index.json and scope JSON files consistent with AllActions.json', () => {
        const indexList = JSON.parse(fs.readFileSync(path.join(actionDir, 'index.json'), 'utf8')) as string[];
        const allActions = JSON.parse(fs.readFileSync(path.join(actionDir, 'AllActions.json'), 'utf8')) as string[];
        expect(indexList).toEqual(['Field', 'Form', 'Function', 'Line', 'Menu', 'Part', 'Report', 'System']);

        const collected: string[] = [];
        for (const scopeName of indexList) {
            const filePath = path.join(actionDir, `${scopeName}.json`);
            expect(fs.existsSync(filePath)).toBe(true);
            const scopeObj = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, { Name: string }>;
            for (const key of Object.keys(scopeObj)) {
                collected.push(scopeObj[key].Name);
            }
        }
        expect(collected.sort((a, b) => a.localeCompare(b))).toEqual(allActions);
    });
});
