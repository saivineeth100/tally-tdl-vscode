/**
 * Semantic and parsing tests for TDL UDFs (simple, aggregate, repeated sub-objects),
 * Object extensions (#Object Storage/Collection/methods), and Collection data sources & queries.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../core/parser/parser';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { DefinitionScope } from '../../semantics/scopeManager/types';
import { createTestScopeManager } from '../test-setup';

describe('UDFs, Object Extensions & Collections', () => {
    it('indexes simple, aggregate, and sub-object UDFs alongside Object Storage and Collection extensions', () => {
        const manager = createTestScopeManager();
        const tdl = `[System: UDF]
    PartyGSTStatus : String    : 1001
    TaxBreakup     : Aggregate : 1002
    ItemBatchName  : String    : 1003

[#Object: Ledger]
    Storage    : PartyGSTStatus : String
    Collection : TaxBreakup     : TaxBreakupObj
    IsGSTParty : NOT $$IsEmpty:$PartyGSTStatus

[Object: TaxBreakupObj]
    Storage : ItemBatchName : String`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///udf_object.tdl', sourceFile);
        manager.indexScope(fileScope);

        const simpleUdf = manager.projectScope.udfs.get('partygststatus');
        expect(simpleUdf).toBeDefined();
        expect(simpleUdf?.udfId).toBe(1001);
        expect(simpleUdf?.isAggregate).toBe(false);

        const aggrUdf = manager.projectScope.udfs.get('taxbreakup');
        expect(aggrUdf).toBeDefined();
        expect(aggrUdf?.udfId).toBe(1002);
        expect(aggrUdf?.isAggregate).toBe(true);

        const ledgerExts = manager.projectScope.objectExtensions.get('ledger');
        expect(ledgerExts).toBeDefined();
        expect(ledgerExts!.length).toBeGreaterThan(0);

        const ext = ledgerExts![0];
        expect(ext.isModifier).toBe(true);
        expect(ext.modifierKind).toBe('#');
        expect(ext.storages.get('partygststatus')?.DataType).toBe('String');
        expect(ext.collections.get('taxbreakup')?.targetObject).toBe('TaxBreakupObj');
        expect(ext.collections.get('taxbreakup')?.prop.IsRepeated).toBe(true);
        expect(ext.methods.has('isgstparty')).toBe(true);
    });

    it('indexes Object modifiers (Add/Replace/Delete on Storage and Collection)', () => {
        const manager = createTestScopeManager();
        const tdl = `[#Object: Voucher]
    Add    : Storage    : CustomEWayNo : String
    Add    : Collection : ExtraLines   : ExtraLineObj`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///obj_mod.tdl', sourceFile);
        manager.indexScope(fileScope);

        const ext = manager.projectScope.objectExtensions.get('voucher')?.[0];
        expect(ext).toBeDefined();
        expect(ext?.storages.get('customewayno')?.DataType).toBe('String');
        expect(ext?.collections.get('extralines')?.targetObject).toBe('ExtraLineObj');
    });

    it('parses Collection query pipeline attributes (Type, Source Collection, Walk/WalkEx, By, Compute, Aggr Compute, Fetch)', () => {
        const manager = createTestScopeManager();
        const tdl = `[Collection: SrcVouchers]
    Type : Vouchers : VoucherType
    Fetch: VoucherNumber, Date, PartyLedgerName

[Collection: PartyWiseSummary]
    Source Collection : SrcVouchers
    Walk              : AllLedgerEntries
    WalkEx            : InventoryEntries
    By                : PartyName : $PartyLedgerName
    Compute           : VoucherCount : $$Count
    Aggr Compute      : TotalAmt : Sum : $Amount
    Filter            : IsNonZeroAmt`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///collections_pipeline.tdl', sourceFile);
        manager.indexScope(fileScope);

        const srcScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'collection:srcvouchers') as DefinitionScope;
        expect(srcScope).toBeDefined();
        expect(srcScope.fetchedFields?.has('vouchernumber')).toBe(true);
        expect(srcScope.fetchedFields?.has('partyledgername')).toBe(true);

        const summaryScope = fileScope.childScopes.find(s => s.id.toLowerCase() === 'collection:partywisesummary') as DefinitionScope;
        expect(summaryScope).toBeDefined();
        expect(summaryScope.computedFields?.has('vouchercount')).toBe(true);
        expect(summaryScope.computedFields?.has('totalamt')).toBe(true);
    });

    it('parses external Data Source collections across HTTP JSON/XML, Excel, ODBC, Variable, and Parent Report', () => {
        const tdl = `[Collection: JsonApiColl]
    Data Source : HTTP JSON : "https://api.example.com/items"
    JSON Object Path : "data.items:1"

[Collection: XmlApiColl]
    Data Source : HTTP XML : "https://api.example.com/items.xml"

[Collection: ExcelColl]
    Data Source : Excel : "C:\\data\\sheet.xlsx"

[Collection: OdbcColl]
    Data Source : ODBC : "DSN=SampleDB"

[Collection: VarColl]
    Data Source : Variable : CompoundVar

[Collection: ReportColl]
    Data Source : Parent Report : Ledgers`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);
        expect(sourceFile.definitions).toHaveLength(6);
        for (const def of sourceFile.definitions) {
            expect(def.attributes.some(a => a.name.text.toLowerCase().replace(/\s+/g, '') === 'datasource')).toBe(true);
        }
    });
});
