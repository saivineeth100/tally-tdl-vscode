/**
 * Tests for multi-word identifier reference range resolution in findReferenceAtOffset.
 * Verifies exact start/end offsets across every word of multi-word symbol names.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../core/parser/parser';
import { findReferenceAtOffset } from '../../features/definition';

describe('Definition Range & Multi-word Support', () => {
    it('should return exact start and end range for multi-word collection name from either word', () => {
        const tdl = `
[Collection: My Collection]
    Title: "Test"

[Report: My Report]
    Collection: My Collection
        `;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();

        const refOffsetStr = 'Collection: My Collection';
        const refStart = tdl.lastIndexOf(refOffsetStr) + 'Collection: '.length;
        const refEnd = refStart + 'My Collection'.length;

        // Clicking on "My"
        const refMy = findReferenceAtOffset(sourceFile, refStart + 1, tdl);
        expect(refMy).toBeDefined();
        expect(refMy?.name).toBe('My Collection');
        expect(refMy?.expectedType).toBe('Collection');
        expect(refMy?.start).toBe(refStart);
        expect(refMy?.end).toBe(refEnd);

        // Clicking on "Collection"
        const refColl = findReferenceAtOffset(sourceFile, refStart + 5, tdl);
        expect(refColl).toBeDefined();
        expect(refColl?.name).toBe('My Collection');
        expect(refColl?.expectedType).toBe('Collection');
        expect(refColl?.start).toBe(refStart);
        expect(refColl?.end).toBe(refEnd);
    });

    it('should return exact start and end range for multi-word field name in Use attribute', () => {
        const tdl = `
[Field: BankDet VCH NarrWOChqDet]
    Use         : VCH Narration
    Storage     : NarrWOCh
        `;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();

        const refOffsetStr = 'Use         : VCH Narration';
        const refStart = tdl.lastIndexOf(refOffsetStr) + 'Use         : '.length;
        const refEnd = refStart + 'VCH Narration'.length;

        // Clicking on "VCH"
        const refVCH = findReferenceAtOffset(sourceFile, refStart + 1, tdl);
        expect(refVCH).toBeDefined();
        expect(refVCH?.name).toBe('VCH Narration');
        expect(refVCH?.expectedType).toBe('Field');
        expect(refVCH?.start).toBe(refStart);
        expect(refVCH?.end).toBe(refEnd);

        // Clicking on "Narration"
        const refNarr = findReferenceAtOffset(sourceFile, refStart + 5, tdl);
        expect(refNarr).toBeDefined();
        expect(refNarr?.name).toBe('VCH Narration');
        expect(refNarr?.expectedType).toBe('Field');
        expect(refNarr?.start).toBe(refStart);
        expect(refNarr?.end).toBe(refEnd);
    });
});
