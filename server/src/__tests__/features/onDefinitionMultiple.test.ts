/**
 * Tests for NavigationService.definition with duplicate definitions, modifiers,
 * Use inheritance, and multi-project isolation.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LocationLink, Location } from 'vscode-languageserver';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { populateMetadata } from '../test-setup';
import { normalizeUri } from '../../utils/uri';

function extractUri(loc: Location | LocationLink): string {
    return 'targetUri' in loc ? loc.targetUri : loc.uri;
}

function extractStartLine(loc: Location | LocationLink): number {
    return 'targetRange' in loc ? loc.targetRange.start.line : loc.range.start.line;
}

describe('onDefinition Multiple (Duplicates and Modifiers)', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('should return multiple definition locations for duplicate base definitions and modifiers via NavigationService', async () => {
        const uri1 = normalizeUri('file:///active1.tdl');
        const uri2 = normalizeUri('file:///active2.tdl');
        const modUri1 = normalizeUri('file:///mod1.tdl');
        const modUri2 = normalizeUri('file:///mod2.tdl');
        const callerUri = normalizeUri('file:///caller.tdl');

        harness.runtime.services.documentStateStore.projectRegistry.registerTpjProject(
            normalizeUri('file:///test.tpj'),
            [uri1, uri2, modUri1, modUri2, callerUri]
        );
        harness.runtime.services.includeGraphManager.getProjectNodes = () =>
            new Set([uri1, uri2, modUri1, modUri2, callerUri]);

        harness.simulateOpen(uri1, 'tdl', '[Report: MyReport]\n    Title: "First"');
        harness.simulateOpen(uri2, 'tdl', '[Report: MyReport]\n    Title: "Second"');
        harness.simulateOpen(modUri1, 'tdl', '[#Report: MyReport]\n    Title: "Modified"');
        harness.simulateOpen(modUri2, 'tdl', '[!Report: MyReport]\n    Title: "Optional"');
        const callerDoc = harness.simulateOpen(callerUri, 'tdl', '[Report: Caller]\n    Use: MyReport');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = callerDoc.getText().indexOf('MyReport') + 2;
        const result = await harness.runtime.navigation.definition({
            textDocument: { uri: callerUri },
            position: callerDoc.positionAt(offset)
        });

        expect(Array.isArray(result)).toBe(true);
        const locs = result as (Location | LocationLink)[];
        const uris = locs.map(extractUri).map(normalizeUri);

        // Expect both base duplicates and modifiers returned
        expect(uris).toContain(uri1);
        expect(uris).toContain(uri2);
        expect(uris).toContain(modUri1);
        expect(locs.length).toBeGreaterThanOrEqual(3);
    });

    it('should resolve both base definition and modifier through NavigationService.definition', async () => {
        const uri = normalizeUri('file:///active1.tdl');
        const content = '[Part: MyPart]\n[#Part: MyPart]\n[Form: MyForm]\n    Part: MyPart';
        harness.simulateOpen(uri, 'tdl', content);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.navigation.definition({
            textDocument: { uri },
            position: { line: 3, character: 10 }
        });

        expect(Array.isArray(result)).toBe(true);
        const locs = result as (Location | LocationLink)[];
        expect(locs).toHaveLength(2);
        expect(locs.every(l => normalizeUri(extractUri(l)) === uri)).toBe(true);
        expect(locs.map(extractStartLine).sort((a, b) => a - b)).toEqual([0, 1]);
    });

    it('should navigate strictly to the base definition (line 0) when clicking on a modifier header (line 1)', async () => {
        const uri = normalizeUri('file:///active1.tdl');
        harness.simulateOpen(uri, 'tdl', '[Part: MyPart]\n[#Part: MyPart]');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.navigation.definition({
            textDocument: { uri },
            position: { line: 1, character: 8 }
        });

        expect(Array.isArray(result)).toBe(true);
        const locs = result as (Location | LocationLink)[];
        expect(locs).toHaveLength(1);
        expect(normalizeUri(extractUri(locs[0]))).toBe(uri);
        expect(extractStartLine(locs[0])).toBe(0);
    });

    it('should resolve definitions through Use attribute references with exact line', async () => {
        const uri = normalizeUri('file:///active1.tdl');
        harness.simulateOpen(uri, 'tdl', '[Report: BaseReport]\n[Report: MyReport]\n    Use: BaseReport');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.navigation.definition({
            textDocument: { uri },
            position: { line: 2, character: 9 }
        });

        expect(Array.isArray(result)).toBe(true);
        const locs = result as (Location | LocationLink)[];
        expect(locs).toHaveLength(1);
        expect(normalizeUri(extractUri(locs[0]))).toBe(uri);
        expect(extractStartLine(locs[0])).toBe(0);
    });

    it('does NOT silently resolve definitions across unrelated files when tpj projects are present', async () => {
        const uriA = normalizeUri('file:///active_proj.tdl');
        const uriB = normalizeUri('file:///loose.tdl');

        harness.runtime.services.includeGraphManager.tpjFiles.add(uriA);

        harness.simulateOpen(uriA, 'tdl', '[Line: CollAmtTotalLine]\n    Fields: Long Prompt, CollAmtTotal');
        harness.simulateOpen(uriB, 'tdl', '[Line: NumItemsLine]\n    Use: CollAmtTotalLine');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const result = await harness.runtime.navigation.definition({
            textDocument: { uri: uriB },
            position: { line: 1, character: 9 }
        });

        const locs = Array.isArray(result) ? result : result ? [result] : [];
        expect(locs).toHaveLength(0);
    });
});
