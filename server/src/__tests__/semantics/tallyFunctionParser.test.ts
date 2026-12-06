/**
 * Tests for the generated built-in C/C++ function dataset parsed from tdlserver.dll
 * and loaded through metadataLoader and ServerTestHarness.
 * Validates inclusion of previously hidden internal functions (e.g. $$LicenseInfo,
 * $$ExchangeInfo, $$ComputeCRC, $$AsQtyEx, $$NumTallyPlugIns), preservation of public
 * functions and Parameter metadata, and AllFunctions.json/index.json consistency.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect, beforeAll } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import { ScopeManager } from '../../semantics/scopeManager';
import { loadMetadata } from '../../semantics/metadataLoader';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { validateDefinitionAttributes } from '../../validation';
import { testScopeManager } from '../test-setup';

describe('Tally Built-in C Function Dataset', () => {
    const dataPath = path.join(__dirname, '..', '..', '..', 'data');
    const functionDir = path.join(dataPath, '7.0', 'Function');
    let jsonLoadedManager: ScopeManager;

    beforeAll(async () => {
        jsonLoadedManager = new ScopeManager();
        await loadMetadata(dataPath, '7.0', jsonLoadedManager, true, false);
    }, 30000);

    it('should load all 1,452 extracted functions plus the 7 runtime List functions', () => {
        const allFunctions = JSON.parse(
            fs.readFileSync(path.join(functionDir, 'AllFunctions.json'), 'utf8')
        ) as string[];
        expect(allFunctions.length).toBe(1452);

        for (const fnName of allFunctions) {
            expect(
                jsonLoadedManager.globalScope.functions.has(normalizeTypeName(fnName)),
                `Missing function '${fnName}' in jsonLoadedManager`
            ).toBe(true);
            expect(
                testScopeManager?.globalScope.functions.has(normalizeTypeName(fnName)),
                `Missing function '${fnName}' in cached testScopeManager`
            ).toBe(true);
        }

        expect(jsonLoadedManager.globalScope.functions.has('listkey')).toBe(true);
        expect(jsonLoadedManager.globalScope.functions.has('listvalueex')).toBe(true);
    });

    it('should include internal C functions previously hidden by Tally Developer', () => {
        const expectedHidden = [
            'licenseinfo',
            'addoninfo',
            'numtallyplugins',
            'computecrc',
            'juliantodate',
            'asqtyex',
            'exchangeinfo',
            'exchangeresponseinfo',
            'geteditfieldproperty',
            'validatepasswordagainstpolicy',
        ];

        for (const key of expectedHidden) {
            expect(jsonLoadedManager.globalScope.functions.has(key), `Missing hidden function '${key}'`).toBe(true);
            expect(testScopeManager?.globalScope.functions.has(key), `Missing cached hidden function '${key}'`).toBe(true);
        }

        const licenseInfo = jsonLoadedManager.globalScope.functions.get('licenseinfo');
        expect(licenseInfo?.name).toBe('LicenseInfo');
        expect(licenseInfo?.parameters?.length).toBe(1);
        expect(licenseInfo?.parameters?.[0].DataType).toBe('String');
        expect(licenseInfo?.parameters?.[0].IsMandatory).toBe(true);

        const exchangeInfo = jsonLoadedManager.globalScope.functions.get('exchangeinfo');
        expect(exchangeInfo?.name).toBe('ExchangeInfo');
        expect(exchangeInfo?.parameters?.[0].KeywordSet).toBe('exchangeinfo');
        expect(exchangeInfo?.parameters?.[0].Keywords?.map((k) => k.trim())).toContain('PacketSize');
    });

    it('should preserve accurate RefersTo and VarArg metadata on public functions', () => {
        const isTdlSysNameEqual = jsonLoadedManager.globalScope.functions.get('istdlsysnameequal');
        expect(isTdlSysNameEqual?.parameters?.[0].RefersTo).toBe('System TDL Names');

        const filterCount = jsonLoadedManager.globalScope.functions.get('filtercount');
        expect(filterCount?.parameters?.[1].RefersTo).toBe('System Formulae');

        const commaList = jsonLoadedManager.globalScope.functions.get('commalist');
        expect(commaList?.parameters?.[0].IsVariableArgument).toBe(true);
    });

    it('should keep index.json and category JSON files consistent with AllFunctions.json', () => {
        const indexList = JSON.parse(fs.readFileSync(path.join(functionDir, 'index.json'), 'utf8')) as string[];
        const allFunctions = JSON.parse(fs.readFileSync(path.join(functionDir, 'AllFunctions.json'), 'utf8')) as string[];
        expect(indexList).toContain('Exchange');
        expect(indexList.length).toBe(23);

        const collected: string[] = [];
        for (const cat of indexList) {
            const catPath = path.join(functionDir, `${cat}.json`);
            expect(fs.existsSync(catPath), `Missing category file ${cat}.json`).toBe(true);
            const catObj = JSON.parse(fs.readFileSync(catPath, 'utf8')) as Record<string, { Name: string }>;
            for (const key of Object.keys(catObj)) {
                collected.push(catObj[key].Name);
            }
        }
        expect(collected).toEqual(allFunctions);
    });

    it('should validate hidden built-in functions cleanly without unknown-function errors', () => {
        const tdl = [
            '[System: Formula]',
            '    MyLicStatus : $$LicenseInfo:"SerialNumber"',
            '    MyPlugins   : $$NumTallyPlugIns',
            '    MyCrc       : $$ComputeCRC:0:"abc"',
        ].join('\n');

        const doc = TextDocument.create('test://hidden-funcs.tdl', 'tdl', 1, tdl);
        const sourceFile = new Parser(tdl).parse();
        const diags = validateDefinitionAttributes(sourceFile.definitions[0], doc, testScopeManager!);
        const errors = diags.filter((d) => d.severity === 1);
        expect(errors).toHaveLength(0);
    });

    it('should preserve function category, description, parameter descriptions, and exclude Definition bucket from attributes', () => {
        const stringLen = testScopeManager?.globalScope.functions.get('stringlength');
        expect(stringLen).toBeDefined();
        expect(stringLen?.category).toBeTruthy();
        expect(stringLen?.description).toBeTruthy();
        expect(stringLen?.parameters?.some(p => Boolean(p.Description))).toBe(true);

        const listKey = testScopeManager?.globalScope.functions.get('listkey');
        expect(listKey?.category).toBeTruthy();
        expect(listKey?.description).toBeTruthy();

        expect(testScopeManager?.globalScope.attributes.has('definition')).toBe(false);
        expect(jsonLoadedManager.globalScope.attributes.has('definition')).toBe(false);
        expect(testScopeManager?.globalStore.definitionTypeMeta.size).toBeGreaterThanOrEqual(20);
    });
});
