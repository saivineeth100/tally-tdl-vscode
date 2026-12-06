/**
 * Tests for definition reference resolution (findReferenceAtOffset) and
 * Base TDL vs. local modifier location filtering (filterDefinitionLocations).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { findReferenceAtOffset } from '../../features/definition';
import { filterDefinitionLocations } from '../../features/definition/referenceResolver';
import { SourceFile, SyntaxKind } from '../../core/ast/ast';
import { AttributeSymbol, SymbolKind } from 'tally-tdl-shared';
import { Parser } from '../../core/parser/parser';
import { ScopeManager } from '../../semantics/scopeManager';
import { createActionSymbol, createAttributeSymbol, createDefinitionSymbol } from '../harness/testHelpers';
import { createTestScopeManager, populateMetadata } from '../test-setup';
import { ServerTestHarness } from '../harness/serverTestHarness';

function parseWithCursor(tdl: string): { sourceFile: SourceFile; text: string; offset: number } {
    const cursor = tdl.indexOf('|');
    const text = cursor !== -1 ? tdl.replace('|', '') : tdl;
    const parser = new Parser(text);
    return { sourceFile: parser.parse(), text, offset: cursor };
}

describe('Definition Service - References', () => {
    let scopeManager: ScopeManager;

    beforeEach(() => {
        scopeManager = new ScopeManager();

        const formAttrs = new Map<string, AttributeSymbol>();
        formAttrs.set('parts', createAttributeSymbol('Part', [{ IsList: true, RefersTo: 'Part' }]));
        formAttrs.set('part', createAttributeSymbol('Part', [{ IsList: true, RefersTo: 'Part' }]));
        formAttrs.set('use', createAttributeSymbol('Use', [{ RefersTo: 'Form' }]));
        scopeManager.globalScope.attributes.set('form', formAttrs);

        const partAttrs = new Map<string, AttributeSymbol>();
        partAttrs.set('line', createAttributeSymbol('Line', [{ IsList: true, RefersTo: 'Line' }]));
        scopeManager.globalScope.attributes.set('part', partAttrs);

        scopeManager.globalScope.actions.set(
            'alter',
            createActionSymbol('Alter', [{ RefersTo: 'Definition Type' }, { RefersTo: 'Part' }])
        );
    });

    it('should find reference in list attribute (Parts: P1, |P2) with exact range', () => {
        const raw = `[Form: Test]
            Parts: P1, |P2`;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('P2');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('P2');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'P2'.length);
    });

    it('should find local formula references inside an expression (@LF1 + @LF2) with exact ranges', () => {
        const raw = `[Field: Local Formula]
            Set As: @LF1 + @LF2
            LF1: "Hello"
            LF2: "World"`;
        const { sourceFile, text } = parseWithCursor(raw);

        const startLF1 = text.indexOf('@LF1');
        const refLF1 = findReferenceAtOffset(sourceFile, startLF1 + 2, text, scopeManager);
        expect(refLF1).toBeDefined();
        expect(refLF1?.name).toBe('LF1');
        expect(refLF1?.expectedType).toBe('Formula');
        expect(text.slice(refLF1!.start, refLF1!.end)).toBe('@LF1');

        const startLF2 = text.indexOf('@LF2');
        const refLF2 = findReferenceAtOffset(sourceFile, startLF2 + 2, text, scopeManager);
        expect(refLF2).toBeDefined();
        expect(refLF2?.name).toBe('LF2');
        expect(refLF2?.expectedType).toBe('Formula');
        expect(text.slice(refLF2!.start, refLF2!.end)).toBe('@LF2');
    });

    it('should find global formula reference (@@GlobalFormula) with exact range', () => {
        const raw = `[Field: Local Formula]
            Set As: @@GlobalFormula`;
        const { sourceFile, text } = parseWithCursor(raw);
        const start = text.indexOf('@@GlobalFormula');

        const ref = findReferenceAtOffset(sourceFile, start + 5, text, scopeManager);
        expect(ref).toBeDefined();
        expect(ref?.name).toBe('GlobalFormula');
        expect(ref?.expectedType).toBe('Formula');
        expect(text.slice(ref!.start, ref!.end)).toBe('@@GlobalFormula');
    });

    it('should find reference using normalized attribute metadata (Parts -> Part)', () => {
        const raw = `[Form: Test]
            Parts: |MyPart`;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('MyPart');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('MyPart');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'MyPart'.length);
    });

    it('should find reference with spaces in the name and return full span', () => {
        const raw = `[Form: Test]
            Part: My |Part Name`;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('My Part Name');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('My Part Name');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'My Part Name'.length);
    });

    it('should resolve reference inside second definition cleanly', () => {
        const raw = `[Form: Test1]
            Part: P1
        [Form: Test2]
            Part: |P2`;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('P2');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('P2');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'P2'.length);
    });

    it('should set isModifier to true when clicking on a modifier definition name', () => {
        const raw = `
            [#Part: |MyPart]
            Line: MyLine
        `;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('MyPart');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('MyPart');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.isModifier).toBe(true);
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'MyPart'.length);
    });

    it('should not set isModifier to true when clicking on an attribute value reference', () => {
        const raw = `
            [Part: MyPart]
            Line: |MyLine
        `;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('MyLine');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('MyLine');
        expect(ref?.expectedType).toBe('Line');
        expect(ref?.isModifier).toBeFalsy();
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'MyLine'.length);
    });

    it('should find reference for multi-word argument in a procedural Function statement', () => {
        const raw = `
[Function: My Function]
    01 : Alter : Part : |My Part Name
        `;
        const { sourceFile, text, offset } = parseWithCursor(raw);
        const start = text.indexOf('My Part Name');

        const ref = findReferenceAtOffset(sourceFile, offset, text, scopeManager);

        expect(ref).toBeDefined();
        expect(ref?.name).toBe('My Part Name');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(start);
        expect(ref?.end).toBe(start + 'My Part Name'.length);
    });
});

describe('Definition Service - Location Filtering', () => {
    it('should exclude Base TDL and return only local modifiers for normal usage', () => {
        const baseDefs = [
            createDefinitionSymbol('MyPart', 'Part', SymbolKind.Part, { uri: 'basetdl://base/9.0/Part.tdl' })
        ];
        const mods = [
            createDefinitionSymbol('MyPart', 'Part', SymbolKind.Part, {
                uri: 'file:///local/PartModifier.tdl',
                isModifier: true
            })
        ];

        const result = filterDefinitionLocations(baseDefs, mods, false);

        expect(result).toHaveLength(1);
        expect(result[0].uri).toBe('file:///local/PartModifier.tdl');
    });

    it('should return Base TDL and exclude local modifiers when triggered from a modifier', () => {
        const baseDefs = [
            createDefinitionSymbol('MyPart', 'Part', SymbolKind.Part, { uri: 'basetdl://base/9.0/Part.tdl' })
        ];
        const mods = [
            createDefinitionSymbol('MyPart', 'Part', SymbolKind.Part, {
                uri: 'file:///local/PartModifier.tdl',
                isModifier: true
            })
        ];

        const result = filterDefinitionLocations(baseDefs, mods, true);

        expect(result).toHaveLength(1);
        expect(result[0].uri).toBe('basetdl://base/9.0/Part.tdl');
    });

    it('should return local definition and local modifiers for normal usage in project scope', () => {
        const baseDefs = [
            createDefinitionSymbol('MyPart', 'Part', SymbolKind.Part, { uri: 'file:///local/Part.tdl' })
        ];
        const mods = [
            createDefinitionSymbol('MyPart', 'Part', SymbolKind.Part, {
                uri: 'file:///local/PartModifier.tdl',
                isModifier: true
            })
        ];

        const result = filterDefinitionLocations(baseDefs, mods, false);

        expect(result).toHaveLength(2);
        expect(result[0].uri).toBe('file:///local/Part.tdl');
        expect(result[1].uri).toBe('file:///local/PartModifier.tdl');
    });

    it('should resolve Option, Switch, [@@Include], $$FunctionCall, and procedural expression references', () => {
        const localScopeMgr = new ScopeManager();
        const optionRaw = `[Field: MainFld]\n    Option : Alt|Fld : Yes`;
        const optParsed = parseWithCursor(optionRaw);
        const optRef = findReferenceAtOffset(optParsed.sourceFile, optParsed.offset, optParsed.text, localScopeMgr);
        expect(optRef?.name).toBe('AltFld');
        expect(optRef?.expectedType).toBe('Field');

        const switchRaw = `[Part: MainPart]\n    Switch : Branch1 : Alt|Part : Yes`;
        const swParsed = parseWithCursor(switchRaw);
        const swRef = findReferenceAtOffset(swParsed.sourceFile, swParsed.offset, swParsed.text, localScopeMgr);
        expect(swRef?.name).toBe('AltPart');
        expect(swRef?.expectedType).toBe('Part');

        const incRaw = `[@@Include: help|ers.tdl]`;
        const incParsed = parseWithCursor(incRaw);
        const incRef = findReferenceAtOffset(incParsed.sourceFile, incParsed.offset, incParsed.text, localScopeMgr);
        expect(incRef?.expectedType).toBe('File');
        expect(incRef?.name).toBe('helpers.tdl');

        const stmtRaw = `[Function: CallerFn]\n    10 : LOG : $$MyCal|cFn:10`;
        const stmtParsed = parseWithCursor(stmtRaw);
        const stmtRef = findReferenceAtOffset(stmtParsed.sourceFile, stmtParsed.offset, stmtParsed.text, localScopeMgr);
        expect(stmtRef?.name).toBe('MyCalcFn');
        expect(stmtRef?.expectedType).toBe('Function');
    });

    it('should resolve multi-word definition references containing "in" (Lines, Repeat, Use, Local) without breaking IN(...) operator', () => {
        const tdl = `[Part: List Var in Rep]
    Lines  : List Var in Rep Title, List Var in Rep
    Repeat : List Var in Rep : Ledger

    [Line: List Var in Rep Title]
        Use   : List Var in Rep
        Local : Field : List Var in Rep Value : Info : "UDF Value in Ledger"

    [Line: List Var in Rep]
        Right Fields : List Var in Rep Value

        [Field: List Var in Rep Value]
            Set as : TypeOfVch IN ("Sales", "Purchase")`;

        const realScopeMgr = createTestScopeManager();
        const parsed = new Parser(tdl).parse();

        // Lines second item: List Var in Rep
        const linesOffset = tdl.indexOf(', List Var in Rep') + 6;
        const linesRef = findReferenceAtOffset(parsed, linesOffset, tdl, realScopeMgr);
        expect(linesRef?.name).toBe('List Var in Rep');
        expect(linesRef?.expectedType).toBe('Line');

        // Repeat first slot: List Var in Rep
        const repeatOffset = tdl.indexOf('Repeat : List Var in Rep') + 12;
        const repeatRef = findReferenceAtOffset(parsed, repeatOffset, tdl, realScopeMgr);
        expect(repeatRef?.name).toBe('List Var in Rep');
        expect(repeatRef?.expectedType).toBe('Line');

        // Use attribute: List Var in Rep
        const useOffset = tdl.indexOf('Use   : List Var in Rep') + 12;
        const useRef = findReferenceAtOffset(parsed, useOffset, tdl, realScopeMgr);
        expect(useRef?.name).toBe('List Var in Rep');
        expect(useRef?.expectedType).toBe('Line');

        // Field with "in" in Set as expression still preserves IN (...) comparison operator
        const fieldDef = parsed.definitions.find(d => d.name?.text === 'List Var in Rep Value');
        expect(fieldDef).toBeDefined();
        const setAsExpr = fieldDef!.attributes[0].value[0];
        expect(setAsExpr.kind).toBe(SyntaxKind.BinaryExpression);
    });

    it('should resolve AccessName and contextual SchemaProperty references for Go-to-Definition', () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);
        const tdl = `
[#Object: Ledger]
    MyLedExtProp: String

[Part: TargetLedPart]
    Access Name: "LedAccessName"
    Object: Ledger
    Line: TargetLedLine

[Line: TargetLedLine]
    Field: ExtReaderFld

[Field: ExtReaderFld]
    Set as: $MyLedExtProp

[Field: AccessCallerFld]
    Set as: $(Part, "LedAccessName").MyLedExtProp
`;
        const uri = 'file:///def_ctx.tdl';
        harness.files.set(uri, tdl);
        harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const docState = harness.runtime.services.documentStateStore.getOpen(uri)!;
        const sf = docState.sourceFile;
        const sm = harness.runtime.services.documentStateStore.getScopeManager(uri);
        const scope = sm.getScopeAt(uri, tdl.lastIndexOf('"LedAccessName"'))!;

        const accRef = findReferenceAtOffset(sf, tdl.lastIndexOf('"LedAccessName"') + 3, tdl, sm, uri);
        expect(accRef?.name).toBe('LedAccessName');
        expect(accRef?.expectedType).toBe('AccessName:Part');
        const resolvedAcc = sm.resolveTarget(accRef!.name, accRef!.expectedType, scope);
        expect(Array.isArray(resolvedAcc)).toBe(true);
        expect(resolvedAcc[0].name).toBe('TargetLedPart');

        const extRef = findReferenceAtOffset(sf, tdl.indexOf('$MyLedExtProp') + 3, tdl, sm, uri);
        expect(extRef?.name).toBe('MyLedExtProp');
        expect(extRef?.expectedType).toBe('SchemaProperty:Ledger');
        const resolvedProp = sm.resolveTarget(extRef!.name, extRef!.expectedType, scope);
        expect(resolvedProp?.name).toBe('MyLedExtProp');

        harness.dispose();
    });
});
