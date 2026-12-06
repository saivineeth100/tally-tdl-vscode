import { CompletionItem, CompletionItemKind, MarkupKind } from 'vscode-languageserver/node';
import { normalizeTypeName } from '../../../utils/normalizeUtils';
import {
    inferContextFromTextBeforeCursor,
    inferDeclarativeDataContext,
    resolveAccessNameScopes,
    resolveSchemaMember,
    ScopeManager
} from '../../../semantics/scopeManager';

export function provideXmlSchemaAttributeCompletions(
    scopeManager: ScopeManager,
    tagPath: string[],
    partial: string
): CompletionItem[] {
    const items: CompletionItem[] = [];

    const primarySchemas = scopeManager.getAllPrimarySchemas();

    // Find the primary schema tag in the tagPath (searching backwards from current position)
    let rootTagIdx = -1;
    let rootTag = '';
    for (let i = tagPath.length - 1; i >= 0; i--) {
        if (primarySchemas.some(s => s.toUpperCase() === tagPath[i].toUpperCase())) {
            rootTagIdx = i;
            rootTag = tagPath[i];
            break;
        }
    }

    if (rootTagIdx !== -1) {
        let currentSchema = scopeManager.resolveSchema(rootTag);

        for (let i = rootTagIdx + 1; i < tagPath.length; i++) {
            const step = tagPath[i];
            const normalizedStep = step.toUpperCase().replace(/\s+/g, '').replace(/\.LIST$/, '');
            const complexPropKey = Array.from(currentSchema?.complexProperties?.keys() || []).find((k: string) => k.toUpperCase().replace(/\s+/g, '').replace(/\.LIST$/, '') === normalizedStep);
            if (complexPropKey) {
                const nextSchemaName = currentSchema!.complexProperties!.get(complexPropKey)!;
                currentSchema = scopeManager.resolveSchema(nextSchemaName);
            } else {
                currentSchema = undefined;
                break;
            }
        }

        if (currentSchema) {
            const systemAttributes = [
                { name: 'Action', type: 'String', values: ['Create', 'Alter', 'Delete'] },
                { name: 'NAME', type: 'String' }
            ];
            
            if (currentSchema.name.toUpperCase() === 'VOUCHER') {
                systemAttributes.push(
                    { name: 'VCHTYPE', type: 'String' },
                    { name: 'OBJVIEW', type: 'String', values: ['Accounting Voucher View', 'Invoice Voucher View'] }
                );
            }

            for (const sysAttr of systemAttributes) {
                if (partial === '' || sysAttr.name.toLowerCase().includes(partial.toLowerCase())) {
                    items.push({
                        label: sysAttr.name,
                        kind: CompletionItemKind.Property,
                        detail: `System Attribute (${sysAttr.type})`,
                        insertText: `${sysAttr.name}="$1"$0`,
                        insertTextFormat: 2,
                        sortText: '0_' + sysAttr.name.toLowerCase()
                    });
                }
            }

            if (currentSchema.properties) {
                for (const [propName, propDef] of currentSchema.properties) {
                    let displayProp = propName.toUpperCase().replace(/\s+/g, '');
                    let insertText = '';
                    
                    if (propDef.IsComplex) {
                        if (!displayProp.endsWith('.LIST')) {
                            displayProp += '.LIST';
                        }
                        insertText = `${displayProp}>\n\t$0\n</${displayProp}>`;
                    } else if (propDef.IsRepeated) {
                        if (!displayProp.endsWith('.LIST')) {
                            displayProp += '.LIST';
                        }
                        const innerTag = propName.toUpperCase().replace(/\s+/g, '');
                        const cleanType = propDef.DataType ? propDef.DataType.split(' ')[0] : '';
                        const typeAttr = cleanType ? ` TYPE="${cleanType}"` : '';
                        insertText = `${displayProp}${typeAttr}>\n\t<${innerTag}>$0</${innerTag}>\n</${displayProp}>`;
                    } else {
                        insertText = `${displayProp}>$0</${displayProp}>`;
                    }

                    if (partial === '' || displayProp.toLowerCase().includes(partial.toLowerCase()) || propName.toLowerCase().includes(partial.toLowerCase())) {
                        items.push({
                            label: displayProp,
                            kind: CompletionItemKind.Property,
                            detail: `Schema Property (${propDef.DataType || 'String'})`,
                            insertText: insertText,
                            insertTextFormat: 2,
                            documentation: { kind: MarkupKind.Markdown, value: `Type: ${propDef.DataType || 'String'}\nOriginal Name: ${propName}` },
                            sortText: displayProp});
                    }
                }
            }
        }
    }
    
    return items;
}

