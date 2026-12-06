import { Diagnostic, DiagnosticSeverity } from "vscode-languageserver";
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
    BinaryExpressionNode,
    ComplexMethodReferenceNode,
    ConditionalExpressionNode,
    FunctionCallNode,
    IdentifierNode,
    ListNode,
    LiteralNode,
    MethodReferenceNode,
    Node,
    SyntaxKind,
    UnaryExpressionNode,
} from '../core/ast/ast';
import { TokenKind } from '../core/lexer/tokenKind';
import { normalizeTypeName } from '../utils/normalizeUtils';
import { areTypesCompatible, inferExpressionType } from "./validationUtils";
import { DiagnosticRules, createDiagnostic } from '../diagnostics';
import {
    InferredRuntimeContext,
    ScopeManager,
    applyFunctionCallArgumentContext,
    cloneRuntimeContext,
    getFieldsInScope,
    inferDeclarativeDataContext,
    resolveAccessNameScopes,
    resolveSchemaMember
} from '../semantics/scopeManager';
import { Scope } from '../semantics/scopeManager/types';
import { validateFunctionArity } from "./arityValidation";

function getStaticExprText(node: Node | undefined): string | undefined {
    if (!node) return undefined;
    if (node.kind === SyntaxKind.Literal) {
        const val = (node as LiteralNode).value;
        return val !== undefined ? String(val).replace(/^["']|["']$/g, '').trim() : undefined;
    }
    if (node.kind === SyntaxKind.Identifier) {
        const id = node as IdentifierNode;
        if (id.isIncomplete) return undefined;
        return id.text.replace(/^["']|["']$/g, '').trim();
    }
    return undefined;
}

/**
 * Recursively walk an expression AST node and validate any nested functions or field references.
 */
export function walkAndValidateExpression(
    node: Node,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    currentDefinitionScopeId: string,
    projectScope?: Set<string>,
    expectedType?: string,
    runtimeContext?: InferredRuntimeContext
) {
    if (!node) return;

    if (node.kind === SyntaxKind.FunctionCall) {
        const funcNode = node as FunctionCallNode;
        const funcName = funcNode.functionName?.text?.replace(/^\$\$/, '');
        const normFnName = funcName ? normalizeTypeName(funcName) : '';

        if ((normFnName === 'accessobj' || normFnName === 'objectof') && funcNode.arguments && funcNode.arguments.length >= 1) {
            const arg0Text = getStaticExprText(funcNode.arguments[0]);
            const normArg0 = arg0Text ? normalizeTypeName(arg0Text) : '';
            if (arg0Text && normArg0 !== 'part' && normArg0 !== 'line') {
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.InvalidAccessNameTargetType,
                    { start: doc.positionAt(funcNode.arguments[0].start), end: doc.positionAt(funcNode.arguments[0].end) },
                    arg0Text
                ));
            } else if ((normArg0 === 'part' || normArg0 === 'line') && funcNode.arguments.length >= 2) {
                const arg1Text = getStaticExprText(funcNode.arguments[1]);
                if (arg1Text) {
                    const targets = resolveAccessNameScopes(scopeManager, normArg0, arg1Text, runtimeContext?.interfaceScope);
                    if (targets.length === 0) {
                        const canonType = scopeManager.getCanonicalTypeName(normArg0) || arg0Text!;
                        diagnostics.push(createDiagnostic(
                            DiagnosticRules.UnknownAccessName,
                            { start: doc.positionAt(funcNode.arguments[1].start), end: doc.positionAt(funcNode.arguments[1].end) },
                            canonType,
                            arg1Text
                        ));
                    }
                }
            }
        }

        validateFunctionCall(funcNode, expectedType, doc, scopeManager, diagnostics, projectScope, false);

        if (funcNode.arguments && funcNode.arguments.length > 0) {
            const currentScope = scopeManager.getScopeAt(doc.uri, funcNode.start) || scopeManager.projectScope;
            const func = funcName ? scopeManager.resolveFunction(funcName, currentScope, projectScope) : undefined;
            const params = func?.parameters;
            const lastParam = params && params.length > 0 ? params[params.length - 1] : undefined;

            for (let i = 0; i < funcNode.arguments.length; i++) {
                const arg = funcNode.arguments[i];
                const paramDef = params
                    ? (params[i] ?? (lastParam?.IsVariableArgument ? lastParam : undefined))
                    : undefined;
                const argContext = runtimeContext
                    ? applyFunctionCallArgumentContext(scopeManager, funcNode, i, runtimeContext)
                    : undefined;
                walkAndValidateExpression(
                    arg,
                    doc,
                    scopeManager,
                    diagnostics,
                    currentDefinitionScopeId,
                    projectScope,
                    paramDef?.DataType,
                    argContext
                );
            }
        }
    } else if (node.kind === SyntaxKind.List) {
        const list = node as ListNode;
        for (const item of list.values || []) {
            walkAndValidateExpression(item, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, runtimeContext);
        }
    } else if (node.kind === SyntaxKind.FieldReference) {
        validateFieldReference(
            node as import('../core/ast/ast').FieldReferenceNode,
            doc,
            scopeManager,
            diagnostics,
            currentDefinitionScopeId,
            runtimeContext?.interfaceScope
        );
    } else if (node.kind === SyntaxKind.VariableReference) {
        // Can add variable validation here in the future
    } else if (node.kind === SyntaxKind.MethodReference) {
        validateMethodReference(
            node as MethodReferenceNode | ComplexMethodReferenceNode,
            doc,
            scopeManager,
            diagnostics,
            currentDefinitionScopeId,
            projectScope,
            runtimeContext
        );
    } else if (node.kind === SyntaxKind.ConditionalExpression) {
        const condExpr = node as ConditionalExpressionNode;
        walkAndValidateExpression(condExpr.condition, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, 'Logical', runtimeContext);
        walkAndValidateExpression(condExpr.thenBranch, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, expectedType, runtimeContext);
        if (condExpr.elseBranch) {
            walkAndValidateExpression(condExpr.elseBranch, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, expectedType, runtimeContext);
        }
    }

    if ('operator' in node && 'left' in node && 'right' in node) {
        const binExpr = node as BinaryExpressionNode;
        walkAndValidateExpression(binExpr.left, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, runtimeContext);
        walkAndValidateExpression(binExpr.right, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, runtimeContext);
    } else if ('operator' in node && !('left' in node) && 'right' in node) {
        const unExpr = node as UnaryExpressionNode;
        if (unExpr.right) {
            walkAndValidateExpression(unExpr.right, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, runtimeContext);
        }
    }
}
/**
 * Recursively validate function calls - checks return type and validates nested function arguments
 * @param funcNode The function call AST node to validate
 * @param expectedType The expected return type (if any)
 * @param doc The text document for position calculation
 * @param scopeManager ScopeManager containing function definitions
 * @param diagnostics Array to push diagnostics into
 * @param projectScope Optional project scope for user-defined function validation
 * @param recurseArgs Whether to recursively call validateFunctionCall on direct FunctionCall arguments
 */
export function validateFunctionCall(
    funcNode: FunctionCallNode,
    expectedType: string | undefined,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    projectScope?: Set<string>,
    recurseArgs: boolean = true
): void {
    const funcName = funcNode.functionName?.text?.replace(/^\$\$/, '');
    if (!funcName) return;

    const currentScope = scopeManager.getScopeAt(doc.uri, funcNode.start) || scopeManager.projectScope;
    const func = scopeManager.resolveFunction(funcName, currentScope, projectScope);
    if (!func) return;

    // 1. Validate return type if expected type is provided
    if (expectedType && func.returnType) {
        const normalizedExpected = normalizeTypeName(expectedType);
        const normalizedReturn = normalizeTypeName(func.returnType);

        if (normalizedExpected !== normalizedReturn && !areTypesCompatible(normalizedExpected, normalizedReturn)) {
            const diag = createDiagnostic(
                DiagnosticRules.TypeMismatch,
                { start: doc.positionAt(funcNode.start), end: doc.positionAt(funcNode.end) },
                expectedType, func.returnType
            );
            diag.message = `Function '$$${funcName}' returns '${func.returnType}' but expected '${expectedType}'`;
            diagnostics.push(diag);
        }
    }

    // 2. Recursively validate function arguments (including variadic trailing args)
    if (recurseArgs && funcNode.arguments && func.parameters) {
        const lastParam = func.parameters.length > 0 ? func.parameters[func.parameters.length - 1] : undefined;
        for (let i = 0; i < funcNode.arguments.length; i++) {
            const argNode = funcNode.arguments[i];
            const paramDef = func.parameters[i] ?? (lastParam?.IsVariableArgument ? lastParam : undefined);

            if (!paramDef) continue;

            // If argument is a nested function call, recursively validate
            if (argNode.kind === SyntaxKind.FunctionCall) {
                validateFunctionCall(
                    argNode as FunctionCallNode,
                    paramDef.DataType,
                    doc,
                    scopeManager,
                    diagnostics,
                    projectScope,
                    true
                );
            }
        }
    }

    // 3. Validate Function Arity
    validateFunctionArity(funcNode, doc, scopeManager, diagnostics, projectScope);
}

/**
 * Check whether two operand types are compatible for a specific binary operator in TDL.
 */
function areOperandsCompatibleForOperator(opKind: TokenKind, leftType: string, rightType: string): boolean {
    const left = normalizeTypeName(leftType);
    const right = normalizeTypeName(rightType);

    const isArithmeticMulDivSub =
        opKind === TokenKind.MinusToken ||
        opKind === TokenKind.AsteriskToken ||
        opKind === TokenKind.MultiplyToken ||
        opKind === TokenKind.DivisionToken ||
        opKind === TokenKind.PercentToken;

    if (isArithmeticMulDivSub) {
        if (left === 'logical' || right === 'logical') return false;
        if ((left === 'string' || right === 'string') && !(opKind === TokenKind.MinusToken && left === 'date' && right === 'date')) {
            return false;
        }
    }

    return areTypesCompatible(left, right) || areTypesCompatible(right, left);
}

/**
 * Validate binary and nested expressions for type compatibility
 */
export function validateBinaryExpression(
    exprNode: Node,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[]
) {
    if (!exprNode) return;

    if (exprNode.kind === SyntaxKind.BinaryExpression && 'operator' in exprNode && 'left' in exprNode && 'right' in exprNode) {
        const binExpr = exprNode as BinaryExpressionNode;
        const leftType = inferExpressionType(binExpr.left, scopeManager);
        const rightType = inferExpressionType(binExpr.right, scopeManager);

        if (leftType && rightType && !areOperandsCompatibleForOperator(binExpr.operator.Kind, leftType, rightType)) {
            const diag = createDiagnostic(
                DiagnosticRules.TypeMismatch,
                { start: doc.positionAt(exprNode.start), end: doc.positionAt(exprNode.end) },
                leftType, rightType
            );
            diag.message = `Type mismatch in binary expression: Cannot combine '${leftType}' and '${rightType}'`;
            diagnostics.push(diag);
        }

        validateBinaryExpression(binExpr.left, doc, scopeManager, diagnostics);
        validateBinaryExpression(binExpr.right, doc, scopeManager, diagnostics);
    } else if (exprNode.kind === SyntaxKind.ConditionalExpression) {
        const condExpr = exprNode as ConditionalExpressionNode;
        validateBinaryExpression(condExpr.condition, doc, scopeManager, diagnostics);
        validateBinaryExpression(condExpr.thenBranch, doc, scopeManager, diagnostics);
        if (condExpr.elseBranch) {
            validateBinaryExpression(condExpr.elseBranch, doc, scopeManager, diagnostics);
        }
    } else if (exprNode.kind === SyntaxKind.UnaryExpression) {
        const unExpr = exprNode as UnaryExpressionNode;
        if (unExpr.right) {
            validateBinaryExpression(unExpr.right, doc, scopeManager, diagnostics);
        }
    } else if (exprNode.kind === SyntaxKind.List) {
        const list = exprNode as ListNode;
        for (const item of list.values || []) {
            validateBinaryExpression(item, doc, scopeManager, diagnostics);
        }
    } else if (exprNode.kind === SyntaxKind.FunctionCall) {
        const funcNode = exprNode as FunctionCallNode;
        if (funcNode.arguments) {
            for (const arg of funcNode.arguments) {
                validateBinaryExpression(arg, doc, scopeManager, diagnostics);
            }
        }
    }
}

/**
 * Validate Field references (#FieldName) to ensure the field is in scope
 */
export function validateFieldReference(
    fieldNode: import('../core/ast/ast').FieldReferenceNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    currentDefinitionScopeId: string,
    interfaceScopeOverride?: Scope
) {
    if (!fieldNode.fieldName || !fieldNode.fieldName.text) return;
    const fieldName = fieldNode.fieldName.text;

    const scope = interfaceScopeOverride ?? scopeManager.findDefinitionScope(currentDefinitionScopeId);
    if (!scope) return;

    const inScopeFields = getFieldsInScope({
        state: scopeManager,
        initialScope: scope,
        visitedScopes: new Set()
    }, scopeManager.globalScope, scopeManager.projectScope);

    const isFieldInScope = inScopeFields.some((f: any) => normalizeTypeName(f.name) === normalizeTypeName(fieldName));

    if (!isFieldInScope) {
        const diag = createDiagnostic(
            DiagnosticRules.UnknownFieldReference,
            { start: doc.positionAt(fieldNode.start), end: doc.positionAt(fieldNode.end) },
            fieldName
        );
        diag.message = `Field '${fieldName}' is not in scope for the current definition.`;
        diagnostics.push(diag);
    }
}

const UI_OBJECT_CONTEXT_TYPES = new Set([
    'report',
    'form',
    'part',
    'line',
    'field',
    'menu',
    'interfaceobject',
    'current',
]);

function walkPathSpecWithoutSchema(
    pathSpecs: import('../core/ast/ast').PathSpec[] | undefined,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    currentDefinitionScopeId: string,
    projectScope: Set<string> | undefined,
    outerContext: InferredRuntimeContext | undefined
): void {
    for (const spec of pathSpecs || []) {
        if (spec.index) {
            walkAndValidateExpression(spec.index, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, outerContext);
        }
        if (spec.condition) {
            walkAndValidateExpression(spec.condition, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, outerContext);
        }
    }
}

function validatePathSpecsAndTerminalMethod(
    startSchemaName: string | undefined,
    computedMethods: ReadonlySet<string> | undefined,
    node: MethodReferenceNode | ComplexMethodReferenceNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    currentDefinitionScopeId: string,
    projectScope: Set<string> | undefined,
    outerContext: InferredRuntimeContext | undefined
): void {
    let currentSchemaName = startSchemaName;

    if (node.pathSpecs) {
        for (const spec of node.pathSpecs) {
            const collectionNameText = spec.collectionName.text;
            let nextSchemaName: string | undefined;

            if (currentSchemaName && !spec.collectionName.isIncomplete && collectionNameText) {
                const resolved = resolveSchemaMember(scopeManager, currentSchemaName, collectionNameText, computedMethods);
                if (!resolved) {
                    const schema = scopeManager.resolveSchema(currentSchemaName);
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.UnknownPropertyWarning,
                        { start: doc.positionAt(spec.collectionName.start), end: doc.positionAt(spec.collectionName.end) },
                        collectionNameText,
                        schema?.name || currentSchemaName
                    ));
                    currentSchemaName = undefined;
                } else {
                    const isRepeated = !!(resolved.prop?.IsRepeated || (resolved.prop as { isRepeated?: boolean } | undefined)?.isRepeated);
                    if (spec.index && resolved.prop && !isRepeated) {
                        diagnostics.push(createDiagnostic(
                            DiagnosticRules.IndexOnNonRepeatedWarning,
                            { start: doc.positionAt(spec.collectionName.start), end: doc.positionAt(spec.collectionName.end) },
                            collectionNameText
                        ));
                    }
                    nextSchemaName = resolved.targetSchemaName;
                }
            }

            if (spec.index) {
                walkAndValidateExpression(spec.index, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, outerContext);
            }
            if (spec.condition) {
                let conditionCtx = outerContext;
                if (nextSchemaName) {
                    conditionCtx = outerContext
                        ? cloneRuntimeContext(outerContext)
                        : { sourceSchemaStack: [], targetSchemaStack: [], collectionComputedMethods: new Set() };
                    conditionCtx.sourceSchemaStack = [nextSchemaName, ...(outerContext?.sourceSchemaStack || [])];
                }
                walkAndValidateExpression(spec.condition, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, conditionCtx);
            }

            if (currentSchemaName !== undefined) {
                currentSchemaName = nextSchemaName;
            }
        }
    }

    if (node.methodName && currentSchemaName) {
        const methodText = node.methodName.text;
        const isWildcard = 'isWildcard' in node && node.isWildcard;
        if (!node.methodName.isIncomplete && !isWildcard && methodText && methodText !== '*') {
            const resolved = resolveSchemaMember(scopeManager, currentSchemaName, methodText, computedMethods);
            if (!resolved) {
                const schema = scopeManager.resolveSchema(currentSchemaName);
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.UnknownPropertyWarning,
                    { start: doc.positionAt(node.methodName.start), end: doc.positionAt(node.methodName.end) },
                    methodText,
                    schema?.name || currentSchemaName
                ));
            }
        }
    }
}

