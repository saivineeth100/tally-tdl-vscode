import { CompletionItem, CompletionItemKind, CompletionParams, CompletionList, MarkupKind, Range } from 'vscode-languageserver/node';
import { DocumentStateStore } from './documentStateStore';
import { IncludeGraphManager } from './includeGraphManager';
import { DocumentContextResolver } from './documentContextResolver';
import { detectCompletionContext, detectXmlCompletionContext, findDefinitionAtCursor, CompletionContext } from '../features/completion/contextAnalyzer';
import { buildFunctionDocumentation, buildAttributeDocumentation } from '../features/completion/utils';
import { provideDefinitionTypeCompletions, getSuggestionsForDefinitionType } from '../features/completion/providers/definitionProvider';
import { provideFunctionCompletions, getFunctionSuggestions } from '../features/completion/providers/functionProvider';
import {
    provideVariableCompletions,
    provideFormulaCompletions,
    provideFieldReferenceCompletions,
    provideMethodCompletions,
    provideAccessNameCompletions
} from '../features/completion/providers/variableProvider';
import { walkProceduralFunctionContexts } from '../semantics/scopeManager';
import { provideXmlSchemaAttributeCompletions, provideSchemaTypeCompletions, provideXmlAttributeValueCompletions, provideMethodPropertyCompletions } from '../features/completion/providers/xmlProvider';
import { provideAttributeCompletions, provideAttributeValueCompletions } from '../features/completion/providers/attributeProvider';
import { provideModifierValueCompletions } from '../features/completion/providers/modifierProvider';
import { provideFilePathCompletions } from '../features/completion/providers/pathProvider';
import { createIncludeTextEdit } from '../utils/includeEditUtils';
import { SourceFile } from '../core/ast/ast';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isIncludeDefinitionType, normalizeTypeName } from '../utils/normalizeUtils';
import { FileAccess } from '../ports/fileAccess';

export class CompletionService {
    constructor(
        private stateStore: DocumentStateStore,
        private graphManager: IncludeGraphManager,
        private contextResolver: DocumentContextResolver,
        private getWorkspaceFolders: () => string[],
        private fileAccess?: FileAccess
    ) {}

