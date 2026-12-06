import { CompletionItem, CompletionItemKind } from 'vscode-languageserver/node';
import { DefinitionNode, SyntaxKind, IdentifierNode, LiteralNode, ListNode } from '../../../core/ast/ast';
import {
    inferDeclarativeDataContext,
    resolveCollectionSchema,
    ScopeManager
} from '../../../semantics/scopeManager/index';
import { normalizeTypeName, normalizeXMLTypeName } from '../../../utils/normalizeUtils';
import { getFunctionSuggestions } from './functionProvider';
import { getSuggestionsForDefinitionType } from './definitionProvider';
import { CompletionContext } from '../contextAnalyzer';
import { Scope } from '../../../semantics/scopeManager/types';
import { SymbolKind } from 'tally-tdl-shared';
import { getExpectedTypeForMenuItem } from '../../../utils/attributeUtils';
import { getDataTypeSpec, TDL_DATATYPES } from '../../../utils/dataTypeUtils';

export function provideAttributeCompletions(
    scopeManager: ScopeManager,
    defTypeName: string,
    partial: string,
    isXml: boolean,
    hasTrailingColon?: boolean
): CompletionItem[] {
    const items: CompletionItem[] = [];
    const normalizedDefType = normalizeTypeName(defTypeName);

    const matchingDefAttributes = scopeManager.globalScope.attributes.get(normalizedDefType);

    if (matchingDefAttributes) {
        const lowerPartial = normalizeTypeName(partial);
        const addedAttrs = new Set<string>();

        for (const [key, attr] of matchingDefAttributes) {
            if (addedAttrs.has(attr.name)) continue;

            const nameMatches = lowerPartial === '' || key.includes(lowerPartial);

            if (nameMatches) {
                addedAttrs.add(attr.name);
                const displayAttr = isXml ? normalizeXMLTypeName(attr.name) : attr.name;
                items.push({
                    label: displayAttr,
                    kind: CompletionItemKind.Property,
                    detail: `${defTypeName} attribute`,
                    insertText: isXml ? `${displayAttr}>$0</${displayAttr}>` : `${displayAttr}${hasTrailingColon ? '' : ' : '}`,
                    insertTextFormat: isXml ? 2 : undefined,
                    data: { type: 'attribute', defType: defTypeName, name: attr.name },
                    sortText: '1_' + attr.name.toLowerCase()});
            }
        }
    }
    return items;
}

