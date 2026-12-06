/* --------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 * ------------------------------------------------------------------------------------------ */
import * as path from 'path';
import {
    workspace,
    window,
    ExtensionContext,
    OutputChannel,
    Uri,
    TextDocumentContentProvider,
    EventEmitter,
    Position,
    Selection,
    StatusBarAlignment,
    StatusBarItem,
    TextEditor,
    MarkdownString,
    Hover
} from 'vscode';
import { LanguageClient, LanguageClientOptions, TransportKind } from 'vscode-languageclient/node';
import type { ProjectSummaryDTO } from 'tally-tdl-shared';
import { TdlFileDecorationProvider } from './features/fileDecorations';
import { cleanupTempFiles } from './services/tallyClient';
import { updatePanelVariables } from './features/xmlVariables';
import { registerCommands } from './features/commands';
import { HierarchyTreeProvider } from './features/hierarchyTreeProvider';
import { SchemaTreeProvider } from './features/schemaTreeProvider';
import { ScopeExplorer } from './features/scopeExplorer';
import { trackActiveEditor } from './utils/navigation';

class BaseTDLDocumentProvider implements TextDocumentContentProvider {
    onDidChangeEmitter = new EventEmitter<Uri>();
    onDidChange = this.onDidChangeEmitter.event;

    constructor(private readonly getClient: () => LanguageClient | undefined) {}

    async provideTextDocumentContent(uri: Uri): Promise<string> {
        const client = this.getClient();
        const params = new URLSearchParams(uri.query || '');
        const scopeId = params.get('scopeId') || undefined;
        if (client) {
            try {
                const res = await client.sendRequest<{ text: string }>('tdl/getBaseTdlPreview', {
                    uri: uri.with({ query: '' }).toString(),
                    scopeId
                });
                if (res && res.text) {
                    return res.text;
                }
            } catch {
                // Fall back to static explanation below
            }
        }
        return `/*
 * This is a Base TDL definition.
 *
 * The definition is indexed in the Base TDL binary cache (7.0_basetdl.bin)
 * for fast lookup, inheritance analysis, and validation.
 */
`;
    }
}

let sharedClient: LanguageClient | undefined;
let clientReadyPromise: Promise<void> | undefined;
let tdlDecorationProvider: TdlFileDecorationProvider | undefined;
let projectStatusBar: StatusBarItem | undefined;

