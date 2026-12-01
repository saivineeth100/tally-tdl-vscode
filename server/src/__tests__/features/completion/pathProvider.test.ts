/**
 * Unit tests for Include / Import / @@Include file path completion via InMemoryFileAccess.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { ensureBaseTdlLoaded, populateMetadata } from '../../test-setup';
import { provideFilePathCompletions } from '../../../features/completion/providers/pathProvider';

describe('Path Completion Provider (Include / Import / @@Include)', () => {
    beforeAll(async () => {
        await ensureBaseTdlLoaded();
    }, 60000);

    it('completes workspace TDL files across [Include:], [Import:], and [@@Include:] while excluding self', async () => {
        const harness = new ServerTestHarness();
        populateMetadata(harness);

        harness.files.set('/ws/main.tdl', '[Include: ');
        harness.files.set('/ws/helpers/utils.tdl', '[Function: Helper]');
        harness.files.set('/ws/reports/sales.txt', '[Report: Sales]');
        harness.files.set('/ws/ignore.exe', 'binary');

        const mainUri = 'file:///ws/main.tdl';
        const items = await provideFilePathCompletions(mainUri, '', ['/ws'], harness.files);
        const labels = items.map(i => i.label);

        expect(labels).toContain('utils.tdl');
        expect(labels).toContain('sales.txt');
        expect(labels).not.toContain('main.tdl');
        expect(labels).not.toContain('ignore.exe');

        // Verify LSP completion integration on [@@Include:
        const incTdl = '[@@Include: util';
        const doc = harness.simulateOpen(mainUri, 'tdl', incTdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = incTdl.length;
        harness.runtime.workspaceLifecycle.globalWorkspaceFolders = ['/ws'];
        const completionList = await harness.runtime.completion.complete({
            textDocument: { uri: mainUri },
            position: doc.positionAt(offset),
        });

        expect(completionList.items.some(i => i.label === 'utils.tdl')).toBe(true);
        harness.dispose();
    });

    it('enforces maxItems cap and handles missing directories safely', async () => {
        const harness = new ServerTestHarness();
        for (let i = 0; i < 15; i++) {
            harness.files.set(`/ws/f${i}.tdl`, `[Report: R${i}]`);
        }
        const capped = await provideFilePathCompletions('file:///ws/entry.tdl', '', ['/ws'], harness.files, 5);
        expect(capped).toHaveLength(5);

        const empty = await provideFilePathCompletions('file:///missing_dir/a.tdl', '', ['/nonexistent'], harness.files);
        expect(empty).toEqual([]);
        harness.dispose();
    });
});