import { provideAttributeValueCompletions } from './attributeProvider';
import { DefinitionNode } from '../../../core/ast/ast';

export function provideXmlAttributeValueCompletions(
    scopeManager: ScopeManager,
    tagPath: string[],
    attributeName: string,
    partial: string,
    currentDef?: DefinitionNode,
    scope?: Set<string>
): CompletionItem[] | null {
    const items: CompletionItem[] = [];

    const primarySchemas = scopeManager.getAllPrimarySchemas();

    let rootTagIdx = -1;
    let rootTag = '';
    for (let i = tagPath.length - 1; i >= 0; i--) {
        if (primarySchemas.some(s => s.toUpperCase() === tagPath[i].toUpperCase())) {
            rootTagIdx = i;
            rootTag = tagPath[i];
            break;
        }
    }

    if (rootTagIdx !== -1) {
        let currentSchema = scopeManager.resolveSchema(rootTag);

        for (let i = rootTagIdx + 1; i < tagPath.length - 1; i++) {
            const step = tagPath[i];
            const normalizedStep = step.toUpperCase().replace(/\s+/g, '').replace(/\.LIST$/, '');
            const complexPropKey = Array.from(currentSchema?.complexProperties?.keys() || []).find((k: string) => k.toUpperCase().replace(/\s+/g, '').replace(/\.LIST$/, '') === normalizedStep);
            if (complexPropKey) {
                const nextSchemaName = currentSchema!.complexProperties!.get(complexPropKey)!;
                currentSchema = scopeManager.resolveSchema(nextSchemaName);
            } else {
                currentSchema = undefined;
                break;
            }
        }

        if (currentSchema) {
            const normalizedAttrName = attributeName.toUpperCase().replace(/\s+/g, '').replace(/\.LIST$/, '');
            
            if (normalizedAttrName === 'ACTION') {
                const actions = ['Create', 'Alter', 'Delete'];
                for (const action of actions) {
                    if (partial === '' || action.toLowerCase().includes(partial.toLowerCase())) {
                        items.push({
                            label: action,
                            kind: CompletionItemKind.Value,
                            insertText: action,
                            sortText: '0_' + action.toLowerCase()
                        });
                    }
                }
            } else if (normalizedAttrName === 'OBJVIEW' && currentSchema.name.toUpperCase() === 'VOUCHER') {
                const views = ['Accounting Voucher View', 'Invoice Voucher View'];
                for (const view of views) {
                    if (partial === '' || view.toLowerCase().includes(partial.toLowerCase())) {
                        items.push({
                            label: view,
                            kind: CompletionItemKind.Value,
                            insertText: view,
                            sortText: '0_' + view.toLowerCase()
                        });
                    }
                }
            }

            if (currentSchema.properties) {
                const propKey = Array.from(currentSchema.properties.keys()).find((k: string) => k.toUpperCase().replace(/\s+/g, '').replace(/\.LIST$/, '') === normalizedAttrName);
                if (propKey) {
                    const propDef = currentSchema.properties.get(propKey)!;
                    if (propDef.DataType?.toLowerCase() === 'logical') {
                        const logicalValues = ['Yes', 'No'];
                        for (const val of logicalValues) {
                            if (partial === '' || val.toLowerCase().includes(partial.toLowerCase())) {
                                items.push({
                                    label: val,
                                    kind: CompletionItemKind.Value,
                                    detail: 'Logical value',
                                    insertText: val,
                                    sortText: '0_' + val.toLowerCase()});
                            }
                        }
                    } else {
                        if (currentDef) {
                            items.push(...provideAttributeValueCompletions(scopeManager, currentDef.type.text, {
                                type: 'attribute_value',
                                attributeName: propDef.Name,
                                paramIndex: 0,
                                partial: partial,
                                hasModifier: false
                            }, scope));
                        }
                    }
                }
            }
        }
    }
    
    return rootTagIdx !== -1 ? items : null;
}

export function provideSchemaTypeCompletions(scopeManager: ScopeManager, partial: string): CompletionItem[] {
    const items: CompletionItem[] = [];
    const schemas = scopeManager.getAllPrimarySchemas();
    const normalizedSchemaPartial = normalizeTypeName(partial);
    for (const schema of schemas) {
        if (normalizedSchemaPartial === '' || normalizeTypeName(schema).includes(normalizedSchemaPartial)) {
            const displayType = schema.toUpperCase().replace(/\s+/g, '');
            items.push({
                label: displayType,
                kind: CompletionItemKind.Class,
                detail: 'TDL Schema Type',
                insertText: `${displayType}>\n\t$0\n</${displayType}>`,
                insertTextFormat: 2,
                sortText: schema.toLowerCase()});
        }
    }
    return items;
}