    public async complete(params: CompletionParams): Promise<CompletionList> {
        const items: CompletionItem[] = [];
        
        // Use the context resolver to get the document and source file
        const docContext = await this.contextResolver.resolveParsed(params.textDocument.uri);
        if (!docContext) {
            return { items, isIncomplete: false };
        }

        const { document, sourceFile, scopeManager, projectNodes } = docContext;
        if (!scopeManager) {
            return { items, isIncomplete: false };
        }

        const offset = document.offsetAt(params.position);
        const textBefore = document.getText({ start: { line: params.position.line, character: 0 }, end: params.position });

        const currentDef = sourceFile ? findDefinitionAtCursor(sourceFile, offset) : undefined;
        const isXml = document.languageId === 'xml';
        const projectScope = projectNodes;
        
        let context: CompletionContext;
        if (isXml) {
            context = detectXmlCompletionContext(document.getText(), offset, currentDef);
        } else {
            context = detectCompletionContext(textBefore, sourceFile, offset, currentDef);
        }

        const textAfter = document.getText({ start: params.position, end: { line: params.position.line, character: 1000 } });
        context.hasTrailingColon = /^\s*:/.test(textAfter);

        switch (context.type) {
            case 'xml_schema_attribute':
                if (isXml && context.tagPath) {
                    items.push(...provideXmlSchemaAttributeCompletions(scopeManager, context.tagPath, context.partial));
                }
                break;

            case 'schema_type':
                items.push(...provideSchemaTypeCompletions(scopeManager, context.partial));
                break;

            case 'definition_type':
                const defTypes = scopeManager.getDefinitionTypes();
                let modifierInfo: { char: string; range: Range } | undefined;
                if (context.hasModifier && context.modifier) {
                    const lineText = textBefore;
                    const lastOpenBracket = lineText.lastIndexOf('[');
                    const modifierIdx = lineText.indexOf(context.modifier, lastOpenBracket + 1);
                    if (modifierIdx !== -1) {
                        modifierInfo = {
                            char: context.modifier,
                            range: {
                                start: { line: params.position.line, character: modifierIdx },
                                end: params.position
                            }
                        };
                    }
                }
                items.push(...provideDefinitionTypeCompletions(
                    context.partial,
                    isXml,
                    defTypes,
                    scopeManager,
                    context.directiveName,
                    context.hasTrailingColon,
                    modifierInfo
                ));
                break;

            case 'directive_file_level':
                items.push({
                    label: 'Deftype',
                    kind: CompletionItemKind.Keyword,
                    insertText: `Deftype${context.hasTrailingColon ? '' : ': '}`,
                    documentation: {
                        kind: MarkupKind.Markdown,
                        value: 'Defines the type of the following definition.'
                    },
                    command: { title: 'Suggest', command: 'editor.action.triggerSuggest' }
                });
                break;
            case 'directive_def_level':
                items.push({
                    label: 'InUse',
                    kind: CompletionItemKind.Keyword,
                    insertText: `InUse${context.hasTrailingColon ? '' : ': '}`,
                    documentation: {
                        kind: MarkupKind.Markdown,
                        value: 'Dynamically inherit definitions from another definition.'
                    },
                    command: { title: 'Suggest', command: 'editor.action.triggerSuggest' }
                });
                break;
            case 'definition_name':
                if (context.defType) {
                    const lowerType = context.defType.toLowerCase();
                    if (isIncludeDefinitionType(context.defType)) {
                        items.push(...(await provideFilePathCompletions(params.textDocument.uri, context.partial, this.getWorkspaceFolders(), this.fileAccess)));
                    } else if (context.hasModifier || context.isInUse || isXml || lowerType === 'system') {
                        items.push(...getSuggestionsForDefinitionType(context.defType, context.partial, scopeManager, true, projectScope));
                        if (!isXml && lowerType !== 'system') {
                            this.appendAutoIncludeCompletions(
                                items,
                                document,
                                sourceFile,
                                params.textDocument.uri,
                                context.defType,
                                context.partial
                            );
                        }
                    }
                }
                break;

            case 'function':
                items.push(...provideFunctionCompletions(scopeManager, context.partial));
                this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, 'Function', context.partial);
                break;

            case 'variable':
                items.push(...provideVariableCompletions(this.stateStore, params.textDocument.uri, offset, context.partial, true));
                this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, 'Variable', context.partial);
                break;

            case 'field_reference':
                items.push(...provideFieldReferenceCompletions(
                    this.stateStore,
                    params.textDocument.uri,
                    offset,
                    context.partial,
                    context.textBefore || textBefore,
                    currentDef
                ));
                break;

            case 'method':
                items.push(...provideMethodCompletions(
                    scopeManager,
                    params.textDocument.uri,
                    offset,
                    context.partial,
                    context.textBefore || textBefore,
                    currentDef
                ));
                break;

            case 'access_name':
                items.push(...provideAccessNameCompletions(
                    scopeManager,
                    params.textDocument.uri,
                    offset,
                    context.accessObjType || 'Part',
                    context.partial
                ));
                break;

            case 'formula': // Legacy
            case 'local_formula':
                items.push(...provideFormulaCompletions(this.stateStore, params.textDocument.uri, offset, context.partial, true));
                break;

