/**
 * Tests for XML completion context detection (detectXmlCompletionContext)
 * across Tally XML envelopes, primary schemas, nested collections, and tag attributes.
 */
import { describe, it, expect } from 'vitest';
import { detectXmlCompletionContext } from '../../../features/completion';

describe('XML Completion Context Detection', () => {
    it('should detect schema_type context inside TALLYMESSAGE', () => {
        const xml = `<ENVELOPE>
                <BODY>
                    <TALLYMESSAGE>
                        <
                    </TALLYMESSAGE>
                </BODY>
            </ENVELOPE>`;

        const offset = xml.indexOf('<', xml.indexOf('<TALLYMESSAGE>') + 10) + 1;
        const context = detectXmlCompletionContext(xml, offset, undefined);

        expect(context.type).toBe('schema_type');
        expect(context.hasModifier).toBe(false);
    });

    it('should detect xml_schema_attribute context for primary schema tags', () => {
        const xml = `<ENVELOPE>
                <BODY>
                    <TALLYMESSAGE>
                        <VOUCHER>
                            <
                        </VOUCHER>
                    </TALLYMESSAGE>
                </BODY>
            </ENVELOPE>`;

        const offset = xml.indexOf('<', xml.indexOf('<VOUCHER>') + 5) + 1;
        const context = detectXmlCompletionContext(xml, offset, undefined);

        expect(context.type).toBe('xml_schema_attribute');
        expect(context.tagPath).toEqual(['ENVELOPE', 'BODY', 'TALLYMESSAGE', 'VOUCHER']);
    });

    it('should detect deeply nested xml_schema_attribute context', () => {
        const xml = `<TALLYMESSAGE>
                <VOUCHER>
                    <ALLLEDGERENTRIES.LIST>
                        <
                    </ALLLEDGERENTRIES.LIST>
                </VOUCHER>
            </TALLYMESSAGE>`;

        const offset = xml.indexOf('<', xml.indexOf('<ALLLEDGERENTRIES.LIST>') + 10) + 1;
        const context = detectXmlCompletionContext(xml, offset, undefined);

        expect(context.type).toBe('xml_schema_attribute');
        expect(context.tagPath).toEqual(['TALLYMESSAGE', 'VOUCHER', 'ALLLEDGERENTRIES.LIST']);
    });

    describe('Attributes', () => {
        it('detects attribute value context for tag body content', () => {
            const xml = `<ENVELOPE><BODY><TALLYMESSAGE><VOUCHER><PARTYLEDGERNAME>Cash`;
            const offset = xml.indexOf('Cash') + 4;

            const context = detectXmlCompletionContext(xml, offset, undefined);

            expect(context.type).toBe('attribute_value');
            expect(context.tagPath).toEqual(['ENVELOPE', 'BODY', 'TALLYMESSAGE', 'VOUCHER', 'PARTYLEDGERNAME']);
            expect(context.attributeName).toBe('PARTYLEDGERNAME');
        });

        it('detects xml_schema_attribute context for XML attribute value quotes', () => {
            const xml = `<TALLYMESSAGE><VOUCHER><ALLLEDGERENTRIES.LIST ISDEEMEDPOSITIVE="`;
            const context = detectXmlCompletionContext(xml, xml.length, undefined);

            expect(context.type).toBe('xml_schema_attribute');
            expect(context.tagPath).toEqual(['TALLYMESSAGE', 'VOUCHER']);
        });

        it('handles incomplete tags', () => {
            const xml = `<VOUCHER><PARTYLEDGERNAME>Cash</PARTYLEDGERNAME><`;
            const context = detectXmlCompletionContext(xml, xml.length, undefined);

            expect(context.type).toBe('xml_schema_attribute');
            expect(context.tagPath).toEqual(['VOUCHER']);
        });
    });
});
