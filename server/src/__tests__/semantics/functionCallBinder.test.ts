import { describe, it, expect } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import {
    SyntaxKind,
    FunctionCallNode,
    MethodReferenceNode,
    DoIfNode,
    UnaryExpressionNode,
    IdentifierNode,
    LiteralNode
} from '../../core/ast/ast';
import { bindSourceFileCalls } from '../../semantics/functionCallBinder';
import { validateSourceFile } from '../../validation';
import { createTestScopeManager } from '../test-setup';

describe('Semantic Colon-Binder (Option A)', () => {
    it('binds Local : Field : Set as : $$FilterValue:$Name:SelectGroup:2:TSPLSmplNameFilter with 4 args and zero arity errors', async () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[Collection: SelectGroup]
    Type : Group

[System: Formula]
    TSPLSmplNameFilter : $Name = "Cash"

[Field: CollAmtTotal]
    Set as : ""

[Line: TestLine]
    Fields : CollAmtTotal
    Local : Field : CollAmtTotal : Set as : $$FilterValue:$Name:SelectGroup:2:TSPLSmplNameFilter
`;
        const uri = 'file:///test-filtervalue.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);

        const doc = TextDocument.create(uri, 'tdl', 1, tdl);
        const diagnostics = await validateSourceFile(sf, doc, undefined, scopeManager);

        const localAttr = sf.definitions[3].attributes[1];
        const fn = localAttr.value[3] as FunctionCallNode;
        expect(fn.functionName.text).toBe('FilterValue');
        expect(fn.arguments.length).toBe(4);
        expect((fn.arguments[0] as MethodReferenceNode).methodName.text).toBe('Name');
        expect((fn.arguments[1] as IdentifierNode).text).toBe('SelectGroup');
        expect((fn.arguments[2] as LiteralNode).value).toBe(2);
        expect((fn.arguments[3] as IdentifierNode).text).toBe('TSPLSmplNameFilter');

        const arityErrors = diagnostics.filter(d => d.code === 'TDL021' || d.code === 'TDL020');
        expect(arityErrors).toEqual([]);
    });

    it('recursively folds unparenthesized final-slot nested calls ($$ReportObject:$$FilterValue:... and 3-level $$IsEmpty:$$Owner:$$FilterAmtTotal:...)', () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[Field: NestedTest]
    Set as : $$ReportObject:$$FilterValue:$PRODUCTTYPEINTERNALID:CRLProductType:1:CRLSelectedProductID
    Invisible : $$IsEmpty:$$Owner:$$FilterAmtTotal:LedgerEntries:IsTDSDutiesLedger:$DednTaxAmount
`;
        const uri = 'file:///test-nested.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);
        bindSourceFileCalls(sf, scopeManager);

        // 2-level nesting: ReportObject(FilterValue($PRODUCTTYPEINTERNALID, CRLProductType, 1, CRLSelectedProductID))
        const reportObjFn = sf.definitions[0].attributes[0].value[0] as FunctionCallNode;
        expect(reportObjFn.functionName.text).toBe('ReportObject');
        expect(reportObjFn.arguments.length).toBe(1);

        const filterValFn = reportObjFn.arguments[0] as FunctionCallNode;
        expect(filterValFn.kind).toBe(SyntaxKind.FunctionCall);
        expect(filterValFn.functionName.text).toBe('FilterValue');
        expect(filterValFn.arguments.length).toBe(4);
        expect((filterValFn.arguments[1] as IdentifierNode).text).toBe('CRLProductType');

        // 3-level nesting: IsEmpty(Owner(FilterAmtTotal(LedgerEntries, IsTDSDutiesLedger, $DednTaxAmount)))
        const isEmptyFn = sf.definitions[0].attributes[1].value[0] as FunctionCallNode;
        expect(isEmptyFn.functionName.text).toBe('IsEmpty');
        expect(isEmptyFn.arguments.length).toBe(1);

        const ownerFn = isEmptyFn.arguments[0] as FunctionCallNode;
        expect(ownerFn.kind).toBe(SyntaxKind.FunctionCall);
        expect(ownerFn.functionName.text).toBe('Owner');
        expect(ownerFn.arguments.length).toBe(1);

        const filterAmtFn = ownerFn.arguments[0] as FunctionCallNode;
        expect(filterAmtFn.kind).toBe(SyntaxKind.FunctionCall);
        expect(filterAmtFn.functionName.text).toBe('FilterAmtTotal');
        expect(filterAmtFn.arguments.length).toBe(3);
        expect((filterAmtFn.arguments[0] as IdentifierNode).text).toBe('LedgerEntries');
    });

    it('folds $Method:KnownObjectType:ObjectId inside variadic $$Sprintf and keeps normal variadic args separate', async () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[System: Formula]
    CostCenterCategoryFormat : $$LocaleString:"Category: %s"
    FmtWithObj : ($$Sprintf:@@CostCenterCategoryFormat:$Category:CostCentre:##CostCentreName)
    FmtMulti   : $$Sprintf:"%s%s%s":$GSTPeriod:$GSTPlaceofSupply:$GSTRate
    FmtNested  : $$Sprintf:($$LocaleString:"%s %s"):@@LicEdition:@@RentalLicStr
`;
        const uri = 'file:///test-sprintf.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);
        bindSourceFileCalls(sf, scopeManager);

        // 1. $Category:CostCentre:##CostCentreName folded into 1 MethodReferenceNode arg
        const fmtWithObj = sf.definitions[0].attributes[1].value[0] as FunctionCallNode;
        expect(fmtWithObj.functionName.text).toBe('Sprintf');
        expect(fmtWithObj.arguments.length).toBe(2);
        const catMethod = fmtWithObj.arguments[1] as MethodReferenceNode;
        expect(catMethod.kind).toBe(SyntaxKind.MethodReference);
        expect(catMethod.methodName.text).toBe('Category');
        expect(catMethod.objectName?.text).toBe('CostCentre');
        expect(catMethod.formula).toBeDefined();

        // 2. Normal 4-arg variadic Sprintf
        const fmtMulti = sf.definitions[0].attributes[2].value[0] as FunctionCallNode;
        expect(fmtMulti.functionName.text).toBe('Sprintf');
        expect(fmtMulti.arguments.length).toBe(4);

        // 3. Parenthesized nested LocaleString inside Sprintf
        const fmtNested = sf.definitions[0].attributes[3].value[0] as FunctionCallNode;
        expect(fmtNested.functionName.text).toBe('Sprintf');
        expect(fmtNested.arguments.length).toBe(3);
        expect((fmtNested.arguments[0] as FunctionCallNode).functionName.text).toBe('LocaleString');

        const doc = TextDocument.create(uri, 'tdl', 1, tdl);
        const diags = await validateSourceFile(sf, doc, undefined, scopeManager);
        expect(diags.filter(d => d.code === 'TDL020' || d.code === 'TDL021')).toEqual([]);
    });

    it('binds final-slot unparenthesized $Method:Object:Formula inside $$IsSysNameEqual', () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[System: Formula]
    CheckReg : $$IsSysNameEqual:NotApplicable:$ExciseRegistrationType:TaxUnit:($TaxUnitFromGodown:Godown:$Name)
`;
        const uri = 'file:///test-final-obj-spec.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);
        bindSourceFileCalls(sf, scopeManager);

        const fn = sf.definitions[0].attributes[0].value[0] as FunctionCallNode;
        expect(fn.functionName.text).toBe('IsSysNameEqual');
        expect(fn.arguments.length).toBe(2);
        expect((fn.arguments[0] as IdentifierNode).text).toBe('NotApplicable');

        const methodArg = fn.arguments[1] as MethodReferenceNode;
        expect(methodArg.kind).toBe(SyntaxKind.MethodReference);
        expect(methodArg.methodName.text).toBe('ExciseRegistrationType');
        expect(methodArg.objectName?.text).toBe('TaxUnit');
        const innerMethod = methodArg.formula as MethodReferenceNode;
        expect(innerMethod.kind).toBe(SyntaxKind.MethodReference);
        expect(innerMethod.methodName.text).toBe('TaxUnitFromGodown');
        expect(innerMethod.objectName?.text).toBe('Godown');
    });

    it('spills trailing action colons out of 0-arg and fixed-arg functions in Do If and Call statements', async () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[Function: TestStatements]
    Variable : LedAddlAmt : Amount
    010 : Do If : NOT $$LastResult : Return
    020 : Do If : $$IsLedger : Display : MSTLedger
    030 : Do If : ($$StringLength:##pInputGSTIN != 15) : Return : No
    040 : Set : LedAddlAmt : $$AmountAdd:$Amount:##LedAddlAmt
    050 : Set Value : Name : $$ListValue:lvAdditionalDetails:##lvIndex:vName
    060 : Call : MyTarget : $$LocaleString:"A" : $$LocaleString:"B"
`;
        const uri = 'file:///test-stmts.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);
        bindSourceFileCalls(sf, scopeManager);

        const stmts = sf.definitions[0].statements;

        // 010: Do If : NOT $$LastResult : Return
        const doIf1 = stmts[0] as DoIfNode;
        expect(doIf1).toBeInstanceOf(DoIfNode);
        const cond1 = doIf1.condition as UnaryExpressionNode;
        expect(cond1.kind).toBe(SyntaxKind.UnaryExpression);
        expect((cond1.right as FunctionCallNode).functionName.text).toBe('LastResult');
        expect((cond1.right as FunctionCallNode).arguments.length).toBe(0);
        expect(doIf1.actionStatement?.action.text).toBe('Return');

        // 020: Do If : $$IsLedger : Display : MSTLedger
        const doIf2 = stmts[1] as DoIfNode;
        expect((doIf2.condition as FunctionCallNode).functionName.text).toBe('IsLedger');
        expect((doIf2.condition as FunctionCallNode).arguments.length).toBe(0);
        expect(doIf2.actionStatement?.action.text).toBe('Display');
        expect((doIf2.actionStatement?.args[0] as IdentifierNode).text).toBe('MSTLedger');

        // 030: Do If : ($$StringLength:##pInputGSTIN != 15) : Return : No
        const doIf3 = stmts[2] as DoIfNode;
        expect(doIf3.actionStatement?.action.text).toBe('Return');
        expect(doIf3.actionStatement?.args.length).toBe(1);

        // 040: Set : LedAddlAmt : $$AmountAdd:$Amount:##LedAddlAmt
        const setStmt = stmts[3];
        expect(setStmt.args.length).toBe(2);
        const amtAddFn = setStmt.args[1] as FunctionCallNode;
        expect(amtAddFn.functionName.text).toBe('AmountAdd');
        expect(amtAddFn.arguments.length).toBe(2);

        // 050: Set Value : Name : $$ListValue:lvAdditionalDetails:##lvIndex:vName
        const setValStmt = stmts[4];
        expect(setValStmt.args.length).toBe(2);
        const listValFn = setValStmt.args[1] as FunctionCallNode;
        expect(listValFn.functionName.text).toBe('ListValue');
        expect(listValFn.arguments.length).toBe(3);

        // 060: Call : MyTarget : $$LocaleString:"A" : $$LocaleString:"B"
        const callStmt = stmts[5];
        expect(callStmt.args.length).toBe(3);
        const locA = callStmt.args[1] as FunctionCallNode;
        const locB = callStmt.args[2] as FunctionCallNode;
        expect(locA.functionName.text).toBe('LocaleString');
        expect(locA.arguments.length).toBe(1);
        expect(locB.functionName.text).toBe('LocaleString');
        expect(locB.arguments.length).toBe(1);
    });

    it('resolves cross-file User [Function] arity in any parse order and re-binds idempotently when signature changes', () => {
        const scopeManager = createTestScopeManager();

        // Parse caller BEFORE callee exists — zero ScopeManager passed to Parser!
        const callerTdl = `[Function: Caller]
    010 : Do If : $$MyCrossFileFn:10 : Return
`;
        const calleeV1 = `[Function: MyCrossFileFn]
    Parameter : pA : Number
    010 : Return : Yes
`;
        const callerUri = 'file:///caller.tdl';
        const calleeUri = 'file:///callee.tdl';

        const callerSf = new Parser(callerTdl).parse();
        const calleeSfV1 = new Parser(calleeV1).parse();

        scopeManager.buildFileScope(callerUri, callerSf);
        scopeManager.buildFileScope(calleeUri, calleeSfV1);
        bindSourceFileCalls(callerSf, scopeManager);

        const doIf = callerSf.definitions[0].statements[0] as DoIfNode;
        expect((doIf.condition as FunctionCallNode).arguments.length).toBe(1);
        expect(doIf.actionStatement?.action.text).toBe('Return');

        // Re-binding again must be idempotent
        bindSourceFileCalls(callerSf, scopeManager);
        expect((doIf.condition as FunctionCallNode).arguments.length).toBe(1);
        expect(doIf.actionStatement?.action.text).toBe('Return');

        // Now edit callee to take 0 parameters and re-bind callerSf WITHOUT re-parsing callerSf
        const calleeV2 = `[Function: MyCrossFileFn]
    010 : Return : Yes
`;
        const calleeSfV2 = new Parser(calleeV2).parse();
        scopeManager.buildFileScope(calleeUri, calleeSfV2);
        bindSourceFileCalls(callerSf, scopeManager);

        expect((doIf.condition as FunctionCallNode).arguments.length).toBe(0);
        // Spilled [10, Return] from raw snapshot
        expect(doIf.args.length).toBe(3);
    });

    it('emits TDL020 on excess arguments and TDL021 on missing arguments inside attributes and procedural statements', async () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[Field: TestArity]
    Set as : $$FilterValue:$Name:MyColl:1:MyFilter:ExtraArg

[Function: TestStmtArity]
    Variable : vOut : String
    010 : Set : vOut : $$FilterValue:$Name:MyColl
`;
        const uri = 'file:///test-arity-diags.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);

        const doc = TextDocument.create(uri, 'tdl', 1, tdl);
        const diagnostics = await validateSourceFile(sf, doc, undefined, scopeManager);

        const tooMany = diagnostics.filter(d => d.code === 'TDL020');
        const tooFew = diagnostics.filter(d => d.code === 'TDL021');

        expect(tooMany.length).toBe(1);
        expect(tooMany[0].message).toContain('$$FilterValue');
        expect(tooFew.length).toBe(1);
        expect(tooFew[0].message).toContain('$$FilterValue');
    });

    it('spills action keywords after optional-parameter conditions in [System: Events] and On:, while keeping Set as: single-slot optional args bound', async () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[System: Events]
    AppStartEvt : System Start : NOT $$IsRemoteCompany : CALL : AppStartFunc
    ExplicitCo  : Load Company : $$IsRemoteCompany : "RemoteCo" : Display : Gateway of Tally

[Form: EventForm]
    On : Focus : NOT $$IsRemoteCompany : CALL : OnFocusFunc

[Field: SingleSlotField]
    Set as : $$IsRemoteCompany : "RemoteCo"

[Function: AppStartFunc]
    10 : RETURN : True

[Function: OnFocusFunc]
    10 : RETURN : True
`;
        const uri = 'file:///test-optional-spill.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);

        const doc = TextDocument.create(uri, 'tdl', 1, tdl);
        const diagnostics = await validateSourceFile(sf, doc, undefined, scopeManager);

        const appStartAttr = sf.definitions[0].attributes[0];
        expect(appStartAttr.value.length).toBe(4);
        expect((appStartAttr.value[0] as IdentifierNode).text).toBe('System Start');
        const condUnary = appStartAttr.value[1] as UnaryExpressionNode;
        const isRemoteCall = condUnary.right as FunctionCallNode;
        expect(isRemoteCall.functionName.text).toBe('IsRemoteCompany');
        expect(isRemoteCall.arguments).toHaveLength(0);
        expect((appStartAttr.value[2] as IdentifierNode).text).toBe('CALL');
        expect((appStartAttr.value[3] as IdentifierNode).text).toBe('AppStartFunc');

        const explicitCoAttr = sf.definitions[0].attributes[1];
        expect(explicitCoAttr.value.length).toBe(4);
        const explicitCall = explicitCoAttr.value[1] as FunctionCallNode;
        expect(explicitCall.arguments).toHaveLength(1);
        expect((explicitCall.arguments[0] as LiteralNode).value).toBe('RemoteCo');
        expect((explicitCoAttr.value[2] as IdentifierNode).text).toBe('Display');

        const formOnAttr = sf.definitions[1].attributes[0];
        expect(formOnAttr.value.length).toBe(4);
        expect((formOnAttr.value[2] as IdentifierNode).text).toBe('CALL');
        expect((formOnAttr.value[3] as IdentifierNode).text).toBe('OnFocusFunc');

        const fieldSetAsAttr = sf.definitions[2].attributes[0];
        expect(fieldSetAsAttr.value.length).toBe(1);
        const fieldFn = fieldSetAsAttr.value[0] as FunctionCallNode;
        expect(fieldFn.arguments).toHaveLength(1);

        expect(diagnostics.filter(d => d.code === 'TDL2024' || d.code === 'TDL020' || d.code === 'TDL021')).toEqual([]);
    });

    it('binds function calls properly across [System: Formula], [System: Variable], [System: TDL Names], and [System: Form Keys]', async () => {
        const scopeManager = createTestScopeManager();
        const tdl = `[System: Formula]
    FmtDateFormula : $$IsEmpty:$$Date:"01-04-2025"

[System: Variable]
    Variable : InitDate : Date : $$Date:"01-04-2025"
    ShortVar : String : $$IsRemoteCompany:"CoA"

[System: TDL Names]
    TDL Names : AppNameId : $$LocaleString:"App"

[System: Form Keys]
    CommonFormKey : Alt + F1 : Display : SomeFormRep

[Report: SomeFormRep]
`;
        const uri = 'file:///test-system-subtypes-binder.tdl';
        const sf = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sf);

        const doc = TextDocument.create(uri, 'tdl', 1, tdl);
        const diagnostics = await validateSourceFile(sf, doc, undefined, scopeManager);

        const formulaAttr = sf.definitions[0].attributes[0];
        expect(formulaAttr.value).toHaveLength(1);
        const stringFn = formulaAttr.value[0] as FunctionCallNode;
        expect(stringFn.arguments).toHaveLength(1);

        const explicitVarAttr = sf.definitions[1].attributes[0];
        expect(explicitVarAttr.value).toHaveLength(3);
        const initDateFn = explicitVarAttr.value[2] as FunctionCallNode;
        expect(initDateFn.functionName.text).toBe('Date');
        expect(initDateFn.arguments).toHaveLength(1);

        const shortVarAttr = sf.definitions[1].attributes[1];
        expect(shortVarAttr.value).toHaveLength(2);
        const shortFn = shortVarAttr.value[1] as FunctionCallNode;
        expect(shortFn.arguments).toHaveLength(1);

        const tdlNameAttr = sf.definitions[2].attributes[0];
        expect(tdlNameAttr.value).toHaveLength(2);
        const localeFn = tdlNameAttr.value[1] as FunctionCallNode;
        expect(localeFn.arguments).toHaveLength(1);

        expect(diagnostics.filter(d => d.code === 'TDL020' || d.code === 'TDL021')).toEqual([]);
    });
});
