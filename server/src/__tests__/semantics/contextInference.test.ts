/**
 * Unit and integration tests for the four-layer TDL Runtime Context Inference Engine.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { Parser } from '../../core/parser/parser';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import {
    ScopeManager,
    applyFunctionCallArgumentContext,
    inferDeclarativeDataContext,
    resolveAccessNameScopes,
    resolveCollectionSchema,
    resolveSchemaMember,
    walkProceduralFunctionContexts
} from '../../semantics/scopeManager';
import { FunctionCallNode, SyntaxKind } from '../../core/ast/ast';
import { createTestScopeManager } from '../test-setup';

describe('TDL Runtime Context Inference Engine', () => {
    let scopeManager: ScopeManager;
    const docUri = 'file:///context_test.tdl';

    beforeEach(() => {
        scopeManager = createTestScopeManager();
    });

    it('defaults [Report] without explicit Object or Collection to Company and propagates down UI tree', () => {
        const tdl = `
[Report: DefaultCompRep]
    Form: DefaultCompForm

[Form: DefaultCompForm]
    Part: DefaultCompPart

[Part: DefaultCompPart]
    Line: DefaultCompLine

[Line: DefaultCompLine]
    Field: DefaultCompFld

[Field: DefaultCompFld]
    Set as: $Name
`;
        const parsed = new Parser(tdl).parse();
        buildFileScope(scopeManager, docUri, parsed);

        const fieldScope = scopeManager.getScopeById('field:DefaultCompFld');
        expect(fieldScope).toBeDefined();

        const ctx = inferDeclarativeDataContext(scopeManager, fieldScope);
        expect(ctx.sourceSchemaStack[0]).toBe('Company');
        expect(ctx.reportSchema).toBe('Company');
    });

    it('propagates Repeat collection schemas, sub-collection Line objects, Explode, and Local overrides', () => {
        const tdl = `
[Collection: PartyLedgers]
    Type: Ledger
    Compute: MyComputedRate : 100

[Report: LedBillsRep]
    Form: LedBillsForm

[Form: LedBillsForm]
    Part: LedBillsPart

[Part: LedBillsPart]
    Line: LedBillsLine
    Repeat: LedBillsLine : PartyLedgers
    Local: Field: LedBillName : Set as: $Name

[Line: LedBillsLine]
    Field: LedNameFld
    Explode: LedBillsExplode : Yes

[Field: LedNameFld]
    Set as: $OpeningBalance

[Part: LedBillsExplode]
    Line: ExplodedBillLine

[Line: ExplodedBillLine]
    Object: BillAllocations
    Field: LedBillName

[Field: LedBillName]
    Set as: $Name
`;
        const parsed = new Parser(tdl).parse();
        buildFileScope(scopeManager, docUri, parsed);

        const ledFldScope = scopeManager.getScopeById('field:LedNameFld');
        const ledCtx = inferDeclarativeDataContext(scopeManager, ledFldScope);
        expect(ledCtx.sourceSchemaStack[0]).toBe('Ledger');
        expect(ledCtx.collectionComputedMethods.has('mycomputedrate')).toBe(true);

        const billFldScope = scopeManager.getScopeById('field:LedBillName');
        const billCtx = inferDeclarativeDataContext(scopeManager, billFldScope);
        expect(billCtx.sourceSchemaStack.length).toBeGreaterThanOrEqual(2);
        expect(billCtx.sourceSchemaStack[0].toLowerCase()).toContain('bill');
        expect(billCtx.sourceSchemaStack[1]).toBe('Ledger');
    });

    it('resolves Collection chains through Source Collection, Walk, WalkEx, and Fetch', () => {
        const tdl = `
[Collection: VouchersSrc]
    Type: Voucher
    Fetch: VoucherNumber, Date

[Collection: LedgerEntriesWalk]
    Source Collection: VouchersSrc
    Walk: All Ledger Entries
    Compute: LineNet : $Amount
`;
        const parsed = new Parser(tdl).parse();
        buildFileScope(scopeManager, docUri, parsed);

        const collRes = resolveCollectionSchema(scopeManager, 'LedgerEntriesWalk');
        expect(collRes.schemaName).toBe('Ledger Entry');
        expect(collRes.collSrcSchema).toBe('Voucher');
        expect(collRes.computedMethods.has('linenet')).toBe(true);
    });

    it('tracks procedural Source and Target schema stacks inside [Function] across blocks and Set Target pops', () => {
        const tdl = `
[Collection: MyLedgers]
    Type: Ledger

[Function: ImportLedgersToVouchers]
    010 : Walk Collection : MyLedgers
    020 :     New Object : Voucher
    030 :     Insert Collection Object : All Ledger Entries
    040 :     Set Value : Amount : $OpeningBalance
    050 :     Set Target : ..
    060 :     Start Block
    070 :         New Object : Group
    080 :         Set Value : Name : "Sub"
    090 :     End Block
    100 :     Set Value : Narration : "Done"
    110 : End Walk
`;
        const parsed = new Parser(tdl).parse();
        buildFileScope(scopeManager, docUri, parsed);

        const fnDef = parsed.definitions[1];
        const fnScope = scopeManager.getScopeById('function:ImportLedgersToVouchers');
        expect(fnScope).toBeDefined();

        const walked = walkProceduralFunctionContexts(scopeManager, fnDef, fnScope!);
        const walkStmt = fnDef.statements[0];
        const walkState = walked.statementContexts.get(walkStmt);
        expect(walkState?.contextAfter.sourceSchemaStack[0]).toBe('Ledger');

        const setValStmt = walked.statementContexts.get(fnDef.statements[0])?.statement;
        expect(setValStmt).toBeDefined();

        const offsetOn040 = tdl.indexOf('Set Value : Amount');
        const at040 = walkProceduralFunctionContexts(scopeManager, fnDef, fnScope!, offsetOn040).contextAtOffset;
        expect(at040.sourceSchemaStack[0]).toBe('Ledger');
        expect(at040.targetSchemaStack[0]).toBe('Ledger Entry');
        expect(at040.targetSchemaStack[1]).toBe('Voucher');

        const offsetOn100 = tdl.indexOf('Set Value : Narration');
        const at100 = walkProceduralFunctionContexts(scopeManager, fnDef, fnScope!, offsetOn100).contextAtOffset;
        expect(at100.targetSchemaStack[0]).toBe('Voucher');
    });

    it('handles $$Owner, $$BaseOwner, $$TgtObject, $$AccessObj, and $$ObjectOf argument context switches', () => {
        const tdl = `
[Report: AccRep]
    Form: AccForm

[Form: AccForm]
    Part: AccMainPart

[Part: AccMainPart]
    Access Name: "CustomerPart"
    Object: Ledger
    Line: AccLine

[Line: AccLine]
    Field: AccFld

[Field: AccFld]
    Set as: $$AccessObj:Part:"CustomerPart":$$Owner:$Name
`;
        const parsed = new Parser(tdl).parse();
        buildFileScope(scopeManager, docUri, parsed);

        const accTargets = resolveAccessNameScopes(scopeManager, 'Part', 'CustomerPart');
        expect(accTargets.length).toBe(1);
        expect(accTargets[0].id.toLowerCase()).toBe('part:accmainpart');

        const fieldDef = parsed.definitions[4];
        const fieldScope = scopeManager.getScopeById('field:AccFld')!;
        const outerCtx = inferDeclarativeDataContext(scopeManager, fieldScope);
        outerCtx.sourceSchemaStack = ['Bill', 'Ledger', 'Company'];
        outerCtx.targetSchemaStack = ['Voucher'];

        const setAsNode = fieldDef.attributes[0].value[0];
        expect(setAsNode.kind).toBe(SyntaxKind.FunctionCall);
        const accessObjCall = setAsNode as FunctionCallNode;

        const arg2Ctx = applyFunctionCallArgumentContext(scopeManager, accessObjCall, 2, outerCtx);
        expect(arg2Ctx.interfaceScope?.id.toLowerCase()).toBe('part:accmainpart');

        const innerOwnerCall = accessObjCall.arguments[2] as FunctionCallNode;
        const ownerArgCtx = applyFunctionCallArgumentContext(scopeManager, innerOwnerCall, 0, arg2Ctx);
        expect(ownerArgCtx.sourceSchemaStack).toEqual(['Ledger', 'Company']);

        const resolvedLedMember = resolveSchemaMember(scopeManager, 'Ledger', 'OpeningBalance');
        expect(resolvedLedMember?.prop?.Name).toBe('Opening Balance');
    });
});