export function provideAttributeValueCompletions(
    scopeManager: ScopeManager,
    defTypeName: string,
    context: CompletionContext,
    scope?: Set<string>,
    currentScope?: Scope,
    currentDef?: DefinitionNode
): CompletionItem[] {
    const items: CompletionItem[] = [];
    if (!context.attributeName || context.paramIndex === undefined) return items;

    // Use scopeManager to resolve attribute 
    // Usually attributes exist globally per definition type, so we can just check globalScope.attributes
    const normalizedDefType = normalizeTypeName(defTypeName);
    const normalizedAttr = normalizeTypeName(context.attributeName);

    const attrMap = scopeManager.globalScope.attributes.get(normalizedDefType);

    // Dynamic Schema Property autocomplete for RefersTo: "ObjectField" or Collection Fetch/Compute/NativeMethod
    const attrSymbol = attrMap?.get(normalizedAttr);
    const paramDef = attrSymbol?.parameters?.[context.paramIndex] || attrSymbol?.parameters?.[0];
    const refersTo = (paramDef?.RefersTo || '').toLowerCase().trim();
    const isObjectField = refersTo === 'objectfield' || refersTo.startsWith('objectfield') ||
                          refersTo === 'schemaproperty' || refersTo === 'schema' ||
                          ((normalizedDefType === 'collection' || normalizedDefType === 'object') && 
                           (normalizedAttr === 'fetch' || normalizedAttr === 'nativemethod' || normalizedAttr === 'compute' || normalizedAttr === 'aggrcompute'));

    if (isObjectField) {
        let objectScopeName: string | undefined;
        if (currentScope) {
            const ctx = inferDeclarativeDataContext(scopeManager, currentScope);
            objectScopeName = ctx.sourceSchemaStack[0];
        }

        if (!objectScopeName && currentDef && currentDef.attributes) {
            for (const a of currentDef.attributes) {
                const aName = (a.name?.text || '').toLowerCase().trim();
                if ((normalizedDefType === 'collection' && aName === 'type') || aName === 'object') {
                    if (a.value && Array.isArray(a.value) && a.value.length > 0) {
                        objectScopeName = (a.value[0] as any).text || (a.value[0] as any).name?.text || '';
                    }
                } else if (normalizedDefType === 'collection' && aName === 'source collection') {
                    const srcName = (a.value?.[0] as any)?.text || (a.value?.[0] as any)?.name?.text || '';
                    if (srcName) {
                        const res = resolveCollectionSchema(scopeManager, srcName);
                        objectScopeName = res.schemaName;
                    }
                }
            }
        }

        if (objectScopeName) {
            const schema = scopeManager.resolveSchema(objectScopeName, currentScope || scopeManager.projectScope, scope);

            if (schema) {
                const typedPath = (context.partial || '').split('.');
                const isDotTyped = typedPath.length > 1;
                const rootFilter = typedPath[0].toLowerCase().trim();
                const subFilter = isDotTyped ? typedPath.slice(1).join('.').toLowerCase().trim() : '';

                // Top level '*'
                if (!isDotTyped && (context.partial === '' || context.partial === '*')) {
                    items.push({
                        label: '*',
                        kind: CompletionItemKind.Keyword,
                        detail: 'All Properties',
                        insertText: '*',
                        sortText: '0_*'
                    });
                }

                for (const prop of schema.properties.values()) {
                    if (isDotTyped) {
                        // User typed something like "LedgerEntries." or "Address."
                        if (prop.Name.toLowerCase() === rootFilter && prop.IsComplex && prop.ObjectName) {
                            const subSchema = scopeManager.resolveSchema(prop.ObjectName, currentScope || scopeManager.projectScope, scope);
                            if (subSchema) {
                                items.push({
                                    label: `${prop.Name}.*`,
                                    kind: CompletionItemKind.Keyword,
                                    detail: `All Properties in ${prop.Name}`,
                                    insertText: `${prop.Name}.*`,
                                    sortText: '0_' + prop.Name.toLowerCase() + '.*'
                                });
                                for (const subProp of subSchema.properties.values()) {
                                    const fullSubPath = `${prop.Name}.${subProp.Name}`;
                                    if (subFilter === '' || subProp.Name.toLowerCase().includes(subFilter)) {
                                        items.push({
                                            label: fullSubPath,
                                            kind: CompletionItemKind.Field,
                                            detail: `Nested Schema Property (${prop.ObjectName})`,
                                            insertText: fullSubPath,
                                            sortText: '1_' + fullSubPath.toLowerCase()
                                        });
                                    }
                                }
                            }
                        }
                    } else {
                        const matchesPartial = context.partial === '' || prop.Name.toLowerCase().includes(context.partial.toLowerCase());
                        if (matchesPartial) {
                            items.push({
                                label: prop.Name,
                                kind: CompletionItemKind.Field,
                                detail: prop.IsExtension
                                    ? `Extended / UDF Property (${prop.DataType || 'String'})`
                                    : (prop.IsComplex ? `Complex Property (${prop.ObjectName || 'Object'})` : 'Schema Property'),
                                insertText: prop.Name,
                                sortText: '1_' + prop.Name.toLowerCase()
                            });
                        }

                        // For complex properties (e.g. LedgerEntries, Address), also suggest "${prop.Name}.*" and nested items
                        if (prop.IsComplex && prop.ObjectName) {
                            const starLabel = `${prop.Name}.*`;
                            if (context.partial === '' || starLabel.toLowerCase().includes(context.partial.toLowerCase())) {
                                items.push({
                                    label: starLabel,
                                    kind: CompletionItemKind.Keyword,
                                    detail: `All Properties in ${prop.Name}`,
                                    insertText: starLabel,
                                    sortText: '1_' + starLabel.toLowerCase()
                                });
                            }

                            const subSchema = scopeManager.resolveSchema(prop.ObjectName, currentScope || scopeManager.projectScope, scope);
                            if (subSchema) {
                                for (const subProp of subSchema.properties.values()) {
                                    const fullSubPath = `${prop.Name}.${subProp.Name}`;
                                    if (context.partial !== '' && fullSubPath.toLowerCase().includes(context.partial.toLowerCase())) {
                                        items.push({
                                            label: fullSubPath,
                                            kind: CompletionItemKind.Field,
                                            detail: `Nested Property (${prop.ObjectName})`,
                                            insertText: fullSubPath,
                                            sortText: '2_' + fullSubPath.toLowerCase()
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Also add #Object / Object extensions not already in effective schema
            const existingNames = new Set(items.map(i => i.label.toLowerCase()));
            const globalSymbols = scopeManager.findGlobalSymbolsByName(objectScopeName, scope);
            const objDefs = globalSymbols.filter(s => s.definitionType?.toLowerCase() === 'object' || s.kind === SymbolKind.Object);
            for (const objDef of objDefs) {
                const objScope = scopeManager.findDefinitionScope(`object:${objDef.name}`.toLowerCase());
                if (objScope?.formulas) {
                    for (const [formulaName, sym] of objScope.formulas.entries()) {
                        const label = sym.name || formulaName;
                        if (existingNames.has(label.toLowerCase())) continue;
                        if (context.partial === '' || formulaName.toLowerCase().includes(context.partial.toLowerCase())) {
                            existingNames.add(label.toLowerCase());
                            items.push({
                                label,
                                kind: CompletionItemKind.Field,
                                detail: 'Object Extension Property',
                                insertText: label,
                                sortText: '3_' + formulaName.toLowerCase()
                            });
                        }
                    }
                }
            }
        }
    }

    if (normalizedDefType === 'collection' && normalizedAttr === 'type') {
        const addedSchemas = new Set<string>();
        // Suggest Schema names (Global + project Object/extended schemas) exclusively for Collection Type
        for (const schema of scopeManager.getAllSchemas()) {
            const schemaName = schema.name;
            if (!addedSchemas.has(schemaName.toLowerCase()) && (context.partial === '' || schemaName.toLowerCase().includes(context.partial.toLowerCase()))) {
                addedSchemas.add(schemaName.toLowerCase());
                items.push({
                    label: schemaName,
                    kind: CompletionItemKind.Class,
                    detail: schema.baseSchemaName ? `Extended Schema (${schema.baseSchemaName})` : 'Schema',
                    insertText: schemaName,
                    sortText: '0_' + schemaName.toLowerCase()
                });
            }
        }
    } else if (normalizedAttr === 'object') {
        const addedObjects = new Set<string>();
        if (currentScope && (normalizedDefType === 'part' || normalizedDefType === 'line' || normalizedDefType === 'field')) {
            const parentCtx = inferDeclarativeDataContext(scopeManager, currentScope);
            const activeSchemaName = parentCtx.sourceSchemaStack[0];
            const activeSchema = activeSchemaName ? scopeManager.resolveSchema(activeSchemaName) : undefined;
            if (activeSchema?.complexProperties) {
                for (const [propKey, targetSchema] of activeSchema.complexProperties.entries()) {
                    const lowerProp = propKey.toLowerCase();
                    if (!addedObjects.has(lowerProp) && (context.partial === '' || lowerProp.includes(context.partial.toLowerCase()))) {
                        addedObjects.add(lowerProp);
                        items.push({
                            label: propKey,
                            kind: CompletionItemKind.Property,
                            detail: `Sub-Object of ${activeSchema.name} (${targetSchema})`,
                            insertText: propKey,
                            sortText: '0_' + lowerProp
                        });
                    }
                }
            }
        }
        const addObjects = (defs: Map<string, Map<string, import('tally-tdl-shared').DefinitionSymbol>>) => {
            const objects = defs.get('object');
            if (objects) {
                for (const [objName, objDef] of objects.entries()) {
                    if (!addedObjects.has(objName.toLowerCase())) {
                        if (context.partial === '' || objName.toLowerCase().includes(context.partial.toLowerCase())) {
                            addedObjects.add(objName.toLowerCase());
                            items.push({
                                label: objDef.name || objName,
                                kind: CompletionItemKind.Class,
                                detail: 'Object Definition',
                                insertText: objDef.name || objName,
                                sortText: '0_' + objName.toLowerCase()
                            });
                        }
                    }
                }
            }
        };

        addObjects(scopeManager.globalScope.definitions);
        for (const layer of scopeManager.getAllExternalLayers()) {
            addObjects(layer.definitions);
        }
        const projectObjects = scopeManager.scopeIndex.get('object');
        if (projectObjects) {
            for (const [objName, objScopes] of projectObjects.entries()) {
                for (const objScope of objScopes) {
                    if (objScope.kind === 'Definition') {
                        const ds = objScope as import('../../../semantics/scopeManager').DefinitionScope;
                        if (ds.definition && !addedObjects.has(objName.toLowerCase())) {
                            if (context.partial === '' || objName.toLowerCase().includes(context.partial.toLowerCase())) {
                                addedObjects.add(objName.toLowerCase());
                                items.push({
                                    label: ds.definition.name || objName,
                                    kind: CompletionItemKind.Class,
                                    detail: 'Object Definition',
                                    insertText: ds.definition.name || objName,
                                    sortText: '0_' + objName.toLowerCase()
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    if (!attrMap) return items;

    // Custom Datatypes Sub-type completion
    if (normalizedAttr === 'type' && context.paramIndex === 1 && context.valueParts && context.valueParts.length > 0) {
        const primaryType = context.valueParts[0].trim();
        const spec = getDataTypeSpec(primaryType);
        if (spec && spec.subTypes) {
            for (const subType of spec.subTypes) {
                if (context.partial === '' || subType.toLowerCase().includes(context.partial.toLowerCase())) {
                    items.push({
                        label: subType,
                        kind: CompletionItemKind.EnumMember,
                        detail: `Subtype of ${spec.name}`,
                        insertText: subType,
                        sortText: '0_' + subType.toLowerCase()
                    });
                }
            }
        }
    }

    // Custom Datatypes Formats completion
    if (normalizedAttr === 'format') {
        let declaredDataType: string | undefined;
        const defNode = currentDef;
        if (defNode) {
            const typeAttr = defNode.attributes?.find((a: any) => normalizeTypeName(a.name.text) === 'type');
            if (typeAttr && typeAttr.value.length > 0) {
                const firstVal = typeAttr.value[0];
                if (firstVal.kind === SyntaxKind.Identifier) {
                    declaredDataType = (firstVal as IdentifierNode).text;
                } else if (firstVal.kind === SyntaxKind.Literal) {
                    declaredDataType = (firstVal as LiteralNode).value.toString();
                } else if (firstVal.kind === SyntaxKind.List) {
                    declaredDataType = (firstVal as ListNode).values?.map((v: any) => v.text || v.value || '').join(' ');
                }
                if (declaredDataType) {
                    declaredDataType = declaredDataType.replace(/^["']|["']$/g, '').trim();
                }
            }
        }

        if (declaredDataType) {
            const spec = getDataTypeSpec(declaredDataType);
            if (spec && spec.formats) {
                for (const format of spec.formats) {
                    if (context.partial === '' || format.toLowerCase().includes(context.partial.toLowerCase())) {
                        items.push({
                            label: format,
                            kind: CompletionItemKind.EnumMember,
                            detail: `Format for ${spec.name}`,
                            insertText: format,
                            sortText: '0_' + format.toLowerCase()
                        });
                    }
                }
            }
        }
    }

    const attrDef = attrMap.get(normalizedAttr);
    
    // Special handling for Menu Item List attributes
    const isMenuItemList = attrDef?.type?.toLowerCase() === 'menu item list' && normalizedAttr !== 'indent';
    if (isMenuItemList) {
        const isKeyItem = normalizedAttr === 'keyitem';
        const actionIndex = isKeyItem ? 2 : 1;
        let actionName = '';
        if (context.valueParts && context.valueParts.length > actionIndex) {
            actionName = normalizeTypeName(context.valueParts[actionIndex]);
        }
        
        const expectedTypeStr = getExpectedTypeForMenuItem(attrDef.name, context.paramIndex, actionName, scopeManager);
        
        if (expectedTypeStr === 'Action') {
            const added = new Set<string>();
            for (const [key, action] of scopeManager.globalScope.actions) {
                if (added.has(action.name)) continue;
                
                if (context.partial === '' || action.name.toLowerCase().includes(context.partial.toLowerCase())) {
                    added.add(action.name);
                    items.push({
                        label: action.name,
                        kind: CompletionItemKind.Function,
                        detail: action.description || 'Action',
                        insertText: action.name,
                        sortText: '0_' + action.name.toLowerCase()});
                }
            }
            return items;
        } else if (expectedTypeStr && expectedTypeStr !== 'String') {
            items.push(...getSuggestionsForDefinitionType(expectedTypeStr, context.partial, scopeManager, true, scope));
            return items;
        } else if (expectedTypeStr === 'String') {
            return items;
        }
    }

    if (attrDef && attrDef.parameters && attrDef.parameters.length > 0) {
        const paramIndex = context.paramIndex ?? 0;
        let param = attrDef.parameters[paramIndex];
        if (!param) {
            const lastParam = attrDef.parameters[attrDef.parameters.length - 1];
            if (lastParam.IsList || lastParam.IsVariableArgument || attrDef.type?.toLowerCase() === 'single list') {
                param = lastParam;
            }
        }
        if (param) {

        // 1. If parameter has Keywords, suggest them
         if (param.KeywordSet  && param.KeywordSet === 'tdlactions') {
                const added = new Set<string>();
                for (const [key, action] of scopeManager.globalScope.actions) {
                    if (added.has(action.name)) continue;
                    
                    if (context.partial === '' || action.name.toLowerCase().includes(context.partial.toLowerCase())) {
                        added.add(action.name);
                        items.push({
                            label: action.name,
                            kind: CompletionItemKind.Function,
                            detail: action.description || 'Action',
                            insertText: action.name,
                            sortText: '0_' + action.name.toLowerCase()});
                    }
                }
            }
        else if (param.Keywords) {
            const keywords = param.Keywords.map((k: string) => k.trim());
            for (const keyword of keywords) {
                if (context.partial === '' || keyword.toLowerCase().includes(context.partial.toLowerCase())) {
                    items.push({
                        label: keyword,
                        kind: CompletionItemKind.EnumMember,
                        detail: `Keyword: ${param.KeywordSet || 'Value'}`,
                        insertText: keyword,
                        sortText: '0_' + keyword.toLowerCase()});
                }
            }
        } else if (param.KeywordSet) {
            // Check keywordSets in scopeManager
            const keywords = scopeManager.keywordSets.get(param.KeywordSet);
            if (keywords) {
                for (const keyword of keywords) {
                    if (context.partial === '' || keyword.toLowerCase().includes(context.partial.toLowerCase())) {
                        items.push({
                            label: keyword,
                            kind: CompletionItemKind.EnumMember,
                            detail: `Keyword: ${param.KeywordSet}`,
                            insertText: keyword,
                            sortText: '0_' + keyword.toLowerCase()});
                    }
                }
            }

            // 1.5. If Datatype is Action, ALSO suggest all actions from metadata

        }

        // 2. If Datatype is Logical, suggest Yes/No
        if (param.DataType?.toLowerCase() === 'logical') {
            const logicalValues = ['Yes', 'No'];
            for (const val of logicalValues) {
                if (context.partial === '' || val.toLowerCase().includes(context.partial.toLowerCase())) {
                    items.push({
                        label: val,
                        kind: CompletionItemKind.Value,
                        detail: 'Logical value',
                        insertText: val,
                        sortText: '0_' + val.toLowerCase()});
                }
            }
        }
        // 3. If parameter refers to a definition, suggest matching definitions
        else if (param.RefersTo) {
            const refersToType = param.RefersTo.trim();
            const refersToLower = refersToType.toLowerCase();
            if (refersToLower === 'system formulae') {
                const seen = new Set<string>();
                for (const formula of scopeManager.getAllFormulas()) {
                    const formulaName = formula.name;
                    if (!formulaName || seen.has(formulaName.toLowerCase())) continue;
                    if (context.partial === '' || formulaName.toLowerCase().includes(context.partial.toLowerCase())) {
                        seen.add(formulaName.toLowerCase());
                        items.push({
                            label: formulaName,
                            kind: CompletionItemKind.Value,
                            detail: 'Global Formula',
                            insertText: formulaName,
                            sortText: '0_' + formulaName.toLowerCase()
                        });
                    }
                }
            } else if (refersToLower === 'variable') {
                const addedVars = new Set<string>();
                const addVar = (name: string, detail: string) => {
                    const lower = name.toLowerCase();
                    if (!addedVars.has(lower)) {
                        addedVars.add(lower);
                        items.push({
                            label: name,
                            kind: CompletionItemKind.Variable,
                            detail: detail,
                            insertText: name,
                            sortText: '0_' + lower
                        });
                    }
                };

                // 1. Scoped local/parent variables
                if (currentScope) {
                    const reachableVars = scopeManager.getAllVariablesInScope(currentScope);
                    for (const [varName, varInfo] of reachableVars.entries()) {
                        if (context.partial === '' || varName.toLowerCase().includes(context.partial.toLowerCase())) {
                            addVar(varInfo.name || varName, `Scoped Variable`);
                        }
                    }
                }

                // 2. Project & Global variables defined in [System: Variable] / external libs
                for (const varInfo of scopeManager.getAllGlobalVariables()) {
                    if (varInfo.name && (context.partial === '' || varInfo.name.toLowerCase().includes(context.partial.toLowerCase()))) {
                        addVar(varInfo.name, `Global/System Variable`);
                    }
                }
            } else if (refersToLower === 'udf' || refersToLower === 'system udf' || refersToLower === 'storage') {
                for (const udf of scopeManager.getAllUdfs()) {
                    if (context.partial === '' || udf.name.toLowerCase().includes(context.partial.toLowerCase())) {
                        items.push({
                            label: udf.name,
                            kind: CompletionItemKind.Property,
                            detail: `UDF (${udf.dataType || 'String'}${udf.udfId !== undefined ? ` #${udf.udfId}` : ''})`,
                            insertText: udf.name,
                            sortText: '0_' + udf.name.toLowerCase()
                        });
                    }
                }
            } else if (refersToType) {
                items.push(...getSuggestionsForDefinitionType(refersToType, context.partial, scopeManager, true, scope));
            }
        }
        // 4. If Datatype is String, add a hint
        else if (param.DataType?.toLowerCase() === 'string') {
            items.push({
                label: '"..."',
                kind: CompletionItemKind.Snippet,
                detail: 'Expects a quoted string',
                insertText: '"$0"',
                insertTextFormat: 2, // Snippet
                sortText: '0_string'});
        }

        // 5. Add function suggestions
        if (context.partial.startsWith('$$') || context.partial === '$') {
            const hasDoubleDollar = context.partial.startsWith('$$');
            const funcPartial = hasDoubleDollar
                ? context.partial.substring(2)
                : '';
            const expectedType = param.DataType;
            items.push(...getFunctionSuggestions(scopeManager, funcPartial, expectedType, !hasDoubleDollar));
        }
        }
    }

    return items;
}
