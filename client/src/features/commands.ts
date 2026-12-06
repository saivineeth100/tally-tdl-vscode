import * as path from 'path';
import { ExtensionContext, window, workspace, commands, Uri, OutputChannel, Location, Position, Range, SnippetString, env } from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import type { ProjectSummaryDTO } from 'tally-tdl-shared';
import { spawn } from 'child_process';
import { setupTallyPath, setupOdbcPort } from './onboarding';
import { ResponsePanel } from './responsePanel';
import { extractVariables, substituteVariables } from '../utils/templateEngine';
import { sendXmlRequest, checkTallyRunning, launchTallyAndWait } from '../services/tallyClient';
import { ScopeExplorer, ExplorerFocusTarget } from './scopeExplorer';
import { ApiPlaygroundPanel, parseEnvelopeXml } from './apiPlayground';
import { getStoredVariables, updatePanelVariables } from './xmlVariables';
import { getTargetTextEditor, openTdlLocation, TdlNavigationTarget } from '../utils/navigation';
import type { HierarchyTreeProvider, HierarchyTreeItem } from './hierarchyTreeProvider';
import type { SchemaTreeProvider, SchemaTreeItem } from './schemaTreeProvider';

export interface SidebarProviders {
    hierarchy?: HierarchyTreeProvider;
    schema?: SchemaTreeProvider;
}