/**
 * Provides schema property and complex child object completions after `$Method.`, `$..Method.`,
 * `$(Schema, ...).Path.`, or `$(Part|Line, "AccessName").Path.`.
 */
export function provideMethodPropertyCompletions(
    scopeManager: ScopeManager,
    partial: string,
    currentDef?: DefinitionNode,
    uri: string = '',
    offset: number = 0,
    textBefore: string = ''
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();

    const complexMatch = partial.match(/^\$\(\s*([^,)]+)(?:,\s*([^)]*))?\)\.?(.*)$/);
    const stepsRaw: string[] = [];
    let currentSchemaName: string | undefined;
    const initialScope = uri ? scopeManager.getScopeAt(uri, offset) : undefined;

    if (complexMatch) {
        const typeArg = complexMatch[1].trim();
        const idArg = (complexMatch[2] || '').replace(/^["']|["']$/g, '').trim();
        stepsRaw.push(...complexMatch[3].split('.'));

        const normType = normalizeTypeName(typeArg);
        if ((normType === 'part' || normType === 'line') && idArg) {
            const accessScopes = resolveAccessNameScopes(scopeManager, typeArg, idArg, initialScope);
            if (accessScopes.length > 0) {
                const targetCtx = inferDeclarativeDataContext(scopeManager, accessScopes[0]);
                currentSchemaName = targetCtx.sourceSchemaStack[0];
            }
        } else {
            currentSchemaName = typeArg;
        }
    } else {
        let clean = partial.replace(/^_*\$+\s*/, '');
        let pops = 0;
        const ancMatch = partial.match(/^(_+)\$/);
        if (ancMatch) {
            pops = ancMatch[1].length;
        } else {
            const dotPrefix = clean.match(/^(\.+)(.*)$/);
            if (dotPrefix) {
                pops = dotPrefix[1].length >= 2 ? dotPrefix[1].length - 1 : 0;
                clean = dotPrefix[2];
            }
        }

        const parts = clean.split('.');
        const headStep = parts[0]?.replace(/\[[^\]]*\]$/, '').trim();
        if (parts.length <= 1 || !headStep) {
            return items;
        }
        stepsRaw.push(...parts.slice(1));

        const runtimeCtx = uri
            ? inferContextFromTextBeforeCursor(scopeManager, uri, offset, textBefore, currentDef)
            : { sourceSchemaStack: [] as string[], targetSchemaStack: [] as string[], collectionComputedMethods: new Set<string>() };
        const stack = pops > 0 ? runtimeCtx.sourceSchemaStack.slice(pops) : runtimeCtx.sourceSchemaStack;

        if (stack.length > 0) {
            const member = resolveSchemaMember(scopeManager, stack[0], headStep);
            if (member?.targetSchemaName) {
                currentSchemaName = member.targetSchemaName;
            }
        }

        if (!currentSchemaName) {
            const directSchema = scopeManager.resolveSchema(headStep);
            if (directSchema) {
                currentSchemaName = directSchema.name;
            }
        }
    }

    if (!currentSchemaName) {
        return items;
    }

    let currentSchema = scopeManager.resolveSchema(currentSchemaName);
    const propertyPartial = (stepsRaw.pop() ?? '').trim().toLowerCase();

    for (const step of stepsRaw) {
        if (!currentSchema) break;
        const cleanStep = normalizeTypeName(step.replace(/\[[^\]]*\]$/, '')).replace(/\.list$/, '');
        if (!cleanStep) continue;
        const member = resolveSchemaMember(scopeManager, currentSchema.name, cleanStep);
        if (!member?.targetSchemaName) {
            currentSchema = undefined;
            break;
        }
        currentSchema = scopeManager.resolveSchema(member.targetSchemaName);
    }

    if (!currentSchema) {
        return items;
    }

    for (const [propName, propDef] of currentSchema.properties || []) {
        const lowerProp = propName.toLowerCase();
        if (propertyPartial === '' || lowerProp.includes(propertyPartial)) {
            if (seen.has(lowerProp)) continue;
            seen.add(lowerProp);
            items.push({
                label: propName,
                kind: CompletionItemKind.Property,
                detail: `${currentSchema.name}.${propName} (${propDef.DataType || 'String'})`,
                insertText: propName,
                sortText: '0_' + lowerProp,
            });
        }
    }

    return items;
}
