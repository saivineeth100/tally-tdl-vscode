/**
 * Tests for XML-to-AST adapter parsing of TDLMESSAGE definitions, raw definition snippets,
 * SYSTEM definitions without NAME, envelope wrapper traversal, and modifier XML attributes.
 */
import { describe, it, expect } from 'vitest';
import { parseXmlToAst } from '../../../core/xml/xmlAdapter';
import { IdentifierNode, SyntaxKind } from '../../../core/ast/ast';

describe('XML Adapter Parsing Tests', () => {
    it('Parses definitions properly when wrapped in TDLMESSAGE', () => {
        const xmlContent = `
<TDL>
  <TDLMESSAGE>
    <FORM NAME="MyForm">
      <PARTS>MyPart</PARTS>
    </FORM>
  </TDLMESSAGE>
</TDL>`;
        const ast = parseXmlToAst(xmlContent);

        expect(ast.definitions).toHaveLength(1);
        const formDef = ast.definitions[0];

        expect(formDef.type.text).toBe('FORM');
        expect(formDef.name?.text).toBe('MyForm');
        expect(formDef.attributes).toHaveLength(1);

        const partAttr = formDef.attributes[0];
        expect(partAttr.name.text).toBe('PARTS');
        expect(partAttr.value).toHaveLength(1);
        expect(partAttr.value[0].kind).toBe(SyntaxKind.Identifier);
        expect((partAttr.value[0] as IdentifierNode).text).toBe('MyPart');
    });

    it('Parses definitions properly when NOT wrapped in TDLMESSAGE (raw tags)', () => {
        const xmlContent = `
<PART NAME="Simple TB Part" ISMODIFY="No" ISFIXED="No">
   <LINES>Simple TB Title, Simple TB Details</LINES>
   <REPEAT>Simple TB Details : Simple TB Ledgers</REPEAT>
</PART>`;

        const ast = parseXmlToAst(xmlContent);

        expect(ast.definitions).toHaveLength(1);
        const partDef = ast.definitions[0];

        expect(partDef.type.text).toBe('PART');
        expect(partDef.name?.text).toBe('Simple TB Part');
        expect(partDef.attributes).toHaveLength(2);

        const linesAttr = partDef.attributes[0];
        expect(linesAttr.name.text).toBe('LINES');
        expect(linesAttr.value).toHaveLength(2);

        const repeatAttr = partDef.attributes[1];
        expect(repeatAttr.name.text).toBe('REPEAT');
        expect(repeatAttr.value).toHaveLength(2);
        expect((repeatAttr.value[0] as IdentifierNode).text).toBe('Simple TB Details');
        expect((repeatAttr.value[1] as IdentifierNode).text).toBe('Simple TB Ledgers');
    });

    it('Parses definitions based on known definition types without NAME attribute', () => {
        const xmlContent = `
<SYSTEM>
  <VARIABLE>MyVar : String</VARIABLE>
</SYSTEM>`;

        const ast = parseXmlToAst(xmlContent);

        expect(ast.definitions).toHaveLength(1);
        const sysDef = ast.definitions[0];

        expect(sysDef.type.text).toBe('SYSTEM');
        expect(sysDef.name).toBeUndefined();

        expect(sysDef.attributes).toHaveLength(1);
        expect(sysDef.attributes[0].name.text).toBe('VARIABLE');
    });

    it('Safely ignores wrapper tags outside TDLMESSAGE', () => {
        const xmlContent = `
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Export Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <DATA>
      <TALLYMESSAGE>
         <FORM NAME="Hello"></FORM>
      </TALLYMESSAGE>
    </DATA>
  </BODY>
</ENVELOPE>`;

        const ast = parseXmlToAst(xmlContent);

        expect(ast.definitions).toHaveLength(1);
        expect(ast.definitions[0].type.text).toBe('FORM');
        expect(ast.definitions[0].name?.text).toBe('Hello');
    });

    it('Maps XML definition attributes to AST definition modifiers correctly', () => {
        const xmlContent = `
<TDL>
  <TDLMESSAGE>
    <FORM NAME="ModifyForm" ISMODIFY="Yes"></FORM>
    <PART NAME="OptionPart" ISOPTION="Yes"></PART>
    <LINE NAME="InitLine" ISINITIALIZE="Yes"></LINE>
    <FIELD NAME="NormalField" ISMODIFY="No"></FIELD>
  </TDLMESSAGE>
</TDL>`;

        const ast = parseXmlToAst(xmlContent);
        expect(ast.definitions).toHaveLength(4);

        // ISMODIFY="Yes" -> # (Modify)
        expect(ast.definitions[0].name?.text).toBe('ModifyForm');
        expect(ast.definitions[0].modifier?.Text).toBe('#');

        // ISOPTION="Yes" -> ! (Optional)
        expect(ast.definitions[1].name?.text).toBe('OptionPart');
        expect(ast.definitions[1].modifier?.Text).toBe('!');

        // ISINITIALIZE="Yes" -> * (Re-initialize)
        expect(ast.definitions[2].name?.text).toBe('InitLine');
        expect(ast.definitions[2].modifier?.Text).toBe('*');

        // ISMODIFY="No" -> no modifier
        expect(ast.definitions[3].name?.text).toBe('NormalField');
        expect(ast.definitions[3].modifier).toBeUndefined();
    });
});
