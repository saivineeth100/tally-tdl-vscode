/**
 * Tests for TDL semantic token generation across directives, attributes,
 * menu actions, expressions, functions, variables, formulae, fields, methods,
 * data types, and list/modifier references.
 */
import { describe, it, expect } from 'vitest';
import { SemanticTokenTypes } from 'vscode-languageserver';
import { parseAndGetTokens, findTokenAtOffset } from './helpers';
import { provideSemanticTokens, hasCachedSemanticTokenBuilder } from '../../../features/semanticTokens/semanticTokens';
import { ServerTestHarness } from '../../harness/serverTestHarness';

describe('Semantic Tokens', () => {
    it('should tokenize Directives', () => {
        const tdl = `<Deftype: Report>
        [Report: MyReport]
        <InUse: Report: Balance Sheet>`;
        const tokens = parseAndGetTokens(tdl);

        const directiveTypeToken = findTokenAtOffset(tokens, tdl.indexOf('Deftype'));
        expect(directiveTypeToken).toBeDefined();
        expect(directiveTypeToken!.text).toBe('Deftype');
        expect(directiveTypeToken!.type).toBe(SemanticTokenTypes.macro);

        const inUseToken = findTokenAtOffset(tokens, tdl.indexOf('InUse'));
        expect(inUseToken).toBeDefined();
        expect(inUseToken!.text).toBe('InUse');
        expect(inUseToken!.type).toBe(SemanticTokenTypes.macro);
    });

    it('should tokenize Directives with spaces in definition types and names', () => {
        const tdl = `<Deftype: Report Space>
        [Report: MyReport]
        <InUse: Report Space: Some Space Name>`;
        const tokens = parseAndGetTokens(tdl);

        const firstOffset = tdl.indexOf('Report Space');
        const secondOffset = tdl.indexOf('Report Space', firstOffset + 1);

        const deftypeTypeToken = findTokenAtOffset(tokens, firstOffset);
        expect(deftypeTypeToken).toBeDefined();
        expect(deftypeTypeToken!.text).toBe('Report Space');
        expect(deftypeTypeToken!.type).toBe(SemanticTokenTypes.keyword);

        const inUseTypeToken = findTokenAtOffset(tokens, secondOffset);
        expect(inUseTypeToken).toBeDefined();
        expect(inUseTypeToken!.text).toBe('Report Space');
        expect(inUseTypeToken!.type).toBe(SemanticTokenTypes.keyword);

        const inUseNameToken = findTokenAtOffset(tokens, tdl.indexOf('Some Space Name'));
        expect(inUseNameToken).toBeDefined();
        expect(inUseNameToken!.text).toBe('Some Space Name');
        expect(inUseNameToken!.type).toBe(SemanticTokenTypes.class);
    });

    it('should tokenize Property Names', () => {
        const tdl = `[Report: Test]
            Title: "My Title"`;
        const tokens = parseAndGetTokens(tdl);

        const propToken = findTokenAtOffset(tokens, tdl.indexOf('Title'));
        expect(propToken).toBeDefined();
        expect(propToken!.type).toBe(SemanticTokenTypes.macro);
    });

    it('should tokenize Menu Item List attributes correctly', () => {
        const tdl = `[Menu: Test]
            Item: My Item : Display : SomeReport
            Key Item: First : A : Menu : SubMenu`;
        const tokens = parseAndGetTokens(tdl);

        // 'Display' is an action, should be keyword
        const displayToken = findTokenAtOffset(tokens, tdl.indexOf('Display'));
        expect(displayToken).toBeDefined();
        expect(displayToken!.type).toBe(SemanticTokenTypes.keyword);

        // 'SomeReport' is a report reference, should be class
        const reportToken = findTokenAtOffset(tokens, tdl.indexOf('SomeReport'));
        expect(reportToken).toBeDefined();
        expect(reportToken!.type).toBe(SemanticTokenTypes.class);

        // 'Menu' action on Key Item line (NOT the [Menu: Test] header on line 0)
        const menuActionOffset = tdl.indexOf('Menu : SubMenu');
        const menuActionToken = findTokenAtOffset(tokens, menuActionOffset);
        expect(menuActionToken).toBeDefined();
        expect(menuActionToken!.text).toBe('Menu');
        expect(menuActionToken!.type).toBe(SemanticTokenTypes.keyword);

        // 'SubMenu' is a menu reference, should be class
        const subMenuToken = findTokenAtOffset(tokens, tdl.indexOf('SubMenu'));
        expect(subMenuToken).toBeDefined();
        expect(subMenuToken!.type).toBe(SemanticTokenTypes.class);
    });

    it('should tokenize multiple attribute values', () => {
        const tdl = `[Form: Test]
            Parts: P1, P2
            Variable: GroupName`;
        const tokens = parseAndGetTokens(tdl);

        const p1Token = findTokenAtOffset(tokens, tdl.indexOf('P1'));
        expect(p1Token).toBeDefined();
        expect(p1Token!.type).toBe(SemanticTokenTypes.class);

        const p2Token = findTokenAtOffset(tokens, tdl.indexOf('P2'));
        expect(p2Token).toBeDefined();
        expect(p2Token!.type).toBe(SemanticTokenTypes.class);
    });

    it('should tokenize boolean keywords inside definition names based on context', () => {
        const tdl = `[Part: Test]
            Lines: Input Date, No of Days`;
        const tokens = parseAndGetTokens(tdl);

        const inputDateToken = findTokenAtOffset(tokens, tdl.indexOf('Input Date'));
        expect(inputDateToken).toBeDefined();
        expect(inputDateToken!.type).toBe(SemanticTokenTypes.class);

        const noOfDaysToken = findTokenAtOffset(tokens, tdl.indexOf('No of Days'));
        expect(noOfDaysToken).toBeDefined();
        expect(noOfDaysToken!.type).toBe(SemanticTokenTypes.class);
    });

    it('should tokenize Functions ($$)', () => {
        const tdl = `[System: Formula]
            Test: $$Date`;
        const tokens = parseAndGetTokens(tdl);

        const funcToken = tokens.find(t => t.text?.includes('Date'));
        expect(funcToken).toBeDefined();
        expect(funcToken!.type).toBe(SemanticTokenTypes.function);
    });

    it('should tokenize Variables (##)', () => {
        const tdl = `[System: Formula]
            Test: ##SVCurrentDate`;
        const tokens = parseAndGetTokens(tdl);

        const varToken = tokens.find(t => t.text?.includes('SVCurrentDate'));
        expect(varToken).toBeDefined();
        expect(varToken!.type).toBe(SemanticTokenTypes.variable);
    });

    it('should tokenize Formulae (@@)', () => {
        const tdl = `[Field: Test]
            Set As: @@MyFormula`;
        const tokens = parseAndGetTokens(tdl);

        const macroToken = tokens.find(t => t.text?.includes('MyFormula'));
        expect(macroToken).toBeDefined();
        expect(macroToken!.type).toBe(SemanticTokenTypes.macro);
    });

    it('should handle complex expressions', () => {
        const tdl = `[Field: Test]
            Set As: $$Date + ##Variable`;
        const tokens = parseAndGetTokens(tdl);

        const fnToken = tokens.find(t => t.text?.includes('Date'));
        const varToken = tokens.find(t => t.text?.includes('Variable'));
        expect(fnToken?.type).toBe(SemanticTokenTypes.function);
        expect(varToken?.type).toBe(SemanticTokenTypes.variable);
    });

    it('should tokenize Fields (#) and Methods ($)', () => {
        const tdl = `[Field: Test]
            Set As: #MyField + $MyMethod`;
        const tokens = parseAndGetTokens(tdl);

        const fieldToken = tokens.find(t => t.text?.includes('MyField'));
        expect(fieldToken).toBeDefined();
        expect(fieldToken!.type).toBe(SemanticTokenTypes.variable);

        const methodToken = tokens.find(t => t.text?.includes('MyMethod'));
        expect(methodToken).toBeDefined();
        expect(methodToken!.type).toBe(SemanticTokenTypes.function);
    });

    it('should tokenize Datatypes as type and Variables with prefixes', () => {
        const tdl = `[Report: TestReport]
            Variable: TestVar : String
            Set: TestVar : "fgb"
            Formula: ##TestVar + #TestVar
        `;
        const tokens = parseAndGetTokens(tdl);

        // 1. Verify 'String' is highlighted as a type
        const typeToken = findTokenAtOffset(tokens, tdl.indexOf('String'));
        expect(typeToken).toBeDefined();
        expect(typeToken!.type).toBe(SemanticTokenTypes.type);

        // 2. Verify variable references including prefixes are highlighted at exact offsets
        const doubleHashToken = findTokenAtOffset(tokens, tdl.indexOf('##TestVar'));
        const singleHashToken = findTokenAtOffset(tokens, tdl.indexOf('#TestVar', tdl.indexOf('+')));

        expect(doubleHashToken).toBeDefined();
        expect(doubleHashToken!.type).toBe(SemanticTokenTypes.variable);
        expect(doubleHashToken!.length).toBe('##TestVar'.length);

        expect(singleHashToken).toBeDefined();
        expect(singleHashToken!.type).toBe(SemanticTokenTypes.variable);
        expect(singleHashToken!.length).toBe('#TestVar'.length);
    });

    it('should tokenize all items in multi-item list attributes as class references', () => {
        const tdl = `[Field: TSPL Smp CFBK Rep Party]
            Fields: TSPL Smp CFBK Rep Party Qty, TSPL Smp CFBK Rep Party Amt
        `;
        const tokens = parseAndGetTokens(tdl);

        const qtyToken = findTokenAtOffset(tokens, tdl.indexOf('TSPL Smp CFBK Rep Party Qty'));
        expect(qtyToken).toBeDefined();
        expect(qtyToken!.type).toBe(SemanticTokenTypes.class);

        const amtToken = findTokenAtOffset(tokens, tdl.indexOf('TSPL Smp CFBK Rep Party Amt'));
        expect(amtToken).toBeDefined();
        expect(amtToken!.type).toBe(SemanticTokenTypes.class);
    });

    it('should tokenize multiple buttons in Add: Button modifier as class references', () => {
        const tdl = `[Form: TSPL Due Sales Order Notification]
            Add: Button: Blank Button 1, Blank Button 2, TSPL Pending SO Button
        `;
        const tokens = parseAndGetTokens(tdl);

        const btn1Token = findTokenAtOffset(tokens, tdl.indexOf('Blank Button 1'));
        expect(btn1Token).toBeDefined();
        expect(btn1Token!.type).toBe(SemanticTokenTypes.class);

        const btn2Token = findTokenAtOffset(tokens, tdl.indexOf('Blank Button 2'));
        expect(btn2Token).toBeDefined();
        expect(btn2Token!.type).toBe(SemanticTokenTypes.class);

        const customBtnToken = findTokenAtOffset(tokens, tdl.indexOf('TSPL Pending SO Button'));
        expect(customBtnToken).toBeDefined();
        expect(customBtnToken!.type).toBe(SemanticTokenTypes.class);
    });

    it('should tokenize Switch blocks, ComplexMethodReference indices/conditions, and evict closed doc caches', () => {
        const tdl = `[Function: SwitchFlow]
    10 : SWITCH : ##Mode
    20 : CASE : 1
    30 : LOG : $(Ledger, "Cash").Bills[1, $ClosingBalance > 0].Name
    40 : DEFAULT
    50 : END SWITCH`;

        const tokens = parseAndGetTokens(tdl);
        expect(findTokenAtOffset(tokens, tdl.indexOf('SWITCH'))?.type).toBe(SemanticTokenTypes.keyword);
        expect(findTokenAtOffset(tokens, tdl.indexOf('CASE'))?.type).toBe(SemanticTokenTypes.keyword);
        expect(findTokenAtOffset(tokens, tdl.indexOf('Bills'))?.type).toBe(SemanticTokenTypes.property);
        expect(findTokenAtOffset(tokens, tdl.indexOf('ClosingBalance'))?.type).toBe(SemanticTokenTypes.function);

        const harness = new ServerTestHarness();
        const uri = 'file:///sem_cache.tdl';
        const doc = harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const sf = harness.runtime.services.documentStateStore.getOpen(uri)!.sourceFile;
        provideSemanticTokens(sf, doc);
        expect(hasCachedSemanticTokenBuilder(uri)).toBe(true);

        harness.simulateClose(uri);
        expect(hasCachedSemanticTokenBuilder(uri)).toBe(false);
        harness.dispose();
    });
});
