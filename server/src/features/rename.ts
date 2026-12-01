import { WorkspaceEdit, TextEdit, RenameParams, PrepareRenameParams, Range } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DocumentStateStore } from '../services/documentStateStore';
import { DocumentRepository } from '../ports/documentRepository';
import { findReferences } from './references';
import { findReferenceAtOffset } from './definition';
import { DocumentLoader } from '../services/documentLoader';
import { IncludeGraphManager } from '../services/includeGraphManager';
import { stripTdlPrefix } from '../utils/normalizeUtils';

/**
 * Adjusts a symbol reference range so leading TDL sigils ($$, ##, @@, $, #, @)
 * are preserved during rename and prepareRename.
 */
function adjustRangeForPrefix(doc: TextDocument, range: Range): Range {
    const startOffset = doc.offsetAt(range.start);
    const endOffset = doc.offsetAt(range.end);
    const originalText = doc.getText(range);
    const { prefix } = stripTdlPrefix(originalText);
    const prefixLen = prefix.length;

    return {
        start: doc.positionAt(startOffset + prefixLen),
        end: doc.positionAt(endOffset)
    };
}

export async function renameSymbol(
    params: RenameParams,
    stateStore: DocumentStateStore,
    docs: DocumentRepository,
    documentLoader: DocumentLoader,
    includeGraphManager: IncludeGraphManager
): Promise<WorkspaceEdit | null> {
    const uri = params.textDocument.uri;
    const doc = docs.get(uri);
    if (!doc) return null;

    const offset = doc.offsetAt(params.position);
    const newName = params.newName;

    if (!newName || newName.trim() === '') {
        return null;
    }

    const locations = await findReferences(stateStore, docs, documentLoader, includeGraphManager, uri, offset, true);
    if (locations.length === 0) return null;

    const changes: { [uri: string]: TextEdit[] } = {};

    for (const loc of locations) {
        if (!changes[loc.uri]) {
            changes[loc.uri] = [];
        }

        const locDoc = docs.get(loc.uri);
        if (locDoc) {
            changes[loc.uri].push(TextEdit.replace(adjustRangeForPrefix(locDoc, loc.range), newName));
        } else {
            // Document not open — use pre-computed ranges where available
            let handled = false;
            const docState = stateStore.get(loc.uri);
            const scopeManager = stateStore.getScopeManager(loc.uri, docState?.document?.languageId);
            const symbols = scopeManager.getSymbolsInDocument(loc.uri);

            for (const sym of symbols) {
                if (sym.selectionRange && sym.range) {
                    if ((sym.range.start.line === loc.range.start.line && sym.range.start.character === loc.range.start.character) ||
                        (sym.selectionRange.start.line === loc.range.start.line && sym.selectionRange.start.character === loc.range.start.character)) {
                        changes[loc.uri].push(TextEdit.replace(sym.selectionRange, newName));
                        handled = true;
                        break;
                    }
                }
            }

            if (handled) continue;

            // Fallback for references: read from disk to preserve prefixes
            try {
                const closedDoc = await documentLoader.loadDocument(loc.uri);
                if (closedDoc) {
                    changes[loc.uri].push(TextEdit.replace(adjustRangeForPrefix(closedDoc, loc.range), newName));
                }
            } catch (err) {
                console.warn(`[rename] Error reading file ${loc.uri}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
                changes[loc.uri].push(TextEdit.replace(loc.range, newName));
            }
        }
    }

    return { changes };
}

export async function prepareRename(
    params: PrepareRenameParams,
    stateStore: DocumentStateStore,
    docs: DocumentRepository,
    documentLoader: DocumentLoader,
    includeGraphManager: IncludeGraphManager
): Promise<Range | { range: Range, placeholder: string } | null> {
    const uri = params.textDocument.uri;
    const doc = docs.get(uri);
    if (!doc) return null;

    const offset = doc.offsetAt(params.position);
    const docState = stateStore.get(uri);
    if (!docState) return null;

    const refInfo = findReferenceAtOffset(
        docState.sourceFile,
        offset,
        doc.getText(),
        stateStore.getScopeManager(uri, doc.languageId),
        uri
    );

    if (refInfo) {
        const rawRange: Range = {
            start: doc.positionAt(refInfo.start),
            end: doc.positionAt(refInfo.end)
        };
        return {
            range: adjustRangeForPrefix(doc, rawRange),
            placeholder: refInfo.name
        };
    }

    // Check if we are on a definition name
    for (const def of docState.sourceFile.definitions) {
        if (def.name && offset >= def.name.start && offset <= def.name.end) {
            return {
                range: {
                    start: doc.positionAt(def.name.start),
                    end: doc.positionAt(def.name.end)
                },
                placeholder: def.name.text
            };
        }
    }

    return null;
}
