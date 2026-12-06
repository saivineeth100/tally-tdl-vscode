import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import * as path from 'path';
import type { ResolveGlobalSymbolResponseDTO } from 'tally-tdl-shared';
import { openTdlLocation } from '../utils/navigation';

export interface ExplorerFocusTarget {
    tab?: 'project' | 'basetdl' | 'schemas' | 'docs' | 'debug';
    category?: string;
    scopeId?: string;
    projectId?: string;
    query?: string;
    schemaName?: string;
    defType?: string;
    name?: string;
}

function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

export class ScopeExplorer {
    private static currentPanel: vscode.WebviewPanel | undefined;
    private static currentClient: LanguageClient | undefined;
    private static activeUri: string | undefined;
    private static pendingFocus: ExplorerFocusTarget | undefined;
    private static isWebviewReady = false;

    public static async show(
        client: LanguageClient,
        uri: string | undefined,
        context: vscode.ExtensionContext,
        focusTarget?: ExplorerFocusTarget
    ) {
        ScopeExplorer.currentClient = client;
        if (uri) {
            ScopeExplorer.activeUri = uri;
        }
        if (focusTarget) {
            ScopeExplorer.pendingFocus = focusTarget;
        }

        if (ScopeExplorer.currentPanel) {
            ScopeExplorer.currentPanel.reveal(vscode.ViewColumn.Active);
            if (focusTarget && ScopeExplorer.isWebviewReady) {
                ScopeExplorer.currentPanel.webview.postMessage({
                    command: 'focusTarget',
                    target: focusTarget
                });
                ScopeExplorer.pendingFocus = undefined;
            }
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'scopeExplorer',
            'Tally Explorer & Reference',
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.file(path.join(context.extensionPath, 'client', 'media')),
                    vscode.Uri.file(path.join(context.extensionPath, 'dist', 'webview-ui'))
                ]
            }
        );

        ScopeExplorer.currentPanel = panel;
        ScopeExplorer.isWebviewReady = false;
        panel.webview.html = this.getHtmlForWebview(panel.webview, context.extensionPath);

        const configDisposable = vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('tallyTDL.explorer.showDebugTab') && ScopeExplorer.currentPanel) {
                const showDebugTab = vscode.workspace
                    .getConfiguration('tallyTDL')
                    .get<boolean>('explorer.showDebugTab', false);
                ScopeExplorer.currentPanel.webview.postMessage({
                    command: 'configUpdate',
                    showDebugTab
                });
            }
        });

        panel.onDidDispose(() => {
            ScopeExplorer.currentPanel = undefined;
            ScopeExplorer.isWebviewReady = false;
            configDisposable.dispose();
        });

        const sendInitialPayload = async () => {
            const targetUri = ScopeExplorer.activeUri || vscode.window.activeTextEditor?.document.uri.toString();
            const showDebugTab = vscode.workspace
                .getConfiguration('tallyTDL')
                .get<boolean>('explorer.showDebugTab', false);

            const [scopeTree, projectIndex, baseTdlIndex, docsIndex] = await Promise.all([
                client.sendRequest<any>('tdl/getScopeTreeDebug', { uri: targetUri }).catch(() => []),
                client.sendRequest<any>('tdl/getProjectIndex', { uri: targetUri }).catch(() => null),
                client.sendRequest<any>('tdl/getBaseTdlIndex', { uri: targetUri }).catch(() => null),
                client.sendRequest<any>('tdl/getDocsIndex', {}).catch(() => null)
            ]);

            panel.webview.postMessage({
                command: 'render',
                data: scopeTree,
                projectIndex,
                baseTdlIndex,
                docsIndex,
                showDebugTab,
                activeUri: targetUri,
                focusTarget: ScopeExplorer.pendingFocus
            });
            ScopeExplorer.pendingFocus = undefined;
        };

        panel.webview.onDidReceiveMessage(
            async message => {
                const targetUri = message.uri || ScopeExplorer.activeUri || vscode.window.activeTextEditor?.document.uri.toString();
                switch (message.command) {
                    case 'ready':
                        ScopeExplorer.isWebviewReady = true;
                        await sendInitialPayload();
                        return;

                    case 'goToDefinition':
                        await this.handleGoToDefinition(client, targetUri, message);
                        return;

                    case 'viewBaseSource':
                        await openTdlLocation({
                            uri: message.uri || `basetdl://base/7.0/${encodeURIComponent(message.scopeId || message.name || 'definition')}`,
                            scopeId: message.scopeId,
                            name: message.name,
                            definitionType: message.definitionType
                        });
                        return;

                    case 'getSymbols':
                        try {
                            const result = await client.sendRequest<any>('tdl/getScopeSymbols', {
                                uri: targetUri,
                                scopeId: message.scopeId,
                                kind: message.kind,
                                page: message.page,
                                limit: message.limit,
                                query: message.query,
                                projectId: message.projectId
                            });
                            panel.webview.postMessage({
                                command: 'symbolsResult',
                                data: result,
                                reqId: message.reqId
                            });
                        } catch (err) {
                            console.error('Error fetching symbols:', err);
                        }
                        return;

                    case 'getChildren':
                        try {
                            const result = await client.sendRequest<any>('tdl/getScopeChildren', {
                                uri: targetUri,
                                scopeId: message.scopeId,
                                projectId: message.projectId
                            });
                            panel.webview.postMessage({
                                command: 'childrenResult',
                                scopeId: message.scopeId,
                                children: result
                            });
                        } catch (err) {
                            console.error('Error fetching children:', err);
                        }
                        return;

                    case 'getScopeNode':
                        try {
                            const result = await client.sendRequest<any>('tdl/getScopeNode', {
                                uri: targetUri,
                                scopeId: message.scopeId,
                                projectId: message.projectId
                            });
                            panel.webview.postMessage({
                                command: 'scopeNodeResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching scope node:', err);
                        }
                        return;

                    case 'getScopeDetails':
                        try {
                            const result = await client.sendRequest<any>('tdl/getScopeDetails', {
                                uri: targetUri,
                                scopeId: message.scopeId,
                                projectId: message.projectId
                            });
                            panel.webview.postMessage({
                                command: 'scopeDetailsResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching scope details:', err);
                        }
                        return;

                    case 'searchExplorer':
                        try {
                            const result = await client.sendRequest<any>('tdl/searchExplorer', {
                                uri: targetUri,
                                query: message.query,
                                categories: message.categories,
                                projectId: message.projectId,
                                limitPerCategory: message.limitPerCategory ?? 12
                            });
                            panel.webview.postMessage({
                                command: 'searchExplorerResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error searching explorer:', err);
                        }
                        return;

                    case 'getProjectIndex':
                        try {
                            const result = await client.sendRequest<any>('tdl/getProjectIndex', {
                                uri: targetUri,
                                projectId: message.projectId
                            });
                            panel.webview.postMessage({
                                command: 'projectIndexResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching project index:', err);
                        }
                        return;

                    case 'getBaseTdlIndex':
                        try {
                            const result = await client.sendRequest<any>('tdl/getBaseTdlIndex', {
                                uri: targetUri,
                                projectId: message.projectId
                            });
                            panel.webview.postMessage({
                                command: 'baseTdlIndexResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching base TDL index:', err);
                        }
                        return;

                    case 'getDocsIndex':
                        try {
                            const result = await client.sendRequest<any>('tdl/getDocsIndex', {});
                            panel.webview.postMessage({
                                command: 'docsIndexResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching docs index:', err);
                        }
                        return;

                    case 'getGlobalList':
                        try {
                            const result = await client.sendRequest<any>('tdl/getGlobalList', {
                                uri: targetUri,
                                projectId: message.projectId,
                                category: message.category,
                                subCategory: message.subCategory,
                                page: message.page,
                                limit: message.limit,
                                query: message.query,
                                onlyOverridden: message.onlyOverridden
                            });
                            panel.webview.postMessage({
                                command: 'globalListResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching global list:', err);
                        }
                        return;

                    case 'getSchemaPropertiesPaginated':
                        try {
                            const result = await client.sendRequest<any>('tdl/getSchemaPropertiesPaginated', {
                                uri: targetUri,
                                projectId: message.projectId,
                                schemaName: message.schemaName,
                                page: message.page,
                                limit: message.limit,
                                query: message.query
                            });
                            panel.webview.postMessage({
                                command: 'schemaPropertiesPaginatedResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching schema properties:', err);
                        }
                        return;

                    case 'getEffectiveDefinition':
                        try {
                            const result = await client.sendRequest<any>('tdl/getEffectiveDefinition', {
                                uri: targetUri,
                                projectId: message.projectId,
                                scopeId: message.scopeId
                            });
                            panel.webview.postMessage({
                                command: 'effectiveDefinitionResult',
                                reqId: message.reqId,
                                data: result
                            });
                        } catch (err) {
                            console.error('Error fetching effective definition:', err);
                        }
                        return;

                    case 'setActiveProject':
                        if (targetUri && message.projectId) {
                            await client.sendRequest('tdl/setActiveProjectForUri', {
                                uri: targetUri,
                                projectId: message.projectId
                            });
                        }
                        return;

                    case 'insertAtCursor':
                        await vscode.commands.executeCommand('tally-tdl.insertAtCursor', {
                            text: message.text,
                            isSnippet: message.isSnippet
                        });
                        return;

                    case 'generateModifierStub':
                        await vscode.commands.executeCommand('tally-tdl.generateModifierStub', {
                            definitionType: message.definitionType,
                            name: message.name,
                            modifierKind: message.modifierKind
                        });
                        return;

                    case 'copyText':
                        if (typeof message.text === 'string') {
                            await vscode.env.clipboard.writeText(message.text);
                            vscode.window.setStatusBarMessage(`Copied to clipboard: ${message.text}`, 2500);
                        }
                        return;
                }
            },
            undefined,
            context.subscriptions
        );
    }

    public static async notifyScopeDidChange(): Promise<void> {
        if (!ScopeExplorer.currentPanel || !ScopeExplorer.currentClient || !ScopeExplorer.isWebviewReady) {
            return;
        }
        const targetUri = ScopeExplorer.activeUri || vscode.window.activeTextEditor?.document.uri.toString();
        try {
            const [scopeTree, projectIndex, baseTdlIndex] = await Promise.all([
                ScopeExplorer.currentClient.sendRequest<any>('tdl/getScopeTreeDebug', { uri: targetUri }).catch(() => null),
                ScopeExplorer.currentClient.sendRequest<any>('tdl/getProjectIndex', { uri: targetUri }).catch(() => null),
                ScopeExplorer.currentClient.sendRequest<any>('tdl/getBaseTdlIndex', { uri: targetUri }).catch(() => null)
            ]);

            ScopeExplorer.currentPanel.webview.postMessage({
                command: 'scopeDidChange',
                data: scopeTree,
                projectIndex,
                baseTdlIndex
            });
        } catch {
            // Ignore transient refresh errors
        }
    }

    private static async handleGoToDefinition(
        client: LanguageClient,
        fallbackUri: string | undefined,
        message: any
    ): Promise<void> {
        try {
            if (message.uri) {
                await openTdlLocation({
                    uri: message.uri,
                    start: message.start,
                    end: message.end,
                    scopeId: message.scopeId,
                    name: message.name,
                    definitionType: message.definitionType || message.expectedType
                });
                return;
            }

            if (message.name) {
                const res = await client.sendRequest<ResolveGlobalSymbolResponseDTO>('tdl/resolveGlobalSymbol', {
                    uri: fallbackUri,
                    projectId: message.projectId,
                    name: message.name,
                    expectedType: message.expectedType || 'Definition'
                });
                const locations = res?.locations || [];
                if (locations.length === 0) {
                    vscode.window.showInformationMessage(`Could not locate definition for '${message.name}'.`);
                    return;
                }

                if (locations.length === 1) {
                    const loc = locations[0];
                    await openTdlLocation({
                        uri: loc.uri,
                        start: loc.start,
                        end: loc.end,
                        scopeId: `${loc.definitionType || message.expectedType || 'Def'}:${loc.name}`,
                        name: loc.name,
                        definitionType: loc.definitionType
                    });
                    return;
                }

                const picked = await vscode.window.showQuickPick(
                    locations.map(loc => ({
                        label: `${loc.modifierKind ? `[${loc.modifierKind}] ` : ''}${loc.name}`,
                        description: loc.definitionType || '',
                        detail: loc.uri,
                        location: loc
                    })),
                    { placeHolder: `Multiple locations found for ${message.name}` }
                );
                if (picked) {
                    await openTdlLocation({
                        uri: picked.location.uri,
                        start: picked.location.start,
                        end: picked.location.end,
                        scopeId: `${picked.location.definitionType || message.expectedType || 'Def'}:${picked.location.name}`,
                        name: picked.location.name,
                        definitionType: picked.location.definitionType
                    });
                }
            }
        } catch (err) {
            console.error('Error navigating to definition:', err);
        }
    }

    private static getHtmlForWebview(webview: vscode.Webview, extensionPath: string): string {
        const stylePathOnDisk = vscode.Uri.file(path.join(extensionPath, 'dist', 'webview-ui', 'assets', 'index.css'));
        const scriptPathOnDisk = vscode.Uri.file(path.join(extensionPath, 'dist', 'webview-ui', 'assets', 'index.js'));

        const styleUri = webview.asWebviewUri(stylePathOnDisk).with({ query: `t=${Date.now()}` });
        const scriptUri = webview.asWebviewUri(scriptPathOnDisk).with({ query: `t=${Date.now()}` });
        const nonce = getNonce();

        return `<!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <link href="${styleUri}" rel="stylesheet">
                <title>Tally Explorer & Reference</title>
            </head>
            <body>
                <div id="root"></div>
                <script nonce="${nonce}">
                    window.__INITIAL_VIEW__ = 'scopeExplorer';
                </script>
                <script nonce="${nonce}" src="${scriptUri}"></script>
            </body>
            </html>`;
    }
}
