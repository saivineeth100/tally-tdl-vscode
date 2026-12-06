import { CompletionItem, CompletionItemKind } from 'vscode-languageserver/node';
import { DefinitionNode } from '../../../core/ast/ast';
import { DocumentStateStore } from '../../../services/documentStateStore';
import { getSuggestionsForDefinitionType } from './definitionProvider';
import {
    getFieldsInScope,
    inferContextFromTextBeforeCursor,
    resolveAccessNameScopes,
    ScopeManager
} from '../../../semantics/scopeManager';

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
    partial: string,
    textBefore?: string,
    currentDef?: DefinitionNode
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const scopeMgr = stateStore.getScopeManager(uri);
    
    const currentScope = scopeMgr.getScopeAt(uri, offset);
    if (!currentScope) return items;

    const runtimeCtx = textBefore !== undefined
        ? inferContextFromTextBeforeCursor(scopeMgr, uri, offset, textBefore, currentDef)
        : undefined;
    const effectiveInterfaceScope = runtimeCtx?.interfaceScope || currentScope;

    const fields = getFieldsInScope(
        { state: scopeMgr, initialScope: effectiveInterfaceScope, visitedScopes: new Set() },
        scopeMgr.globalScope,
        scopeMgr.projectScope
    );

    const seen = new Set<string>();
    for (const field of fields) {
        if (!field.name || field.name.startsWith('$')) continue;
        const lower = field.name.toLowerCase();
        if (seen.has(lower)) continue;
        if (partial === '' || lower.includes(partial.toLowerCase())) {
            seen.add(lower);
            items.push({
                label: field.name,
                kind: CompletionItemKind.Field,
                detail: `Field Reference`,
                insertText: field.name,
                sortText: '0_' + lower
            });
        }
    }

    return items;
}

export function provideMethodCompletions(
    scopeManager: ScopeManager,
    uri: string,
    offset: number,
    partial: string,
    textBefore: string,
    currentDef?: DefinitionNode
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    const runtimeCtx = inferContextFromTextBeforeCursor(scopeManager, uri, offset, textBefore, currentDef);
    let stack = [...runtimeCtx.sourceSchemaStack];
    let filterText = partial;

    const dotMatch = partial.match(/^(\.+)(.*)$/);
    if (dotMatch) {
        const dotCount = dotMatch[1].length;
        filterText = dotMatch[2];
        const pops = dotCount >= 2 ? dotCount - 1 : 0;
        stack = pops > 0 ? stack.slice(pops) : stack;
    } else {
        const ancMatch = partial.match(/^(_+)\$(.*)$/);
        if (ancMatch) {
            const pops = ancMatch[1].length;
            filterText = ancMatch[2];
            stack = stack.slice(pops);
        }
    }

    const lowerFilter = filterText.toLowerCase();
    const activeSchemaName = stack[0];

    if (activeSchemaName) {
        const schema = scopeManager.resolveSchema(activeSchemaName);
        if (schema) {
            for (const prop of schema.properties.values()) {
                const name = prop.Name;
                if (!name) continue;
                const lower = name.toLowerCase();
                if (seen.has(lower)) continue;
                if (lowerFilter === '' || lower.includes(lowerFilter)) {
                    seen.add(lower);
                    const typeInfo = prop.IsRepeated
                        ? `Repeated -> ${prop.ObjectName || prop.DataType || 'Object'}`
                        : (prop.DataType || 'String');
                    items.push({
                        label: name,
                        kind: prop.UdfId !== undefined ? CompletionItemKind.Property : CompletionItemKind.Field,
                        detail: `${schema.name}.${name} (${typeInfo})`,
                        insertText: name,
                        sortText: (prop.IsExtension ? '1_' : '0_') + lower
                    });
                }
            }
        }
    }

    for (const computed of runtimeCtx.collectionComputedMethods) {
        const lower = computed.toLowerCase();
        if (seen.has(lower)) continue;
        if (lowerFilter === '' || lower.includes(lowerFilter)) {
            seen.add(lower);
            items.push({
                label: computed,
                kind: CompletionItemKind.Field,
                detail: 'Collection Computed / Fetched Method',
                insertText: computed,
                sortText: '0_' + lower
            });
        }
    }

    if (!activeSchemaName) {
        for (const udf of scopeManager.getAllUdfs()) {
            const lower = udf.name.toLowerCase();
            if (seen.has(lower)) continue;
            if (lowerFilter === '' || lower.includes(lowerFilter)) {
                seen.add(lower);
                items.push({
                    label: udf.name,
                    kind: CompletionItemKind.Property,
                    detail: `UDF (${udf.dataType || 'String'})`,
                    insertText: udf.name,
                    sortText: '2_' + lower
                });
            }
        }
    }

    return items;
}

export function provideAccessNameCompletions(
    scopeManager: ScopeManager,
    uri: string,
    offset: number,
    defType: string,
    partial: string
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    const lowerPartial = partial.toLowerCase();
    const initialScope = scopeManager.getScopeAt(uri, offset);

    const entries = scopeManager.getAllAccessNames(defType);
    for (const entry of entries) {
        const lower = entry.accessName.toLowerCase();
        if (seen.has(lower)) continue;
        if (lowerPartial === '' || lower.includes(lowerPartial)) {
            seen.add(lower);
            const inReport = initialScope
                ? resolveAccessNameScopes(scopeManager, defType, entry.accessName, initialScope).some(s =>
                    entry.defIds.some(id => scopeManager.normalizeScopeId(id) === scopeManager.normalizeScopeId(s.id))
                )
                : false;
            items.push({
                label: entry.accessName,
                kind: CompletionItemKind.Reference,
                detail: `${defType} Access Name (${entry.defIds.join(', ')})`,
                insertText: entry.accessName,
                sortText: (inReport ? '0_' : '1_') + lower
            });
        }
    }

    return items;
}