            case 'global_formula':
                items.push(...provideFormulaCompletions(this.stateStore, params.textDocument.uri, offset, context.partial, false));
                this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, 'Formula', context.partial);
                break;

            case 'method_schema':
                items.push(...provideSchemaTypeCompletions(scopeManager, context.partial));
                break;

            case 'method_property':
                items.push(...provideMethodPropertyCompletions(
                    scopeManager,
                    context.partial,
                    currentDef,
                    params.textDocument.uri,
                    offset,
                    context.textBefore || textBefore
                ));
                break;

            case 'attribute':
                if (currentDef && currentDef.type) {
                    const attrItems = provideAttributeCompletions(scopeManager, currentDef.type.text, context.partial, isXml, context.hasTrailingColon);
                    if (attrItems.length > 0) {
                        items.push(...attrItems);
                    } else if (isXml && context.tagPath && context.tagPath.length > 0) {
                        items.push(...provideXmlSchemaAttributeCompletions(scopeManager, context.tagPath, context.partial));
                    }
                }
                break;

            case 'attribute_value':
                let xmlHandled = false;
                if (isXml && context.tagPath && context.tagPath.length > 0 && context.attributeName) {
                    const xmlItems = provideXmlAttributeValueCompletions(scopeManager, context.tagPath, context.attributeName, context.partial, currentDef, projectScope);
                    if (xmlItems !== null) {
                        items.push(...xmlItems);
                        xmlHandled = true;
                    }
                }
                if (!xmlHandled && currentDef) {
                    const currentScope = scopeManager.getScopeAt(params.textDocument.uri, offset);
                    items.push(...provideAttributeValueCompletions(scopeManager, currentDef.type.text, context, projectScope, currentScope, currentDef));

                    if (context.attributeName && context.paramIndex !== undefined) {
                        const attrMap = scopeManager.globalScope.attributes.get(normalizeTypeName(currentDef.type.text));
                        const attrSymbol = attrMap?.get(normalizeTypeName(context.attributeName));
                        const paramDef = attrSymbol?.parameters?.[context.paramIndex] || attrSymbol?.parameters?.[0];
                        if (paramDef?.RefersTo && !paramDef.KeywordSet) {
                            const refLower = paramDef.RefersTo.trim().toLowerCase();
                            const expectedRef =
                                refLower === 'system formulae' ? 'Formula' :
                                refLower === 'system variable' ? 'Variable' :
                                paramDef.RefersTo.trim();
                            this.appendAutoIncludeCompletions(
                                items,
                                document,
                                sourceFile,
                                params.textDocument.uri,
                                expectedRef,
                                context.partial
                            );
                        }
                        if (context.partial.startsWith('$$') || context.partial === '$') {
                            const funcPartial = context.partial.startsWith('$$') ? context.partial.substring(2) : '';
                            this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, 'Function', funcPartial);
                        }
                    }
                }
                break;

            case 'function_action':
                const addedActions = new Set<string>();
                for (const [, act] of scopeManager.globalScope.actions) {
                    if (addedActions.has(act.name)) continue;
                    addedActions.add(act.name);

                    if (context.partial === '' || act.name.toLowerCase().includes(context.partial.toLowerCase())) {
                        items.push({
                            label: act.name,
                            kind: CompletionItemKind.Keyword,
                            detail: act.description || 'Procedural Action',
                            insertText: act.name,
                            documentation: {
                                kind: MarkupKind.Markdown,
                                value: act.description || ''
                            },
                            sortText: '0_' + act.name
                        });
                    }
                }
                break;
                
            case 'function_action_parameter':
                if (currentDef && context.actionName && context.paramIndex !== undefined) {
                    const actionName = context.actionName.toLowerCase();
                    const actionNorm = normalizeTypeName(context.actionName);
                    const fnScope = scopeManager.getScopeAt(params.textDocument.uri, offset) || scopeManager.projectScope;
                    const { contextAtOffset } = walkProceduralFunctionContexts(scopeManager, currentDef, fnScope, offset);
                    const lowerPartial = context.partial.toLowerCase();

                    if (context.paramIndex === 0) {
                        if (actionNorm === 'newobject') {
                            for (const schemaName of scopeManager.getAllPrimarySchemas()) {
                                const schemaSym = scopeManager.resolveSchema(schemaName);
                                const displayName = schemaSym?.name || schemaName;
                                if (lowerPartial === '' || displayName.toLowerCase().includes(lowerPartial)) {
                                    items.push({
                                        label: displayName,
                                        kind: CompletionItemKind.Class,
                                        detail: 'Primary Schema Object',
                                        insertText: displayName,
                                        sortText: '0_' + displayName.toLowerCase()
                                    });
                                }
                            }
                        } else if (actionNorm === 'setvalue') {
                            const tgtSchemaName = contextAtOffset.targetSchemaStack[0];
                            const tgtSchema = tgtSchemaName ? scopeManager.resolveSchema(tgtSchemaName) : undefined;
                            if (tgtSchema) {
                                for (const prop of tgtSchema.properties.values()) {
                                    if (lowerPartial === '' || prop.Name.toLowerCase().includes(lowerPartial)) {
                                        items.push({
                                            label: prop.Name,
                                            kind: CompletionItemKind.Field,
                                            detail: `${tgtSchema.name}.${prop.Name} (${prop.DataType || 'String'})`,
                                            insertText: prop.Name,
                                            sortText: '0_' + prop.Name.toLowerCase()
                                        });
                                    }
                                }
                            }
                        } else if (actionNorm === 'insertcollectionobject' || actionNorm === 'settarget' || actionNorm === 'setobject') {
                            const stack = actionNorm === 'setobject'
                                ? contextAtOffset.sourceSchemaStack
                                : contextAtOffset.targetSchemaStack;
                            if ((actionNorm === 'settarget' || actionNorm === 'setobject') && stack.length > 1) {
                                if (lowerPartial === '' || '..'.includes(lowerPartial)) {
                                    items.push({
                                        label: '..',
                                        kind: CompletionItemKind.Keyword,
                                        detail: `Pop to parent object (${stack[1]})`,
                                        insertText: '..',
                                        sortText: '0_..'
                                    });
                                }
                            }
                            const activeSchema = stack[0] ? scopeManager.resolveSchema(stack[0]) : undefined;
                            if (activeSchema?.complexProperties) {
                                for (const [propKey, subSchema] of activeSchema.complexProperties.entries()) {
                                    if (lowerPartial === '' || propKey.toLowerCase().includes(lowerPartial)) {
                                        items.push({
                                            label: propKey,
                                            kind: CompletionItemKind.Property,
                                            detail: `${activeSchema.name}.${propKey} -> ${subSchema}`,
                                            insertText: propKey,
                                            sortText: '0_' + propKey.toLowerCase()
                                        });
                                    }
                                }
                            }
                        }
                    }

                    const actionDef = Array.from(scopeManager.globalScope.actions.values()).find(a => 
                        a.name.toLowerCase() === actionName || 
                        (a.aliases && a.aliases.toLowerCase().split(',').map((al: string) => al.trim()).includes(actionName))
                    );

                    if (actionDef && actionDef.parameters && actionDef.parameters.length > context.paramIndex) {
                        const param = actionDef.parameters[context.paramIndex];
                        if (param.Keywords) {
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
                        } else if (param.DataType?.toLowerCase() === 'logical') {
                            const logicalValues = ['Yes', 'No'];
                            for (const val of logicalValues) {
                                if (context.partial === '' || val.toLowerCase().includes(context.partial.toLowerCase())) {
                                    items.push({
                                        label: val,
                                        kind: CompletionItemKind.Value,
                                        insertText: val,
                                        sortText: '0_' + val.toLowerCase()});
                                }
                            }
                        }
                        if (param.RefersTo) {
                            const refersToType = param.RefersTo.trim();
                            if (refersToType.toLowerCase() === 'variable' || refersToType.toLowerCase() === 'system variable') {
                                const currentScope = scopeManager.getScopeAt(params.textDocument.uri, offset);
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

                                if (currentScope) {
                                    const reachableVars = scopeManager.getAllVariablesInScope(currentScope);
                                    for (const [varName, varInfo] of reachableVars.entries()) {
                                        if (context.partial === '' || varName.toLowerCase().includes(context.partial.toLowerCase())) {
                                            addVar(varInfo.name || varName, `Scoped Variable`);
                                        }
                                    }
                                }

                                for (const varInfo of scopeManager.getAllGlobalVariables()) {
                                    if (varInfo.name && (context.partial === '' || varInfo.name.toLowerCase().includes(context.partial.toLowerCase()))) {
                                        addVar(varInfo.name, `Global/System Variable`);
                                    }
                                }
                                this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, 'Variable', context.partial);
                            } else {
                                if (context.defType !== 'Function') {
                                    items.push(...getSuggestionsForDefinitionType(refersToType, context.partial, scopeManager, true, projectScope));
                                    this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, refersToType, context.partial);
                                }
                            }
                        } else if (param.DataType?.toLowerCase() === 'string') {
                            items.push({
                                label: '"..."',
                                kind: CompletionItemKind.Snippet,
                                insertText: '"$0"',
                                insertTextFormat: 2,
                                sortText: '0_string'});
                        }

                        if (context.partial.startsWith('$$') || context.partial === '$') {
                            const funcPartial = context.partial.startsWith('$$') ? context.partial.substring(2) : '';
                            items.push(...getFunctionSuggestions(scopeManager, funcPartial, param.DataType));
                            this.appendAutoIncludeCompletions(items, document, sourceFile, params.textDocument.uri, 'Function', funcPartial);
                        }
                    }
                }
                break;
                
            case 'modifier_value':
                if (currentDef) {
                    items.push(...provideModifierValueCompletions(this.stateStore, params.textDocument.uri, offset, currentDef, context, isXml, true));
                }
                break;
        }

        // Preserve document URI inside completion item payload so `resolve` selects the active ProjectScope
        for (const item of items) {
            if (item.data && typeof item.data === 'object' && !item.data.uri) {
                item.data.uri = params.textDocument.uri;
            }
        }

        return { items, isIncomplete: false };
    }

    private appendAutoIncludeCompletions(
        items: CompletionItem[],
        document: TextDocument,
        sourceFile: SourceFile,
        uri: string,
        expectedType: string,
        partial: string
    ): void {
        const seen = new Set(items.map(i => i.label.replace(/^\$\$/, '').toLowerCase()));
        const candidates = this.stateStore.projectRegistry.getNonIncludedCompletionCandidates(uri, expectedType, 100);
        const lowerPartial = (partial || '').toLowerCase();

        for (const cand of candidates) {
            const lowerName = cand.name.toLowerCase();
            if (seen.has(lowerName)) continue;
            if (lowerPartial && !lowerName.includes(lowerPartial)) continue;

            seen.add(lowerName);
            const edit = createIncludeTextEdit(document, sourceFile, cand.relativePath);
            const isFunc = expectedType.toLowerCase() === 'function';

            items.push({
                label: isFunc ? `$$${cand.name}` : cand.name,
                kind: CompletionItemKind.Reference,
                detail: `Auto-include ${cand.relativePath} (${cand.definitionType || expectedType})`,
                insertText: isFunc ? `$$${cand.name}` : cand.name,
                additionalTextEdits: edit ? [edit] : undefined,
                sortText: '9_' + lowerName
            });
        }
    }

    public async resolve(item: CompletionItem): Promise<CompletionItem> {
        if (!this.stateStore.isMetadataLoaded) return item;
        if (!item.data) return item;

        const scopeMgr = item.data.uri
            ? this.stateStore.getScopeManager(item.data.uri)
            : (this.stateStore.getAllProjectContexts()[0]?.scopeManager);
        if (!scopeMgr) return item;

        if (item.data.type === 'function') {
            const func = scopeMgr.resolveFunction(item.data.name, scopeMgr.projectScope);
            if (func) {
                item.documentation = {
                    kind: MarkupKind.Markdown,
                    value: buildFunctionDocumentation(func)
                };
            }
        } else if (item.data.type === 'attribute') {
            const targetDef = item.data.defType;
            const attrMap = scopeMgr.globalScope.attributes.get(normalizeTypeName(targetDef));
            if (attrMap) {
                const attr = attrMap.get(normalizeTypeName(item.data.name));
                if (attr) {
                    item.documentation = {
                        kind: MarkupKind.Markdown,
                        value: buildAttributeDocumentation(attr)
                    };
                }
            }
        }
        return item;
    }
}
