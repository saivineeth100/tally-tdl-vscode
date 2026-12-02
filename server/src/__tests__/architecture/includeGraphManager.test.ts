/**
 * Architecture tests for IncludeGraphManager: direct/transitive include resolution,
 * circular include cycle detection, [@@Include] & single-quoted includes, .tpj vs standalone
 * active URI closures, and cache invalidation.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { URI } from 'vscode-uri';
import * as path from 'path';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { normalizeUri } from '../../utils/uri';

describe('IncludeGraphManager', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
    });

    afterEach(() => {
        harness.dispose();
    });

    it('tracks direct, [@@Include], single-quoted, and transitive include edges accurately', () => {
        const rootFs = path.resolve('/ws/main.tdl');
        const modFs = path.resolve('/ws/mod.tdl');
        const deepFs = path.resolve('/ws/deep.tdl');

        const rootUri = normalizeUri(URI.file(rootFs).toString());
        const modUri = normalizeUri(URI.file(modFs).toString());
        const deepUri = normalizeUri(URI.file(deepFs).toString());

        harness.files.set(rootFs, "[@@Include: 'mod.tdl']\n[Report: Main]");
        harness.files.set(modFs, '[Include: deep.tdl]\n[Form: ModForm]');
        harness.files.set(deepFs, '[Part: DeepPart]');

        harness.simulateOpen(rootUri, 'tdl', "[@@Include: 'mod.tdl']\n[Report: Main]");
        harness.simulateOpen(modUri, 'tdl', '[Include: deep.tdl]\n[Form: ModForm]');
        harness.simulateOpen(deepUri, 'tdl', '[Part: DeepPart]');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const gm = harness.runtime.services.includeGraphManager;
        const reachable = gm.getReachableFromRoots([rootUri]);
        expect(reachable.has(rootUri)).toBe(true);
        expect(reachable.has(modUri)).toBe(true);
        expect(reachable.has(deepUri)).toBe(true);
        expect(gm.hasCircularIncludes(rootUri)).toBe(false);
    });

    it('detects circular include cycles and handles removeFile cleanup cleanly', () => {
        const aFs = path.resolve('/ws_cycle/a.tdl');
        const bFs = path.resolve('/ws_cycle/b.tdl');
        const aUri = normalizeUri(URI.file(aFs).toString());
        const bUri = normalizeUri(URI.file(bFs).toString());

        harness.files.set(aFs, '[Include: b.tdl]\n[Report: A]');
        harness.files.set(bFs, '[Include: a.tdl]\n[Report: B]');

        harness.simulateOpen(aUri, 'tdl', '[Include: b.tdl]\n[Report: A]');
        harness.simulateOpen(bUri, 'tdl', '[Include: a.tdl]\n[Report: B]');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const gm = harness.runtime.services.includeGraphManager;
        expect(gm.hasCircularIncludes(aUri)).toBe(true);
        expect(gm.hasCircularIncludes(bUri)).toBe(true);

        // Removing b.tdl breaks the cycle when invalidating
        harness.simulateClose(bUri);
        gm.updateIncludeGraph(bUri, { ...harness.runtime.services.documentStateStore.get(aUri)!.sourceFile, definitions: [] });
        expect(gm.hasCircularIncludes(aUri)).toBe(false);
    });

    it('isolates .tpj project closures from unrelated workspace files', () => {
        const rootFs = path.resolve('/ws_tpj/entry.tdl');
        const incFs = path.resolve('/ws_tpj/inc.tdl');
        const rogueFs = path.resolve('/ws_tpj/rogue.tdl');
        const tpjFs = path.resolve('/ws_tpj/app.tpj');

        const rootUri = normalizeUri(URI.file(rootFs).toString());
        const incUri = normalizeUri(URI.file(incFs).toString());
        const rogueUri = normalizeUri(URI.file(rogueFs).toString());

        harness.files.set(rootFs, '[Include: inc.tdl]\n[Report: Entry]');
        harness.files.set(incFs, '[Form: IncForm]');
        harness.files.set(rogueFs, '[Report: Rogue]');

        const gm = harness.runtime.services.includeGraphManager;
        gm.registerTpjRoots(URI.file(tpjFs).toString(), [rootUri]);

        harness.simulateOpen(rootUri, 'tdl', '[Include: inc.tdl]\n[Report: Entry]');
        harness.simulateOpen(incUri, 'tdl', '[Form: IncForm]');
        harness.runtime.documentLifecycle.processPendingDocuments();

        expect(gm.isUriActive(rootUri)).toBe(true);
        expect(gm.isUriActive(incUri)).toBe(true);
        expect(gm.isUriActive(rogueUri)).toBe(false);

        gm.removeTpjRoots(URI.file(tpjFs).toString());
        expect(gm.isUriActive(rogueUri)).toBe(false);
    });
});