export function registerCommands(
    context: ExtensionContext,
    outputChannel: OutputChannel,
    getClient: () => LanguageClient | undefined,
    restartServer: () => Promise<void>,
    onActiveProjectChanged?: () => Promise<void> | void,
    sidebarProviders?: SidebarProviders
) {
    context.subscriptions.push(
        commands.registerCommand('tally-tdl.runCurrentFile', () => {
            const editor = window.activeTextEditor;
            if (!editor) {
                window.showErrorMessage('No active editor found.');
                return;
            }

            const document = editor.document;
            if (document.languageId === 'xml') {
                commands.executeCommand('tally-tdl.sendXmlRequest');
                return;
            }

            if (document.languageId !== 'tdl') {
                window.showErrorMessage('The current file is not a TDL file.');
                return;
            }

            const config = workspace.getConfiguration('tallyTDL');
            const tallyExePath = config.get<string>('tallyExePath');
            if (!tallyExePath) {
                window.showErrorMessage('Tally executable path is not configured. Please set tallyTDL.tallyExePath in settings.');
                return;
            }

            let userArgs = config.get<string[]>('tallyCommandLineArgs') || [];
            userArgs = userArgs.map(arg => arg.replace('${file}', document.uri.fsPath));

            const finalArgs = [`/TDL:${document.uri.fsPath}`, ...userArgs];
            outputChannel.appendLine(`Launching Tally with Args - ${finalArgs.join(" ")}...`)
            window.showInformationMessage(`Launching Tally with ${path.basename(document.fileName)}...`);
            const child = spawn(tallyExePath, finalArgs, { detached: true, stdio: 'ignore' });
            child.unref();
            child.on('error', (err) => {
                window.showErrorMessage(`Failed to launch Tally: ${err.message}`);
            });
        }),

        commands.registerCommand('tally-tdl.showScopeTree', async () => {
            const uri = getTargetTextEditor()?.document.uri.toString();
            const client = getClient();
            if (!client) {
                window.showErrorMessage('TDL Language Server is not running.');
                return;
            }
            await ScopeExplorer.show(client, uri, context);
        }),

        commands.registerCommand('tally-tdl.openInExplorer', async (arg?: ExplorerFocusTarget | HierarchyTreeItem | SchemaTreeItem | string) => {
            const client = getClient();
            if (!client) {
                window.showErrorMessage('TDL Language Server is not running.');
                return;
            }
            const uri = getTargetTextEditor()?.document.uri.toString();
            let focus: ExplorerFocusTarget | undefined;
            if (typeof arg === 'string') {
                focus = { scopeId: arg };
            } else if (arg && 'nodeData' in arg && arg.nodeData) {
                focus = {
                    tab: arg.nodeData.isBaseTdl ? 'basetdl' : 'project',
                    scopeId: arg.nodeData.id,
                    defType: arg.nodeData.definitionType,
                    name: arg.nodeData.name
                };
            } else if (arg && 'schemaName' in arg && arg.schemaName) {
                focus = {
                    tab: 'schemas',
                    schemaName: arg.schemaName
                };
            } else if (arg && typeof arg === 'object') {
                focus = arg as ExplorerFocusTarget;
            }
            await ScopeExplorer.show(client, uri, context, focus);
        }),

        commands.registerCommand('tally-tdl.navigateToTarget', async (target?: TdlNavigationTarget) => {
            if (target) {
                await openTdlLocation(target);
            }
        }),

        commands.registerCommand('tally-tdl.insertAtCursor', async (arg?: string | { text?: string; isSnippet?: boolean }) => {
            const text = typeof arg === 'string' ? arg : arg?.text;
            const isSnippet = typeof arg === 'object' ? Boolean(arg?.isSnippet) : false;
            if (!text) return;

            let editor = getTargetTextEditor();
            if (!editor) {
                const doc = await workspace.openTextDocument({ content: '', language: 'tdl' });
                editor = await window.showTextDocument(doc);
            }
            if (isSnippet) {
                await editor.insertSnippet(new SnippetString(text));
            } else {
                await editor.edit(editBuilder => {
                    editBuilder.replace(editor!.selection, text);
                });
            }
            await window.showTextDocument(editor.document, editor.viewColumn);
        }),

        commands.registerCommand('tally-tdl.generateModifierStub', async (arg?: any) => {
            let defType = 'Report';
            let name = 'TargetName';
            let modifierKind: '#' | '*' = '#';

            if (arg && 'nodeData' in arg && arg.nodeData) {
                defType = arg.nodeData.definitionType || 'Report';
                name = arg.nodeData.name || 'TargetName';
            } else if (arg && typeof arg === 'object') {
                defType = arg.definitionType || defType;
                name = arg.name || name;
                if (arg.modifierKind === '*') modifierKind = '*';
            }

            const snippetText = `[${modifierKind}${defType}: ${name}]\n\t$0\n`;
            let editor = getTargetTextEditor();
            if (!editor) {
                const doc = await workspace.openTextDocument({ content: '', language: 'tdl' });
                editor = await window.showTextDocument(doc);
            }
            const lastLine = editor.document.lineCount > 0 ? editor.document.lineAt(editor.document.lineCount - 1) : undefined;
            const insertPos = editor.selection.active;
            const prefix = insertPos.character === 0 && lastLine && insertPos.line === lastLine.lineNumber && lastLine.text.length > 0 ? '\n\n' : '';
            await editor.insertSnippet(new SnippetString(`${prefix}${snippetText}`), insertPos);
            await window.showTextDocument(editor.document, editor.viewColumn);
        }),

        commands.registerCommand('tally-tdl.hierarchyToggleDirection', () => {
            sidebarProviders?.hierarchy?.toggleDirection();
        }),

        commands.registerCommand('tally-tdl.hierarchyToggleFollowCursor', () => {
            sidebarProviders?.hierarchy?.toggleFollowCursor();
        }),

        commands.registerCommand('tally-tdl.hierarchyFindReferences', async (item?: HierarchyTreeItem) => {
            const uriStr = item?.nodeData?.uri;
            const start = item?.nodeData?.start;
            if (!uriStr || start === undefined || uriStr.startsWith('basetdl://')) {
                window.showInformationMessage('Find References is available for workspace definitions.');
                return;
            }
            const uri = Uri.parse(uriStr);
            const doc = await workspace.openTextDocument(uri);
            const pos = doc.positionAt(start);
            await window.showTextDocument(doc, { selection: new Range(pos, pos) });
            await commands.executeCommand('editor.action.referenceSearch.trigger');
        }),

        commands.registerCommand('tally-tdl.schemaInsertMethodPath', async (item?: SchemaTreeItem) => {
            if (!item || !item.methodPathSegments || item.methodPathSegments.length === 0) return;
            const methodPath = `$${item.methodPathSegments.join('.')}`;
            await commands.executeCommand('tally-tdl.insertAtCursor', { text: methodPath, isSnippet: false });
        }),

        commands.registerCommand('tally-tdl.schemaCopyXmlTag', async (item?: SchemaTreeItem) => {
            if (!item || !item.propData) return;
            const raw = item.propData.name.trim().toUpperCase().replace(/\s+/g, '');
            const tagName = item.propData.isRepeated && !raw.endsWith('.LIST') ? `${raw}.LIST` : raw;
            const xmlTag = `<${tagName}>`;
            await env.clipboard.writeText(xmlTag);
            window.setStatusBarMessage(`Copied XML tag: ${xmlTag}`, 2500);
        }),

        commands.registerCommand('tally-tdl.schemaFilter', async () => {
            const current = sidebarProviders?.schema?.getFilterQuery() || '';
            const input = await window.showInputBox({
                prompt: 'Filter schemas by name (leave empty to show all)',
                value: current,
                placeHolder: 'e.g. Voucher, Ledger, StockItem'
            });
            if (input !== undefined) {
                await sidebarProviders?.schema?.setFilterQuery(input);
            }
        }),

        commands.registerCommand('tally-tdl.schemaLoadMore', async (item?: SchemaTreeItem) => {
            if (!item || !sidebarProviders?.schema) return;
            if (item.targetSchemaForMore && item.schemaName && item.nextPage) {
                await sidebarProviders.schema.loadMoreProperties(item.schemaName, item.nextPage, item.targetSchemaForMore);
            } else {
                await sidebarProviders.schema.loadMoreSchemas();
            }
        }),

        commands.registerCommand('tally-tdl.refreshSidebarViews', async () => {
            await Promise.all([
                sidebarProviders?.hierarchy?.refresh(true),
                sidebarProviders?.schema?.refresh()
            ]);
        }),

        commands.registerCommand('tally-tdl.buildCustomLibraryCache', async () => {
            const options = {
                canSelectMany: false,
                openLabel: 'Select Custom TDL Library Folder',
                canSelectFiles: false,
                canSelectFolders: true
            };
            const fileUri = await window.showOpenDialog(options);
            if (fileUri && fileUri[0]) {
                const folderPath = fileUri[0].fsPath;
                const client = getClient();
                if (client) {
                    client.sendNotification('tdl/buildCustomLibraryCache', { folderPath });
                    window.showInformationMessage(`Building cache for ${folderPath}... Please check the Output window for progress.`);
                } else {
                    window.showErrorMessage('TDL Language Server is not running.');
                }
            }
        }),

        commands.registerCommand('tally-tdl.convertToXml', async () => {
            const editor = window.activeTextEditor;
            if (!editor) {
                window.showErrorMessage('No active editor found.');
                return;
            }

            const document = editor.document;
            if (document.languageId !== 'tdl' && document.languageId !== 'xml') {
                window.showErrorMessage('The current file is not a TDL or XML file.');
                return;
            }

            const client = getClient();
            if (!client) {
                window.showErrorMessage('TDL Language Server is not running.');
                return;
            }

            try {
                const xmlString = await client.sendRequest<string>('tdl/convertToXml', { uri: document.uri.toString() });
                
                if (!xmlString) {
                    window.showErrorMessage('Failed to convert to XML.');
                    return;
                }

                const xmlDoc = await workspace.openTextDocument({ content: xmlString, language: 'xml' });
                await window.showTextDocument(xmlDoc);
            } catch (err: any) {
                window.showErrorMessage(`Error converting to XML: ${err.message}`);
            }
        }),

        commands.registerCommand('tally-tdl.viewXmlAsTable', async (arg?: any) => {
            let content = '';
            
            let sourceUri: Uri | undefined;
            if (typeof arg === 'string') {
                content = arg;
            } else if (arg && arg.fsPath) {
                sourceUri = arg as Uri;
                try {
                    const fileData = await workspace.fs.readFile(sourceUri);
                    let encoding: BufferEncoding = 'utf8';
                    let offset = 0;
                    
                    if (fileData.length >= 2) {
                        if (fileData[0] === 0xFF && fileData[1] === 0xFE) {
                            encoding = 'utf16le';
                            offset = 2;
                        } else if (fileData[0] === 0x3C && fileData[1] === 0x00) {
                            encoding = 'utf16le';
                            offset = 0;
                        } else if (fileData.length >= 3 && fileData[0] === 0xEF && fileData[1] === 0xBB && fileData[2] === 0xBF) {
                            encoding = 'utf8';
                            offset = 3;
                        }
                    }
                    
                    const buffer = Buffer.from(fileData);
                    content = buffer.toString(encoding, offset);
                } catch (e) {
                    window.showErrorMessage('Failed to read XML file.');
                    return;
                }
            } else {
                const editor = window.activeTextEditor;
                if (!editor || editor.document.languageId !== 'xml') {
                    window.showErrorMessage('No active XML editor found.');
                    return;
                }
                sourceUri = editor.document.uri;
                content = editor.document.getText();
            }
            
            const panel = ResponsePanel.createFullScreenTable(context.extensionUri, content, sourceUri);
            panel.onDidLogError = (errorMsg, stack) => {
                outputChannel.appendLine(`[Webview Error] ${errorMsg}`);
                if (stack) {
                    outputChannel.appendLine(stack);
                }
            };
        }),

        commands.registerCommand('tally-tdl.sendXmlRequest', async () => {
            const editor = window.activeTextEditor;
            if (!editor) {
                window.showErrorMessage('No active XML editor found.');
                return;
            }

            const document = editor.document;
            if (document.languageId !== 'xml') {
                window.showErrorMessage('The current file is not an XML file.');
                return;
            }

            const config = workspace.getConfiguration('tallyTDL');
            const port = config.get<number>('tallyPort') || 9000;
            const xmlContent = document.getText();
            const variables = extractVariables(xmlContent);

            const panel = ResponsePanel.createOrShow(context.extensionUri);

            panel.onDidLogError = (errorMsg, stack) => {
                outputChannel.appendLine(`[Webview Error] ${errorMsg}`);
                if (stack) {
                    outputChannel.appendLine(stack);
                }
            };

            panel.onDidSaveDefault = async (varName: string, value: string) => {
                await context.globalState.update(`xmlVars:workspace:${varName}`, value);
                await context.workspaceState.update(`xmlVars:${document.uri.toString()}:${varName}`, undefined);
                updatePanelVariables(document, context);
            };
            
            panel.onDidRefresh = () => {
                updatePanelVariables(document, context);
            };

            const executeRequest = async (finalVars: Map<string, string>) => {
                panel.setStatus('loading', 'Checking Tally connection...');
                
                let isRunning = await checkTallyRunning(port);
                if (!isRunning) {
                    const exePath = config.get<string>('tallyExePath');
                    if (!exePath) {
                        panel.setStatus('error', 'Tally not running and tallyExePath not configured.');
                        const choice = await window.showErrorMessage('Tally is not running on port ' + port + '. Please launch Tally manually or configure Tally Path.', 'Setup Path');
                        if (choice === 'Setup Path') {
                            commands.executeCommand('tally-tdl.setupTallyPath');
                        }
                        return;
                    }

                    const launchResult = await launchTallyAndWait(exePath, port, []);
                    if (!launchResult) {
                        panel.setStatus('error', 'Failed to connect to Tally.');
                        const choice = await window.showErrorMessage('Failed to connect to Tally on port ' + port + '. Make sure ODBC port is configured.', 'Setup ODBC Port');
                        if (choice === 'Setup ODBC Port') {
                            commands.executeCommand('tally-tdl.setupOdbcPort');
                        }
                        return;
                    }
                }

                panel.setStatus('loading', 'Sending request...');
                const processedXml = substituteVariables(document.getText(), finalVars);
                
                try {
                    const response = await sendXmlRequest(processedXml, port);
                    panel.setStatus('success', `Status: ${response.statusCode}`);
                    panel.showResponse(response.filePath, '', response.elapsed);
                } catch (err: any) {
                    panel.setStatus('error', err.message);
                    outputChannel.appendLine(`[Request Error] ${err.message}`);
                    if (err.stack) {
                        outputChannel.appendLine(err.stack);
                    }
                }
            };

            panel.onDidSendRequest = async (submittedVars: Map<string, string>) => {
                const fileKeyPrefix = `xmlVars:${document.uri.toString()}:`;
                for (const [k, v] of submittedVars.entries()) {
                    await context.workspaceState.update(fileKeyPrefix + k, v);
                }
                
                await executeRequest(submittedVars);
            };

            const storedVars = getStoredVariables(document.uri, variables, context);
            updatePanelVariables(document, context);

            const hasEmptyVars = Array.from(storedVars.values()).some(v => !v.value);
            if (variables.length === 0 || !hasEmptyVars) {
                const varsMap = new Map<string, string>();
                for (const [k, v] of storedVars.entries()) {
                    varsMap.set(k, v.value);
                }
                await executeRequest(varsMap);
            }
        }),

        commands.registerCommand('tally-tdl.setupTallyPath', setupTallyPath),
        commands.registerCommand('tally-tdl.setupOdbcPort', setupOdbcPort),
        commands.registerCommand('tally-tdl.restartServer', restartServer),
        commands.registerCommand('tally-tdl.selectActiveProject', async () => {
            const editor = window.activeTextEditor;
            const client = getClient();
            if (!editor || !client) {
                window.showInformationMessage('Open a TDL or XML file to select its active project context.');
                return;
            }
            const uri = editor.document.uri.toString();
            const res = await client.sendRequest<{ projects: ProjectSummaryDTO[]; activeProjectId?: string }>(
                'tdl/getProjectsForUri',
                { uri }
            );
            if (!res || !res.projects || res.projects.length === 0) {
                window.showInformationMessage('No TDL project context found for this file.');
                return;
            }
            const picked = await window.showQuickPick(
                res.projects.map(p => ({
                    label: p.name,
                    description: p.kind === 'tpj' ? 'Tally Project (.tpj)' : p.kind,
                    detail: p.tpjUri || p.workspaceFolderUri,
                    picked: p.id === res.activeProjectId,
                    projectId: p.id
                })),
                { placeHolder: 'Select active TDL project context for this editor' }
            );
            if (!picked) return;

            await client.sendRequest('tdl/setActiveProjectForUri', { uri, projectId: picked.projectId });
            if (onActiveProjectChanged) {
                await onActiveProjectChanged();
            }
        }),
        commands.registerCommand('tally-tdl.showReferences', (uriStr: string, position: any, locations: any[]) => {
            const uri = Uri.parse(uriStr);
            const pos = new Position(position.line, position.character);
            const locs = locations.map(loc => {
                return new Location(
                    Uri.parse(loc.uri),
                    new Range(
                        new Position(loc.range.start.line, loc.range.start.character),
                        new Position(loc.range.end.line, loc.range.end.character)
                    )
                );
            });
            commands.executeCommand('editor.action.showReferences', uri, pos, locs);
        }),
        commands.registerCommand('tally-tdl.disableDiagnostic', async (code: string) => {
            const config = workspace.getConfiguration('tallyTDL');
            const severityConfig = { ...(config.get<Record<string, string>>('diagnostics.severity') || {}) };
            severityConfig[code] = 'none';
            await config.update('diagnostics.severity', severityConfig, workspace.workspaceFolders ? 2 : 1); // ConfigurationTarget.Workspace = 2, Global = 1
            window.showInformationMessage(`Diagnostic ${code} has been disabled for this project.`);
        }),

        commands.registerCommand('tally-tdl.openApiPlayground', async () => {
            const client = getClient();
            if (!client) {
                window.showErrorMessage('TDL Language Server is not running.');
                return;
            }
            const activeUri = window.activeTextEditor?.document.uri.toString();
            await ApiPlaygroundPanel.createOrShow(context, client, undefined, activeUri);
        }),

        commands.registerCommand('tally-tdl.openInPlayground', async (resourceUri?: Uri) => {
            const client = getClient();
            if (!client) {
                window.showErrorMessage('TDL Language Server is not running.');
                return;
            }

            let xmlText = '';
            let linkedFilePath: string | undefined;
            let linkedFileName: string | undefined;
            const targetUri = resourceUri?.toString() || window.activeTextEditor?.document.uri.toString();

            if (resourceUri) {
                try {
                    const fileBytes = await workspace.fs.readFile(resourceUri);
                    xmlText = Buffer.from(fileBytes).toString('utf-8');
                    linkedFilePath = resourceUri.fsPath;
                    linkedFileName = path.basename(resourceUri.fsPath);
                } catch (e) {
                    window.showErrorMessage(`Failed to read file: ${e}`);
                }
            } else if (window.activeTextEditor) {
                xmlText = window.activeTextEditor.document.getText();
                linkedFilePath = window.activeTextEditor.document.uri.fsPath;
                linkedFileName = path.basename(window.activeTextEditor.document.uri.fsPath);
            }

            const initialState = xmlText ? parseEnvelopeXml(xmlText) : undefined;
            if (initialState) {
                initialState.linkedFilePath = linkedFilePath;
                initialState.linkedFileName = linkedFileName;
            }
            await ApiPlaygroundPanel.createOrShow(context, client, initialState, targetUri);
        })
    );
}
