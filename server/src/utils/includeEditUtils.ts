import { TextEdit } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { SourceFile } from '../core/ast/ast';

/**
 * Computes a non-duplicate `[Include: <relativePath>]` TextEdit placed right after
 * the last existing `[Include:]` / `[Import:]` directive, or at the top of the file.
 */
export function createIncludeTextEdit(
    doc: TextDocument,
    sourceFile: SourceFile | undefined,
    relativePath: string
): TextEdit | undefined {
    const cleanTarget = relativePath.replace(/\\/g, '/').trim();
    const normTarget = cleanTarget.toLowerCase();

    let lastIncludeEndOffset: number | undefined;

    if (sourceFile?.definitions) {
        for (const def of sourceFile.definitions) {
            const normType = def.type?.text?.toLowerCase();
            if (normType === 'include' || normType === 'import') {
                const rawName = (def.name?.text || '').replace(/^["']|["']$/g, '').replace(/\\/g, '/').trim().toLowerCase();
                if (rawName === normTarget) {
                    return undefined;
                }
                if (typeof def.end === 'number') {
                    lastIncludeEndOffset = def.end;
                }
            }
        }
    }

    if (lastIncludeEndOffset !== undefined) {
        const endPos = doc.positionAt(lastIncludeEndOffset);
        return TextEdit.insert(endPos, `\n[Include: ${cleanTarget}]`);
    }

    return TextEdit.insert({ line: 0, character: 0 }, `[Include: ${cleanTarget}]\n`);
}
