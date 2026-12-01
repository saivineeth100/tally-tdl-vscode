/**
 * Tests for Action Ex, Action List, UI On: events, [System: Events], Trigger Key,
 * and nested/variable-argument built-in function call binding.
 */
import { describe, it, expect } from 'vitest';
import {
    FunctionCallNode,
    ReturnNode,
    SyntaxKind,
} from '../../core/ast/ast';
import { Parser } from '../../core/parser/parser';
import { bindSourceFileCalls } from '../../semantics/functionCallBinder';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { createTestScopeManager } from '../test-setup';

describe('Actions, Events & Function Call Binding', () => {
    it('parses Action Ex, Action List, Trigger Key, and UI On: event handlers cleanly', () => {
        const tdl = `[Key: ExportKey]
    Key         : Alt + E
    Action List : StepOne, StepTwo

[Key: StepOne]
    Action : Call : PrepareExport

[Key: StepTwo]
    Action Ex : Export Report : "PDF" : "out.pdf"

[Form: SalesForm]
    On : Form Accept : Yes : Call : ValidateBeforeSave
    On : Load        : Yes : Call : InitFormState
    On : Close       : Yes : Call : CleanupFormState

[Field: PartyField]
    On : Focus       : Yes : Trigger Key : ShowHelpKey
    On : Accept      : Yes : Call : OnPartySelected

[Button: ShowHelpKey]
    Key    : F1
    Action : Display : HelpReport`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const manager = createTestScopeManager();
        const fileScope = buildFileScope(manager, 'file:///actions_events.tdl', sourceFile);
        manager.indexScope(fileScope);

        const formDef = sourceFile.definitions.find(d => d.name?.text === 'SalesForm');
        const onAttrs = formDef?.attributes.filter(a => a.name.text.toLowerCase() === 'on');
        expect(onAttrs).toHaveLength(3);

        const fieldDef = sourceFile.definitions.find(d => d.name?.text === 'PartyField');
        const fieldOnAttrs = fieldDef?.attributes.filter(a => a.name.text.toLowerCase() === 'on');
        expect(fieldOnAttrs).toHaveLength(2);
    });

    it('indexes [System: Events] event handlers in projectScope.systemItems', () => {
        const manager = createTestScopeManager();
        const tdl = `[System: Events]
    OnCompanyLoad  : Load Company : Yes : Call : SyncOnCompanyOpen
    OnSystemStart  : System Start : Yes : Call : InitExtension

[Function: SyncOnCompanyOpen]
    10 : RETURN : True`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///sys_events.tdl', sourceFile);
        manager.indexScope(fileScope);

        const eventsMap = manager.projectScope.systemItems.get('events');
        expect(eventsMap).toBeDefined();
        expect(eventsMap?.has('oncompanyload')).toBe(true);
        expect(eventsMap?.has('onsystemstart')).toBe(true);
    });

    it('binds nested and variable-argument user & built-in $$Function calls across arguments', () => {
        const manager = createTestScopeManager();
        const tdl = `[Function: InnerCalc]
    Parameter : BaseAmt : Amount
    Returns   : Amount
    10 : RETURN : ##BaseAmt * 2

[Function: OuterCaller]
    Parameter : Val1 : Amount
    Returns   : String
    10 : RETURN : $$String:($$InnerCalc:$$Round:(##Val1 + 10):1):10:2`;

        const sourceFile = new Parser(tdl).parse();
        expect(sourceFile.errors).toEqual([]);

        const fileScope = buildFileScope(manager, 'file:///func_binding.tdl', sourceFile);
        manager.indexScope(fileScope);
        bindSourceFileCalls(sourceFile, manager);

        const outerFn = sourceFile.definitions[1];
        const retStmt = outerFn.statements[0] as ReturnNode;
        const stringCall = retStmt.returnValue as FunctionCallNode;
        expect(stringCall.kind).toBe(SyntaxKind.FunctionCall);
        expect(stringCall.functionName.text).toBe('String');
        expect(stringCall.arguments.length).toBeGreaterThanOrEqual(2);

        const innerCall = stringCall.arguments[0] as FunctionCallNode;
        expect(innerCall.kind).toBe(SyntaxKind.FunctionCall);
        expect(innerCall.functionName.text).toBe('InnerCalc');
        expect(innerCall.arguments).toHaveLength(1);

        const roundCall = innerCall.arguments[0] as FunctionCallNode;
        expect(roundCall.kind).toBe(SyntaxKind.FunctionCall);
        expect(roundCall.functionName.text).toBe('Round');
        expect(roundCall.arguments).toHaveLength(2);
    });
});
