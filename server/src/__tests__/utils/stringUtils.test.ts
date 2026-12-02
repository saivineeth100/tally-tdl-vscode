/**
 * Unit tests for stringUtils: Levenshtein edit distance and closest candidate matching.
 */
import { describe, it, expect } from 'vitest';
import { levenshteinDistance, findClosestMatch } from '../../utils/stringUtils';

describe('stringUtils', () => {
    it('computes exact Levenshtein distances', () => {
        expect(levenshteinDistance('', '')).toBe(0);
        expect(levenshteinDistance('abc', '')).toBe(3);
        expect(levenshteinDistance('Title', 'Title')).toBe(0);
        expect(levenshteinDistance('Titl', 'Title')).toBe(1);
        expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
    });

    it('finds closest case-insensitive match within maxDistance threshold', () => {
        const candidates = ['Title', 'Form', 'Variable', 'Set As'];
        expect(findClosestMatch('titl', candidates)).toBe('Title');
        expect(findClosestMatch('Variabl', candidates)).toBe('Variable');
        expect(findClosestMatch('CompletelyDifferentIdentifier', candidates, 3)).toBeNull();
    });
});
