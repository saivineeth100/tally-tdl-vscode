import {
    SourceFile,
    SyntaxKind,
    IdentifierNode,
    LiteralNode,
    FunctionCallNode,
    VariableReferenceNode,
    FieldReferenceNode,
    FormulaReferenceNode,
    MethodReferenceNode,
    ComplexMethodReferenceNode,
    Node
} from '../../core/ast/ast';
import {
    InferredRuntimeContext,
    ScopeManager,
    Scope,
    getFieldsInScope,
    inferContextAtNode,
    inferDeclarativeDataContext,
    resolveAccessNameScopes,
    resolveSchemaMember,
    walkProceduralFunctionContexts
} from '../../semantics/scopeManager';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { findFunctionCallAtOffset } from './astResolver';
import { findDefinitionAtOffset, findNodeAtOffset, findAttributeAtOffset, findStatementAtOffset } from '../../core/ast/astQuery';
import {
    createHoverContent,
    createAttributeHover,
    createParameterHover,
    createFunctionHover,
    escapeMarkdown
} from './formatters';

export interface HoverResult {
    type: 'definition' | 'attribute' | 'parameter' | 'function' | 'function_parameter';
    content: string;
}

export * from './formatters';
export * from './astResolver';

function extractStaticText(node: Node | undefined): string | undefined {
    if (!node) return undefined;
    if (node.kind === SyntaxKind.Literal) {
        return String((node as LiteralNode).value ?? '').replace(/^["']|["']$/g, '').trim();
    }
    if (node.kind === SyntaxKind.Identifier) {
        return (node as IdentifierNode).text.replace(/^["']|["']$/g, '').trim();
    }
    return undefined;
}

function makeExplorerHoverLink(label: string, payload: Record<string, unknown>): string {
    const encoded = encodeURIComponent(JSON.stringify([payload]));
    return `\n\n[$(telescope) ${label}](command:tally-tdl.openInExplorer?${encoded})`;
}

function formatSchemaMemberHover(
    displayPrefix: string,
    memberName: string,
    currSchema: string,
    scopeManager: ScopeManager,
    computedMethods?: ReadonlySet<string>
): HoverResult | null {
    const resolved = resolveSchemaMember(scopeManager, currSchema, memberName, computedMethods);
    if (!resolved) {
        return null;
    }

    const canonicalSchema = resolved.schema?.name || currSchema;
    const lines: string[] = [`**${escapeMarkdown(displayPrefix + memberName)}**`, ''];
    lines.push(`*Schema:* \`${canonicalSchema}\``);

    if (resolved.udf) {
        const typeStr = resolved.udf.dataType ? `\n*Data Type:* \`${resolved.udf.dataType}\`` : '';
        lines.push(`*Type:* User Defined Field (UDF)${typeStr}`);
        lines.push(`*Source:* ${resolved.udf.uri}`);
    } else if (resolved.isComputed) {
        lines.push('*Type:* Computed Collection Method');
    } else {
        if (resolved.prop?.DataType) {
            lines.push(`*Data Type:* \`${resolved.prop.DataType}\``);
        }
        if (resolved.targetSchemaName) {
            lines.push(`*Sub-Object Schema:* \`${resolved.targetSchemaName}\``);
        }
        if (resolved.prop?.IsRepeated) {
            lines.push('*Repeated:* Yes');
        }
    }

    return {
        type: 'attribute',
        content: lines.join('\n') + makeExplorerHoverLink(`Open ${canonicalSchema} Schema`, { tab: 'schemas', schemaName: canonicalSchema, query: memberName })
    };
}

function resolveReferenceHover(
    rawNode: Node,
    scopeManager: ScopeManager,
    scope: Scope,
    uri: string,
    projectScope?: Set<string>,
    runtimeContext?: InferredRuntimeContext,
    isSetValueTarget: boolean = false
): HoverResult | null {
    // 1. Access Name hover inside $$AccessObj / $$ObjectOf / $(Part|Line, "AccessName")
    if (rawNode.parent?.kind === SyntaxKind.FunctionCall) {
        const fnCall = rawNode.parent as FunctionCallNode;
        const fnNorm = normalizeTypeName(fnCall.functionName?.text?.replace(/^\$\$/, '') || '');
        if ((fnNorm === 'accessobj' || fnNorm === 'objectof') && fnCall.arguments[1] === rawNode) {
            const defType = extractStaticText(fnCall.arguments[0]);
            const accessName = extractStaticText(rawNode);
            if (defType && accessName) {
                const targets = resolveAccessNameScopes(scopeManager, defType, accessName, runtimeContext?.interfaceScope || scope);
                if (targets.length > 0) {
                    const targetCtx = inferDeclarativeDataContext(scopeManager, targets[0]);
                    const canonType = normalizeTypeName(defType) === 'part' ? 'Part' : 'Line';
                    return {
                        type: 'definition',
                        content: `**${escapeMarkdown(canonType)} Access Name: "${escapeMarkdown(accessName)}"**\n\n*Target:* \`${targets[0].id}\`\n*Resolved Schema:* \`${targetCtx.sourceSchemaStack[0] || 'None'}\``
                    };
                }
            }
        }
    }

    if (rawNode.parent?.kind === SyntaxKind.MethodReference && 'primaryObject' in rawNode.parent) {
        const complexRef = rawNode.parent as ComplexMethodReferenceNode;
        if (complexRef.primaryObject.identifier === rawNode) {
            const defType = complexRef.primaryObject.type?.text;
            const normType = defType ? normalizeTypeName(defType) : '';
            const accessName = extractStaticText(rawNode);
            if ((normType === 'part' || normType === 'line') && accessName) {
                const targets = resolveAccessNameScopes(scopeManager, normType, accessName, runtimeContext?.interfaceScope || scope);
                if (targets.length > 0) {
                    const targetCtx = inferDeclarativeDataContext(scopeManager, targets[0]);
                    const canonType = normType === 'part' ? 'Part' : 'Line';
                    return {
                        type: 'definition',
                        content: `**${escapeMarkdown(canonType)} Access Name: "${escapeMarkdown(accessName)}"**\n\n*Target:* \`${targets[0].id}\`\n*Resolved Schema:* \`${targetCtx.sourceSchemaStack[0] || 'None'}\``
                    };
                }
            }
        }
    }

    const parentKind = rawNode.parent?.kind;
    const node = (rawNode.kind === SyntaxKind.Identifier && rawNode.parent && (
        parentKind === SyntaxKind.MethodReference ||
        parentKind === SyntaxKind.FormulaReference ||
        parentKind === SyntaxKind.FieldReference ||
        parentKind === SyntaxKind.VariableReference
    )) ? rawNode.parent : rawNode;
    if (node.kind === SyntaxKind.VariableReference || (node.kind === SyntaxKind.Identifier && (node as IdentifierNode).text.startsWith('##'))) {
        const rawText = node.kind === SyntaxKind.VariableReference
            ? `##${(node as VariableReferenceNode).variableName.text.replace(/^##/, '')}`
            : (node as IdentifierNode).text;
        const varName = rawText.substring(2);
        const resolved = scopeManager.resolveVariable(varName, scope, projectScope);
        if (resolved) {
            if (resolved.uri === 'global:metadata' || (resolved.start === 0 && resolved.end === 0)) {
                return {
                    type: 'attribute',
                    content: `**${escapeMarkdown(rawText)}**\n\n*Type: ${resolved.definitionType || 'Variable'}*\n*Built-in System Variable*`
                };
            }
            return {
                type: 'attribute',
                content: `**${escapeMarkdown(rawText)}**\n\n*Type: ${resolved.definitionType}*\n*Scope: ${resolved.uri === uri ? 'Local' : 'Project/Global'}*\n*Source: ${resolved.uri}*`
            };
        }
        return {
            type: 'attribute',
            content: `**${escapeMarkdown(rawText)}**\n\n*Unknown variable*`
        };
    }

    if (node.kind === SyntaxKind.FieldReference || (node.kind === SyntaxKind.Identifier && (node as IdentifierNode).text.startsWith('#') && !(node as IdentifierNode).text.startsWith('##'))) {
        const rawText = node.kind === SyntaxKind.FieldReference
            ? `#${(node as FieldReferenceNode).fieldName.text.replace(/^#/, '')}`
            : (node as IdentifierNode).text;
        const fieldName = rawText.substring(1);

        const inScopeFields = getFieldsInScope({
            state: scopeManager,
            initialScope: runtimeContext?.interfaceScope || scope,
            visitedScopes: new Set()
        }, scopeManager.globalScope, scopeManager.projectScope);

        const resolvedField = inScopeFields.find(f => normalizeTypeName(f.name) === normalizeTypeName(fieldName));
        if (resolvedField) {
            return {
                type: 'attribute',
                content: `**${escapeMarkdown(rawText)}**\n\n*Type: Field*\n*Scope: ${resolvedField.uri === uri ? 'Local' : 'Project/Global'}*\n*Source: ${resolvedField.uri}*`
            };
        }
        return {
            type: 'attribute',
            content: `**${escapeMarkdown(rawText)}**\n\n*Unknown field reference*`
        };
    }

    if (node.kind === SyntaxKind.FormulaReference || (node.kind === SyntaxKind.Identifier && (node as IdentifierNode).text.startsWith('@'))) {
        const isGlobal = node.kind === SyntaxKind.FormulaReference
            ? (node as FormulaReferenceNode).isGlobal
            : (node as IdentifierNode).text.startsWith('@@');
        const formulaName = node.kind === SyntaxKind.FormulaReference
            ? (node as FormulaReferenceNode).formulaName.text.replace(/^@+/, '')
            : (node as IdentifierNode).text.replace(/^@+/, '');
        const display = `${isGlobal ? '@@' : '@'}${escapeMarkdown(formulaName)}`;
        const resolved = scopeManager.resolveFormula(formulaName, scope, projectScope);
        if (resolved) {
            const scopeLabel = resolved.uri === 'global:metadata'
                ? 'Built-in Global Formula'
                : resolved.uri === uri ? 'Local / Same File Formula' : 'Project Formula';
            return {
                type: 'attribute',
                content: `**${display}**\n\n*Type: Formula*\n*Scope: ${scopeLabel}*\n*Source: ${resolved.uri}*`
            };
        }
        return {
            type: 'attribute',
            content: `**${display}**\n\n*${isGlobal ? 'Global' : 'Local'} Formula reference*`
        };
    }

    if (
        isSetValueTarget &&
        rawNode.kind === SyntaxKind.Identifier &&
        runtimeContext?.targetSchemaStack[0]
    ) {
        const hover = formatSchemaMemberHover(
            '',
            (rawNode as IdentifierNode).text,
            runtimeContext.targetSchemaStack[0],
            scopeManager,
            runtimeContext.collectionComputedMethods
        );
        if (hover) return hover;
    }

    if (
        node.kind === SyntaxKind.MethodReference ||
        (node.kind === SyntaxKind.Identifier && (node as IdentifierNode).text.startsWith('$') && !(node as IdentifierNode).text.startsWith('$$'))
    ) {
        let startSchema: string | undefined;
        let computedMethods = runtimeContext?.collectionComputedMethods;
        let displayPrefix = '$';

        if (node.kind === SyntaxKind.MethodReference) {
            const mRef = node as MethodReferenceNode | ComplexMethodReferenceNode;
            if ('primaryObject' in mRef) {
                const primType = mRef.primaryObject.type?.text || '';
                const normPrim = normalizeTypeName(primType);
                if (normPrim === 'part' || normPrim === 'line') {
                    const acc = extractStaticText(mRef.primaryObject.identifier);
                    if (acc) {
                        const targets = resolveAccessNameScopes(scopeManager, normPrim, acc, runtimeContext?.interfaceScope || scope);
                        if (targets.length > 0) {
                            const tCtx = inferDeclarativeDataContext(scopeManager, targets[0]);
                            startSchema = tCtx.sourceSchemaStack[0];
                            computedMethods = tCtx.collectionComputedMethods;
                        }
                    }
                } else {
                    startSchema = scopeManager.resolveSchema(primType)?.name;
                }
            } else {
                if (mRef.objectName) {
                    startSchema = scopeManager.resolveSchema(mRef.objectName.text)?.name;
                } else {
                    const stack = runtimeContext?.sourceSchemaStack || [];
                    let stackIdx = 0;
                    if (mRef.ancestorDepth && mRef.ancestorDepth > 0) {
                        stackIdx = mRef.ancestorDepth;
                        displayPrefix = '_$'.repeat(1);
                    } else if (mRef.relativeDepth && mRef.relativeDepth > 1) {
                        stackIdx = mRef.relativeDepth - 1;
                        displayPrefix = '$' + '.'.repeat(mRef.relativeDepth);
                    }
                    startSchema = stackIdx < stack.length ? stack[stackIdx] : undefined;
                }
            }

            if (startSchema) {
                let currSchema: string | undefined = startSchema;
                for (const spec of mRef.pathSpecs || []) {
                    if (!currSchema) break;
                    if (spec.collectionName === rawNode) {
                        const segHover = formatSchemaMemberHover('$', spec.collectionName.text, currSchema, scopeManager, computedMethods);
                        if (segHover) return segHover;
                        break;
                    }
                    const step = resolveSchemaMember(scopeManager, currSchema, spec.collectionName.text, computedMethods);
                    currSchema = step?.targetSchemaName;
                }

                if (currSchema && mRef.methodName?.text) {
                    const termHover = formatSchemaMemberHover(displayPrefix, mRef.methodName.text, currSchema, scopeManager, computedMethods);
                    if (termHover) return termHover;
                }
            }
        }

        const methodText = node.kind === SyntaxKind.MethodReference
            ? (node as MethodReferenceNode).methodName?.text || ''
            : (node as IdentifierNode).text;
        const cleanName = methodText.replace(/^_?\$+\.*/, '');
        if (!cleanName) return null;

        if (node.kind === SyntaxKind.Identifier && runtimeContext?.sourceSchemaStack[0]) {
            const directHover = formatSchemaMemberHover('$', cleanName, runtimeContext.sourceSchemaStack[0], scopeManager, computedMethods);
            if (directHover) return directHover;
        }

        const udf = scopeManager.resolveUdf(cleanName);
        if (udf) {
            const typeStr = udf.dataType ? `\n*Data Type: ${udf.dataType}*` : '';
            return {
                type: 'attribute',
                content: `**$${escapeMarkdown(udf.name)}**\n\n*Type: User Defined Field (UDF)*${typeStr}\n*Source: ${udf.uri}*`
            };
        }

        const prefix = methodText.startsWith('_$') ? '_$' : '$';
        return {
            type: 'attribute',
            content: `**${prefix}${escapeMarkdown(cleanName)}**\n\n*Object Method / Property Reference*`
        };
    }

    return null;
}

/**
 * Get comprehensive hover information based on cursor position
 * Uses AST-based detection for all hover types including functions
 * @param sourceFile Parsed source file
 * @param offset Cursor offset
 * @param scopeManager Scope manager for variable resolution
 * @param uri Document URI
 * @param projectScope Optional set of URIs in project
 * @returns HoverResult with type and content
 */
export function getHoverInfo(
    sourceFile: SourceFile,
    offset: number,
    scopeManager?: ScopeManager,
    uri?: string,
    projectScope?: Set<string>
): HoverResult | null {
    const def = findDefinitionAtOffset(sourceFile, offset);
    if (!def) {
        return null;
    }

    const scope = (scopeManager && uri) ? scopeManager.getScopeAt(uri, offset) : undefined;

    if (scopeManager && uri && scope) {
        let searchNodes: Node[] = [];
        let isSetValueTarget = false;
        const attr = findAttributeAtOffset(def, offset);
        if (attr) {
            searchNodes = attr.value;
        } else {
            const stmt = findStatementAtOffset(def, offset);
            if (stmt) {
                searchNodes = stmt.args;
                if (
                    stmt.action &&
                    normalizeTypeName(stmt.action.text) === 'setvalue' &&
                    stmt.args[0] &&
                    offset >= stmt.args[0].start &&
                    offset <= stmt.args[0].end
                ) {
                    isSetValueTarget = true;
                }
            }
        }

        if (searchNodes.length > 0) {
            const node = findNodeAtOffset(searchNodes, offset);
            if (node) {
                const baseCtx = normalizeTypeName(def.type.text) === 'function' && def.statements
                    ? walkProceduralFunctionContexts(scopeManager, def, scope, offset).contextAtOffset
                    : inferDeclarativeDataContext(scopeManager, scope);
                const nodeCtx = inferContextAtNode(scopeManager, def, searchNodes, node, baseCtx);
                const refHover = resolveReferenceHover(node, scopeManager, scope, uri, projectScope, nodeCtx, isSetValueTarget);
                if (refHover) {
                    return refHover;
                }
            }
        }

        // Check for function calls using AST (includes nested $$Func calls and arguments)
        const funcInfo = findFunctionCallAtOffset(def, offset);
        if (funcInfo) {
            const funcName = funcInfo.funcNode.functionName?.text;
            if (funcName) {
                const cleanFuncName = funcName.replace(/^\$\$/, '');
                const func = scopeManager.resolveFunction(cleanFuncName, scope, projectScope);
                if (func) {
                    if (funcInfo.onFuncName) {
                        return {
                            type: 'function',
                            content: createFunctionHover(func) + makeExplorerHoverLink('Open in Tally Explorer', { tab: 'docs', category: 'functions', query: func.name })
                        };
                    }
                    if (funcInfo.paramIndex >= 0 && func.parameters) {
                        const paramDef = func.parameters[funcInfo.paramIndex] ||
                            (func.parameters.length > 0 ? func.parameters[func.parameters.length - 1] : undefined);

                        if (paramDef) {
                            return {
                                type: 'function_parameter',
                                content: createParameterHover(paramDef, funcInfo.paramIndex)
                            };
                        }
                    }
                }
            }
        }
    }

    // Definition header hover (with null-safe bounds for incomplete definitions)
    if (def.openBracket) {
        const headerEnd = def.closeBracket
            ? def.closeBracket.Start + def.closeBracket.Length
            : (def.name?.end ?? def.type?.end ?? def.openBracket.Start + def.openBracket.Length);
        if (offset >= def.openBracket.Start && offset <= headerEnd) {
            const defType = def.type?.text || 'Definition';
            const defName = def.name?.text || '';
            const scopeId = defName ? `${defType}:${defName}` : undefined;
            const resolvedScope = scopeId && scopeManager ? scopeManager.getScopeById(scopeId) : undefined;
            const isBase = Boolean(resolvedScope?.uri?.startsWith('basetdl://'));
            const link = scopeId
                ? makeExplorerHoverLink('Open in Tally Explorer', {
                      tab: isBase ? 'basetdl' : 'project',
                      scopeId,
                      defType,
                      name: defName
                  })
                : '';
            return {
                type: 'definition',
                content: createHoverContent(def, scopeManager, uri) + link
            };
        }
    }

    if (scopeManager && uri && scope) {
        // Attributes (including [System: Formula/Variable/UDF] items)
        const attr = findAttributeAtOffset(def, offset);
        if (attr) {
            if (attr.colon && offset < attr.colon.Start) {
                if (def.type.text.toLowerCase() === 'system' && def.name) {
                    const sysKind = def.name.text.toLowerCase();
                    if (sysKind === 'formula') {
                        return {
                            type: 'attribute',
                            content: `**@@${escapeMarkdown(attr.name.text)}**\n\n*System Formula Definition*`
                        };
                    }
                    if (sysKind === 'variable') {
                        return {
                            type: 'attribute',
                            content: `**##${escapeMarkdown(attr.name.text)}**\n\n*System Variable Definition*`
                        };
                    }
                    if (sysKind === 'udf') {
                        return {
                            type: 'attribute',
                            content: `**$${escapeMarkdown(attr.name.text)}**\n\n*System User Defined Field (UDF)*`
                        };
                    }
                }

                const formulaDef = scopeManager.resolveFormula(attr.name.text, scope, projectScope);
                if (formulaDef && formulaDef.uri === uri && formulaDef.start === attr.name.start) {
                    return {
                        type: 'attribute',
                        content: `**${escapeMarkdown(attr.name.text)}**\n\n*Local Formula*`
                    };
                }

                const attrDef = scopeManager.resolveAttribute(attr.name.text, def.type.text, scope, projectScope);
                if (attrDef) {
                    return {
                        type: 'attribute',
                        content: createAttributeHover(attrDef) + makeExplorerHoverLink('Open Attribute Docs', { tab: 'docs', category: 'attributes', defType: def.type.text, query: attrDef.name })
                    };
                }
                return {
                    type: 'attribute',
                    content: `**${escapeMarkdown(attr.name.text)}**\n\nTDL attribute`
                };
            }

            for (let i = 0; i < attr.value.length; i++) {
                const value = attr.value[i];
                if (offset >= value.start && offset <= value.end) {
                    const attrDef = scopeManager.resolveAttribute(attr.name.text, def.type.text, scope, projectScope);
                    if (attrDef && attrDef.parameters && attrDef.parameters[i]) {
                        return {
                            type: 'parameter',
                            content: createParameterHover(attrDef.parameters[i], i)
                        };
                    }
                }
            }
        }

        // Procedural statement hover (action name and parameters inside [Function])
        const stmt = findStatementAtOffset(def, offset);
        if (stmt) {
            if (stmt.action && offset >= stmt.action.start && offset <= stmt.action.end) {
                const actionDef = scopeManager.resolveAction(stmt.action.text, scope, projectScope);
                if (actionDef) {
                    return {
                        type: 'function',
                        content: createFunctionHover(actionDef) + makeExplorerHoverLink('Open Action Docs', { tab: 'docs', category: 'actions', query: actionDef.name })
                    };
                }
                return {
                    type: 'function',
                    content: `**${escapeMarkdown(stmt.action.text)}**\n\n*TDL Procedural Action*`
                };
            }

            for (let i = 0; i < stmt.args.length; i++) {
                const arg = stmt.args[i];
                if (offset >= arg.start && offset <= arg.end && stmt.action) {
                    const actionDef = scopeManager.resolveAction(stmt.action.text, scope, projectScope);
                    if (actionDef?.parameters) {
                        const paramDef = actionDef.parameters[i] || actionDef.parameters[actionDef.parameters.length - 1];
                        if (paramDef) {
                            return {
                                type: 'parameter',
                                content: createParameterHover(paramDef, i)
                            };
                        }
                    }
                }
            }
        }
    }

    return null;
}
