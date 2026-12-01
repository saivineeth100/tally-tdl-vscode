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
    TextEditor
} from 'vscode';
import { LanguageClient, LanguageClientOptions, TransportKind } from 'vscode-languageclient/node';
import type { ProjectSummaryDTO } from 'tally-tdl-shared';
import { TdlFileDecorationProvider } from './features/fileDecorations';
import { cleanupTempFiles } from './services/tallyClient';
import { updatePanelVariables } from './features/xmlVariables';
import { registerCommands } from './features/commands';

class BaseTDLDocumentProvider implements TextDocumentContentProvider {
    onDidChangeEmitter = new EventEmitter<Uri>();
    onDidChange = this.onDidChangeEmitter.event;

    provideTextDocumentContent(): string {
        return `/* 
 * This is a Base TDL definition.
 * 
 * The source file is physically located in the Tally installation directory.
 * It is loaded directly into the TDL cache for lightning-fast autocomplete and validation.
 * 
 * We do not load the source code here to reduce the memory footprint of the extension.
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
        workspace.registerTextDocumentContentProvider('basetdl', new BaseTDLDocumentProvider())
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

    clientReadyPromise = sharedClient
        .start()
        .then(() => updateProjectStatusBar(window.activeTextEditor))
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
            if (editor && editor.document.languageId === 'xml') {
                updatePanelVariables(editor.document, context);
            }
            void updateProjectStatusBar(editor);
        }),
        sharedClient.onNotification('tdl/activeUrisChanged', () => {
            void updateProjectStatusBar(window.activeTextEditor);
        })
    );

    const restartServer = async () => {
        if (!sharedClient) return;
        clientReadyPromise = sharedClient.restart();
        await clientReadyPromise;
        window.showInformationMessage('Tally TDL Language Server restarted.');
        await updateProjectStatusBar(window.activeTextEditor);
    };

    registerCommands(
        context,
        outputChannel,
        () => sharedClient,
        restartServer,
        () => updateProjectStatusBar(window.activeTextEditor)
    );
}

export function deactivate(): Thenable<void> {
    cleanupTempFiles();
    if (sharedClient) {
        return sharedClient.stop().then(() => undefined);
    }
    return Promise.resolve(undefined);
}
