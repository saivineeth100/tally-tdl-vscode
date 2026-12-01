import { Location } from 'vscode-languageserver';
import { DocumentStateStore } from '../services/documentStateStore';
import { DocumentRepository } from '../ports/documentRepository';
import { findReferenceAtOffset } from './definition';
import { normalizeUri } from '../utils/uri';
import { walkAST } from '../core/ast/astQuery';
import { SyntaxKind, IdentifierNode } from '../core/ast/ast';
import { positionAt } from '../utils/positionUtils';
import { DocumentLoader } from '../services/documentLoader';
import { IncludeGraphManager } from '../services/includeGraphManager';

export interface TdlReferenceLocation extends Location {
    isModifier?: boolean;
    isDefinition?: boolean;
}

export async function findReferences(
    stateStore: DocumentStateStore,
    docs: DocumentRepository,
    documentLoader: DocumentLoader,
    includeGraphManager: IncludeGraphManager,
    uri: string,
    offset: number,
    includeDeclaration: boolean = true,
    scopeUri?: string
): Promise<TdlReferenceLocation[]> {
    const locations: TdlReferenceLocation[] = [];
    const normUri = normalizeUri(uri);
    const sourceDoc = docs.get(uri);
    const sourceDocState = stateStore.get(normUri);
    
    if (!sourceDoc || !sourceDocState) return locations;

    // Determine what we are trying to find references for.
    // It could be a reference or a definition where the cursor currently is.
    const refInfo = findReferenceAtOffset(
        sourceDocState.sourceFile,
        offset,
        sourceDoc.getText(),
        stateStore.getScopeManager(normUri, sourceDoc.languageId),
        uri
    );

    let targetName: string | undefined;
    let targetType: string | undefined;

    if (refInfo) {
        targetName = refInfo.name;
        targetType = refInfo.expectedType;
    } else {
        // Maybe the cursor is on the definition name itself or inside a System definition
        for (const def of sourceDocState.sourceFile.definitions) {
            const isSystem = def.type?.text?.toLowerCase() === 'system';
            
            if (isSystem) {
                for (const attr of def.attributes) {
                    if (attr.name && offset >= attr.name.start && offset <= attr.name.end) {
                        targetName = attr.name.text;
                        const sysType = def.name?.text?.toLowerCase();
                        if (sysType === 'formula' || sysType === 'formulae') {
                            targetType = 'Formula';
                        } else if (sysType === 'variable' || sysType === 'variables') {
                            targetType = 'Variable';
                        }
                        
                        if (includeDeclaration) {
                            locations.push({
                                uri: uri,
                                range: {
                                    start: sourceDoc.positionAt(attr.name.start),
                                    end: sourceDoc.positionAt(attr.name.end)
                                }
                            });
                        }
                        break;
                    }
                }
                if (targetName) break;
            } else if (def.name && offset >= def.name.start && offset <= def.name.end) {
                targetName = def.name.text;
                targetType = def.type.text;
                
                // Add the definition itself to the references
                if (includeDeclaration) {
                    locations.push({
                        uri: uri,
                        range: {
                            start: sourceDoc.positionAt(def.name.start),
                            end: sourceDoc.positionAt(def.name.end)
                        },
                        isDefinition: true
                    });
                }
                break;
            } else {
                // Check if cursor is on an attribute name (like an implicit local formula)
                for (const attr of def.attributes) {
                    if (attr.name && offset >= attr.name.start && offset <= attr.name.end) {
                        const scopeMgr = stateStore.getScopeManager(normUri, sourceDoc.languageId);
                        const scope = scopeMgr.getScopeAt(uri, offset);
                        if (scope) {
                            const formulaDef = scopeMgr.resolveFormula(attr.name.text, scope);
                            if (formulaDef && formulaDef.uri === uri && formulaDef.start === attr.name.start) {
                                targetName = attr.name.text;
                                targetType = 'Formula';
                                if (includeDeclaration) {
                                    locations.push({
                                        uri: uri,
                                        range: {
                                            start: sourceDoc.positionAt(attr.name.start),
                                            end: sourceDoc.positionAt(attr.name.end)
                                        }
                                    });
                                }
                                break;
                            }
                        }
                    }
                }
                if (targetName) break;
            }
        }
    }

    if (!targetName) return locations;

    const lowerTargetName = targetName.toLowerCase();
    const lowerTargetType = targetType?.toLowerCase();

    const scopeMgr = stateStore.getScopeManager(normUri, sourceDoc.languageId);
    const candidateUris = scopeMgr.projectScope.referenceIndex.getCandidateUris(targetName);
    
    if (candidateUris && candidateUris.size === 0) return locations;
    
    const searchScope = candidateUris || new Set<string>();
    const targetScopeUri = scopeUri ? normalizeUri(scopeUri) : null;
    
    // Iterate through candidate documents containing the symbol
    for (const docUri of searchScope) {
        const normDocUri = normalizeUri(docUri);
        
        // 1. If searching within a specific file scope, match the URI
        if (targetScopeUri && normDocUri !== targetScopeUri) {
            continue;
        }
        
        // 2. If searching project-wide, skip standalone files (workspace scope) except the file itself
        if (!targetScopeUri && normDocUri !== normUri && scopeMgr.isFileWorkspaceScope(normDocUri)) {
            continue;
        }

        const docState = stateStore.get(normDocUri);
        if (!docState) continue;
        
        // 1. Add the definition itself if it resides in this file (once per file)
        if (includeDeclaration) {
            for (const def of docState.sourceFile.definitions) {
                if (def.type?.text?.toLowerCase() === 'system') {
                    const sysType = def.name?.text?.toLowerCase();
                    const matchesSysKind =
                        (sysType === 'formula' || sysType === 'formulae') ? (!lowerTargetType || lowerTargetType === 'formula') :
                        (sysType === 'variable' || sysType === 'variables') ? (!lowerTargetType || lowerTargetType === 'variable') :
                        sysType === 'udf' ? (!lowerTargetType || lowerTargetType === 'udf') : false;
                    if (matchesSysKind) {
                        for (const attr of def.attributes) {
                            if (attr.name && attr.name.text.toLowerCase() === lowerTargetName) {
                                locations.push({
                                    uri: normDocUri,
                                    range: {
                                        start: positionAt(attr.name.start, docState.sourceFile.lineOffsets),
                                        end: positionAt(attr.name.end, docState.sourceFile.lineOffsets)
                                    },
                                    isDefinition: true
                                });
                            }
                        }
                    }
                } else if (def.name && def.name.text.toLowerCase() === lowerTargetName) {
                    if (!lowerTargetType || def.type.text.toLowerCase() === lowerTargetType) {
                        locations.push({
                            uri: normDocUri,
                            range: {
                                start: positionAt(def.name.start, docState.sourceFile.lineOffsets),
                                end: positionAt(def.name.end, docState.sourceFile.lineOffsets)
                            },
                            isDefinition: true
                        });
                    }
                }
            }
        }

        // 2. Fast AST walk to find references/usages only
        walkAST(docState.sourceFile, (node) => {
            if (node.kind === SyntaxKind.Identifier && (node as IdentifierNode).text?.toLowerCase() === lowerTargetName) {
                // Use findReferenceAtOffset to verify this occurrence references our target
                const matchRefInfo = findReferenceAtOffset(
                    docState.sourceFile,
                    node.start,
                    '', // unused text
                    stateStore.getScopeManager(normDocUri, docState.document?.languageId),
                    normDocUri
                );
                
                if (matchRefInfo && matchRefInfo.name.toLowerCase() === lowerTargetName) {
                    if (!lowerTargetType || !matchRefInfo.expectedType || matchRefInfo.expectedType.toLowerCase() === lowerTargetType || lowerTargetType === 'variable') {
                        // It's a match!
                        locations.push({
                            uri: normDocUri,
                            range: {
                                start: positionAt(matchRefInfo.start, docState.sourceFile.lineOffsets),
                                end: positionAt(matchRefInfo.end, docState.sourceFile.lineOffsets)
                            },
                            isModifier: matchRefInfo.isModifier === true
                        });
                    }
                }
            }
        });
    }

    // Filter duplicates
    const uniqueLocations = filterDuplicateLocations(locations);
    return uniqueLocations;
}



function filterDuplicateLocations(locations: TdlReferenceLocation[]): TdlReferenceLocation[] {
    const seen = new Set<string>();
    return locations.filter(loc => {
        const key = `${loc.uri}:${loc.range.start.line}:${loc.range.start.character}-${loc.range.end.line}:${loc.range.end.character}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
