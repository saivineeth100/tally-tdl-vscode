/**
 * Tests for reference resolution (Go-to-Definition) in TDL XML documents.
 * Uses properly normalized lowercase metadata keys and verifies exact offsets.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { findReferenceAtOffset } from '../../../features/definition';
import { parseXmlToAst } from '../../../core/xml/xmlAdapter';
import { ScopeManager } from '../../../semantics/scopeManager';
import { AttributeSymbol } from 'tally-tdl-shared';
import { createAttributeSymbol } from '../../harness/testHelpers';

describe('XML Definition Tests', () => {
    let scopeManager: ScopeManager;

    beforeEach(() => {
        scopeManager = new ScopeManager();

        const reportAttrs = new Map<string, AttributeSymbol>();
        reportAttrs.set('use', createAttributeSymbol('Use', [{ RefersTo: 'Report' }]));
        scopeManager.globalScope.attributes.set('report', reportAttrs);

        const formAttrs = new Map<string, AttributeSymbol>();
        formAttrs.set('parts', createAttributeSymbol('Parts', [{ IsList: true, RefersTo: 'Part' }]));
        scopeManager.globalScope.attributes.set('form', formAttrs);
    });

    it('finds definition reference for attribute values in XML with exact offsets', () => {
        const xmlContent = `
<TDL>
  <TDLMESSAGE>
    <REPORT NAME="MyReport">
      <USE>MyOtherReport</USE>
    </REPORT>
  </TDLMESSAGE>
</TDL>`;

        const sourceFile = parseXmlToAst(xmlContent);
        const startIdx = xmlContent.indexOf('MyOtherReport');
        const offset = startIdx + 2;

        const ref = findReferenceAtOffset(sourceFile, offset, xmlContent, scopeManager);
        expect(ref).toBeDefined();
        expect(ref?.name).toBe('MyOtherReport');
        expect(ref?.expectedType).toBe('Report');
        expect(ref?.start).toBe(startIdx);
        expect(ref?.end).toBe(startIdx + 'MyOtherReport'.length);
    });

    it('finds definition reference for list item in XML with exact offsets', () => {
        const xmlContent = `
<TDL>
  <TDLMESSAGE>
    <FORM NAME="MyForm">
      <PARTS>Part1, Part2, Part3</PARTS>
    </FORM>
  </TDLMESSAGE>
</TDL>`;

        const sourceFile = parseXmlToAst(xmlContent);
        const startIdx = xmlContent.indexOf('Part2');
        const offset = startIdx + 2;

        const ref = findReferenceAtOffset(sourceFile, offset, xmlContent, scopeManager);
        expect(ref).toBeDefined();
        expect(ref?.name).toBe('Part2');
        expect(ref?.expectedType).toBe('Part');
        expect(ref?.start).toBe(startIdx);
        expect(ref?.end).toBe(startIdx + 'Part2'.length);
    });

    it('returns undefined when cursor is outside attribute value', () => {
        const xmlContent = `
<TDL>
  <TDLMESSAGE>
    <REPORT NAME="MyReport">
      <USE>MyOtherReport</USE>
    </REPORT>
  </TDLMESSAGE>
</TDL>`;

        const sourceFile = parseXmlToAst(xmlContent);
        const offset = xmlContent.indexOf('<USE>');

        const ref = findReferenceAtOffset(sourceFile, offset, xmlContent, scopeManager);
        expect(ref).toBeUndefined();
    });
});
