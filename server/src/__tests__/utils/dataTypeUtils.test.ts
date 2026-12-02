/**
 * Unit tests for dataTypeUtils covering all primary TDL data types, subtypes, formats, and alias keys.
 */
import { describe, it, expect } from 'vitest';
import { TDL_DATATYPES, getDataTypeSpec, isValidDataType } from '../../utils/dataTypeUtils';

describe('dataTypeUtils', () => {
    it('recognizes all standard TDL data types including space/compact variants', () => {
        const expectedTypes = [
            'Amount',
            'Quantity',
            'Rate',
            'Rate of Exchange',
            'Due Date',
            'Number',
            'Date',
            'DateTime',
            'Time',
            'Duration',
            'Logical',
            'String',
            'Normal'
        ];
        for (const t of expectedTypes) {
            expect(isValidDataType(t)).toBe(true);
            expect(getDataTypeSpec(t)).toBeDefined();
        }
        expect(isValidDataType('DueDate')).toBe(true);
        expect(isValidDataType('RateOfExchange')).toBe(true);
        expect(isValidDataType('NonExistentType')).toBe(false);
    });

    it('provides expected subTypes and formats for structured data types', () => {
        expect(getDataTypeSpec('Amount')?.subTypes).toContain('DrCr');
        expect(getDataTypeSpec('Amount')?.formats).toContain('Currency');
        expect(getDataTypeSpec('Quantity')?.subTypes).toContain('Alternate Units');
        expect(getDataTypeSpec('Rate')?.subTypes).toContain('Price');
        expect(getDataTypeSpec('DateTime')?.subTypes).toEqual(['Date', 'Time']);
        expect(getDataTypeSpec('Logical')?.formats).toContain('Yes');
        expect(getDataTypeSpec('Number')?.subTypes).toBeUndefined();
        expect(Object.keys(TDL_DATATYPES).length).toBeGreaterThanOrEqual(13);
    });
});
