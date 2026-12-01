import { CompletionItem, CompletionItemKind } from 'vscode-languageserver/node';
import { DocumentStateStore } from '../../../services/documentStateStore';
import { getSuggestionsForDefinitionType } from './definitionProvider';
import { getFieldsInScope } from '../../../semantics/scopeManager';
import { ScopeManager } from '../../../semantics/scopeManager';

export function provideVariableCompletions(
    stateStore: DocumentStateStore,
    uri: string,
    offset: number,
    partial: string,
    isActive: boolean
): CompletionItem[] {
    const items: CompletionItem[] = [];
    
    // 1. All reachable variables from scope (Lexical + Structural + Use)
    const scopeManager = stateStore.getScopeManager(uri);
    const scope = scopeManager.getScopeAt(uri, offset);
    if (scope) {
        const reachableVars = scopeManager.getAllVariablesInScope(scope);
        for (const [varName, varInfo] of reachableVars.entries()) {
            if (varInfo.definitionType !== 'Formula' && varInfo.definitionType !== 'System Formula') {
                if (partial === '' || varName.toLowerCase().includes(partial.toLowerCase())) {
                    items.push({
                        label: varInfo.name || varName, // Use original casing if available
                        kind: CompletionItemKind.Variable,
                        detail: `Scoped Variable`,
                        insertText: varInfo.name || varName,
                        sortText: '0_' + varName.toLowerCase()
                    });
                }
            }
        }
    }
    
    // 2. Project & Global variables + definitions (strictly within active Project Scope)
    const seen = new Set(items.map(i => i.label.toLowerCase()));
    for (const varInfo of scopeManager.getAllGlobalVariables()) {
        const lower = (varInfo.name || '').toLowerCase();
        if (!lower || seen.has(lower)) continue;
        if (partial === '' || lower.includes(partial.toLowerCase())) {
            seen.add(lower);
            items.push({
                label: varInfo.name,
                kind: CompletionItemKind.Variable,
                detail: varInfo.definitionType || 'Variable',
                insertText: varInfo.name,
                sortText: '1_' + lower
            });
        }
    }
    for (const item of [
        ...getSuggestionsForDefinitionType('Variable', partial, scopeManager, isActive),
        ...getSuggestionsForDefinitionType('System Variable', partial, scopeManager, isActive)
    ]) {
        const lower = item.label.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            items.push(item);
        }
    }

    return items;
}

export function provideFormulaCompletions(
    stateStore: DocumentStateStore,
    uri: string,
    offset: number,
    partial: string,
    isLocal: boolean = true
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const scopeMgr = stateStore.getScopeManager(uri);
    
    if (isLocal) {
        const currentScope = scopeMgr.getScopeAt(uri, offset);
        if (currentScope) {
            // Only fetch formulas defined directly in the current scope chain
            const reachableVars = scopeMgr.getAllFormulasInScope(currentScope, undefined, true);
            for (const [varName, varInfo] of reachableVars.entries()) {
                if (varInfo.definitionType === 'Formula' || varInfo.definitionType === 'System Formula') {
                    if (partial === '' || varName.toLowerCase().includes(partial.toLowerCase())) {
                        items.push({
                            label: varInfo.name || varName, // Use original casing if available
                            kind: CompletionItemKind.Value,
                            detail: `Formula`,
                            insertText: varInfo.name || varName,
                            sortText: '0_' + varName.toLowerCase()
                        });
                    }
                }
            }
        }
    } else {
        // Global & Project formula definitions (for @@)
        for (const varInfo of scopeMgr.getAllFormulas()) {
            const label = varInfo.name;
            if (label && (partial === '' || label.toLowerCase().includes(partial.toLowerCase()))) {
                items.push({
                    label,
                    kind: CompletionItemKind.Value,
                    detail: `Global Formula`,
                    insertText: label,
                    sortText: '0_' + label.toLowerCase()
                });
            }
        }
    }

    return items;
}

export function provideFieldReferenceCompletions(
    stateStore: DocumentStateStore,
    uri: string,
    offset: number,
    partial: string
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const scopeMgr = stateStore.getScopeManager(uri);
    
    const currentScope = scopeMgr.getScopeAt(uri, offset);
    if (!currentScope) return items;

    const fields = getFieldsInScope(
        { state: scopeMgr, initialScope: currentScope, visitedScopes: new Set() },
        scopeMgr.globalScope,
        scopeMgr.projectScope
    );

    for (const field of fields) {
        if (partial === '' || (field.name && field.name.toLowerCase().includes(partial.toLowerCase()))) {
            items.push({
                label: field.name,
                kind: CompletionItemKind.Field,
                detail: `Field Reference`,
                insertText: field.name,
                sortText: '0_' + field.name.toLowerCase()
            });
        }
    }

    return items;
}
