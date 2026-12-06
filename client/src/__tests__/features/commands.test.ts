/**
 * Unit tests for VS Code client command registration and command callback behaviors
 * covering all 26 commands in commands.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionContext, OutputChannel } from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import { registerCommands } from '../../features/commands';
import { ScopeExplorer } from '../../features/scopeExplorer';
import * as navigation from '../../utils/navigation';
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
    class MockSnippetString {
        constructor(public value: string) {}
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
        SnippetString: MockSnippetString,
        env: {
            clipboard: {
                writeText: vi.fn(async () => undefined)
            }
        },
        commands: {
            registerCommand: vi.fn((name: string, cb: RegisteredCallback) => {
                registeredCallbacks.set(name, cb);
                return { dispose: vi.fn() };
            }),
            executeCommand: vi.fn(async (name: string, ...args: unknown[]) => {
                const cb = registeredCallbacks.get(name);
                if (cb) return await cb(...args);
                return undefined;
            })
        },
        window: {
            activeTextEditor: undefined as unknown,
            visibleTextEditors: [] as unknown[],
            showErrorMessage: vi.fn(),
            showInformationMessage: vi.fn(),
            setStatusBarMessage: vi.fn(),
            showQuickPick: vi.fn(),
            showInputBox: vi.fn(),
            showOpenDialog: vi.fn(),
            showTextDocument: vi.fn(async (doc: unknown) => ({
                document: doc,
                selection: { active: new MockPosition(0, 0) },
                insertSnippet: vi.fn(async () => true),
                edit: vi.fn(async () => true)
            }))
        },
        workspace: {
            workspaceFolders: [{ uri: { toString: () => 'file:///ws' } }],
            openTextDocument: vi.fn(async (arg: unknown) => ({
                uri: typeof arg === 'object' && arg !== null && 'toString' in arg ? arg : { toString: () => 'untitled:1' },
                lineCount: 1,
                lineAt: () => ({ lineNumber: 0, text: '' }),
                positionAt: () => new MockPosition(0, 0)
            })),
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
    'tally-tdl.openInExplorer',
    'tally-tdl.navigateToTarget',
    'tally-tdl.insertAtCursor',
    'tally-tdl.generateModifierStub',
    'tally-tdl.hierarchyToggleDirection',
    'tally-tdl.hierarchyToggleFollowCursor',
    'tally-tdl.hierarchyFindReferences',
    'tally-tdl.schemaInsertMethodPath',
    'tally-tdl.schemaCopyXmlTag',
    'tally-tdl.schemaFilter',
    'tally-tdl.schemaLoadMore',
    'tally-tdl.refreshSidebarViews',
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

describe('commands.ts command registration and callbacks', () => {
    let subscriptions: { dispose(): void }[];
    let mockGetClient: ReturnType<typeof vi.fn<() => LanguageClient | undefined>>;
    let mockOnProjectChanged: ReturnType<typeof vi.fn<() => void>>;
    let mockContext: ExtensionContext;

    beforeEach(() => {
        registeredCallbacks.clear();
        subscriptions = [];
        configState.store = {};
        configState.updateMock.mockClear();
        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = undefined;
        vi.restoreAllMocks();
        vi.clearAllMocks();

        mockGetClient = vi.fn(() => undefined);
        mockOnProjectChanged = vi.fn();
        mockContext = { subscriptions } as unknown as ExtensionContext;
        const mockOutputChannel = { appendLine: vi.fn(), show: vi.fn() } as unknown as OutputChannel;

        registerCommands(
            mockContext,
            mockOutputChannel,
            mockGetClient,
            vi.fn(async () => undefined),
            mockOnProjectChanged
        );
    });

    it('registers all 26 expected commands into ExtensionContext subscriptions', () => {
        expect(subscriptions).toHaveLength(26);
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

    it('inserts plain text or snippet via insertAtCursor using getTargetTextEditor fallback', async () => {
        const insertSnippet = vi.fn(async () => true);
        const edit = vi.fn(async (cb: (b: { replace: (sel: unknown, t: string) => void }) => void) => {
            cb({ replace: vi.fn() });
            return true;
        });
        const mockEditor = {
            document: { uri: { toString: () => 'file:///a.tdl' }, lineCount: 1, lineAt: () => ({ lineNumber: 0, text: '' }) },
            selection: { active: new vscode.Position(0, 0) },
            viewColumn: 1,
            insertSnippet,
            edit
        } as unknown as vscode.TextEditor;

        vi.spyOn(navigation, 'getTargetTextEditor').mockReturnValue(mockEditor);

        const insertCmd = registeredCallbacks.get('tally-tdl.insertAtCursor')!;
        await insertCmd({ text: '$Name', isSnippet: false });
        expect(edit).toHaveBeenCalledTimes(1);

        await insertCmd({ text: '$$String:${1:arg}', isSnippet: true });
        expect(insertSnippet).toHaveBeenCalledTimes(1);
    });

    it('generates [#Type: Name] modifier stub in generateModifierStub', async () => {
        const insertSnippet = vi.fn(async (_s: { value: string }) => true);
        const mockEditor = {
            document: {
                uri: { toString: () => 'file:///a.tdl' },
                lineCount: 1,
                lineAt: () => ({ lineNumber: 0, text: '[Part: Foo]' })
            },
            selection: { active: new vscode.Position(0, 0) },
            viewColumn: 1,
            insertSnippet
        } as unknown as vscode.TextEditor;
        vi.spyOn(navigation, 'getTargetTextEditor').mockReturnValue(mockEditor);

        const genCmd = registeredCallbacks.get('tally-tdl.generateModifierStub')!;
        await genCmd({ definitionType: 'Report', name: 'BalanceSheet', modifierKind: '#' });

        expect(insertSnippet).toHaveBeenCalledTimes(1);
        const snippetArg = insertSnippet.mock.calls[0][0] as unknown as { value: string };
        expect(snippetArg.value).toContain('[#Report: BalanceSheet]');
    });

    it('routes openInExplorer with focus target payload to ScopeExplorer.show', async () => {
        const client = { sendRequest: vi.fn() } as unknown as LanguageClient;
        mockGetClient.mockReturnValue(client);
        const showSpy = vi.spyOn(ScopeExplorer, 'show').mockResolvedValue(undefined);

        const openCmd = registeredCallbacks.get('tally-tdl.openInExplorer')!;
        await openCmd({ schemaName: 'Voucher' });

        expect(showSpy).toHaveBeenCalledWith(
            client,
            undefined,
            mockContext,
            expect.objectContaining({ tab: 'schemas', schemaName: 'Voucher' })
        );
    });

    it('inserts $MethodPath and copies XML tag for SchemaTreeItem actions', async () => {
        const replace = vi.fn();
        const edit = vi.fn(async (cb: (b: { replace: (sel: unknown, t: string) => void }) => void) => {
            cb({ replace });
            return true;
        });
        vi.spyOn(navigation, 'getTargetTextEditor').mockReturnValue({
            document: { uri: { toString: () => 'file:///a.tdl' } },
            selection: { active: new vscode.Position(0, 0) },
            viewColumn: 1,
            edit
        } as unknown as vscode.TextEditor);

        const insertMethod = registeredCallbacks.get('tally-tdl.schemaInsertMethodPath')!;
        await insertMethod({ methodPathSegments: ['AllLedgerEntries', 'Amount'] });
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith('tally-tdl.insertAtCursor', {
            text: '$AllLedgerEntries.Amount',
            isSnippet: false
        });
        expect(replace).toHaveBeenCalledWith(expect.anything(), '$AllLedgerEntries.Amount');

        const copyXml = registeredCallbacks.get('tally-tdl.schemaCopyXmlTag')!;
        await copyXml({ propData: { name: 'All Ledger Entries', isRepeated: true } });
        expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('<ALLLEDGERENTRIES.LIST>');
    });
});
