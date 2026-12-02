/**
 * Advanced tests for the Tally XML adapter covering SYSTEM definitions, modifiers,
 * expanded TDL definition tags, entities/CDATA/comments, malformed XML errors,
 * envelope playground parsing, and TALLYMESSAGE object extraction.
 */
import { describe, it, expect } from 'vitest';
import {
    parseXmlToAst,
    parseXmlEnvelopeToPlaygroundState,
    parseTallyMessageObjects
} from '../../../core/xml/xmlAdapter';

describe('XML Adapter - Advanced Constructs & Envelopes', () => {
    it('parses SYSTEM Formulae, Variable, UDF, Events, modifiers, and expanded definition types', () => {
        const xml = `<TDLMESSAGE>
  <SYSTEM TYPE="Formulae" NAME="ConfirmMsg">"Save &amp; Continue &lt;Y/N&gt;"</SYSTEM>
  <SYSTEM TYPE="Variable" NAME="MyVar">String</SYSTEM>
  <SYSTEM TYPE="UDF" NAME="TagId">Number : 1001</SYSTEM>
  <SYSTEM TYPE="Events" NAME="OnStart"/>
  <PART NAME="ModPart" ISMODIFY="Yes"/>
  <FIELD NAME="OptField" ISOPTION="Yes"/>
  <REPORT NAME="InitReport" ISINITIALIZE="Yes"/>
  <IMPORTFILE NAME="VoucherImport"/>
  <NOTIFICATION NAME="AlertNote"/>
  <WATERMARK NAME="DraftMark"/>
  <TABLE NAME="LookupTable"/>
</TDLMESSAGE>`;

        const ast = parseXmlToAst(xml);
        expect(ast.errors).toEqual([]);
        expect(ast.definitions.map(d => d.type.text)).toEqual([
            'SYSTEM',
            'SYSTEM',
            'SYSTEM',
            'SYSTEM',
            'PART',
            'FIELD',
            'REPORT',
            'IMPORTFILE',
            'NOTIFICATION',
            'WATERMARK',
            'TABLE'
        ]);

        expect(ast.definitions[0].name?.text).toBe('Formulae');
        expect(ast.definitions[0].attributes[0]?.name.text).toBe('ConfirmMsg');
        expect(ast.definitions[4].modifier?.Text).toBe('#');
        expect(ast.definitions[5].modifier?.Text).toBe('!');
        expect(ast.definitions[6].modifier?.Text).toBe('*');
    });

    it('renders @LocalFormula and @@GlobalFormula distinctly in parseXmlEnvelopeToPlaygroundState', () => {
        const xml = `<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>SalesColl</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVFROMDATE>20250401</SVFROMDATE>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <FIELD NAME="FormulaField">
            <SETAS>@LocalRate + @@GlobalRate</SETAS>
          </FIELD>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;

        const state = parseXmlEnvelopeToPlaygroundState(xml);
        expect(state.tallyRequest).toBe('Export');
        expect(state.type).toBe('Collection');
        expect(state.id).toBe('SalesColl');
        expect(state.staticVariables).toEqual([{ name: 'SVFROMDATE', value: '20250401' }]);

        const fieldDef = state.definitions.find(d => d.name === 'FormulaField');
        expect(fieldDef).toBeDefined();
        const setAs = fieldDef!.attributes.find(a => a.name === 'SETAS');
        const setAsJoined = setAs?.values.join(' ');
        expect(setAsJoined).toContain('@LocalRate');
        expect(setAsJoined).toContain('@@GlobalRate');
        expect(setAsJoined).not.toContain('@@LocalRate');
    });

    it('parses nested XML complex objects, CDATA, comments, and reports malformed XML errors', () => {
        const validNested = `<TDLMESSAGE>
  <!-- Definition comment -->
  <COLLECTION NAME="LedColl">
    <TYPE>Ledger</TYPE>
    <FILTERS>IsDebtors</FILTERS>
    <NATIVEMETHOD>
      <NAME><![CDATA[ClosingBalance]]></NAME>
    </NATIVEMETHOD>
  </COLLECTION>
</TDLMESSAGE>`;
        const nestedAst = parseXmlToAst(validNested);
        expect(nestedAst.errors).toEqual([]);
        expect(nestedAst.definitions).toHaveLength(1);
        expect(nestedAst.definitions[0].complexObjects).toHaveLength(1);
        expect(nestedAst.definitions[0].complexObjects[0].name.text).toBe('NATIVEMETHOD');
        expect(nestedAst.definitions[0].complexObjects[0].attributes[0].name.text).toBe('NAME');

        const malformed = `<TDLMESSAGE><REPORT NAME="Broken"><TITLE>Hi</TITLE></WRONG></TDLMESSAGE>`;
        const malformedAst = parseXmlToAst(malformed);
        expect(malformedAst.errors.length).toBeGreaterThan(0);
        expect(malformedAst.errors[0].code).toBe('XML_PARSE_ERROR');
    });

    it('extracts TALLYMESSAGE objects, actions, LANGUAGENAME fallback names, and nested LIST structures', () => {
        const dataXml = `<ENVELOPE>
  <BODY>
    <DATA>
      <TALLYMESSAGE>
        <VOUCHER ACTION="Alter" OBJVIEW="Accounting Voucher View" VCHTYPE="Sales">
          <NAME>Vch-001</NAME>
          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>Cash</LEDGERNAME>
            <AMOUNT>-500</AMOUNT>
          </ALLLEDGERENTRIES.LIST>
        </VOUCHER>
        <LEDGER ACTION="Create">
          <LANGUAGENAME.LIST>
            <NAME.LIST>
              <NAME>Sundry Debtors</NAME>
            </NAME.LIST>
          </LANGUAGENAME.LIST>
          <PARENT>Current Assets</PARENT>
        </LEDGER>
      </TALLYMESSAGE>
    </DATA>
  </BODY>
</ENVELOPE>`;

        const objects = parseTallyMessageObjects(dataXml);
        expect(objects).toHaveLength(2);

        expect(objects[0].objectType).toBe('VOUCHER');
        expect(objects[0].action).toBe('Alter');
        expect(objects[0].name).toBe('Vch-001');
        expect(objects[0].objView).toBe('Accounting Voucher View');
        expect(objects[0].vchType).toBe('Sales');
        const entriesProp = objects[0].properties.find(p => p.name === 'ALLLEDGERENTRIES.LIST');
        expect(entriesProp?.isList).toBe(true);
        expect(entriesProp?.children).toEqual([
            { name: 'LEDGERNAME', value: 'Cash' },
            { name: 'AMOUNT', value: '-500' }
        ]);

        expect(objects[1].objectType).toBe('LEDGER');
        expect(objects[1].action).toBe('Create');
        expect(objects[1].name).toBe('Sundry Debtors');
    });
});
