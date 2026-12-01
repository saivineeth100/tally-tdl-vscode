import { CompletionItem, CompletionItemKind } from 'vscode-languageserver/node';
import * as path from 'path';
import { URI } from 'vscode-uri';
import { FileAccess } from '../../../ports/fileAccess';
import { NodeFileAccess } from '../../../adapters/nodeFileAccess';

export const MAX_PATH_COMPLETIONS = 200;
const SUPPORTED_TDL_EXTENSIONS = new Set(['.txt', '.tdl', '.xml', '.tdlxml', '.dat']);

export async function provideFilePathCompletions(
    documentUri: string,
    partial: string,
    workspaceFolders?: string[],
    fileAccess: FileAccess = new NodeFileAccess(),
    maxItems: number = MAX_PATH_COMPLETIONS
): Promise<CompletionItem[]> {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    try {
        const currentFsPath = fileAccess.canonicalize(URI.parse(documentUri).fsPath);
        const currentDir = path.dirname(currentFsPath);
        const partialPath = partial.replace(/['"]/g, '');

        if (workspaceFolders && workspaceFolders.length > 0) {
            const allFiles: string[] = [];

            async function scanDir(dir: string, depth: number = 0) {
                if (depth > 5 || allFiles.length >= maxItems * 2) return;
                try {
                    const entryNames = await fileAccess.readDirectory(dir);
                    for (const entryName of entryNames) {
                        if (entryName.startsWith('.') || entryName === 'node_modules') continue;

                        const fullPath = path.join(dir, entryName);
                        const stat = await fileAccess.stat(fullPath);
                        if (!stat) continue;

                        if (stat.isDirectory()) {
                            await scanDir(fullPath, depth + 1);
                        } else if (stat.isFile()) {
                            const ext = path.extname(entryName).toLowerCase();
                            if (SUPPORTED_TDL_EXTENSIONS.has(ext)) {
                                allFiles.push(fullPath);
                            }
                        }
                    }
                } catch {
                    // Ignore directory read errors during autocomplete
                }
            }

            for (const folder of workspaceFolders) {
                await scanDir(folder);
            }

            for (const filePath of allFiles) {
                if (items.length >= maxItems) break;
                if (fileAccess.canonicalize(filePath) === currentFsPath) continue;

                const relPath = path.relative(currentDir, filePath).replace(/\//g, '\\');
                const key = relPath.toLowerCase();
                if (seen.has(key)) continue;

                if (
                    partialPath === '' ||
                    key.includes(partialPath.toLowerCase()) ||
                    path.basename(filePath).toLowerCase().includes(partialPath.toLowerCase())
                ) {
                    seen.add(key);
                    items.push({
                        label: path.basename(filePath),
                        kind: CompletionItemKind.File,
                        detail: relPath,
                        insertText: relPath,
                        sortText: '0_' + path.basename(filePath).toLowerCase(),
                    });
                }
            }
        } else {
            let searchDir = currentDir;
            let searchPrefix = partialPath;

            if (partialPath.includes('/') || partialPath.includes('\\')) {
                const lastSlash = Math.max(partialPath.lastIndexOf('/'), partialPath.lastIndexOf('\\'));
                const dirPart = partialPath.substring(0, lastSlash);
                searchPrefix = partialPath.substring(lastSlash + 1);
                searchDir = path.resolve(currentDir, dirPart);
            }

            const dirEntries = await fileAccess.readDirectory(searchDir);
            for (const entryName of dirEntries) {
                if (items.length >= maxItems) break;
                if (searchPrefix !== '' && !entryName.toLowerCase().startsWith(searchPrefix.toLowerCase())) {
                    continue;
                }

                const fullPath = path.join(searchDir, entryName);
                const stat = await fileAccess.stat(fullPath);
                if (!stat) continue;

                if (stat.isFile()) {
                    const ext = path.extname(entryName).toLowerCase();
                    if (SUPPORTED_TDL_EXTENSIONS.has(ext)) {
                        items.push({
                            label: entryName,
                            kind: CompletionItemKind.File,
                            detail: 'File',
                            insertText: entryName,
                        });
                    }
                } else if (stat.isDirectory()) {
                    items.push({
                        label: entryName,
                        kind: CompletionItemKind.Folder,
                        detail: 'Directory',
                        insertText: entryName + '\\',
                    });
                }
            }
        }
    } catch {
        // Ignore fs errors silently for autocomplete
    }

    return items;
}
