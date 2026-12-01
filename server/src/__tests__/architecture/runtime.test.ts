import { describe, it, expect, vi } from 'vitest';
import type { Connection, InitializeParams, InitializeResult, ServerRequestHandler, WorkspaceFoldersChangeEvent, NotificationHandler } from 'vscode-languageserver/node';
import { getServerCapabilities } from '../../protocol/capabilities';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { registerLspHandlers } from '../../runtime/registerLspHandlers';

describe('Runtime and Capabilities', () => {
    it('constructs runtime and harness without a VS Code instance', () => {
        const harness = new ServerTestHarness();
        expect(harness.runtime).toBeDefined();
        
        // This ensures the test doesn't crash trying to connect to LSP
        expect(() => harness.dispose()).not.toThrow();
    });

    it('returns the expected stable capabilities', () => {
        const capabilities = getServerCapabilities();
        expect(capabilities.textDocumentSync).toBe(2); // Incremental
        expect(capabilities.completionProvider?.resolveProvider).toBe(true);
        expect(capabilities.workspace?.workspaceFolders?.supported).toBe(true);
        // The snapshot proves it doesn't change unexpectedly over time
        expect(capabilities).toMatchSnapshot();
    });

    it('registers workspace folder change listener only after initialized handshake', async () => {
        const harness = new ServerTestHarness();
        vi.spyOn(harness.runtime.workspaceLifecycle, 'loadMetadata').mockResolvedValue(undefined);
        let clientSupported = false;
        let onInitHandler: ServerRequestHandler<InitializeParams, InitializeResult, never, void> | undefined;
        let onInitializedHandler: NotificationHandler<Record<string, never>> | undefined;
        let onFoldersChanged: NotificationHandler<WorkspaceFoldersChangeEvent> | undefined;

        const noop = vi.fn();
        const connectionMock = {
            onInitialize: (handler: ServerRequestHandler<InitializeParams, InitializeResult, never, void>) => {
                onInitHandler = handler;
            },
            onInitialized: (handler: NotificationHandler<Record<string, never>>) => {
                onInitializedHandler = handler;
            },
            onDidChangeWatchedFiles: noop,
            onDidChangeConfiguration: noop,
            onDocumentSymbol: noop,
            onHover: noop,
            onFoldingRanges: noop,
            onSignatureHelp: noop,
            onCodeLens: noop,
            onCodeLensResolve: noop,
            onDocumentFormatting: noop,
            onDocumentOnTypeFormatting: noop,
            onDocumentLinks: noop,
            onCodeAction: noop,
            onDefinition: noop,
            onRenameRequest: noop,
            onPrepareRename: noop,
            onReferences: noop,
            onWorkspaceSymbol: noop,
            onDocumentHighlight: noop,
            onCompletion: noop,
            onCompletionResolve: noop,
            onRequest: noop,
            onNotification: noop,
            languages: {
                inlayHint: { on: noop },
                semanticTokens: { on: noop, onDelta: noop }
            },
            workspace: {
                get onDidChangeWorkspaceFolders() {
                    if (!clientSupported) {
                        throw new Error("Client doesn't support sending workspace folder change events.");
                    }
                    return (handler: NotificationHandler<WorkspaceFoldersChangeEvent>) => {
                        onFoldersChanged = handler;
                        return { dispose: noop };
                    };
                }
            }
        } as unknown as Connection;

        // Before initialize: must NOT touch connection.workspace.onDidChangeWorkspaceFolders
        expect(() => registerLspHandlers(connectionMock, harness.runtime)).not.toThrow();
        expect(onFoldersChanged).toBeUndefined();

        // Simulate LSP handshake with workspaceFolders capability enabled
        await onInitHandler!({
            processId: null,
            rootUri: null,
            capabilities: { workspace: { workspaceFolders: true } },
            workspaceFolders: []
        }, {} as never, {} as never, undefined);

        clientSupported = true;
        await onInitializedHandler!({});
        expect(onFoldersChanged).toBeDefined();

        harness.dispose();
    });
});
