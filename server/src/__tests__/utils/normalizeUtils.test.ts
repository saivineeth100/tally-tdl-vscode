/**
 * Unit tests for normalizeUtils: normalizeTypeName, normalizeXMLTypeName,
 * isIncludeDefinitionType, and stripTdlPrefix.
 */
import { describe, it, expect } from 'vitest';
import {
    normalizeTypeName,
    normalizeXMLTypeName,
    isIncludeDefinitionType,
    stripTdlPrefix
} from '../../utils/normalizeUtils';

describe('normalizeUtils', () => {
    it('normalizes TDL and XML definition/attribute names consistently', () => {
        expect(normalizeTypeName('Set As')).toBe('setas');
        expect(normalizeTypeName('  Key   Item  ')).toBe('keyitem');
        expect(normalizeTypeName('')).toBe('');

        expect(normalizeXMLTypeName('Set As')).toBe('SETAS');
        expect(normalizeXMLTypeName('Import File')).toBe('IMPORTFILE');
        expect(normalizeXMLTypeName('')).toBe('');
    });

    it('detects Include, Import, and @@Include directives', () => {
        expect(isIncludeDefinitionType('Include')).toBe(true);
        expect(isIncludeDefinitionType('IMPORT')).toBe(true);
        expect(isIncludeDefinitionType('@@Include')).toBe(true);
        expect(isIncludeDefinitionType('Report')).toBe(false);
    });

    it('strips all TDL sigil prefixes cleanly', () => {
        expect(stripTdlPrefix('$$StringLength')).toEqual({ prefix: '$$', name: 'StringLength' });
        expect(stripTdlPrefix('##SVCurrentDate')).toEqual({ prefix: '##', name: 'SVCurrentDate' });
        expect(stripTdlPrefix('@@GlobalFormula')).toEqual({ prefix: '@@', name: 'GlobalFormula' });
        expect(stripTdlPrefix('$Amount')).toEqual({ prefix: '$', name: 'Amount' });
        expect(stripTdlPrefix('#MyField')).toEqual({ prefix: '#', name: 'MyField' });
        expect(stripTdlPrefix('@LocalFormula')).toEqual({ prefix: '@', name: 'LocalFormula' });
        expect(stripTdlPrefix('_$ParentProp')).toEqual({ prefix: '_$', name: 'ParentProp' });
        expect(stripTdlPrefix('__$GrandProp')).toEqual({ prefix: '__$', name: 'GrandProp' });
        expect(stripTdlPrefix('PlainIdent')).toEqual({ prefix: '', name: 'PlainIdent' });
        expect(stripTdlPrefix('')).toEqual({ prefix: '', name: '' });
    });
});