export function activate(context: ExtensionContext) {
    context.subscriptions.push(
        workspace.registerTextDocumentContentProvider(
            'basetdl',
            new BaseTDLDocumentProvider(() => sharedClient)
        )
    );

    const module = context.asAbsolutePath(path.join('dist', 'server.js'));
    const outputChannel: OutputChannel = window.createOutputChannel('tally-tdl-server');

    const serverOptions = {
        run: { module, transport: TransportKind.ipc },
        debug: {
            module,
            transport: TransportKind.ipc,
            options: { execArgv: ['--nolazy', '--inspect=6009'] }
        }
    };

    const clientOptions: LanguageClientOptions = {
        documentSelector: [
            { scheme: 'file', language: 'tdl' },
            { scheme: 'file', language: 'xml' },
            { scheme: 'untitled', language: 'tdl' },
            { scheme: 'untitled', language: 'xml' }
        ],
        diagnosticCollectionName: 'tally-tdl-server',
        outputChannel,
        synchronize: {
            configurationSection: 'tallyTDL'
        },
        middleware: {
            provideHover: async (document, position, token, next) => {
                const hover = await next(document, position, token);
                if (!hover) return hover;
                const markTrusted = (item: any) => {
                    if (item instanceof MarkdownString) {
                        item.isTrusted = { enabledCommands: ['tally-tdl.openInExplorer'] };
                        return item;
                    }
                    if (typeof item === 'string') {
                        const md = new MarkdownString(item);
                        md.isTrusted = { enabledCommands: ['tally-tdl.openInExplorer'] };
                        return md;
                    }
                    if (item && typeof item === 'object' && 'value' in item) {
                        const md = new MarkdownString(String(item.value));
                        md.isTrusted = { enabledCommands: ['tally-tdl.openInExplorer'] };
                        return md;
                    }
                    return item;
                };
                if (Array.isArray(hover.contents)) {
                    return new Hover(hover.contents.map(markTrusted), hover.range);
                }
                return new Hover(markTrusted(hover.contents), hover.range);
            }
        }
    };

    sharedClient = new LanguageClient(
        'tally-tdl-server',
        'Tally TDL Language Server',
        serverOptions,
        clientOptions
    );

    sharedClient.onNotification('tdl/setCursorPosition', (params: { line: number; character: number }) => {
        setTimeout(() => {
            const editor = window.activeTextEditor;
            if (editor) {
                const pos = new Position(params.line, params.character);
                editor.selection = new Selection(pos, pos);
            }
        }, 50);
    });

    tdlDecorationProvider = new TdlFileDecorationProvider(sharedClient);
    context.subscriptions.push(window.registerFileDecorationProvider(tdlDecorationProvider));

    const hierarchyProvider = new HierarchyTreeProvider(() => sharedClient);
    const schemaProvider = new SchemaTreeProvider(() => sharedClient);

    const hierarchyView = window.createTreeView('tally-tdl.hierarchyView', {
        treeDataProvider: hierarchyProvider,
        showCollapseAll: true
    });
    hierarchyProvider.attachView(hierarchyView);

    const schemaView = window.createTreeView('tally-tdl.schemaView', {
        treeDataProvider: schemaProvider,
        showCollapseAll: true
    });
    schemaProvider.attachView(schemaView);

    context.subscriptions.push(hierarchyView, schemaView, hierarchyProvider, schemaProvider);

    projectStatusBar = window.createStatusBarItem(StatusBarAlignment.Right, 100);
    projectStatusBar.command = 'tally-tdl.selectActiveProject';
    context.subscriptions.push(projectStatusBar);

    const updateProjectStatusBar = async (editor?: TextEditor): Promise<void> => {
        if (!projectStatusBar || !sharedClient) return;
        const target = editor || window.activeTextEditor;
        if (!target || (target.document.languageId !== 'tdl' && target.document.languageId !== 'xml')) {
            projectStatusBar.hide();
            return;
        }
        try {
            if (clientReadyPromise) await clientReadyPromise;
            const res = await sharedClient.sendRequest<{ projects: ProjectSummaryDTO[]; activeProjectId?: string }>(
                'tdl/getProjectsForUri',
                { uri: target.document.uri.toString() }
            );
            if (!res || !res.projects || res.projects.length === 0) {
                projectStatusBar.hide();
                return;
            }
            const active = res.projects.find(p => p.id === res.activeProjectId) || res.projects[0];
            const extraCount = res.projects.length > 1 ? ` (+${res.projects.length - 1})` : '';
            projectStatusBar.text = `$(folder-library) TDL: ${active.name}${extraCount}`;
            projectStatusBar.tooltip = res.projects.length > 1
                ? `Active TDL Project: ${active.name}\nShared across ${res.projects.length} projects (click to switch)`
                : `Active TDL Project: ${active.name}`;
            projectStatusBar.show();
        } catch {
            projectStatusBar.hide();
        }
    };

    trackActiveEditor(window.activeTextEditor);

    clientReadyPromise = sharedClient
        .start()
        .then(async () => {
            await updateProjectStatusBar(window.activeTextEditor);
            hierarchyProvider.scheduleRefreshFromEditor(window.activeTextEditor, true);
            schemaProvider.scheduleContextUpdate(window.activeTextEditor, true);
        })
        .catch((err: unknown) => {
            outputChannel.appendLine(`[Error] Client failed to start: ${err}`);
        });

    let xmlUpdateTimeout: NodeJS.Timeout | undefined;
    context.subscriptions.push(
        workspace.onDidChangeTextDocument(e => {
            if (window.activeTextEditor && e.document === window.activeTextEditor.document && e.document.languageId === 'xml') {
                if (xmlUpdateTimeout) clearTimeout(xmlUpdateTimeout);
                xmlUpdateTimeout = setTimeout(() => {
                    updatePanelVariables(e.document, context);
                }, 300);
            }
        }),
        window.onDidChangeActiveTextEditor(editor => {
            trackActiveEditor(editor);
            if (editor && editor.document.languageId === 'xml') {
                updatePanelVariables(editor.document, context);
            }
            void updateProjectStatusBar(editor);
            hierarchyProvider.scheduleRefreshFromEditor(editor, true);
            schemaProvider.scheduleContextUpdate(editor, true);
        }),
        window.onDidChangeTextEditorSelection(e => {
            trackActiveEditor(e.textEditor);
            hierarchyProvider.scheduleRefreshFromEditor(e.textEditor);
            schemaProvider.scheduleContextUpdate(e.textEditor);
        }),
        sharedClient.onNotification('tdl/activeUrisChanged', () => {
            void updateProjectStatusBar(window.activeTextEditor);
        }),
        sharedClient.onNotification('tdl/scopeDidChange', () => {
            void hierarchyProvider.refresh(true);
            void schemaProvider.refresh();
            void ScopeExplorer.notifyScopeDidChange();
        })
    );

    const restartServer = async () => {
        if (!sharedClient) return;
        clientReadyPromise = sharedClient.restart();
        await clientReadyPromise;
        window.showInformationMessage('Tally TDL Language Server restarted.');
        await updateProjectStatusBar(window.activeTextEditor);
        await hierarchyProvider.refresh(true);
        await schemaProvider.refresh();
        await ScopeExplorer.notifyScopeDidChange();
    };

    registerCommands(
        context,
        outputChannel,
        () => sharedClient,
        restartServer,
        async () => {
            await updateProjectStatusBar(window.activeTextEditor);
            await hierarchyProvider.refresh(true);
            await ScopeExplorer.notifyScopeDidChange();
        },
        { hierarchy: hierarchyProvider, schema: schemaProvider }
    );
}

export function deactivate(): Thenable<void> {
    cleanupTempFiles();
    if (sharedClient) {
        return sharedClient.stop().then(() => undefined);
    }
    return Promise.resolve(undefined);
}
