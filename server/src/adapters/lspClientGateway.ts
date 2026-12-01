import { Connection, WorkspaceFolder } from 'vscode-languageserver/node';
import { ClientGateway } from '../ports/clientGateway';

export class LspClientGateway implements ClientGateway {
    constructor(private connection: Connection) {}

    notify<T>(method: string, params: T): void {
        this.connection.sendNotification(method, params);
    }

    showInformationMessage(message: string): void {
        this.connection.window.showInformationMessage(message);
    }

    showErrorMessage(message: string): void {
        this.connection.window.showErrorMessage(message);
    }

    refreshSemanticTokens(): Promise<void> | void {
        return this.connection.languages.semanticTokens.refresh();
    }

    refreshCodeLens(): Promise<void> | void {
        this.connection.sendRequest('workspace/codeLens/refresh').catch(() => {});
    }

    getConfiguration<T>(section: string, scopeUri?: string): Promise<T | undefined> {
        if (scopeUri) {
            return this.connection.workspace.getConfiguration({ scopeUri, section });
        }
        return this.connection.workspace.getConfiguration(section);
    }

    getWorkspaceFolders(): Promise<WorkspaceFolder[] | null> {
        return this.connection.workspace.getWorkspaceFolders();
    }
}
