/**
 * Tests for the generated schema dataset parsed from TallySchema.tdl and loaded
 * through metadataLoader and ServerTestHarness.
 * Validates Master Reference ObjectName links (e.g., Ledger.Parent -> Group),
 * recovered schemas/fields, alias disambiguation, and Playground schema DTO output.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect, beforeAll } from 'vitest';
import { ScopeManager } from '../../semantics/scopeManager';
import { loadMetadata } from '../../semantics/metadataLoader';
import { resolveSchema, IScopeResolverState } from '../../semantics/scopeManager/scopeResolver';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { populateMetadata, testScopeManager } from '../test-setup';

function createResolverState(manager: ScopeManager): IScopeResolverState {
    return {
        useInheritance: manager.useInheritance,
        inUseInheritance: manager.inUseInheritance,
        parentDefinitions: manager.parentDefinitions,
        childDefinitions: manager.childDefinitions,
        globalScope: manager.globalScope,
        projectScope: manager.projectScope,
        findDefinitionScope: (id: string) => manager.findDefinitionScope(id),
        findGlobalSymbolsByName: (name: string, scope?: Set<string>) => manager.findGlobalSymbolsByName(name, scope),
        getCanonicalTypeName: (name: string) => manager.getCanonicalTypeName(name),
        normalizeScopeId: (id: string) => manager.normalizeScopeId(id),
        getProjectDefinition: (defType: string, name: string) => manager.getProjectDefinition(defType, name),
        getWorkspaceDefinition: (defType: string, name: string) => manager.getWorkspaceDefinition(defType, name),
    };
}

describe('TallySchema.tdl Generated Schemas', () => {
    const dataPath = path.join(__dirname, '..', '..', '..', 'data');
    const schemaDir = path.join(dataPath, '7.0', 'Schema');
    let jsonLoadedManager: ScopeManager;

    beforeAll(async () => {
        jsonLoadedManager = new ScopeManager();
        await loadMetadata(dataPath, '7.0', jsonLoadedManager, true, false);
    }, 30000);

    it('should load Ledger.Parent with Master Reference link to Group', () => {
        const ledger = jsonLoadedManager.globalScope.schemas.get('ledger');
        expect(ledger).toBeDefined();

        const parentProp = ledger!.properties.get('Parent');
        expect(parentProp).toBeDefined();
        expect(parentProp!.IsComplex).toBe(false);
        expect(parentProp!.IsRepeated).toBe(false);
        expect(parentProp!.DataType).toBe('String (Master Reference)');
        expect(parentProp!.ObjectName).toBe('Group');

        const cachedLedger = testScopeManager?.globalScope.schemas.get('ledger');
        expect(cachedLedger?.properties.get('Parent')?.ObjectName).toBe('Group');
    });

    it('should include flattened inline aggregate fields and IsRepeated on complex collections', () => {
        const ledger = jsonLoadedManager.globalScope.schemas.get('ledger')!;

        expect(ledger.properties.get('IsBillWiseOn')?.DataType).toBe('Logical');
        expect(ledger.properties.get('Affects Stock')?.DataType).toBe('Logical');

        const billAllocs = ledger.properties.get('Bill Allocations');
        expect(billAllocs).toBeDefined();
        expect(billAllocs!.IsComplex).toBe(true);
        expect(billAllocs!.IsRepeated).toBe(true);
        expect(billAllocs!.ObjectName).toBe('Ledger Bill Allocations');
    });

    it('should include schemas and fields previously hidden by Tally Developer', () => {
        const expectedSchemas = [
            'tdsrate',
            'taxclassification',
            'stcategory',
            'deducteetype',
            'fbtcategory',
            'fbtassesseetype',
            'excisedutyclassification',
            'adjustmentclassification',
            'gstin',
            'indent',
            'security',
            'auditperiod',
            'accountauditentries',
            'invoiceindentlist',
            'purpose',
        ];

        for (const schemaKey of expectedSchemas) {
            expect(jsonLoadedManager.globalScope.schemas.has(schemaKey)).toBe(true);
        }

        const ledger = jsonLoadedManager.globalScope.schemas.get('ledger')!;
        expect(ledger.properties.has('AuditEntries')).toBe(true);

        const company = jsonLoadedManager.globalScope.schemas.get('company')!;
        expect(company.properties.has('Owner Name')).toBe(true);
        expect(company.properties.has('Security')).toBe(true);
        expect(company.properties.has('AuditPeriod')).toBe(true);

        const voucher = jsonLoadedManager.globalScope.schemas.get('voucher')!;
        expect(voucher.properties.has('InvoiceIndentList')).toBe(true);
        expect(voucher.properties.has('Gst')).toBe(true);
    });

    it('should disambiguate colliding schema aliases cleanly', () => {
        const ledgerLbt = jsonLoadedManager.globalScope.schemas.get('lbtregndetails');
        const companyLbt = jsonLoadedManager.globalScope.schemas.get('cmplbtregndetails');
        expect(ledgerLbt).toBeDefined();
        expect(companyLbt).toBeDefined();

        const ledger = jsonLoadedManager.globalScope.schemas.get('ledger')!;
        const company = jsonLoadedManager.globalScope.schemas.get('company')!;
        expect(ledger.complexProperties.get('LBTRegnDetails')).toBe('LBTRegnDetails');
        expect(company.complexProperties.get('LBTRegnDetails')).toBe('Cmp LBTRegnDetails');

        const tdsRateCat = jsonLoadedManager.globalScope.schemas.get('tdsratecategorydetails');
        const tdsTriCat = jsonLoadedManager.globalScope.schemas.get('tdscategorydetails');
        const sumCat = jsonLoadedManager.globalScope.schemas.get('categorydetails');
        expect(tdsRateCat).toBeDefined();
        expect(tdsTriCat).toBeDefined();
        expect(sumCat).toBeDefined();
        expect(tdsRateCat!.properties.has('Applicable From')).toBe(true);
        expect(tdsTriCat!.properties.has('CategoryDate')).toBe(true);
        expect(sumCat!.properties.has('STCategoryName')).toBe(true);
        expect(ledger.complexProperties.get('TDSCategoryDetails')).toBe('TDSCategoryDetails');
    });

    it('should resolve every ObjectName and ComplexProperties target to an existing schema', () => {
        for (const [schemaKey, schema] of jsonLoadedManager.globalScope.schemas.entries()) {
            for (const prop of schema.properties.values()) {
                if (prop.ObjectName) {
                    const targetKey = normalizeTypeName(prop.ObjectName);
                    expect(
                        jsonLoadedManager.globalScope.schemas.has(targetKey),
                        `Missing target schema '${prop.ObjectName}' referenced by ${schemaKey}.${prop.Name}`
                    ).toBe(true);
                }
            }
            for (const [complexKey, targetName] of schema.complexProperties.entries()) {
                const targetKey = normalizeTypeName(targetName);
                expect(
                    jsonLoadedManager.globalScope.schemas.has(targetKey),
                    `Missing complex target '${targetName}' for ${schemaKey}.${complexKey}`
                ).toBe(true);
            }
        }
    });

    it('should resolve schema aliases without duplicating primarySchemaNames', () => {
        const state = createResolverState(jsonLoadedManager);
        const viaAlias = resolveSchema(state, 'Ledgers', jsonLoadedManager.globalScope);
        expect(viaAlias?.name).toBe('Ledger');

        const viaPluralTax = resolveSchema(state, 'Tax Classifications', jsonLoadedManager.globalScope);
        expect(viaPluralTax?.name).toBe('Tax Classification');

        const uniquePrimary = new Set(jsonLoadedManager.primarySchemaNames.map((n) => normalizeTypeName(n)));
        expect(uniquePrimary.size).toBe(jsonLoadedManager.primarySchemaNames.length);
    });

    it('should contain no UI scraping artifacts and keep AllSchemas.json consistent', () => {
        const allSchemasRaw = JSON.parse(fs.readFileSync(path.join(schemaDir, 'AllSchemas.json'), 'utf8')) as Record<string, string>;
        expect(allSchemasRaw.CA).toBe('Cost Category');
        expect(Object.values(allSchemasRaw)).toContain('Company Activity');
        expect(Object.values(allSchemasRaw)).toContain('TDS Rate');

        for (const fileName of fs.readdirSync(schemaDir)) {
            if (!fileName.endsWith('.json') || fileName === 'AllSchemas.json' || fileName === 'index.json') continue;
            expect(fileName).not.toContain('(');
            const rawText = fs.readFileSync(path.join(schemaDir, fileName), 'utf8');
            expect(rawText).not.toContain('Schema Missing');
            expect(rawText).not.toContain('Back by small amount');
        }
    });

    it('should return ObjectName on scalar Master Reference fields via Playground custom request', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        const props = await harness.runtime.customRequests.getSchemaProperties({ schemaType: 'Ledger' });
        const parentDto = props.find((p) => p.name === 'Parent');
        expect(parentDto).toBeDefined();
        expect(parentDto!.isComplex).toBe(false);
        expect(parentDto!.isRepeated).toBe(false);
        expect(parentDto!.dataType).toBe('String (Master Reference)');
        expect(parentDto!.objectName).toBe('Group');
    });
});
