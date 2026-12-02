/**
 * Tests for tdlserver.dll-aligned linker and preprocessor validation rules
 * (TDL1006, TDL2009 dedup, TDL2023-TDL2036).
 */
import { describe, it, expect } from 'vitest';
import { DiagnosticSeverity } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Parser } from '../../core/parser/parser';
import { UnknownDirectiveNode } from '../../core/ast/ast';
import { DiagnosticRules, validateSourceFile } from '../../validation';
import { createTestScopeManager } from '../test-setup';

async function validateLinkerTdl(tdl: string, uri = 'file:///linker_test.tdl') {
    const scopeManager = createTestScopeManager();
    const sourceFile = new Parser(tdl).parse();
    scopeManager.buildFileScope(uri, sourceFile);
    const doc = TextDocument.create(uri, 'tdl', 1, tdl);
    const diagnostics = await validateSourceFile(sourceFile, doc, undefined, scopeManager);
    return { sourceFile, diagnostics };
}

describe('Linker & Compiler Alignment Rules (TDL1006, TDL2009, TDL2023-TDL2036)', () => {
    it('TDL1006: Parser reports attribute started outside any definition block', () => {
        const sourceFile = new Parser('Title: "Orphan Attribute"\n[Report: ValidRep]\n    Title: "Ok"').parse();
        expect(sourceFile.errors.some(e => e.code === DiagnosticRules.AttributeOutsideDefinition.code)).toBe(true);
    });

    it('TDL2023: flags self-Use and cyclic Use chains without false positives on acyclic Use', async () => {
        const { diagnostics: badDiags } = await validateLinkerTdl(`[Report: SelfUseRep]
    Use : SelfUseRep

[Report: CycleA]
    Use : CycleB

[Report: CycleB]
    Use : CycleA`);
        const recErrors = badDiags.filter(d => d.code === DiagnosticRules.RecursiveUse.code);
        expect(recErrors.length).toBeGreaterThanOrEqual(2);

        const { diagnostics: goodDiags } = await validateLinkerTdl(`[Report: BaseRep]
    Title : "Base"

[Report: ChildRep]
    Use : BaseRep`);
        expect(goodDiags.filter(d => d.code === DiagnosticRules.RecursiveUse.code)).toHaveLength(0);
    });

    it('TDL2024: flags [System: Events] entries missing an action parameter', async () => {
        const { diagnostics } = await validateLinkerTdl(`[System: Events]
    IncompleteEvt : Load Company : Yes
    ValidEvt      : System Start : Yes : Call : InitFn

[Function: InitFn]
    10 : RETURN : True`);

        const evtErrors = diagnostics.filter(d => d.code === DiagnosticRules.MissingSystemEventAction.code);
        expect(evtErrors).toHaveLength(1);
        expect(evtErrors[0].message).toContain('IncompleteEvt');
    });

    it('TDL2024: spills optional-parameter condition calls (e.g. NOT $$IsRemoteCompany) before Action keywords in [System: Events]', async () => {
        const { diagnostics } = await validateLinkerTdl(`[System: Events]
    TSPL Smp AppStartEvent : System Start  : NOT $$IsRemoteCompany : CALL : AppStartFunc
    TSPL Smp CmpLoadEvent2 : Load Company  : NOT $$IsRemoteCompany : Call : LoadCmpFunc
    TSPL Smp CmpLoadEvent3 : Load Company  : NOT $$IsRemoteCompany : Action : Display : If $$IsCmpOwner then "Balance Sheet" else "Ratio Analysis"
    TSPL Smp CmpCloseEvent : Close Company : $$IsCmpOwner AND NOT ($IsAggregate:Company:##SVCurrentCompany) AND NOT $$IsRemoteCompany : Display : Profit And Loss
    TSPL Smp AppEndEvent   : System End    : NOT $$IsRemoteCompany : CALL : AppEndFunc
    IncompleteWithOptArg   : Load Company  : $$IsRemoteCompany : "RemoteCo"

[Function: AppStartFunc]
    10 : RETURN : True

[Function: LoadCmpFunc]
    10 : RETURN : True

[Function: AppEndFunc]
    10 : RETURN : True`);

        const evtErrors = diagnostics.filter(d => d.code === DiagnosticRules.MissingSystemEventAction.code);
        expect(evtErrors.map(d => d.message)).toEqual([
            expect.stringContaining('IncompleteWithOptArg')
        ]);

        const arityErrors = diagnostics.filter(d => d.code === 'TDL020' || d.code === 'TDL021');
        expect(arityErrors).toHaveLength(0);
    });

    it('TDL2025: flags invalid On: events for enclosing definition scope while permitting valid scoped events', async () => {
        const { diagnostics } = await validateLinkerTdl(`[Report: EventRep]
    On : Form Accept : Yes : Log : "Invalid on Report"
    On : Before Print : Yes : Log : "Valid on Report"

[Form: EventForm]
    On : Form Accept : Yes : Form Accept

[Field: EventField]
    On : Focus : Yes : Log : "Valid on Field"
    On : Form Accept : Yes : Log : "Invalid on Field"`);

        const scopeErrors = diagnostics.filter(d => d.code === DiagnosticRules.InvalidEventForScope.code);
        expect(scopeErrors).toHaveLength(2);
    });

    it('TDL2026: flags Menu Item / Key Item without an action while allowing Item: Blank', async () => {
        const { diagnostics } = await validateLinkerTdl(`[Menu: ActionMenu]
    Item     : "MissingAction"
    Item     : Blank
    Key Item : "IncompleteKey" : K
    Item     : "ValidItem" : Display : SomeRep

[Report: SomeRep]`);

        const menuWarns = diagnostics.filter(d => d.code === DiagnosticRules.MissingMenuItemActionParameter.code);
        expect(menuWarns).toHaveLength(2);
    });

    it('TDL2027: rejects positioning location keywords on Delete/Replace while permitting them on Add', async () => {
        const { diagnostics } = await validateLinkerTdl(`[#Form: ModForm]
    Delete  : Part : PartA : Before : PartB
    Replace : Part : Before : PartA : PartB
    Add     : Part : Before : PartA : PartC`);

        const locErrors = diagnostics.filter(d => d.code === DiagnosticRules.UnsupportedLocationKeyword.code);
        expect(locErrors).toHaveLength(2);
    });

    it('TDL2028: rejects Placeholder (!!) modifier when used with body attributes or unsupported def types', async () => {
        const { diagnostics } = await validateLinkerTdl(`[!!Report: StubWithBody]
    Title : "Illegal body on placeholder"

[!!Object: UnsupportedStub]

[!!Report: CleanStub]`);

        const placeholderErrors = diagnostics.filter(d => d.code === DiagnosticRules.InvalidPlaceholderModifier.code);
        expect(placeholderErrors).toHaveLength(2);
    });

    it('TDL2029, TDL2033 & TDL2034: checks Option/Switch recursion, non-optional targets, and direct ! usage', async () => {
        const { diagnostics } = await validateLinkerTdl(`[Report: OptHost]
    Option : OptHost   : Yes
    Option : RegularRep : Yes
    Form   : OptFormOnly

[Report: RegularRep]
    Title : "Regular"

[!Form: OptFormOnly]
    Title : "Optional Form"`);

        expect(diagnostics.filter(d => d.code === DiagnosticRules.RecursiveOptionOrSwitch.code)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.NonOptionalInOptionOrSwitch.code)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.OptionalUsedDirectly.code)).toHaveLength(1);
    });

    it('TDL2030: warns on empty attribute values in Local modifiers, normal attributes, and System definitions', async () => {
        const { diagnostics } = await validateLinkerTdl(`[Report: EmptyValRep]
    Title :

[Line: EmptyModLine]
    Fields : EmptyTargetFld
    Local : Field : EmptyTargetFld : Set as :

[Field: EmptyTargetFld]
    Set as : "Valid"

[System: Formula]
    EmptyFormula :`);

        const emptyWarns = diagnostics.filter(d => d.code === DiagnosticRules.EmptyAttributeValue.code);
        expect(emptyWarns.length).toBeGreaterThanOrEqual(3);
    });

    it('TDL2031 vs TDL2015 & TDL2032 vs TDL2002: allows #/* on Formula/Variable, warns on other System subtypes, and separates * vs # errors', async () => {
        const { diagnostics } = await validateLinkerTdl(`[#System: Formula]
    F1 : "Allowed modify on Formula"

[*System: Variable]
    V0 : Number : 1

[#System: UDF]
    BadUdfMod : String : 5001

[!System: Variables]
    V1 : "Forbidden !"

[*Report: MissingReinitTarget]
    Title : "Warning only"

[#Report: MissingModifyTarget]
    Title : "Error"`);

        expect(diagnostics.filter(d => d.code === DiagnosticRules.IgnoredSystemModifier.code && d.severity === DiagnosticSeverity.Warning)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.InvalidModifierForSystem.code && d.severity === DiagnosticSeverity.Error)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.ReinitializeMissingTarget.code && d.severity === DiagnosticSeverity.Warning)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.ModifierMissingTarget.code && d.severity === DiagnosticSeverity.Error)).toHaveLength(1);
    });

    it('TDL2035 & TDL2037-TDL2038: validates UDF type, index range (1-9999, 20001-59999), missing segments, and unsupported Repeat flag', async () => {
        const { diagnostics } = await validateLinkerTdl(`[System: UDF]
    BadZeroUdf      : String    : 0
    BadReservedUdf  : String    : 15000
    BadHugeUdf      : String    : 60000
    ValidRangeUdf   : String    : 1001
    ValidAggUdf     : Aggregate : 20005
    IncompleteUdf   : String
    RepeatFlagUdf   : Number    : 5002 : Yes`);

        const rangeWarns = diagnostics.filter(d => d.code === DiagnosticRules.UdfIndexOutOfRange.code);
        expect(rangeWarns).toHaveLength(3);

        const syntaxErrors = diagnostics.filter(d => d.code === DiagnosticRules.InvalidSystemEntrySyntax.code);
        expect(syntaxErrors).toHaveLength(1);
        expect(syntaxErrors[0].message).toContain('IncompleteUdf');

        const repeatWarns = diagnostics.filter(d => d.code === DiagnosticRules.UnsupportedUdfRepeatFlag.code);
        expect(repeatWarns).toHaveLength(1);
        expect(repeatWarns[0].message).toContain('RepeatFlagUdf');
    });

    it('System Pass-2 validation: validates [System: Events] scope (TDL2025) & actions, Formula/Variable expressions, Form/Menu Keys, and System ID duplicates (TDL2039)', async () => {
        const { diagnostics } = await validateLinkerTdl(`[Key: RegisteredKey]
    Key : Alt + K
    Action : Refresh TDL

[System: Events]
    UiOnlyEvt    : Form Accept : Yes : Refresh TDL
    UnknownActEv : System Start : Yes : NonExistentAct : 1
    GoodSysEvt   : Timer : Yes : Call : RegisteredFn

[Function: RegisteredFn]
    10 : RETURN : True

[System: Formula]
    DupFormula : "A"
    DupFormula : "B"

[#System: Formula]
    DupFormula : "Override Allowed"

[System: Variable]
    Variable      : VOne, VTwo : NotARealType
    GoodVar       : Number : 42
    List Variable : TSPL FFE Backup Companies
    Variable      : TSPL FFE SingleRef

[Variable: TSPL FFE Backup Companies]
    Variable : Name : String

[Variable: TSPL FFE SingleRef]
    Variable : Flag : Logical

[System: Form Keys]
    Keys : RegisteredKey, MissingKeyDef

[System: TDL Names]
    TDL Names : AppTitle : "First"
    TDL Names : AppTitle : "DupSysId"

[System: Error Names]
    Error Names : ErrOne : "First"
    Error Names : ErrOne : "DupErrorId"

[System: Aggregate Query Map]
    Aggregate Query Map : MapKey : "Query1"
    Aggregate Query Map : MapKey : "Query2"`);

        expect(diagnostics.filter(d => d.code === DiagnosticRules.UnknownDefinitionType.code)).toHaveLength(0);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.InvalidEventForScope.code && d.message.includes('Events'))).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.UnknownAction.code)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.DuplicateDefinition.code)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.InvalidDataType.code)).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.MissingDefinition.code && d.message.includes('MissingKeyDef'))).toHaveLength(1);
        expect(diagnostics.filter(d => d.code === DiagnosticRules.DuplicateSystemEntry.code)).toHaveLength(3);
    });

    it('TDL2036: flags unknown, duplicate file-level, and definition-scoped preprocessor directives', async () => {
        const { sourceFile, diagnostics } = await validateLinkerTdl(`<Deftype: Report>
<Deftype: Form>
<CustomUnknown: Foo>

[RepOne]
    <Deftype: Field>
    Title : "R"`);

        // Also cover explicit UnknownDirectiveNode inside definition
        sourceFile.definitions[0].directives.push(new UnknownDirectiveNode(0, 10, 'BadDefDir', 'BadDefDir'));
        const doc = TextDocument.create('file:///dir_test.tdl', 'tdl', 1, '<Deftype: Report>');
        const revalidated = await validateSourceFile(sourceFile, doc, undefined, createTestScopeManager());

        expect(diagnostics.filter(d => d.code === DiagnosticRules.InvalidPreprocessorDirective.code).length).toBeGreaterThanOrEqual(2);
        expect(revalidated.filter(d => d.code === DiagnosticRules.InvalidPreprocessorDirective.code).length).toBeGreaterThanOrEqual(3);
    });

    it('TDL2009: emits CircularInclude once per file even when multiple Include headers appear', async () => {
        const scopeManager = createTestScopeManager();
        const uri = 'file:///circ_a.tdl';
        const tdl = `[Include: "b.tdl"]\n[Include: "c.tdl"]`;
        const sourceFile = new Parser(tdl).parse();
        scopeManager.buildFileScope(uri, sourceFile);
        const doc = TextDocument.create(uri, 'tdl', 1, tdl);

        const mockIncludeGraph = {
            getProjectNodes: () => new Set([uri]),
            hasCircularIncludes: () => true,
        } as unknown as import('../../services/includeGraphManager').IncludeGraphManager;

        const diags = await validateSourceFile(sourceFile, doc, undefined, scopeManager, undefined, mockIncludeGraph);
        expect(diags.filter(d => d.code === DiagnosticRules.CircularInclude.code)).toHaveLength(1);
    });

    it('Object Ex & Dotted $ Method paths: avoids false TDL3004 on Access Name and TDL3003 on $(Part, "Part 1"), while validating Ledger.BillAllocations.OpeningBalance', async () => {
        const { diagnostics } = await validateLinkerTdl(`[Report: Part Object Association]
    Form         : Part Object Association
    Fetch Object : Ledger : "Customer" : Name, BillAllocations

[Form: Part Object Association]
    Parts : Part Object Association Main

[Part: Part Object Association Main]
    Parts : Part Object Association, New Method SyntaxPart

    [Part: Part Object Association]
        Lines     : Part Object Association Line
        Object Ex : (Ledger, "Customer").    ;; comment after trailing dot
        Access Name : "Part 1"

        [Line: Part Object Association Line]
            Fields : Part Object Association Fld

            [Field: Part Object Association Fld]
                Set as : "Associated"

    [Part: New Method SyntaxPart]
        Lines : New Method Syntax Line

        [Line: New Method Syntax Line]
            Fields : LedNameFld, PartBillFld, DirectBillFld

            [Field: LedNameFld]
                Set as : "Customer"

            [Field: PartBillFld]
                Set as : $(Part, "Part 1").BillAllocations[1].Name

            [Field: DirectBillFld]
                Set as : $(Ledger, #LedNameFld).BillAllocations[First, $Name="Bill1"].OpeningBalance

[Object Map: CustomerMailMap]
    Target Object Ex : LedMailingDetails : 1 : ($ApplicableFrom=$LedMailingApplicableFrom)`);

        const schemaWarns = diagnostics.filter(d =>
            d.code === DiagnosticRules.UnknownSchemaWarning.code ||
            d.code === DiagnosticRules.UnknownPropertyWarning.code ||
            d.code === DiagnosticRules.IndexOnNonRepeatedWarning.code
        );
        expect(schemaWarns).toEqual([]);
    });
});
