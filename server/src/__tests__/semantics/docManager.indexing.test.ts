/**
 * Tests for DocumentStateStore precedence between open and indexed document states.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Parser } from '../../core/parser/parser';
import { ServerTestHarness } from '../harness/serverTestHarness';

describe('DocumentStateStore indexed document state', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
    });

    afterEach(() => {
        harness.dispose();
    });

    it('get() returns open doc state first', () => {
        const uri = 'file:///test.tdl';
        const openState = { sourceFile: new Parser('').parse(), diagnostics: [] };
        const indexedState = { sourceFile: new Parser('[Report: R]').parse(), diagnostics: [] };

        harness.runtime.services.documentStateStore.setOpen(uri, openState);
        harness.runtime.services.documentStateStore.setIndexed(uri, indexedState);

        expect(harness.runtime.services.documentStateStore.get(uri)).toBe(openState);
        expect(harness.runtime.services.documentStateStore.getOpen(uri)).toBe(openState);
    });

    it('get() returns indexed doc state if not open', () => {
        const uri = 'file:///test.tdl';
        const indexedState = { sourceFile: new Parser('[Report: R]').parse(), diagnostics: [] };

        harness.runtime.services.documentStateStore.setIndexed(uri, indexedState);

        expect(harness.runtime.services.documentStateStore.get(uri)).toBe(indexedState);
        expect(harness.runtime.services.documentStateStore.getIndexed(uri)).toBe(indexedState);
        expect(harness.runtime.services.documentStateStore.getOpen(uri)).toBeUndefined();
    });

    it('deleteOpen() removes only open state', () => {
        const uri = 'file:///test.tdl';
        const openState = { sourceFile: new Parser('').parse(), diagnostics: [] };
        const indexedState = { sourceFile: new Parser('[Report: R]').parse(), diagnostics: [] };

        harness.runtime.services.documentStateStore.setOpen(uri, openState);
        harness.runtime.services.documentStateStore.setIndexed(uri, indexedState);

        harness.runtime.services.documentStateStore.deleteOpen(uri);

        expect(harness.runtime.services.documentStateStore.getOpen(uri)).toBeUndefined();
        expect(harness.runtime.services.documentStateStore.get(uri)).toBe(indexedState);
    });

    it('deleteIndexed() removes only indexed state', () => {
        const uri = 'file:///test.tdl';
        const openState = { sourceFile: new Parser('').parse(), diagnostics: [] };
        const indexedState = { sourceFile: new Parser('[Report: R]').parse(), diagnostics: [] };

        harness.runtime.services.documentStateStore.setOpen(uri, openState);
        harness.runtime.services.documentStateStore.setIndexed(uri, indexedState);

        harness.runtime.services.documentStateStore.deleteIndexed(uri);

        expect(harness.runtime.services.documentStateStore.getIndexed(uri)).toBeUndefined();
        expect(harness.runtime.services.documentStateStore.get(uri)).toBe(openState);
    });
});
