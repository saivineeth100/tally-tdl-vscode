import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServerTestHarness } from '../harness/serverTestHarness';

describe('Active URIs IPC', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        vi.spyOn(harness.client, 'notify');
    });

    it('should correctly notify the client with the list of active URIs', () => {
        const stateStore = harness.runtime.services.documentStateStore;
        const scopeMgr1 = stateStore.getScopeManager('file:///active1.tdl');
        const scopeMgr2 = stateStore.getScopeManager('file:///active2.tdl');

        // Set up active files by making them open
        stateStore.setOpen('file:///active1.tdl', {} as any);
        stateStore.setOpen('file:///active2.tdl', {} as any);

        scopeMgr1.fileMap.set('file:///active1.tdl', {} as any);
        scopeMgr2.fileMap.set('file:///active2.tdl', {} as any);

        // Call the notification method
        harness.runtime.services.includeGraphManager.notifyActiveUrisChanged();

        // Verify the clientGateway.notify was called with the correct payload
        expect(harness.client.notify).toHaveBeenCalledWith('tdl/activeUrisChanged', {
            activeUris: expect.arrayContaining(['file:///active1.tdl', 'file:///active2.tdl'])
        });
    });
});
