import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtensionContext } from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';

const panelListeners: {
    onDidReceiveMessage?: (msg: Record<string, unknown>) => Promise<void>;
    onDidDispose?: () => void;
    postedMessages: Record<string, unknown>[];
} = {
    postedMessages: []
};

vi.mock('../../utils/navigation', () => ({
    openTdlLocation: vi.fn(async () => undefined)
}));

vi.mock('vscode', () => {
    return {
        ViewColumn: { Active: 1 },
        Uri: {
            file: vi.fn((p: string) => {
                const uriObj = {
                    fsPath: p,
                    toString: () => `file://${p}`,
                    with: () => uriObj
                };
                return uriObj;
            })
        },
        env: {
            clipboard: { writeText: vi.fn(async () => undefined) }
        },
        commands: {
            executeCommand: vi.fn(async () => undefined)
        },
        window: {
            activeTextEditor: undefined as unknown,
            createWebviewPanel: vi.fn(() => {
                panelListeners.postedMessages = [];
                return {
                    reveal: vi.fn(),
                    onDidDispose: vi.fn((cb: () => void) => {
                        panelListeners.onDidDispose = cb;
                    }),
                    webview: {
                        cspSource: 'vscode-resource:',
                        asWebviewUri: vi.fn((u: { toString(): string }) => u),
                        html: '',
                        postMessage: vi.fn(async (msg: Record<string, unknown>) => {
                            panelListeners.postedMessages.push(msg);
                            return true;
                        }),
                        onDidReceiveMessage: vi.fn((cb: (msg: Record<string, unknown>) => Promise<void>) => {
                            panelListeners.onDidReceiveMessage = cb;
                        })
                    }
                };
            }),
            showQuickPick: vi.fn(),
            showInformationMessage: vi.fn(),
            setStatusBarMessage: vi.fn()
        },
        workspace: {
            onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
            getConfiguration: vi.fn(() => ({
                get: (_k: string, defVal?: unknown) => defVal
            }))
        }
    };
});

import * as vscode from 'vscode';
import * as navigation from '../../utils/navigation';
import { ScopeExplorer } from '../../features/scopeExplorer';

describe('ScopeExplorer Webview Coordinator', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        panelListeners.onDidDispose?.();
    });

    it('sends initial indices on ready and pushes live scopeDidChange updates', async () => {
        const sendRequest = vi.fn(async (method: string) => {
            if (method === 'tdl/getScopeTreeDebug') return [{ id: 'global', kind: 'Global', symbolGroups: [], children: [] }];
            if (method === 'tdl/getProjectIndex') return { projectId: 'p1', projectName: 'P1', projects: [], definitionTypes: [], activeOverrides: [], files: [], summaryCounts: { variables: 0, formulas: 0, functions: 0, udfs: 0, schemas: 0, definitions: 3, overrides: 0 } };
            if (method === 'tdl/getBaseTdlIndex') return { definitionTypes: [], totalCount: 100 };
            if (method === 'tdl/getDocsIndex') return { functions: { categories: [], totalCount: 10 }, actions: { categories: [], totalCount: 5 }, attributes: { defTypes: [], totalCount: 8 } };
            return null;
        });

        const client = { sendRequest } as unknown as LanguageClient;
        const context = { extensionPath: '/ext', subscriptions: [] } as unknown as ExtensionContext;

        await ScopeExplorer.show(client, 'file:///app.tdl', context, { tab: 'schemas', schemaName: 'Voucher' });
        await panelListeners.onDidReceiveMessage?.({ command: 'ready' });

        const renderMsg = panelListeners.postedMessages.find(m => m.command === 'render');
        expect(renderMsg).toBeDefined();
        expect(renderMsg!.focusTarget).toEqual({ tab: 'schemas', schemaName: 'Voucher' });

        await ScopeExplorer.notifyScopeDidChange();
        const changeMsg = panelListeners.postedMessages.find(m => m.command === 'scopeDidChange');
        expect(changeMsg).toBeDefined();
    });

    it('prompts QuickPick when resolveGlobalSymbol returns multiple locations', async () => {
        const sendRequest = vi.fn(async (method: string) => {
            if (method === 'tdl/resolveGlobalSymbol') {
                return {
                    locations: [
                        { name: 'MyReport', definitionType: 'Report', uri: 'file:///projA/rep.tdl', start: 0, end: 20, projectId: 'projA' },
                        { name: 'MyReport', definitionType: 'Report', uri: 'basetdl://base/7.0/Report%3AMyReport', start: 0, end: 20, isBaseTdl: true }
                    ]
                };
            }
            return null;
        });

        const client = { sendRequest } as unknown as LanguageClient;
        const context = { extensionPath: '/ext', subscriptions: [] } as unknown as ExtensionContext;
        await ScopeExplorer.show(client, 'file:///app.tdl', context);

        vi.mocked(vscode.window.showQuickPick).mockResolvedValue({
            location: {
                name: 'MyReport',
                definitionType: 'Report',
                uri: 'basetdl://base/7.0/Report%3AMyReport',
                start: 0,
                end: 20,
                isBaseTdl: true
            }
        } as unknown as vscode.QuickPickItem);

        await panelListeners.onDidReceiveMessage?.({
            command: 'goToDefinition',
            name: 'MyReport',
            expectedType: 'Report'
        });

        expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
        expect(navigation.openTdlLocation).toHaveBeenCalledWith(
            expect.objectContaining({
                uri: 'basetdl://base/7.0/Report%3AMyReport'
            })
        );
    });
});
