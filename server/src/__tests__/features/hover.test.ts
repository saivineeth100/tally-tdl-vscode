/**
 * Unit & integration tests for Hover formatting, AST symbol resolution, and procedural/system hover.
 */
import { describe, it, expect, beforeEach, beforeAll } from 'vitest';
import { Parser } from '../../core/parser/parser';
import { createHoverContent, createFunctionHover, getHoverInfo } from '../../features/hover';
import { getDefinitionAtOffset } from '../../features/definition';
import { ScopeManager } from '../../semantics/scopeManager';
import { SymbolKind, AttributeSymbol, FunctionSymbol } from 'tally-tdl-shared';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createActionSymbol } from '../harness/testHelpers';
import { ensureBaseTdlLoaded, populateMetadata } from '../test-setup';

describe('Hover Feature', () => {

    describe('getDefinitionAtOffset', () => {
        it('should find definition when cursor is on definition header', () => {
            const tdl = `[Report: MyReport]
                Title: Test
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            // Position cursor on "MyReport"
            const offset = tdl.indexOf('MyReport');
            const def = getDefinitionAtOffset(sourceFile, offset);

            expect(def).toBeDefined();
            expect(def?.name?.text).toBe('MyReport');
        });

        it('should find definition when cursor is on attribute', () => {
            const tdl = `[Field: TestField]
                Set As: $Name
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            // Position cursor on "Set As"
            const offset = tdl.indexOf('Set As');
            const def = getDefinitionAtOffset(sourceFile, offset);

            expect(def).toBeDefined();
            expect(def?.name?.text).toBe('TestField');
        });

        it('should return undefined when cursor is outside definitions', () => {
            const tdl = `;; Comment at start
            [Report: MyReport]
                Title: Test
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            // Position cursor on the comment
            const def = getDefinitionAtOffset(sourceFile, 5);

            expect(def).toBeUndefined();
        });
    });

    describe('createHoverContent', () => {
        it('should create hover content for a Report', () => {
            const tdl = `[Report: SalesReport]
                Title: Sales Summary
                Form: MainForm
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const def = sourceFile.definitions[0];

            const hover = createHoverContent(def);

            expect(hover).toContain('Report');
            expect(hover).toContain('SalesReport');
        });

        it('should create hover content for a Function', () => {
            const tdl = `[Function: CalculateTotal]
                Parameter: Amount: Number
                Returns: Number
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const def = sourceFile.definitions[0];

            const hover = createHoverContent(def);

            expect(hover).toContain('Function');
            expect(hover).toContain('CalculateTotal');
        });

        it('should include attributes in hover', () => {
            const tdl = `[Field: AmountField]
                Set As: $Amount
                Width: 20
                Format: Currency
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const def = sourceFile.definitions[0];

            const hover = createHoverContent(def);

            expect(hover).toContain('Set As');
            expect(hover).toContain('Width');
        });

        it('should show modifier in hover for modified definitions', () => {
            const tdl = `[#Menu: Gateway of Tally]
                Add: Item: New Option
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const def = sourceFile.definitions[0];

            const hover = createHoverContent(def);

            expect(hover).toContain('#');
            expect(hover).toContain('Menu');
        });
    });

    describe('getHoverInfo with ScopeManager', () => {
        
        let scopeManager: ScopeManager;
        const testUri = 'file://test.tdl';

        beforeEach(() => {
            scopeManager = new ScopeManager();
        });

        it('should show attribute description when hovering on attribute name', () => {
            const tdl = `[Report: TestReport]
                Form: MainForm
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const offset = tdl.indexOf('Form');

            scopeManager.buildFileScope(testUri, sourceFile);
            
            // Mock the resolution of 'Form' attribute
            scopeManager.resolveAttribute = (name, type) => {
                if (name === 'Form' && type === 'Report') {
                    return {
                        name: 'Form',
                        kind: SymbolKind.Object,
                        definitionType: 'Report',
                        uri: 'global',
                        start: 0, end: 0,
                        description: 'Specifies the form used in the report',
                        isDiscrete: false,
                        parameters: []
                    } as AttributeSymbol;
                }
                return undefined;
            };

            const result = getHoverInfo(sourceFile, offset, scopeManager, testUri);

            expect(result).toBeDefined();
            expect(result?.type).toBe('attribute');
            expect(result?.content).toContain('**Form**');
            expect(result?.content).toContain('Specifies the form');
        });

        it('should show parameter info when hovering on parameter value', () => {
            const tdl = `[Report: TestReport]
                Form: MainForm
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const offset = tdl.indexOf('MainForm');

            scopeManager.buildFileScope(testUri, sourceFile);

            // Mock the resolution of 'Form' attribute with parameters
            scopeManager.resolveAttribute = (name, type) => {
                if (name === 'Form' && type === 'Report') {
                    return {
                        name: 'Form',
                        kind: SymbolKind.Object,
                        definitionType: 'Report',
                        uri: 'global',
                        start: 0, end: 0,
                        isDiscrete: false,
                        parameters: [
                            { ParameterType: 'Value1', DataType: 'Form', IsMandatory: true }
                        ]
                    } as AttributeSymbol;
                }
                return undefined;
            };

            const result = getHoverInfo(sourceFile, offset, scopeManager, testUri);

            expect(result).toBeDefined();
            expect(result?.type).toBe('parameter');
            expect(result?.content).toContain('Parameter 1');
            expect(result?.content).toContain('Form');
        });

        it('should show definition info when hovering on definition header', () => {
            const tdl = `[Report: TestReport]
                Title: Test
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const offset = tdl.indexOf('TestReport');

            scopeManager.buildFileScope(testUri, sourceFile);

            const result = getHoverInfo(sourceFile, offset, scopeManager, testUri);

            expect(result).toBeDefined();
            expect(result?.type).toBe('definition');
            expect(result?.content).toContain('Report');
        });
    });

    describe('Function hover', () => {
        let scopeManager: ScopeManager;
        const testUri = 'file://test.tdl';

        beforeEach(() => {
            scopeManager = new ScopeManager();
        });

        it('should show function info when hovering on $$FunctionName', () => {
            const tdl = `[Field: DateField]
                Set As: $$PrintDate
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const offset = tdl.indexOf('PrintDate');

            scopeManager.buildFileScope(testUri, sourceFile);

            scopeManager.resolveFunction = (name) => {
                if (name.toLowerCase() === 'printdate') {
                    return {
                        name: 'PrintDate',
                        kind: SymbolKind.Function,
                        definitionType: 'Function',
                        uri: 'global',
                        start: 0, end: 0,
                        description: 'Returns the current date',
                        parameters: []
                    } as FunctionSymbol;
                }
                return undefined;
            };

            const result = getHoverInfo(sourceFile, offset, scopeManager, testUri);

            expect(result).toBeDefined();
            expect(result?.type).toBe('function');
            expect(result?.content).toContain('$$PrintDate');
        });

        it('should show function parameter info when inside function params', () => {
            const tdl = `[Field: DateField]
                Set As: $$Date:(20251206)
            `;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const offset = tdl.indexOf('20251206');

            scopeManager.buildFileScope(testUri, sourceFile);

            scopeManager.resolveFunction = (name) => {
                if (name.toLowerCase() === 'date') {
                    return {
                        name: 'Date',
                        kind: SymbolKind.Function,
                        definitionType: 'Function',
                        uri: 'global',
                        start: 0, end: 0,
                        parameters: [
                            { ParameterType: 'DateString', DataType: 'String', IsMandatory: true }
                        ]
                    } as FunctionSymbol;
                }
                return undefined;
            };

            const result = getHoverInfo(sourceFile, offset, scopeManager, testUri);

            expect(result).toBeDefined();
            expect(result?.type).toBe('function_parameter');
            expect(result?.content).toContain('Parameter 1');
        });
    });

    describe('Modifiers, Actions, Formulas, Methods, Statements, System items, and Edge Cases', () => {
        beforeAll(async () => {
            await ensureBaseTdlLoaded();
        }, 60000);

        it('formats distinct labels for #, !, !!, and * modifiers and omits $$ on ActionSymbol hover', () => {
            const modSamples: Array<[string, string]> = [
                ['[#Field: F1]', 'Modified'],
                ['[!Field: F2]', 'Optional'],
                ['[!!Field: F3]', 'Placeholder'],
                ['[*Field: F4]', 'Re-initialized'],
            ];
            for (const [tdl, expectedLabel] of modSamples) {
                const sf = new Parser(tdl).parse();
                const content = createHoverContent(sf.definitions[0]);
                expect(content).toContain(expectedLabel);
            }

            const actionHover = createFunctionHover(
                createActionSymbol('SET', [{ ParameterType: 'Target', DataType: 'String', IsMandatory: true, Keywords: ['A', 'B'] }], {
                    category: 'General',
                })
            );
            expect(actionHover).toContain('SET : Target: String');
            expect(actionHover).not.toContain('$$SET');
            expect(actionHover).toContain('Keywords: `A, B`');
        });

        it('resolves ##Var, #Field, @Formula, @@Formula, $UDF, procedural Action, System items, and incomplete headers', () => {
            const harness = new ServerTestHarness();
            populateMetadata(harness);

            const tdl = `[System: Formula]
    GlobalTaxRate : 18

[System: UDF]
    CustomTag : String : 1001

[Field: BaseAmtField]
    Use    : Amount Field
    Set As : 100

[Variable: TaxVar]
    Type : Number

[Function: HoverProcFn]
    Local Formula : LocalRate : 0.18
    Variable      : TaxVar
    10 : SET : TaxVar : @@GlobalTaxRate
    20 : LOG : @LocalRate + #BaseAmtField + $CustomTag + ##SVCurrentDate

[Field: NestedFnField]
    Set As : $$Round:($$StringLength:"abc"):0

[Field: IncompleteHdr`;
            const uri = 'file:///hover_full.tdl';
            harness.files.set(uri, tdl);
            harness.simulateOpen(uri, 'tdl', tdl);
            harness.runtime.documentLifecycle.processPendingDocuments();

            const docState = harness.runtime.services.documentStateStore.getOpen(uri)!;
            const sf = docState.sourceFile;
            const sm = harness.runtime.services.documentStateStore.getScopeManager(uri);

            // [System: Formula] attribute item hover
            const sysFormulaHover = getHoverInfo(sf, tdl.indexOf('GlobalTaxRate') + 2, sm, uri);
            expect(sysFormulaHover?.content).toContain('@@GlobalTaxRate');

            // [System: UDF] attribute item hover
            const sysUdfHover = getHoverInfo(sf, tdl.indexOf('CustomTag') + 2, sm, uri);
            expect(sysUdfHover?.content).toContain('$CustomTag');

            // Procedural action SET hover (no $$ prefix)
            const actionHover = getHoverInfo(sf, tdl.indexOf('10 : SET') + 5, sm, uri);
            expect(actionHover?.type).toBe('function');
            expect(actionHover?.content).not.toContain('$$SET');

            // @@GlobalTaxRate formula hover
            const globalFormulaHover = getHoverInfo(sf, tdl.indexOf('@@GlobalTaxRate') + 4, sm, uri);
            expect(globalFormulaHover?.content).toContain('@@GlobalTaxRate');

            // @LocalRate formula hover
            const localFormulaHover = getHoverInfo(sf, tdl.indexOf('@LocalRate') + 2, sm, uri);
            expect(localFormulaHover?.content).toContain('@LocalRate');

            // #BaseAmtField hover
            const fieldRefHover = getHoverInfo(sf, tdl.indexOf('#BaseAmtField') + 2, sm, uri);
            expect(fieldRefHover?.content).toContain('#BaseAmtField');

            // $CustomTag UDF hover
            const udfRefHover = getHoverInfo(sf, tdl.indexOf('$CustomTag') + 2, sm, uri);
            expect(udfRefHover?.content).toContain('$CustomTag');

            // ##SVCurrentDate built-in system variable hover
            const sysVarHover = getHoverInfo(sf, tdl.indexOf('##SVCurrentDate') + 4, sm, uri);
            expect(sysVarHover?.content).toContain('##SVCurrentDate');

            // Nested $$StringLength function hover
            const fnHover = getHoverInfo(sf, tdl.indexOf('$$StringLength') + 4, sm, uri);
            expect(fnHover?.type).toBe('function');
            expect(fnHover?.content).toContain('$$StringLength');

            // Incomplete definition header must not throw
            const incompleteHover = getHoverInfo(sf, tdl.indexOf('IncompleteHdr') + 2, sm, uri);
            expect(incompleteHover?.type).toBe('definition');
            expect(incompleteHover?.content).toContain('IncompleteHdr');

            // Empty document and offset 0 before definitions return null
            const emptySf = new Parser('').parse();
            expect(getHoverInfo(emptySf, 0, sm, uri)).toBeNull();
            const commentSf = new Parser(';; header\n[Report: R1]').parse();
            expect(getHoverInfo(commentSf, 0, sm, uri)).toBeNull();

            harness.dispose();
        });

        it('shows inferred schema and Access Name details on contextual hover', () => {
            const harness = new ServerTestHarness();
            populateMetadata(harness);
            const tdl = `
[Collection: HoverLedgers]
    Type: Ledger

[Part: HoverLedPart]
    Access Name: "CustomerHoverP"
    Object: Ledger
    Repeat: HoverLedLine : HoverLedgers

[Line: HoverLedLine]
    Field: HoverLedFld, HoverAccFld

[Field: HoverLedFld]
    Set as: $OpeningBalance

[Field: HoverAccFld]
    Set as: $(Part, "CustomerHoverP").OpeningBalance
`;
            const uri = 'file:///hover_ctx.tdl';
            harness.files.set(uri, tdl);
            harness.simulateOpen(uri, 'tdl', tdl);
            harness.runtime.documentLifecycle.processPendingDocuments();

            const docState = harness.runtime.services.documentStateStore.getOpen(uri)!;
            const sf = docState.sourceFile;
            const sm = harness.runtime.services.documentStateStore.getScopeManager(uri);

            const methodHover = getHoverInfo(sf, tdl.indexOf('$OpeningBalance') + 4, sm, uri);
            expect(methodHover?.content).toContain('OpeningBalance');
            expect(methodHover?.content).toContain('Ledger');

            const accessHover = getHoverInfo(sf, tdl.lastIndexOf('"CustomerHoverP"') + 4, sm, uri);
            expect(accessHover?.content).toContain('CustomerHoverP');
            expect(accessHover?.content).toContain('Part:HoverLedPart');
            expect(accessHover?.content).toContain('Ledger');

            harness.dispose();
        });
    });
});
