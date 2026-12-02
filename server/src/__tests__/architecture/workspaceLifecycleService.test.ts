/**
 * Architecture tests for WorkspaceLifecycleService: resolveIncludePath folder isolation,
 * initialize/workspaceFolder tracking, watched file changes, and configuration updates.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FileChangeType } from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import * as path from 'path';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { getSettings } from '../../utils/settingsManager';

describe('WorkspaceLifecycleService', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
    });

    afterEach(() => {
        harness.dispose();
    });

    it('resolves includes relative to directory or containing folder without leaking across workspace roots', async () => {
        const ws1Root = path.resolve('/ws_iso_1');
        const ws2Root = path.resolve('/ws_iso_2');
        const entry1 = path.join(ws1Root, 'sub', 'entry.tdl');
        const sibling1 = path.join(ws1Root, 'sub', 'local.tdl');
        const shared1 = path.join(ws1Root, 'shared.tdl');
        const secret2 = path.join(ws2Root, 'secret.tdl');

        harness.files.set(entry1, '[Include: local.tdl]');
        harness.files.set(sibling1, '[Field: LocalF]');
        harness.files.set(shared1, '[Field: SharedF]');
        harness.files.set(secret2, '[Field: SecretF]');

        const wl = harness.runtime.workspaceLifecycle;
        await wl.initialize({
            processId: null,
            rootUri: null,
            capabilities: { workspace: { workspaceFolders: true } },
            workspaceFolders: [
                { uri: URI.file(ws1Root).toString(), name: 'ws1' },
                { uri: URI.file(ws2Root).toString(), name: 'ws2' }
            ]
        });

        expect(wl.hasWorkspaceFolderCapability).toBe(true);
        expect(wl.globalWorkspaceFolders).toHaveLength(2);

        // Same directory resolution
        expect(harness.files.canonicalize(wl.resolveIncludePath(entry1, 'local.tdl') || '')).toBe(harness.files.canonicalize(sibling1));
        // Containing workspace folder root resolution
        expect(harness.files.canonicalize(wl.resolveIncludePath(entry1, 'shared.tdl') || '')).toBe(harness.files.canonicalize(shared1));
        // Cross-workspace leakage blocked
        expect(wl.resolveIncludePath(entry1, 'secret.tdl')).toBeNull();
    });

    it('updates settings on configuration change and removes deleted watched files from state', async () => {
        const wl = harness.runtime.workspaceLifecycle;
        const folderPath = path.resolve('/ws_cfg');
        const folderUri = URI.file(folderPath).toString();
        const filePath = path.join(folderPath, 'watched.tdl');
        const fileUri = URI.file(filePath).toString();

        await wl.initialize({
            processId: null,
            rootUri: null,
            capabilities: { workspace: { workspaceFolders: true } },
            workspaceFolders: [{ uri: folderUri, name: 'ws_cfg' }]
        });

        await wl.onDidChangeConfiguration({
            settings: {
                tallyTDL: {
                    targetVersion: '7.0',
                    diagnostics: { hideWarnings: true }
                }
            }
        });
        expect(getSettings().diagnostics?.hideWarnings).toBe(true);

        harness.files.set(filePath, '[Report: WatchedRpt]');
        await harness.runtime.services.workspaceScanner.indexFile(filePath);
        expect(harness.runtime.services.documentStateStore.get(fileUri)).toBeDefined();

        wl.onDidChangeWatchedFiles({
            changes: [{ uri: fileUri, type: FileChangeType.Deleted }]
        });
        expect(harness.runtime.services.documentStateStore.get(fileUri)).toBeUndefined();
    });
});
