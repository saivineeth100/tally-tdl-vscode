/**
 * Architecture tests for registerLspHandlers verifying full LSP handler registration
 * and graceful exception containment across navigation, completion, and workspace notifications.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, HoverParams, DefinitionParams, CompletionParams, DidChangeWatchedFilesParams } from 'vscode-languageserver/node';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { registerLspHandlers } from '../../runtime/registerLspHandlers';

describe('registerLspHandlers', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
    });

    afterEach(() => {
        harness.dispose();
    });

    it('registers all LSP handlers and contains handler exceptions safely without throwing', async () => {
        let hoverHandler: ((p: HoverParams) => Promise<unknown>) | undefined;
        let defHandler: ((p: DefinitionParams) => Promise<unknown>) | undefined;
        let completionHandler: ((p: CompletionParams) => Promise<unknown>) | undefined;
        let watchedFilesHandler: ((p: DidChangeWatchedFilesParams) => Promise<void> | void) | undefined;
        const customHandlers = new Map<unknown, unknown>();
        const noop = vi.fn(() => ({ dispose: () => undefined }));

        const mockConnection = {
            onInitialize: noop,
            onInitialized: noop,
            onDidChangeWatchedFiles: (h: typeof watchedFilesHandler) => {
                watchedFilesHandler = h;
                return { dispose: () => undefined };
            },
            onDidChangeConfiguration: noop,
            onDocumentSymbol: noop,
            onHover: (h: typeof hoverHandler) => {
                hoverHandler = h;
                return { dispose: () => undefined };
            },
            onFoldingRanges: noop,
            onSignatureHelp: noop,
            languages: {
                inlayHint: { on: noop },
                semanticTokens: { on: noop, onDelta: noop }
            },
            onCodeLens: noop,
            onCodeLensResolve: noop,
            onDocumentFormatting: noop,
            onDocumentOnTypeFormatting: noop,
            onDocumentLinks: noop,
            onCodeAction: noop,
            onDefinition: (h: typeof defHandler) => {
                defHandler = h;
                return { dispose: () => undefined };
            },
            onRenameRequest: noop,
            onPrepareRename: noop,
            onReferences: noop,
            onWorkspaceSymbol: noop,
            onDocumentHighlight: noop,
            onCompletion: (h: typeof completionHandler) => {
                completionHandler = h;
                return { dispose: () => undefined };
            },
            onCompletionResolve: noop,
            onRequest: (type: unknown, handler: unknown) => {
                customHandlers.set(type, handler);
                return { dispose: () => undefined };
            },
            onNotification: noop
        } as unknown as Connection;

        registerLspHandlers(mockConnection, harness.runtime);
        expect(hoverHandler).toBeDefined();
        expect(defHandler).toBeDefined();
        expect(completionHandler).toBeDefined();
        expect(watchedFilesHandler).toBeDefined();
        expect(customHandlers.size).toBeGreaterThanOrEqual(13);

        vi.spyOn(harness.runtime.documentFeatures, 'hover').mockRejectedValue(new Error('hover boom'));
        vi.spyOn(harness.runtime.navigation, 'definition').mockRejectedValue(new Error('def boom'));
        vi.spyOn(harness.runtime.completion, 'complete').mockRejectedValue(new Error('comp boom'));
        vi.spyOn(harness.runtime.workspaceLifecycle, 'onDidChangeWatchedFiles').mockRejectedValue(new Error('watch boom'));

        expect(await hoverHandler!({ textDocument: { uri: 'file:///a.tdl' }, position: { line: 0, character: 0 } })).toBeNull();
        expect(await defHandler!({ textDocument: { uri: 'file:///a.tdl' }, position: { line: 0, character: 0 } })).toBeNull();
        expect(await completionHandler!({ textDocument: { uri: 'file:///a.tdl' }, position: { line: 0, character: 0 } })).toEqual({
            isIncomplete: false,
            items: []
        });
        await expect(watchedFilesHandler!({ changes: [] })).resolves.toBeUndefined();
    });
});