export function validateMethodReference(
    node: MethodReferenceNode | ComplexMethodReferenceNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    currentDefinitionScopeId: string,
    projectScope?: Set<string>,
    runtimeContext?: InferredRuntimeContext
) {
    const defScope = !runtimeContext ? scopeManager.findDefinitionScope(currentDefinitionScopeId) : undefined;
    const effectiveContext = runtimeContext ?? (defScope ? inferDeclarativeDataContext(scopeManager, defScope) : undefined);

    let explicitSchemaName: string | undefined;

    if ('primaryObject' in node) {
        explicitSchemaName = node.primaryObject.type?.text;
        if (node.primaryObject.identifier) {
            walkAndValidateExpression(
                node.primaryObject.identifier,
                doc,
                scopeManager,
                diagnostics,
                currentDefinitionScopeId,
                projectScope,
                undefined,
                effectiveContext
            );
        }
    } else if (node.objectName) {
        explicitSchemaName = node.objectName.text;
    }

    if (explicitSchemaName) {
        const normExplicit = normalizeTypeName(explicitSchemaName);
        const currentSchema = scopeManager.resolveSchema(explicitSchemaName);

        if (!currentSchema) {
            if (UI_OBJECT_CONTEXT_TYPES.has(normExplicit)) {
                if ('primaryObject' in node && (normExplicit === 'part' || normExplicit === 'line')) {
                    const accessText = getStaticExprText(node.primaryObject.identifier);
                    if (accessText) {
                        const targets = resolveAccessNameScopes(scopeManager, normExplicit, accessText, effectiveContext?.interfaceScope);
                        if (targets.length === 0) {
                            const canonType = scopeManager.getCanonicalTypeName(normExplicit) || explicitSchemaName;
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.UnknownAccessName,
                                { start: doc.positionAt(node.primaryObject.identifier.start), end: doc.positionAt(node.primaryObject.identifier.end) },
                                canonType,
                                accessText
                            ));
                            walkPathSpecWithoutSchema(node.pathSpecs, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, effectiveContext);
                        } else {
                            const targetCtx = inferDeclarativeDataContext(scopeManager, targets[0]);
                            const mergedComputed = new Set([
                                ...(effectiveContext?.collectionComputedMethods || []),
                                ...targetCtx.collectionComputedMethods
                            ]);
                            validatePathSpecsAndTerminalMethod(
                                targetCtx.sourceSchemaStack[0],
                                mergedComputed,
                                node,
                                doc,
                                scopeManager,
                                diagnostics,
                                currentDefinitionScopeId,
                                projectScope,
                                effectiveContext
                            );
                        }
                    } else {
                        walkPathSpecWithoutSchema(node.pathSpecs, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, effectiveContext);
                    }
                } else {
                    walkPathSpecWithoutSchema(node.pathSpecs, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, effectiveContext);
                }
            } else {
                const targetSpan = 'primaryObject' in node ? node.primaryObject.type : node.objectName!;
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.UnknownSchemaWarning,
                    { start: doc.positionAt(targetSpan.start), end: doc.positionAt(targetSpan.end) },
                    explicitSchemaName
                ));
                walkPathSpecWithoutSchema(node.pathSpecs, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, effectiveContext);
            }
        } else {
            validatePathSpecsAndTerminalMethod(
                currentSchema.name,
                effectiveContext?.collectionComputedMethods,
                node,
                doc,
                scopeManager,
                diagnostics,
                currentDefinitionScopeId,
                projectScope,
                effectiveContext
            );
        }
    } else if (!('primaryObject' in node)) {
        // Contextual bare method reference: $Method, $.Prop, $..Prop, _$Prop, $SubColl[1].Prop
        const stack = effectiveContext?.sourceSchemaStack || [];
        let stackIndex = 0;
        if (node.ancestorDepth && node.ancestorDepth > 0) {
            stackIndex = node.ancestorDepth;
        } else if (node.relativeDepth && node.relativeDepth > 1) {
            stackIndex = node.relativeDepth - 1;
        }
        const activeSchema = stackIndex < stack.length ? stack[stackIndex] : undefined;

        validatePathSpecsAndTerminalMethod(
            activeSchema,
            effectiveContext?.collectionComputedMethods,
            node,
            doc,
            scopeManager,
            diagnostics,
            currentDefinitionScopeId,
            projectScope,
            effectiveContext
        );
    }

    if (('formula' in node) && node.formula) {
        walkAndValidateExpression(node.formula, doc, scopeManager, diagnostics, currentDefinitionScopeId, projectScope, undefined, effectiveContext);
    }
}
