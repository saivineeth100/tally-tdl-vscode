/**
 * Tests for the `tdl/activeUrisChanged` IPC notification dispatched when active open documents change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { normalizeUri } from '../../utils/uri';

describe('Active URIs IPC', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        vi.spyOn(harness.client, 'notify');
    });

    afterEach(() => {
        harness.dispose();
    });

    it('should correctly notify the client with the list of active URIs', () => {
        const uri1 = normalizeUri('file:///active1.tdl');
        const uri2 = normalizeUri('file:///active2.tdl');

        harness.simulateOpen(uri1, 'tdl', '[Report: ActiveReport1]');
        harness.simulateOpen(uri2, 'tdl', '[Report: ActiveReport2]');
        harness.runtime.documentLifecycle.processPendingDocuments();

        harness.runtime.services.includeGraphManager.notifyActiveUrisChanged();

        expect(harness.client.notify).toHaveBeenCalledWith('tdl/activeUrisChanged', {
            activeUris: expect.arrayContaining([uri1, uri2])
        });
    });
});
