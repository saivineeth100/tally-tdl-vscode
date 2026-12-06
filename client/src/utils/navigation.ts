import * as vscode from 'vscode';

export interface TdlNavigationTarget {
    uri?: string;
    start?: number;
    end?: number;
    scopeId?: string;
    name?: string;
    definitionType?: string;
}

/**
 * Shared editor tracker so webviews and sidebar commands can insert into the
 * last active TDL/XML editor even when a Webview panel currently holds focus.
 */
let lastActiveCodeEditor: vscode.TextEditor | undefined;

export function trackActiveEditor(editor?: vscode.TextEditor): void {
    if (!editor) return;
    const lang = editor.document.languageId;
    if (lang === 'tdl' || lang === 'xml') {
        lastActiveCodeEditor = editor;
    }
}

export function getTargetTextEditor(): vscode.TextEditor | undefined {
    const active = vscode.window.activeTextEditor;
    if (active && (active.document.languageId === 'tdl' || active.document.languageId === 'xml')) {
        lastActiveCodeEditor = active;
        return active;
    }
    if (lastActiveCodeEditor && !lastActiveCodeEditor.document.isClosed) {
        return lastActiveCodeEditor;
    }
    const visible = vscode.window.visibleTextEditors.find(
        e => e.document.languageId === 'tdl' || e.document.languageId === 'xml'
    );
    if (visible) {
        lastActiveCodeEditor = visible;
        return visible;
    }
    return active || lastActiveCodeEditor;
}

export async function openTdlLocation(target: TdlNavigationTarget): Promise<void> {
    if (!target.uri) return;

    if (target.uri === 'global:metadata') {
        vscode.window.showInformationMessage(
            `${target.definitionType || 'Metadata'} '${target.name || target.scopeId || ''}' is built-in metadata without a source file.`
        );
        return;
    }

    let docUri: vscode.Uri;
    if (target.uri.startsWith('basetdl://')) {
        const parsed = vscode.Uri.parse(target.uri);
        const query = target.scopeId ? `scopeId=${encodeURIComponent(target.scopeId)}` : parsed.query;
        docUri = parsed.with({ query });
    } else {
        docUri = vscode.Uri.parse(target.uri);
    }

    const doc = await vscode.workspace.openTextDocument(docUri);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });

    if (!target.uri.startsWith('basetdl://') && target.start !== undefined && target.end !== undefined) {
        const startPos = doc.positionAt(target.start);
        const endPos = doc.positionAt(target.end);
        const range = new vscode.Range(startPos, endPos);
        editor.selection = new vscode.Selection(startPos, endPos);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    }
}
