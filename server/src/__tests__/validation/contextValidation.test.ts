/**
 * Validation tests for context-driven diagnostics (TDL3003-TDL3009) across expressions,
 * declarative attributes (Storage, Fetch, Object), Access Names, and procedural [Function] blocks.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DiagnosticRules, validateSourceFile } from '../../validation';
import { Parser } from '../../core/parser/parser';
import { ScopeManager } from '../../semantics/scopeManager';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { createTestScopeManager } from '../test-setup';

async function validateSnippet(tdl: string, scopeManager: ScopeManager, uri = 'file:///ctx_val.tdl') {
    const parser = new Parser(tdl);
    const sourceFile = parser.parse();
    buildFileScope(scopeManager, uri, sourceFile);
    const doc = TextDocument.create(uri, 'tdl', 1, tdl);
    return validateSourceFile(sourceFile, doc, undefined, scopeManager);
}

describe('Context-Aware Validation Tests', () => {
    let scopeManager: ScopeManager;

    beforeEach(() => {
        scopeManager = createTestScopeManager();
    });

    it('validates contextual $Method against inferred Report -> Part -> Line schema and Company default', async () => {
        const tdl = `
[Report: DefaultCompValRep]
    Form: DefaultCompValForm

[Form: DefaultCompValForm]
    Part: DefaultCompValPart

[Part: DefaultCompValPart]
    Line: DefaultCompValLine

[Line: DefaultCompValLine]
    Field: ValidCompFld, InvalidCompFld

[Field: ValidCompFld]
    Set as: $Address

[Field: InvalidCompFld]
    Set as: $NonExistentCompanyPropXYZ
`;
        const diags = await validateSnippet(tdl, scopeManager);
        const propWarnings = diags.filter(d => d.code === DiagnosticRules.UnknownPropertyWarning.code);
        expect(propWarnings.length).toBe(1);
        expect(propWarnings[0].message).toContain('NonExistentCompanyPropXYZ');
        expect(propWarnings[0].message).toContain('Company');
    });

    it('validates $.. and _$ parent schema resolution, Collection Compute, and UDF exceptions', async () => {
        const tdl = `
[System: UDF]
    CustomLedUdf: String: 1001

[Collection: ValLedgers]
    Type: Ledger
    Compute: MyComputedScore : 42

[Report: LedValRep]
    Form: LedValForm

[Form: LedValForm]
    Part: LedValPart

[Part: LedValPart]
    Line: LedValLine
    Repeat: LedValLine : ValLedgers

[Line: LedValLine]
    Object: BillAllocations
    Field: ParentOkFld, ComputedOkFld, UdfOkFld, ParentBadFld

[Field: ParentOkFld]
    Set as: $..OpeningBalance

[Field: ComputedOkFld]
    Set as: $MyComputedScore

[Field: UdfOkFld]
    Set as: $CustomLedUdf

[Field: ParentBadFld]
    Set as: _$FakeParentProp999
`;
        const diags = await validateSnippet(tdl, scopeManager);
        const propWarnings = diags.filter(d => d.code === DiagnosticRules.UnknownPropertyWarning.code);
        expect(propWarnings.length).toBe(1);
        expect(propWarnings[0].message).toContain('FakeParentProp999');
        expect(propWarnings[0].message).toContain('Ledger');
    });

    it('emits TDL3006 and TDL3007 for invalid Access Name target types or unknown Access Names', async () => {
        const tdl = `
[Part: KnownLedPart]
    Access Name: "KnownP"
    Object: Ledger
    Line: KnownLedLine

[Line: KnownLedLine]
    Field: KnownLedFld

[Field: KnownLedFld]
    Set as: "OK"

[Field: TestAccFld1]
    Set as: $(Part, "KnownP").NonExistentAccProp

[Field: TestAccFld2]
    Set as: $(Part, "MissingP").OpeningBalance

[Field: TestAccFld3]
    Set as: $$AccessObj:Report:"KnownP":$Name
`;
        const diags = await validateSnippet(tdl, scopeManager);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownPropertyWarning.code && d.message.includes('NonExistentAccProp'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownAccessName.code && d.message.includes('MissingP'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.InvalidAccessNameTargetType.code && d.message.includes('Report'))).toBe(true);
    });

    it('validates [Field] Storage, [Collection] Fetch, and [Part]/[Line] sub-collection Object', async () => {
        const tdl = `
[Collection: FetchCheckColl]
    Type: Ledger
    Fetch: OpeningBalance, MissingFetchMethod

[Report: DeclCheckRep]
    Object: Ledger
    Form: DeclCheckForm

[Form: DeclCheckForm]
    Part: DeclCheckPart

[Part: DeclCheckPart]
    Object: NonExistentSubColl
    Line: DeclCheckLine

[Line: DeclCheckLine]
    Field: BadStorageFld

[Field: BadStorageFld]
    Storage: NonExistentStorageProp
`;
        const diags = await validateSnippet(tdl, scopeManager);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownPropertyWarning.code && d.message.includes('MissingFetchMethod'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownSubCollectionProperty.code && d.message.includes('NonExistentSubColl'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownPropertyWarning.code && d.message.includes('NonExistentStorageProp'))).toBe(true);
    });

    it('validates procedural [Function] New Object, Set Value, Insert Collection Object, and Set Target underflow', async () => {
        const tdl = `
[Function: ProcContextErrors]
    010 : New Object : FakeSchemaTypeXYZ
    020 : New Object : Voucher
    030 : Set Value : VoucherNumber : "V1"
    040 : Set Value : FakeVchMethodABC : "Bad"
    050 : Insert Collection Object : NonExistentSubCollXYZ
    060 : Set Target : ..
    070 : Set Target : ..
`;
        const diags = await validateSnippet(tdl, scopeManager);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownSchemaWarning.code && d.message.includes('FakeSchemaTypeXYZ'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownPropertyWarning.code && d.message.includes('FakeVchMethodABC'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.UnknownSubCollectionProperty.code && d.message.includes('NonExistentSubCollXYZ'))).toBe(true);
        expect(diags.some(d => d.code === DiagnosticRules.InvalidTargetContextPop.code)).toBe(true);
    });
});
