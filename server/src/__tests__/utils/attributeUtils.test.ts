/**
 * Unit tests for attributeUtils (getExpectedTypeForMenuItem) across Item, Key Item, Indent,
 * Menu routing, Action parameters, and variable-argument trailing parameters.
 */
import { describe, it, expect } from 'vitest';
import { getExpectedTypeForMenuItem } from '../../utils/attributeUtils';
import { ScopeManager } from '../../semantics/scopeManager';
import { createActionSymbol } from '../harness/testHelpers';

describe('attributeUtils - getExpectedTypeForMenuItem', () => {
    it('returns expected types for Item and Key Item fixed positions and ignores Indent', () => {
        expect(getExpectedTypeForMenuItem('Indent', 0)).toBeUndefined();

        expect(getExpectedTypeForMenuItem('Item', 0)).toBe('String');
        expect(getExpectedTypeForMenuItem('Item', 1)).toBe('Action');

        expect(getExpectedTypeForMenuItem('Key Item', 0)).toBe('String');
        expect(getExpectedTypeForMenuItem('Key Item', 1)).toBe('String');
        expect(getExpectedTypeForMenuItem('Key Item', 2)).toBe('Action');
    });

    it('resolves Menu routing and action parameter RefersTo / DataType metadata', () => {
        const sm = new ScopeManager();
        sm.globalScope.actions.set(
            'display',
            createActionSymbol('Display', [
                { ParameterType: 'ReportName', RefersTo: 'Report' },
                { ParameterType: 'Extra', DataType: 'Logical', IsVariableArgument: true }
            ])
        );

        expect(getExpectedTypeForMenuItem('Item', 2, 'Menu', sm)).toBe('Menu');
        expect(getExpectedTypeForMenuItem('Key Item', 3, 'Menu', sm)).toBe('Menu');
        expect(getExpectedTypeForMenuItem('Item', 3, 'Menu', sm)).toBeUndefined();

        expect(getExpectedTypeForMenuItem('Item', 2, 'Display', sm)).toBe('Report');
        expect(getExpectedTypeForMenuItem('Item', 3, 'Display', sm)).toBe('Logical');
        expect(getExpectedTypeForMenuItem('Item', 4, 'Display', sm)).toBe('Logical');
        expect(getExpectedTypeForMenuItem('Key Item', 3, 'Display', sm)).toBe('Report');
    });
});
