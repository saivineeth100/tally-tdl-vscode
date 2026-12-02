/**
 * Unit tests for VS Code client command registration and command callback behaviors
 * covering all 14 commands in commands.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionContext, OutputChannel } from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import { registerCommands } from '../../features/commands';
import * as vscode from 'vscode';

type RegisteredCallback = (...args: unknown[]) => unknown;
const registeredCallbacks = new Map<string, RegisteredCallback>();

const configState: {
    store: Record<string, unknown>;
    updateMock: ReturnType<typeof vi.fn>;
} = {
    store: {},
    updateMock: vi.fn(async () => undefined)
};

vi.mock('vscode', () => {
    class MockPosition {
        constructor(public line: number, public character: number) {}
    }
    class MockRange {
        constructor(public start: MockPosition, public end: MockPosition) {}
    }
    class MockLocation {
        constructor(public uri: { toString(): string }, public range: MockRange) {}
    }

    return {
        Uri: {
            parse: vi.fn((str: string) => ({
                toString: () => str,
                fsPath: str.replace(/^file:\/\//, '')
            }))
        },
        Position: MockPosition,
        Range: MockRange,
        Location: MockLocation,
        commands: {
            registerCommand: vi.fn((name: string, cb: RegisteredCallback) => {
                registeredCallbacks.set(name, cb);
                return { dispose: vi.fn() };
            }),
            executeCommand: vi.fn(async () => undefined)
        },
        window: {
            activeTextEditor: undefined as unknown,
            showErrorMessage: vi.fn(),
            showInformationMessage: vi.fn(),
            showQuickPick: vi.fn(),
            showOpenDialog: vi.fn()
        },
        workspace: {
            workspaceFolders: [{ uri: { toString: () => 'file:///ws' } }],
            getConfiguration: vi.fn(() => ({
                get: <T>(key: string): T | undefined => configState.store[key] as T | undefined,
                update: configState.updateMock
            }))
        }
    };
});

const EXPECTED_COMMANDS = [
    'tally-tdl.runCurrentFile',
    'tally-tdl.showScopeTree',
    'tally-tdl.buildCustomLibraryCache',
    'tally-tdl.convertToXml',
    'tally-tdl.viewXmlAsTable',
    'tally-tdl.sendXmlRequest',
    'tally-tdl.setupTallyPath',
    'tally-tdl.setupOdbcPort',
    'tally-tdl.restartServer',
    'tally-tdl.selectActiveProject',
    'tally-tdl.showReferences',
    'tally-tdl.disableDiagnostic',
    'tally-tdl.openApiPlayground',
    'tally-tdl.openInPlayground'
] as const;

describe('client commands', () => {
    let mockGetClient: ReturnType<typeof vi.fn<() => LanguageClient | undefined>>;
    let mockRestartServer: ReturnType<typeof vi.fn<() => Promise<void>>>;
    let mockOnProjectChanged: ReturnType<typeof vi.fn<() => Promise<void>>>;
    let subscriptions: Array<{ dispose(): unknown }>;

    beforeEach(() => {
        vi.clearAllMocks();
        registeredCallbacks.clear();
        configState.store = {};
        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = undefined;

        subscriptions = [];
        const mockContext = { subscriptions } as unknown as ExtensionContext;
        const mockOutputChannel = { appendLine: vi.fn() } as unknown as OutputChannel;
        mockGetClient = vi.fn<() => LanguageClient | undefined>();
        mockRestartServer = vi.fn<() => Promise<void>>(async () => undefined);
        mockOnProjectChanged = vi.fn<() => Promise<void>>(async () => undefined);

        registerCommands(
            mockContext,
            mockOutputChannel,
            mockGetClient,
            mockRestartServer,
            mockOnProjectChanged
        );
    });

    it('registers all 14 expected commands into ExtensionContext subscriptions', () => {
        expect(subscriptions).toHaveLength(14);
        for (const cmd of EXPECTED_COMMANDS) {
            expect(registeredCallbacks.has(cmd)).toBe(true);
        }
    });

    it('validates active editor and language in runCurrentFile', () => {
        const runCurrent = registeredCallbacks.get('tally-tdl.runCurrentFile')!;
        runCurrent();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('No active editor found.');

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'xml', fileName: 'req.xml', uri: { fsPath: '/req.xml' } }
        };
        runCurrent();
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith('tally-tdl.sendXmlRequest');

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'plaintext', fileName: 'notes.txt', uri: { fsPath: '/notes.txt' } }
        };
        runCurrent();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('The current file is not a TDL file.');
    });

    it('forwards normalized VS Code Locations in showReferences', () => {
        const showRefs = registeredCallbacks.get('tally-tdl.showReferences')!;
        showRefs(
            'file:///a.tdl',
            { line: 2, character: 4 },
            [{ uri: 'file:///b.tdl', range: { start: { line: 1, character: 0 }, end: { line: 1, character: 8 } } }]
        );

        expect(vscode.commands.executeCommand).toHaveBeenCalledTimes(1);
        const callArgs = vi.mocked(vscode.commands.executeCommand).mock.calls[0];
        expect(callArgs[0]).toBe('editor.action.showReferences');
        expect((callArgs[1] as { toString(): string }).toString()).toBe('file:///a.tdl');
        expect(callArgs[2]).toEqual({ line: 2, character: 4 });
        expect(callArgs[3]).toHaveLength(1);
    });

    it('updates diagnostics.severity map in disableDiagnostic', async () => {
        configState.store['diagnostics.severity'] = { TDL1000: 'error' };
        const disableDiag = registeredCallbacks.get('tally-tdl.disableDiagnostic')!;
        await disableDiag('TDL2008');

        expect(configState.updateMock).toHaveBeenCalledWith(
            'diagnostics.severity',
            { TDL1000: 'error', TDL2008: 'none' },
            2
        );
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
            'Diagnostic TDL2008 has been disabled for this project.'
        );
    });

    it('selects active project context and notifies callback in selectActiveProject', async () => {
        const sendRequest = vi.fn(async (method: string) => {
            if (method === 'tdl/getProjectsForUri') {
                return {
                    activeProjectId: 'proj-1',
                    projects: [
                        { id: 'proj-1', name: 'AppA', kind: 'tpj', tpjUri: 'file:///a.tpj' },
                        { id: 'proj-2', name: 'AppB', kind: 'folder', workspaceFolderUri: 'file:///b' }
                    ]
                };
            }
            return { ok: true };
        });

        mockGetClient.mockReturnValue({ sendRequest } as unknown as LanguageClient);
        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { uri: { toString: () => 'file:///a.tdl' } }
        };
        vi.mocked(vscode.window.showQuickPick).mockResolvedValue({
            label: 'AppB',
            projectId: 'proj-2'
        } as unknown as vscode.QuickPickItem);

        const selectProj = registeredCallbacks.get('tally-tdl.selectActiveProject')!;
        await selectProj();

        expect(sendRequest).toHaveBeenCalledWith('tdl/setActiveProjectForUri', {
            uri: 'file:///a.tdl',
            projectId: 'proj-2'
        });
        expect(mockOnProjectChanged).toHaveBeenCalledTimes(1);
    });

    it('sends buildCustomLibraryCache notification when folder is picked', async () => {
        const sendNotification = vi.fn();
        mockGetClient.mockReturnValue({ sendNotification } as unknown as LanguageClient);
        vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([
            { fsPath: '/custom/lib' } as unknown as vscode.Uri
        ]);

        const buildCache = registeredCallbacks.get('tally-tdl.buildCustomLibraryCache')!;
        await buildCache();

        expect(sendNotification).toHaveBeenCalledWith('tdl/buildCustomLibraryCache', {
            folderPath: '/custom/lib'
        });
    });
});
