import { describe, it, expect, beforeAll } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { Parser } from '../../core/parser/parser';
import { SymbolKind } from 'tally-tdl-shared';
import { validateDefinitionAttributes } from '../../validation';
import { DiagnosticRules } from '../../diagnostics';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { testScopeManager, createTestScopeManager, ensureBaseTdlLoaded } from '../../__tests__/test-setup';
import {
    createAttributeSymbol,
    createDefinitionSymbol,
    createFormulaSymbol,
    createFunctionSymbol
} from '../harness/testHelpers';

describe('Attribute Validation', () => {

    describe('normalizeTypeName', () => {
        it('should convert to lowercase', async () => {
            expect(normalizeTypeName('Report')).toBe('report');
            expect(normalizeTypeName('FIELD')).toBe('field');
        });

        it('should remove spaces', async () => {
            expect(normalizeTypeName('Stock Item')).toBe('stockitem');
            expect(normalizeTypeName('Key Value Map')).toBe('keyvaluemap');
        });

        it('should handle combined cases', async () => {
            expect(normalizeTypeName('Import Object')).toBe('importobject');
        });
    });

    describe('Mandatory Parameter Validation', () => {
        it('should detect missing mandatory parameters in Report', async () => {
            const tdl = `[Report: MyReport]
                Form:
                Title: "My Title"
            `;

            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);

            const def = sourceFile.definitions[0];
            const diagnostics = validateDefinitionAttributes(def, docReal, testScopeManager!);

            const formDiag = diagnostics.find(d =>
                d.code === DiagnosticRules.MissingAttributeParameters.code ||
                d.code === DiagnosticRules.MissingMandatoryParameter.code
            );
            expect(formDiag).toBeDefined();
        });

        it('should accept valid mandatory parameters', async () => {
            const tdl = `[Report: ValidReport]
                Form: MyForm
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const formDiag = diagnostics.find(d => d.code === DiagnosticRules.MissingAttributeParameters.code);
            expect(formDiag).toBeUndefined();
        });
    });

    describe('Menu Item List Validation', () => {
        it('should bypass strict mandatory parameter checks and validate Actions dynamically for Item', async () => {
            const tdl = `[Menu: MyMenu]
                Item: My Item : Display : SomeReport
                Item: Another : Quit
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const itemErrors = diagnostics.filter(d => 
                d.code === DiagnosticRules.MissingAttributeParameters.code || 
                d.code === DiagnosticRules.MissingMandatoryParameter.code ||
                d.code === DiagnosticRules.TypeMismatch.code
            );
            // It should not throw missing parameter errors because Menu Item List handles dynamic parameters
            expect(itemErrors.length).toBe(0);
        });

        it('should validate Key Item correctly', async () => {
            const tdl = `[Menu: MyMenu]
                Key Item: First : A : Menu : SubMenu
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const itemErrors = diagnostics.filter(d => 
                d.code === DiagnosticRules.MissingAttributeParameters.code || 
                d.code === DiagnosticRules.MissingMandatoryParameter.code ||
                d.code === DiagnosticRules.TypeMismatch.code
            );
            expect(itemErrors.length).toBe(0);
        });

        it('should report missing definitions for invalid Action Parameters in Menu Item Lists', async () => {
            const tdl = `[Menu: MyMenu]
                Item: Invalid Item : Display : NonExistentReport
                Key Item: Invalid Key Item : B : Menu : NonExistentMenu
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            
            const missingDefs = diagnostics.filter(d => d.code === DiagnosticRules.MissingDefinition.code);
            
            // Should report 2 missing definitions: NonExistentReport (Report) and NonExistentMenu (Menu)
            expect(missingDefs.length).toBe(2);
            expect(missingDefs[0].message).toContain('NonExistentReport');
            expect(missingDefs[1].message).toContain('NonExistentMenu');
        });
    });

    describe('Reference Validation', () => {
        beforeAll(() => {
            if (testScopeManager) {
                const sf = new Parser('[Form: ExistingForm]').parse();
                const scope = buildFileScope(testScopeManager, 'file:///other.tdl', sf);
                testScopeManager.indexScope(scope);
            }
        });

        it('should validate reference to existing form', async () => {
            const tdl = `[Report: RefReport]
                Form: ExistingForm
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const refError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(refError).toBeUndefined();
        });

        it('should report error for non-existent form', async () => {
            const tdl = `[Report: BadRefReport]
                Form: NonExistentForm
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);

            const refError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(refError).toBeDefined();
        });

        it('should validate reference to existing global function', async () => {
            // Set up a global function
            testScopeManager!.globalScope.functions.set(
                'myglobalfunc',
                createFunctionSymbol('MyGlobalFunc', [], { end: 10 })
            );

            // Set up an attribute that refers to a Function
            const typeMap = testScopeManager!.globalScope.attributes.get('report');
            typeMap!.set('myfuncattr', createAttributeSymbol('MyFuncAttr', [{ RefersTo: 'Function' }]));

            const tdl = `[Report: FuncRefReport]
                MyFuncAttr: MyGlobalFunc
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const refError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(refError).toBeUndefined();
        });

        it('should validate reference to existing system definition', async () => {
            // Set up existing system definitions
            let sysDefMap = testScopeManager!.globalScope.definitions.get('form');
            if (!sysDefMap) { sysDefMap = new Map(); testScopeManager!.globalScope.definitions.set('form', sysDefMap); }
            sysDefMap.set('systemform', createDefinitionSymbol('systemform', 'form', SymbolKind.Form));

            const tdl = `[Report: SysRefReport]
                Form: SystemForm
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const refError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(refError).toBeUndefined();
        });
        it('should validate reference to existing system formulae', async () => {
            // Set up a system formula
            testScopeManager!.globalScope.formulas.set('myformula', createFormulaSymbol('MyFormula', { end: 10 }));

            // Set up an attribute that refers to System Formulae
            const typeMap = testScopeManager!.globalScope.attributes.get('report');
            typeMap!.set('myformulaattr', createAttributeSymbol('MyFormulaAttr', [{ RefersTo: 'System Formulae' }]));

            const tdl = `[Report: SysFormulaRefReport]
                MyFormulaAttr: MyFormula
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const refError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(refError).toBeUndefined();
        });
    });

    describe('List Modifier Validation', () => {
        it('should recognize Add as a valid attribute after transformation', async () => {
            const addDef = testScopeManager!.globalScope.attributes.get('report')?.get('add');
            expect(addDef).toBeDefined();
            expect(addDef?.name).toBe('Add');
        });

        it('should recognize Delete as a valid attribute after transformation', async () => {
            const delDef = testScopeManager!.globalScope.attributes.get('report')?.get('delete');
            expect(delDef).toBeDefined();
            expect(delDef?.name).toBe('Delete');
        });

        it('should recognize Replace as a valid attribute after transformation', async () => {
            const repDef = testScopeManager!.globalScope.attributes.get('report')?.get('replace');
            expect(repDef).toBeDefined();
            expect(repDef?.name).toBe('Replace');
        });

        it('should validate Add attribute with correct parameters', async () => {
            const tdl = `[Report: TestReport]
                Add: Form: NewForm
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.MissingAttributeParameters.code);
            expect(diag).toBeUndefined();
        });

        it('should replace Description with part-specific text for Add', async () => {
            const addDef = testScopeManager!.globalScope.attributes.get('report')?.get('add');
            expect(addDef).toBeDefined();
            expect(addDef?.description).not.toMatch(/Add\/Replace\/Delete/i);
            expect(addDef?.description).not.toMatch(/ADD\/Delete\/Replace/i);
            expect(addDef?.description).toMatch(/Add/i);
        });
    });

    describe('Datatype Validation', () => {
        it('should validate Logical datatype with invalid value', async () => {
            const tdl = `[Part: TestPart]
                Balance: Maybe
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.InvalidLogicalValue.code);
            expect(diag).toBeDefined();
        });

        it('should accept valid Logical values', async () => {
            const tdl = `[Part: TestPart]
                Balance: Yes
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.InvalidLogicalValue.code);
            expect(diag).toBeUndefined();
        });

        it('should validate Keyword parameter with invalid value', async () => {
            const tdl = `[Part: TestPart]
                Horizontal Align: Invalid
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.InvalidKeyword.code);
            expect(diag).toBeDefined();
        });

        it('should accept valid Keyword values', async () => {
            const tdl = `[Part: TestPart]
                Horizontal Align: Center
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.InvalidKeyword.code);
            expect(diag).toBeUndefined();
        });

        it('should cache keywordSets during testScopeManager loading', async () => {
            expect(testScopeManager!.keywordSets.size).toBeGreaterThan(0);
            const alignTypeKeywords = testScopeManager!.keywordSets.get('aligntype');
            expect(alignTypeKeywords).toBeDefined();
            expect(alignTypeKeywords).toContain('Center');
            expect(alignTypeKeywords).toContain('Left');
        });
    });

    describe('Function Return Type Validation', () => {
        it('should have functions loaded in testScopeManager!', async () => {
            expect(testScopeManager!.globalScope.functions.size).toBeGreaterThan(0);
        });

        it('should have function with returnType', async () => {
            const printDate = testScopeManager!.globalScope.functions.get('printdate');
            expect(printDate).toBeDefined();
            expect(printDate?.returnType).toBe('Date');
        });

        it('should have function parameters with DataType', () => {
            const dateFunc = testScopeManager!.globalScope.functions.get('date');
            expect(dateFunc).toBeDefined();
            expect(dateFunc?.parameters?.length).toBeGreaterThan(0);
            expect(dateFunc?.parameters?.[0].DataType?.toLowerCase()).toBe('date');
        });

        it('should check type compatibility for compatible types', async () => {
            const stringFuncs = Array.from(testScopeManager!.globalScope.functions.values()).filter(f => f.returnType === 'String');
            const dateFuncs = Array.from(testScopeManager!.globalScope.functions.values()).filter(f => f.returnType === 'Date');
            expect(stringFuncs.length).toBeGreaterThan(0);
            expect(dateFuncs.length).toBeGreaterThan(0);
        });
    });
    describe('Collection and Field validation', () => {
        it('validates attributes on Collection definitions', () => {
            const tdl = `[Collection: MyColl]
                Type: Ledger
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.UnknownAttribute.code);
            expect(diag).toBeUndefined();
        });

        it('treats unknown attributes on Field as implicit local formulas (no error)', () => {
            const tdl = `[Field: MyField]
                NonExistentAttr: Yes
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.UnknownAttribute.code);
            expect(diag).toBeUndefined();
        });
    });

    describe('Discrete attribute validation', () => {
        it('reports duplicate discrete attribute values across declarations', () => {
            const tdl = `[Report: MyRep]
                Form: Form1
                Form: Form1
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.filter(d => d.code === DiagnosticRules.DuplicateDiscreteAttribute.code); // DuplicateDiscreteAttribute
            expect(diag.length).toBeGreaterThan(0);
        });

        it('reports duplicate discrete attribute values within a single list declaration', () => {
            const tdl = `[Form: MyForm]
                Part: Part1, Part2, Part1
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.filter(d => d.code === DiagnosticRules.DuplicateDiscreteAttribute.code); // DuplicateDiscreteAttribute
            expect(diag.length).toBeGreaterThan(0);
        });

        it('allows multiple discrete attributes with unique values', () => {
            const tdl = `[Form: MyForm]
                Part: Part1, Part2
                Part: Part3
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.filter(d => d.code === DiagnosticRules.DuplicateDiscreteAttribute.code); // DuplicateDiscreteAttribute
            expect(diag.length).toBe(0);
        });

        it('allows multiple non-discrete attributes', () => {
            const tdl = `[Field: MyField]
                Set As: "A"
                Set As: "B"
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.filter(d => d.code === DiagnosticRules.DuplicateDiscreteAttribute.code); // DuplicateDiscreteAttribute
            expect(diag.length).toBe(0);
        });
    });

    describe('Metadata display casing', () => {
        it('displays original DataType casing in error messages', () => {
            const tdl = `[Part: TestPart]
                Balance: "Not a Logical"
            `;
            // 'Balance' expects Logical, we give it String
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.TypeMismatch.code);
            expect(diag).toBeDefined();
            expect(diag?.message.toLowerCase()).toContain('logical');
        });

        it('displays original RefersTo casing in diagnostic messages', () => {
            const tdl = `[Report: TestReport]
                Form: UnknownForm
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diag = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(diag).toBeDefined();
            // Should contain "Form" with original casing
            expect(diag?.message).toContain('Form');
        });
    });

    describe('Local Attribute Validation', () => {
        beforeAll(() => {
            if (testScopeManager) {
                let typeMap = testScopeManager.globalScope.definitions.get('field');
                if (!typeMap) { typeMap = new Map(); testScopeManager.globalScope.definitions.set('field', typeMap); }
                typeMap.set('mediumprompt', createDefinitionSymbol('Medium Prompt', 'Field', SymbolKind.Field, { uri: 'global:metadata', end: 10 }));
                typeMap.set('shortprompt', createDefinitionSymbol('Short Prompt', 'Field', SymbolKind.Field, { uri: 'global:metadata', end: 10 }));
                typeMap.set('finalledreportname', createDefinitionSymbol('Final Led ReportName', 'Field', SymbolKind.Field, { uri: 'global:metadata', end: 10 }));
            }
        });

        it('validates nested definition types and attributes inside Local and handles circular dependencies (e.g. Collection and Report cycles)', () => {
            const tdl = `
                [Line: Final Led ReportName]
                    Fields: Medium Prompt, Final Led ReportName
                    Local: Field: Final Led ReportName  : Set as        : "Name :"
                    Local: Field: Medium Prompt     : Inactive      : $$Line > 1

                [Collection: Ledger Coll]
                    Report: Triggered Led Report

                [Report: Triggered Led Report]
                    Form: Triggered Led Report
                    Local: Field: Ledger Coll: Set as: "Override"

                [Form: Triggered Led Report]
                    Part: Triggered Led Report

                [Part: Triggered Led Report]
                    Line: Triggered Led Report

                [Line: Triggered Led Report]
                    Fields: Ledger Coll

                [Field: Ledger Coll]
                    Set as: "Default"
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const diagnostics2 = validateDefinitionAttributes(sourceFile.definitions[2], docReal, testScopeManager!); // Validate the Report
            
            const notInScopeErrors = [...diagnostics, ...diagnostics2].filter(d => d.code === DiagnosticRules.DefinitionNotInScope.code);
            const missingErrors = [...diagnostics, ...diagnostics2].filter(d => d.code === DiagnosticRules.MissingDefinition.code);
            
            testScopeManager!.unindexScope(scope);

            expect(notInScopeErrors.length).toBe(0);
            expect(missingErrors.length).toBe(0);
        });

        it('validates nested definition types and attributes inside Local', () => {
            const tdl = `[Report: MyReport]
                Local: Field: Default: Set as: "LocalValue"
            `;
            const docReal = TextDocument.create('uri', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            
            // "LocalValue" is valid for "Set as" (Expression). 
            // The structure Local: Field: Default: Set as should be valid
            const attrErrors = diagnostics.filter(d => 
                d.code === DiagnosticRules.UnknownAttribute.code ||
                d.code === DiagnosticRules.TypeMismatch.code
            );
            expect(attrErrors.length).toBe(0);
        });

        it('should allow Local when definition is in scope', async () => {
            const tdl = `[Line: My Line]
                Fields: Medium Prompt
                Local: Field: Medium Prompt: Set as: "Hello"
            `;
            const docReal = TextDocument.create('file:///test.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const notInScopeError = diagnostics.find(d => d.code === DiagnosticRules.DefinitionNotInScope.code);
            const missingError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            
            testScopeManager!.unindexScope(scope);
            
            expect(notInScopeError).toBeUndefined();
            expect(missingError).toBeUndefined();
        });
        
        it('should be space and case insensitive for Local targets', async () => {
            const tdl = `[Line: My Line 2]
                Fields: Medium Prompt
                Local: Field: mediumprompt: Set as: "Hello"
            `;
            const docReal = TextDocument.create('file:///test2.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test2.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const notInScopeError = diagnostics.find(d => d.code === DiagnosticRules.DefinitionNotInScope.code);
            
            testScopeManager!.unindexScope(scope);
            
            expect(notInScopeError).toBeUndefined();
        });

        it('should report DefinitionNotInScope if definition exists globally but is not in scope', async () => {
            const tdl = `[Line: My Line 3]
                Fields: Short Prompt
                Local: Field: Medium Prompt: Set as: "Hello"
            `;
            const docReal = TextDocument.create('file:///test3.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test3.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const notInScopeError = diagnostics.find(d => d.code === DiagnosticRules.DefinitionNotInScope.code);
            
            testScopeManager!.unindexScope(scope);
            
            expect(notInScopeError).toBeDefined();
        });

        it('should report MissingDefinition if definition does not exist anywhere', async () => {
            const tdl = `[Line: My Line 4]
                Fields: Medium Prompt
                Local: Field: NonExistentField123: Set as: "Hello"
            `;
            const docReal = TextDocument.create('file:///test4.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test4.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const missingError = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            
            testScopeManager!.unindexScope(scope);
            
            expect(missingError).toBeDefined();
        });

        it('should correctly validate deep Local chaining with multiple explicit Local keywords', async () => {
            const tdl = `[Report: Deep Local Report]
                Part: TSPL Smp Info
                Local: Part: TSPL Smp Info: Local: Line: Info: Local: Field: Default: Info: "Test"

                [Part: TSPL Smp Info]
                Line: Info

                [Line: Info]
            `;
            const docReal = TextDocument.create('file:///test5.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test5.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const errors = diagnostics.filter(d => 
                d.code === DiagnosticRules.MissingDefinition.code || 
                d.code === DiagnosticRules.DefinitionNotInScope.code
            );
            const hasInvalidChainErrors = errors.length > 0;
            testScopeManager!.unindexScope(scope);
            
            // There shouldn't be any false MissingDefinition or DefinitionNotInScope errors for the valid parts of the chain.
            expect(hasInvalidChainErrors).toBe(false);
        });

        it('should traverse Option and Switch target definitions for nested Local scopes without false TDL2013 errors', async () => {
            const tdl = `[Form: OptForm]
    Part : OptHostPart
    Local : Line : OptScrLine : Local : Field : OptInnerFld : Local : Field : Simple Prompt : Info : "Ok"

[Part: OptHostPart]
    Option : OptScrPart : Yes

[!Part: OptScrPart]
    Lines : OptScrLine

[Line: OptScrLine]
    Fields : OptInnerFld

[Field: OptInnerFld]
    Fields : Simple Prompt

[Field: Simple Prompt]
`;
            const docReal = TextDocument.create('file:///test-option-local.tdl', 'tdl', 1, tdl);
            const sourceFile = new Parser(tdl).parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test-option-local.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const errors = diagnostics.filter(d =>
                d.code === DiagnosticRules.MissingDefinition.code ||
                d.code === DiagnosticRules.DefinitionNotInScope.code
            );
            testScopeManager!.unindexScope(scope);

            expect(errors).toEqual([]);
        });

        it('should format TDL2013 message with "{type} \'{name}\' is not in scope..." ordering', async () => {
            const tdl = `[Line: FormatCheckLine]
    Fields : Short Prompt
    Local  : Field : Medium Prompt : Set as : "Hello"
`;
            const docReal = TextDocument.create('file:///test-tdl2013-msg.tdl', 'tdl', 1, tdl);
            const sourceFile = new Parser(tdl).parse();

            const scope = buildFileScope(testScopeManager!, 'file:///test-tdl2013-msg.tdl', sourceFile);
            testScopeManager!.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const notInScope = diagnostics.find(d => d.code === DiagnosticRules.DefinitionNotInScope.code);
            testScopeManager!.unindexScope(scope);

            expect(notInScope?.message).toBe("field 'Medium Prompt' is not in scope of current definition.");
        });
    });

    describe('Variable and Variables Definition Validation', () => {
        it('should validate attributes of Variable definition', async () => {
            const tdl = `[Variable: MyVar]
                Volatile: InvalidValue
            `;
            const docReal = TextDocument.create('file:///test_var.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const logicalDiag = diagnostics.find(d => d.code === DiagnosticRules.InvalidLogicalValue.code);
            expect(logicalDiag).toBeDefined();
        });

        it('should validate attributes of Variables (alias) definition', async () => {
            const tdl = `[Variables: MyVar]
                Volatile: InvalidValue
            `;
            const docReal = TextDocument.create('file:///test_var.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const logicalDiag = diagnostics.find(d => d.code === DiagnosticRules.InvalidLogicalValue.code);
            expect(logicalDiag).toBeDefined();
        });
    });

    describe('List and Modifier Attribute Parameter Validation', () => {
        it('should not emit InvalidLogicalValue on second field of comma-separated Fields attribute', async () => {
            const tdl = `[Field: TSPL Smp CFBK Rep Party]
                Fields: TSPL Smp CFBK Rep Party Qty, TSPL Smp CFBK Rep Party Amt
            `;
            const docReal = TextDocument.create('file:///test_fields.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const logicalDiag = diagnostics.find(d => d.code === DiagnosticRules.InvalidLogicalValue.code);
            expect(logicalDiag).toBeUndefined();
        });

        it('should resolve built-in Blank Buttons in Add: Button modifier without MissingDefinition error', async () => {
            let buttonMap = testScopeManager!.globalScope.definitions.get('button');
            if (!buttonMap) {
                buttonMap = new Map();
                testScopeManager!.globalScope.definitions.set('button', buttonMap);
            }
            for (let i = 1; i <= 7; i++) {
                buttonMap.set(`blankbutton${i}`, {
                    name: `BlankButton${i}`,
                    kind: SymbolKind.Button,
                    uri: 'basetdl://base/7.0/tdl.template/src/keys/keys.tdl',
                    start: 0,
                    end: 0,
                    definitionType: 'Button'
                });
            }

            const tdl = `[Form: TSPL Due Sales Order Notification]
                Add: Button: Blank Button 1, Blank Button 2, Blank Button 3, Blank Button 4, Blank Button 5, Blank Button 6, Blank Button 7
            `;
            const docReal = TextDocument.create('file:///test_buttons.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, testScopeManager!);
            const missingDefDiag = diagnostics.find(d => d.code === DiagnosticRules.MissingDefinition.code);
            expect(missingDefDiag).toBeUndefined();
        });
    });

    describe('Base TDL Option/Switch Scope Integration', () => {
        it('should resolve nested Local chain through Base TDL Part LV Title Option LV ScrTitle without TDL2013', async () => {
            await ensureBaseTdlLoaded();
            const sm = createTestScopeManager('lv-title-base-tdl-test');

            const tdl = `[Form: TransVchReport]
                Part : LV Title
                Local: Line : LV Title : Local : Field : LV Title : Local : Field: Simple Prompt : Info : "Ledger"
                Local: Line : LV Title : Local : Field : LV Title : Local : Field: Name Field : Set as : "Party"
            `;
            const docReal = TextDocument.create('file:///test_lv_title.tdl', 'tdl', 1, tdl);
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            const scope = buildFileScope(sm, docReal.uri, sourceFile);
            sm.indexScope(scope);

            const diagnostics = validateDefinitionAttributes(sourceFile.definitions[0], docReal, sm);
            sm.unindexScope(scope);

            const scopeErrors = diagnostics.filter(
                d => d.code === DiagnosticRules.DefinitionNotInScope.code || d.code === DiagnosticRules.MissingDefinition.code
            );
            expect(scopeErrors).toEqual([]);
        }, 30000);
    });
});
