import { SymbolInformation, SymbolKind as LSPSymbolKind, WorkspaceSymbolParams, CancellationToken } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DocumentStateStore } from '../services/documentStateStore';
import { DocumentRepository } from '../ports/documentRepository';
import { DocumentLoader } from '../services/documentLoader';
import { SymbolKind } from 'tally-tdl-shared';
import { symbolKindToLSPSymbolKind } from '../semantics/scopeManager/types';
import { offsetToPosition } from '../utils/positionUtils';

import * as fs from 'fs';
import { URI } from 'vscode-uri';

export async function getWorkspaceSymbols(
    queryInput: string, 
    stateStore: DocumentStateStore,
    docs: DocumentRepository,
    documentLoader: DocumentLoader,
    token?: CancellationToken
): Promise<SymbolInformation[]> {
    let query = queryInput.trim();
    let typeFilter: string | undefined;

    // Extract type filter if query starts with:
    // 1. type: (e.g. "report:daybook")
    // 2. #type (e.g. "#report daybook")
    // 3. @type (e.g. "@report daybook")
    // 4. #type: (e.g. "#report:daybook")
    const colonMatch = query.match(/^[@#]?([a-zA-Z0-9_]+):(.*)$/);
    if (colonMatch) {
        typeFilter = colonMatch[1].trim();
        query = colonMatch[2].trim();
    } else {
        const hashMatch = query.match(/^[@#]([a-zA-Z0-9_]+)\s*(.*)$/);
        if (hashMatch) {
            typeFilter = hashMatch[1].trim();
            query = hashMatch[2].trim();
        }
    }

    const result: SymbolInformation[] = [];
    const MAX_RESULTS = 100;

    const matchedEntries: { sym: any; containerLabel?: string }[] = [];
    const seen = new Set<string>();

    const collectFromManager = (mgr: import('../semantics/scopeManager').ScopeManager, label?: string, includeBase: boolean = true) => {
        if (matchedEntries.length >= MAX_RESULTS || token?.isCancellationRequested) return;
        const hits = mgr.searchWorkspaceSymbols(
            query,
            typeFilter,
            MAX_RESULTS,
            undefined,
            includeBase ? 'all' : 'project'
        );
        for (const sym of hits) {
            const key = `${sym.uri || ''}::${sym.name}::${sym.start}::${sym.definitionType || sym.kind}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const isBase = sym.uri?.startsWith('basetdl://') || sym.uri === 'global:metadata';
            matchedEntries.push({
                sym,
                containerLabel: !isBase && label ? `${sym.definitionType || sym.kind} • ${label}` : sym.definitionType
            });
            if (matchedEntries.length >= MAX_RESULTS) return;
        }
    };

    const allProjects = stateStore.projectRegistry.getAllProjects();
    let isFirst = true;
    for (const proj of allProjects) {
        collectFromManager(proj.scopeManager, proj.name, isFirst);
        isFirst = false;
    }
    for (const nonInc of stateStore.projectRegistry.getAllNonIncludedManagers()) {
        collectFromManager(nonInc, 'Not Included', isFirst);
        isFirst = false;
    }
    // If no project has been opened/scanned yet, search a read-only GlobalScope view
    if (isFirst) {
        collectFromManager(new (await import('../semantics/scopeManager')).ScopeManager(stateStore.globalStore, 'global'), undefined, true);
    }

    const finalMatchedEntries = matchedEntries.slice(0, MAX_RESULTS);

    for (const { sym, containerLabel } of finalMatchedEntries) {
        if (token?.isCancellationRequested) return [];
        let range = {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 }
        };

        if (sym.selectionRange) {
            range = sym.selectionRange;
        } else {
            const textDoc = await documentLoader.loadDocument(sym.uri);
            if (textDoc) {
                range = {
                    start: textDoc.positionAt(sym.start),
                    end: textDoc.positionAt(sym.end)
                };
            }
        }

        let finalName = sym.name;
        if (typeFilter) {
            const prefixLength = queryInput.length - query.length;
            const typedPrefix = queryInput.substring(0, prefixLength).trim();
            finalName = `${typedPrefix} ${sym.name}`;
        }

        result.push({
            name: finalName,
            kind: symbolKindToLSPSymbolKind(sym.kind),
            containerName: containerLabel || sym.definitionType,
            location: {
                uri: sym.uri,
                range: range
            }
        });
    }
    
    return result;
}



