/**
 * Unit tests for multi-format TDL label parsing, stepping, comparison, and step inference.
 */
import { describe, it, expect } from 'vitest';
import {
    compareLabels,
    decrementLabel,
    incrementLabel,
    inferNumericStep,
    matchesSequencePattern,
    parseLabel,
} from '../../utils/labelUtils';

describe('labelUtils', () => {
    describe('incrementLabel', () => {
        it('should increment purely numeric labels with padding', () => {
            expect(incrementLabel('001')).toBe('002');
            expect(incrementLabel('099')).toBe('100');
            expect(incrementLabel('009')).toBe('010');
            expect(incrementLabel('1')).toBe('2');
            expect(incrementLabel('99')).toBe('100');
        });

        it('should increment alphabetic labels', () => {
            expect(incrementLabel('aa')).toBe('ab');
            expect(incrementLabel('az')).toBe('ba');
            expect(incrementLabel('zz')).toBe('aaa');
            expect(incrementLabel('A')).toBe('B');
            expect(incrementLabel('Z')).toBe('AA');
            expect(incrementLabel('aZ')).toBe('bA'); // Mixed casing: Z->A with carry, a->b
        });

        it('should increment alphanumeric labels', () => {
            expect(incrementLabel('abc99')).toBe('abc100');
            expect(incrementLabel('Step05')).toBe('Step06');
            expect(incrementLabel('X099')).toBe('X100');
        });
    });
    describe('decrementLabel', () => {
        it('should decrement purely numeric labels with padding', () => {
            expect(decrementLabel('002')).toBe('001');
            expect(decrementLabel('100')).toBe('99');
            expect(decrementLabel('010')).toBe('009');
            expect(decrementLabel('2')).toBe('1');
            expect(decrementLabel('000')).toBe(null); // Assuming decrementing 0 is not allowed
        });

        it('should decrement alphabetic labels', () => {
            expect(decrementLabel('ab')).toBe('aa');
            expect(decrementLabel('ba')).toBe('az');
            expect(decrementLabel('aaa')).toBe('zz');
            expect(decrementLabel('B')).toBe('A');
            expect(decrementLabel('AA')).toBe('Z');
            expect(decrementLabel('bA')).toBe('aZ');
            expect(decrementLabel('a')).toBe(null);
            expect(decrementLabel('A')).toBe(null);
        });

        it('should decrement alphanumeric labels', () => {
            expect(decrementLabel('abc100')).toBe('abc99');
            expect(decrementLabel('Step06')).toBe('Step05');
            expect(decrementLabel('X100')).toBe('X99');
            expect(decrementLabel('X000')).toBe(null);
        });
    });

    describe('matchesSequencePattern', () => {
        it('should match numeric patterns', () => {
            expect(matchesSequencePattern('001', '005')).toBe(true);
            expect(matchesSequencePattern('1', '2')).toBe(true);
        });

        it('should match alphanumeric patterns', () => {
            expect(matchesSequencePattern('abc1', 'abc2')).toBe(true);
            expect(matchesSequencePattern('Step05', 'Step06')).toBe(true);
            expect(matchesSequencePattern('abc1', 'xyz2')).toBe(false);
        });

        it('should match alphabetic patterns', () => {
            expect(matchesSequencePattern('aa', 'ab')).toBe(true);
            expect(matchesSequencePattern('a', 'z')).toBe(true);
        });

        it('should match numeric-alpha insertion labels with same numeric prefix', () => {
            expect(matchesSequencePattern('18A', '18B')).toBe(true);
            expect(matchesSequencePattern('18A', '19A')).toBe(false);
            expect(matchesSequencePattern('18', '18A')).toBe(false);
        });
    });

    describe('parseLabel & multi-format stepping/comparison/inference', () => {
        it('parses numeric, alpha, alphaNumeric, and numericAlpha labels', () => {
            expect(parseLabel('010')?.kind).toBe('numeric');
            expect(parseLabel('A01')?.kind).toBe('alphaNumeric');
            expect(parseLabel('18A')).toMatchObject({ kind: 'numericAlpha', numValue: 18, suffix: 'A' });
            expect(parseLabel('ab')?.kind).toBe('alpha');
            expect(parseLabel('!bad')?.kind).toBeUndefined();
        });

        it('supports custom numeric, alphabetic, and numericAlpha step increments/decrements', () => {
            expect(incrementLabel('00', 10)).toBe('10');
            expect(incrementLabel('10', 10)).toBe('20');
            expect(incrementLabel('005', 5)).toBe('010');
            expect(incrementLabel('A05', 5)).toBe('A10');
            expect(incrementLabel('18A')).toBe('18B');
            expect(incrementLabel('10a')).toBe('10b');
            expect(incrementLabel('18Z')).toBe('18AA');

            expect(decrementLabel('20', 10)).toBe('10');
            expect(decrementLabel('10', 10)).toBe('0');
            expect(decrementLabel('05', 10)).toBe(null);
            expect(decrementLabel('18B')).toBe('18A');
            expect(decrementLabel('18A')).toBe(null);
        });

        it('compares labels across numeric, insertion numericAlpha, alphaNumeric, and alpha', () => {
            expect(compareLabels('00', '10')!).toBeLessThan(0);
            expect(compareLabels('18', '18A')!).toBeLessThan(0);
            expect(compareLabels('18A', '18B')!).toBeLessThan(0);
            expect(compareLabels('18A', '19')!).toBeLessThan(0);
            expect(compareLabels('20', '18A')!).toBeGreaterThan(0);
            expect(compareLabels('z', 'aa')!).toBeLessThan(0);
            expect(compareLabels('A01', 'A05')!).toBeLessThan(0);
            expect(compareLabels('A01', 'B01')).toBe(null);
        });

        it('infers consistent positive numeric step sizes', () => {
            expect(inferNumericStep('00', '10')).toBe(10);
            expect(inferNumericStep('10', '15')).toBe(5);
            expect(inferNumericStep('001', '002')).toBe(1);
            expect(inferNumericStep('A10', 'A20')).toBe(10);
            expect(inferNumericStep('20', '10')).toBe(null);
            expect(inferNumericStep('18', '18A')).toBe(null);
        });
    });
});
