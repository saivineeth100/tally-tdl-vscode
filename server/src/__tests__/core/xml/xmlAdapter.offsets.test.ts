/**
 * Unit tests for XML adapter positional offset mapping (definitions, names, attributes, and values).
 */
import { expect, test, describe } from 'vitest';
import { parseXmlToAst } from '../../../core/xml/xmlAdapter';

describe('XML Adapter - Offsets', () => {
    test('should map exact text positions for Definitions and Attributes', () => {
        const xml = `<TDLMESSAGE>
  <REPORT NAME="TargetReport">
    <USE>BaseReport</USE>
  </REPORT>
</TDLMESSAGE>`;
        const ast = parseXmlToAst(xml);

        const reportDef = ast.definitions[0];
        const useAttr = reportDef.attributes[0];

        const reportStartIndex = xml.indexOf('<REPORT');
        const reportEndIndex = xml.indexOf('</REPORT>') + '</REPORT>'.length;

        expect(reportDef.start).toBe(reportStartIndex);
        expect(reportDef.end).toBe(reportEndIndex);

        expect(reportDef.name?.text).toBe('TargetReport');
        expect(reportDef.name?.start).toBe(xml.indexOf('TargetReport'));
        expect(reportDef.name?.end).toBe(xml.indexOf('TargetReport') + 'TargetReport'.length);

        const useStartIndex = xml.indexOf('<USE');
        const useEndIndex = xml.indexOf('</USE>') + '</USE>'.length;

        expect(useAttr.start).toBeGreaterThanOrEqual(useStartIndex);
        expect(useAttr.end).toBeLessThanOrEqual(useEndIndex);

        const useValue = useAttr.value[0];
        expect(useValue.start).toBe(xml.indexOf('BaseReport'));
        expect(useValue.end).toBe(xml.indexOf('BaseReport') + 'BaseReport'.length);
    });
});
