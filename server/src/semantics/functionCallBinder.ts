import {
    SourceFile,
    DefinitionNode,
    AttributeNode,
    StatementNode,
    Node,
    SyntaxKind,
    FunctionCallNode,
    MethodReferenceNode,
    ComplexMethodReferenceNode,
    IdentifierNode,
    BinaryExpressionNode,
    ConditionalExpressionNode,
    UnaryExpressionNode,
    ListNode,
    BlockStatementNode,
    IfNode,
    WhileNode,
    DoIfNode,
    ReturnNode,
    BreakNode,
    ContinueNode,
    SetNode,
    ExchangeNode,
    IncrementNode,
    DecrementNode,
    SwitchNode
} from '../core/ast/ast';
import { ScopeManager } from './scopeManager';
import { Scope } from './scopeManager/types';
import { normalizeTypeName } from '../utils/normalizeUtils';
import { STRUCTURAL_DEFINITION_TYPES } from '../validation/validationUtils';
import { TDLParameter } from 'tally-tdl-shared';

export interface FunctionBindingSpec {
    /** Total declared parameters (matches [r15+0x1c] TotalParameters in tdlserver.dll) */
    totalParams: number;
    /** Minimum required parameters */
    minParams: number;
    /** True ONLY when a parameter accepts colon-separated variable arguments (IsVariableArgument) */
    isVariadic: boolean;
}

interface BindingContext {
    scopeManager: ScopeManager;
    scope: Scope;
    projectNodes?: Set<string>;
}

/**
 * Module-private WeakMaps storing original Phase-1 syntactic arrays/state before semantic re-binding.
 * Keeps AST nodes completely clean (no extra enumerable properties) while ensuring 100% idempotency.
 */
const rawAttrValues = new WeakMap<AttributeNode, AttributeNode['value']>();
const rawStmtArgs = new WeakMap<StatementNode, StatementNode['args']>();
const rawFuncArgs = new WeakMap<FunctionCallNode, FunctionCallNode['arguments']>();
const boundMethodSpecs = new WeakSet<MethodReferenceNode>();

/**
 * Compute Tally-faithful colon-binding bounds from parameter metadata.
 * Mirrors tdlserver.dll (0x1800a60e0 & 0x1800a552f vs 0x1800a55c0):
 * - IsVariableArgument splits additional ':' arguments (unbounded colon arity)
 * - IsList splits ',' items inside a single ':' slot (bounded colon arity)
 */
export function getFunctionBindingSpec(params?: TDLParameter[]): FunctionBindingSpec {
    if (!params || params.length === 0) {
        return { totalParams: 0, minParams: 0, isVariadic: false };
    }
    let lastMandatory = -1;
    let isVariadic = false;
    for (let i = 0; i < params.length; i++) {
        if (params[i].IsMandatory) lastMandatory = i;
        if (params[i].IsVariableArgument) isVariadic = true;
    }
    return {
        totalParams: params.length,
        minParams: lastMandatory + 1,
        isVariadic
    };
}

function resolveFunctionBindingSpec(
    funcName: string,
    ctx: BindingContext
): FunctionBindingSpec | null {
    const cleanName = funcName.replace(/^\$\$/, '').trim();
    if (!cleanName) return null;

    const func = ctx.scopeManager.resolveFunction?.(cleanName, ctx.scope, ctx.projectNodes);
    if (!func) return null;

    return getFunctionBindingSpec(func.parameters);
}

/**
 * Idempotently re-binds colon-separated $$Function arguments and final-slot / variadic
 * $Method:Object:Formula expressions across an entire SourceFile using full ScopeManager metadata
 * (built-in functions, external libraries, cross-file User [Function]s, attributes, actions, and schemas).
 */
export function bindSourceFileCalls(
    sourceFile: SourceFile,
    scopeManager: ScopeManager,
    projectNodes?: Set<string>
): void {
    if (!sourceFile || !scopeManager || !scopeManager.globalScope) return;

    for (const def of sourceFile.definitions) {
        const defScope =
            (def.name?.text
                ? scopeManager.findDefinitionScope?.(`${def.type?.text?.toLowerCase() || ''}:${def.name.text}`)
                : undefined) || scopeManager.projectScope;

        const ctx: BindingContext = {
            scopeManager,
            scope: defScope,
            projectNodes
        };

        if (def.attributes && def.attributes.length > 0) {
            for (const attr of def.attributes) {
                bindAttribute(attr, def, ctx);
            }
        }

        if (def.statements && def.statements.length > 0) {
            for (const stmt of def.statements) {
                bindStatement(stmt, ctx);
            }
        }
    }
}

function hasAnyFunctionCallOrSnapshot(nodes: Node[] | undefined): boolean {
    if (!nodes || nodes.length === 0) return false;
    for (const n of nodes) {
        if (containsFunctionCall(n)) return true;
    }
    return false;
}

function containsFunctionCall(node: Node | undefined): boolean {
    if (!node) return false;
    if (node.kind === SyntaxKind.FunctionCall) return true;
    if (node.kind === SyntaxKind.List) {
        const list = node as ListNode;
        return list.values?.some(v => containsFunctionCall(v)) ?? false;
    }
    if (node.kind === SyntaxKind.BinaryExpression) {
        const bin = node as BinaryExpressionNode;
        return containsFunctionCall(bin.left) || containsFunctionCall(bin.right);
    }
    if (node.kind === SyntaxKind.ConditionalExpression) {
        const cond = node as ConditionalExpressionNode;
        return (
            containsFunctionCall(cond.condition) ||
            containsFunctionCall(cond.thenBranch) ||
            containsFunctionCall(cond.elseBranch)
        );
    }
    if (node.kind === SyntaxKind.UnaryExpression) {
        const un = node as UnaryExpressionNode;
        return containsFunctionCall(un.right);
    }
    if (node.kind === SyntaxKind.MethodReference) {
        const m = node as any;
        if (node instanceof MethodReferenceNode && boundMethodSpecs.has(node)) return true;
        if (m.primaryObject?.identifier && containsFunctionCall(m.primaryObject.identifier)) return true;
        if (m.pathSpecs) {
            for (const spec of m.pathSpecs) {
                if (containsFunctionCall(spec.index) || containsFunctionCall(spec.condition)) return true;
            }
        }
        if (m.formula && containsFunctionCall(m.formula)) return true;
    }
    return false;
}

/**
 * Recursively restore original Phase-1 syntactic arrays/spans before re-binding
 * so repeated invocations (e.g., after editing a cross-file [Function] or switching projects)
 * produce identical deterministic ASTs.
 */
function restoreNodeRawState(node: Node | undefined): void {
    if (!node) return;

    if (node instanceof FunctionCallNode) {
        const saved = rawFuncArgs.get(node);
        if (saved !== undefined) {
            node.arguments = [...saved];
        } else {
            rawFuncArgs.set(node, [...node.arguments]);
        }
        for (const arg of node.arguments) {
            restoreNodeRawState(arg);
        }
        node.end = node.arguments.length > 0
            ? node.arguments[node.arguments.length - 1].end
            : (node.functionName?.end ?? node.end);
        return;
    }

    if (node instanceof MethodReferenceNode) {
        if (boundMethodSpecs.has(node)) {
            node.objectName = undefined;
            node.formula = undefined;
            boundMethodSpecs.delete(node);
            node.end = node.methodName?.end ?? node.end;
        } else if (node.formula) {
            restoreNodeRawState(node.formula);
        }
        if (node.pathSpecs) {
            for (const spec of node.pathSpecs) {
                restoreNodeRawState(spec.index);
                restoreNodeRawState(spec.condition);
            }
        }
        return;
    }

    if (node instanceof ComplexMethodReferenceNode) {
        restoreNodeRawState(node.primaryObject?.identifier);
        if (node.pathSpecs) {
            for (const spec of node.pathSpecs) {
                restoreNodeRawState(spec.index);
                restoreNodeRawState(spec.condition);
            }
        }
        return;
    }

    if (node instanceof ListNode) {
        for (const v of node.values) restoreNodeRawState(v);
        if (node.values.length > 0) {
            node.end = node.values[node.values.length - 1].end;
        }
        return;
    }

    if (node instanceof BinaryExpressionNode) {
        restoreNodeRawState(node.left);
        restoreNodeRawState(node.right);
        if (node.right) node.end = node.right.end;
        return;
    }

    if (node instanceof ConditionalExpressionNode) {
        restoreNodeRawState(node.condition);
        restoreNodeRawState(node.thenBranch);
        if (node.elseBranch) {
            restoreNodeRawState(node.elseBranch);
            node.end = node.elseBranch.end;
        } else if (node.thenBranch) {
            node.end = node.thenBranch.end;
        }
        return;
    }

    if (node instanceof UnaryExpressionNode) {
        restoreNodeRawState(node.right);
        if (node.right) node.end = node.right.end;
    }
}

/**
 * Resolves the effective target attribute definition and starting value index,
 * walking through Local / Add / Replace / Delete modifier chains.
 */
function resolveEffectiveAttributeTarget(
    attr: AttributeNode,
    def: DefinitionNode,
    scopeManager: ScopeManager
): { attrDef: { parameters?: TDLParameter[] } | undefined; valueStartIndex: number } {
    const defTypeName = def.type?.text || '';
    const attrNameLower = normalizeTypeName(attr.name?.text || '');

    if (['local', 'add', 'replace', 'delete'].includes(attrNameLower)) {
        let currentScopeDefType = defTypeName;
        let currentModifierKind = attrNameLower;
        let previousWasModifier = false;
        let targetAttribute: IdentifierNode | undefined;
        let targetAttributeIndex = -1;

        for (let i = 0; i < attr.value.length; i++) {
            const val = attr.value[i];
            if (val.kind !== SyntaxKind.Identifier) break;

            const tDefTypeNode = val as IdentifierNode;
            const tDefType = tDefTypeNode.text.toLowerCase();

            if (['local', 'add', 'replace', 'delete'].includes(tDefType)) {
                currentModifierKind = tDefType;
                previousWasModifier = true;
                continue;
            }

            if (['before', 'after', 'at beginning', 'at end'].includes(tDefType)) {
                if (tDefType === 'before' || tDefType === 'after') i++;
                continue;
            }

            const currentAttrs = scopeManager.globalScope.attributes.get(normalizeTypeName(currentScopeDefType));
            const isTargetAttribute = currentAttrs && currentAttrs.has(normalizeTypeName(tDefType));
            const canonicalDefType = scopeManager.globalScope.interchangeableAttributesMap?.get(tDefType) || tDefType;
            const isStructuralChild = STRUCTURAL_DEFINITION_TYPES.includes(canonicalDefType);
            let treatAsChainedTarget = false;

            if (currentModifierKind === 'local' && scopeManager.globalScope.attributes.has(normalizeTypeName(tDefType))) {
                if (i + 1 < attr.value.length && attr.value[i + 1].kind === SyntaxKind.Identifier) {
                    if (previousWasModifier) {
                        treatAsChainedTarget = true;
                    } else if (isTargetAttribute && !isStructuralChild) {
                        treatAsChainedTarget = false;
                    } else if (isTargetAttribute && isStructuralChild) {
                        treatAsChainedTarget = (i + 2 < attr.value.length);
                    } else {
                        treatAsChainedTarget = true;
                    }
                }
            }

            previousWasModifier = false;

            if (treatAsChainedTarget) {
                currentScopeDefType = tDefType;
                i += 1;
                continue;
            }

            targetAttribute = val as IdentifierNode;
            targetAttributeIndex = i;
            break;
        }

        if (targetAttribute) {
            const targetAttrNorm = normalizeTypeName(targetAttribute.text);
            const targetAttrs = scopeManager.globalScope.attributes.get(normalizeTypeName(currentScopeDefType));
            const attrDef = normalizeEventAttributeDef(targetAttrNorm, targetAttrs?.get(targetAttrNorm));
            let valueStartIndex = targetAttributeIndex + 1;

            if (currentModifierKind === 'add' && valueStartIndex < attr.value.length) {
                const firstVal = attr.value[valueStartIndex];
                if (firstVal.kind === SyntaxKind.Identifier) {
                    const kw = (firstVal as IdentifierNode).text.toLowerCase();
                    if (kw === 'before' || kw === 'after') {
                        valueStartIndex += 2;
                    } else if (kw === 'at beginning' || kw === 'at end') {
                        valueStartIndex += 1;
                    }
                }
            }

            return { attrDef, valueStartIndex };
        }

        return { attrDef: undefined, valueStartIndex: 0 };
    }

    const defNorm = normalizeTypeName(defTypeName);
    if (defNorm === 'system') {
        const sysKind = normalizeTypeName(def.name?.text || '');
        return { attrDef: resolveSystemAttributeTarget(sysKind, attrNameLower), valueStartIndex: 0 };
    }

    const allowedAttrs = scopeManager.globalScope.attributes.get(defNorm);
    return {
        attrDef: normalizeEventAttributeDef(attrNameLower, allowedAttrs?.get(attrNameLower)),
        valueStartIndex: 0
    };
}

type BinderAttrDef = { parameters?: TDLParameter[] };

function makeParam(
    ParameterType: TDLParameter['ParameterType'],
    opts: Partial<Omit<TDLParameter, 'ParameterType'>> = {}
): TDLParameter {
    return {
        ParameterType,
        IsConstant: false,
        IsMandatory: false,
        IsList: false,
        IsVariableArgument: false,
        DimensionExpression: false,
        ...opts,
    };
}

/** Synthetic colon-slot layout for [System: Events] / On: <Event> : <Condition?> : <Action> : <ActionParams...> */
const SYSTEM_EVENTS_ATTR_DEF: BinderAttrDef = {
    parameters: [
        makeParam('Identifier', { IsMandatory: true }),
        makeParam('Value', { DataType: 'Logical' }),
        makeParam('Keyword', { IsConstant: true, IsMandatory: true }),
        makeParam('Value', { IsVariableArgument: true }),
    ],
};

const SYSTEM_SINGLE_EXPR_ATTR_DEF: BinderAttrDef = {
    parameters: [makeParam('Value', { IsMandatory: true })],
};

const SYSTEM_VARIABLE_EXPLICIT_ATTR_DEF: BinderAttrDef = {
    parameters: [
        makeParam('Identifier', { IsMandatory: true, IsList: true }),
        makeParam('Identifier'),
        makeParam('Value'),
    ],
};

const SYSTEM_VARIABLE_SHORTHAND_ATTR_DEF: BinderAttrDef = {
    parameters: [
        makeParam('Value', { IsMandatory: true }),
        makeParam('Value'),
    ],
};

const SYSTEM_UDF_ATTR_DEF: BinderAttrDef = {
    parameters: [
        makeParam('Identifier', { IsMandatory: true }),
        makeParam('Value', { DataType: 'Number', IsMandatory: true }),
        makeParam('Keyword'),
    ],
};

const SYSTEM_PREFIXED_PAIR_ATTR_DEF: BinderAttrDef = {
    parameters: [
        makeParam('Identifier', { IsMandatory: true }),
        makeParam('Value'),
    ],
};

const SYSTEM_KEYS_LIST_ATTR_DEF: BinderAttrDef = {
    parameters: [makeParam('Identifier', { IsMandatory: true, IsList: true })],
};

const SYSTEM_KEY_SHORTHAND_ATTR_DEF: BinderAttrDef = {
    parameters: [
        makeParam('Identifier', { IsMandatory: true }),
        makeParam('Keyword', { IsConstant: true, IsMandatory: true }),
        makeParam('Value', { IsVariableArgument: true }),
    ],
};

const SYSTEM_EXPLICIT_VAR_ATTRS = new Set([
    'variable', 'variables', 'listvariable', 'listvariables', 'listvar', 'staticvariable',
]);

const SYSTEM_PREFIXED_SUBTYPE_ATTRS: Record<string, ReadonlySet<string>> = {
    tdlname: new Set(['tdlname', 'tdlnames', 'systemname']),
    tdlnames: new Set(['tdlname', 'tdlnames', 'systemname']),
    platform: new Set(['platform']),
    errornames: new Set(['errornames', 'errorname']),
    aggregatequerymap: new Set(['aggregatequerymap']),
};

function resolveSystemAttributeTarget(sysKind: string, attrNameLower: string): BinderAttrDef | undefined {
    if (sysKind === 'event' || sysKind === 'events') {
        return SYSTEM_EVENTS_ATTR_DEF;
    }
    if (sysKind === 'formula' || sysKind === 'formulae' || sysKind === 'formulas') {
        return SYSTEM_SINGLE_EXPR_ATTR_DEF;
    }
    if (sysKind === 'variable' || sysKind === 'variables') {
        return SYSTEM_EXPLICIT_VAR_ATTRS.has(attrNameLower)
            ? SYSTEM_VARIABLE_EXPLICIT_ATTR_DEF
            : SYSTEM_VARIABLE_SHORTHAND_ATTR_DEF;
    }
    if (sysKind === 'udf') {
        return SYSTEM_UDF_ATTR_DEF;
    }
    if (sysKind === 'formkeys' || sysKind === 'menukeys') {
        return (attrNameLower === 'key' || attrNameLower === 'keys')
            ? SYSTEM_KEYS_LIST_ATTR_DEF
            : SYSTEM_KEY_SHORTHAND_ATTR_DEF;
    }
    const prefixSet = SYSTEM_PREFIXED_SUBTYPE_ATTRS[sysKind];
    if (prefixSet) {
        return prefixSet.has(attrNameLower)
            ? SYSTEM_PREFIXED_PAIR_ATTR_DEF
            : SYSTEM_SINGLE_EXPR_ATTR_DEF;
    }
    if (sysKind === 'udi' || sysKind === 'udt' || sysKind === 'include') {
        return SYSTEM_SINGLE_EXPR_ATTR_DEF;
    }
    return undefined;
}

function normalizeEventAttributeDef(
    attrNameNorm: string,
    attrDef: BinderAttrDef | undefined
): BinderAttrDef | undefined {
    if (attrNameNorm === 'on' && (!attrDef?.parameters || attrDef.parameters.length <= 1)) {
        return SYSTEM_EVENTS_ATTR_DEF;
    }
    return attrDef;
}

function packSpilledItems(spilled: Node[]): Node[] {
    if (
        spilled.length > 1 &&
        spilled[0] instanceof FunctionCallNode &&
        !spilled[0].isParenthesized &&
        !spilled[0].isParenCall
    ) {
        const nextFn = spilled[0];
        if (!rawFuncArgs.has(nextFn)) {
            rawFuncArgs.set(nextFn, [...nextFn.arguments]);
        }
        nextFn.arguments = [...nextFn.arguments, ...(spilled.slice(1) as any[])];
        nextFn.end = spilled[spilled.length - 1].end;
        return [nextFn];
    }
    return spilled;
}

function bindAttribute(attr: AttributeNode, def: DefinitionNode, ctx: BindingContext): void {
    const saved = rawAttrValues.get(attr);
    if (!saved && !hasAnyFunctionCallOrSnapshot(attr.value)) {
        return;
    }

    // Snapshot / restore raw Phase-1 values for idempotency
    if (saved !== undefined) {
        attr.value = [...saved];
    } else {
        rawAttrValues.set(attr, [...attr.value]);
    }
    for (const v of attr.value) {
        restoreNodeRawState(v);
    }

    const { attrDef, valueStartIndex } = resolveEffectiveAttributeTarget(attr, def, ctx.scopeManager);
    const params = attrDef?.parameters;
    const paramCount = params?.length ?? 0;

    for (let i = valueStartIndex; i < attr.value.length; i++) {
        const slotIdx = i - valueStartIndex;
        let allowSpill = false;

        if (paramCount > 0 && params) {
            const p = params[Math.min(slotIdx, paramCount - 1)];
            allowSpill = slotIdx < paramCount - 1 || !!p?.IsVariableArgument;
        }

        const spilled = rebindExpression(attr.value[i], allowSpill, ctx);
        if (spilled.length > 0) {
            attr.value.splice(i + 1, 0, ...(packSpilledItems(spilled) as any[]));
        }
    }

    if (attr.value.length > 0) {
        attr.end = Math.max(attr.end, attr.value[attr.value.length - 1].end);
    }
}

function createTypedActionStatement(action: IdentifierNode, args: any[]): StatementNode {
    const base = new StatementNode(undefined, action, args);
    const actionUpper = (action.text || '').trim().toUpperCase().replace(/\s+/g, '');

    switch (actionUpper) {
        case 'RETURN': {
            const node = new ReturnNode(base);
            node.returnValue = args[0];
            return node;
        }
        case 'BREAK':
            return new BreakNode(base);
        case 'CONTINUE':
            return new ContinueNode(base);
        case 'SET': {
            const node = new SetNode(base);
            node.targetVariable = args[0];
            node.valueExpression = args[1];
            return node;
        }
        case 'EXCHANGE': {
            const node = new ExchangeNode(base);
            node.var1 = args[0];
            node.var2 = args[1];
            return node;
        }
        case 'INCREMENT': {
            const node = new IncrementNode(base);
            node.targetVariable = args[0];
            node.stepValue = args[1];
            return node;
        }
        case 'DECREMENT': {
            const node = new DecrementNode(base);
            node.targetVariable = args[0];
            node.stepValue = args[1];
            return node;
        }
        default:
            return base;
    }
}

function bindStatement(stmt: StatementNode, ctx: BindingContext): void {
    if (!stmt) return;

    const saved = rawStmtArgs.get(stmt);
    const shouldBindArgs = saved !== undefined || hasAnyFunctionCallOrSnapshot(stmt.args);

    if (shouldBindArgs) {
        if (saved !== undefined) {
            stmt.args = [...saved];
        } else {
            rawStmtArgs.set(stmt, [...stmt.args]);
        }
        for (const a of stmt.args) {
            restoreNodeRawState(a);
        }

        const actionNorm = normalizeTypeName(stmt.action?.text || '');

        if (stmt instanceof DoIfNode || actionNorm === 'doif') {
            if (stmt.args.length > 0) {
                const spilled = rebindExpression(stmt.args[0], true, ctx);
                if (spilled.length > 0) {
                    stmt.args.splice(1, 0, ...(spilled as any[]));
                }
            }
            if (stmt instanceof DoIfNode) {
                stmt.condition = stmt.args[0];
                if (stmt.args.length > 1 && stmt.args[1].kind === SyntaxKind.Identifier) {
                    const nestedAction = stmt.args[1] as IdentifierNode;
                    const nestedArgs = stmt.args.slice(2);
                    const nestedStmt = createTypedActionStatement(nestedAction, nestedArgs);
                    stmt.actionStatement = nestedStmt;
                    bindStatement(nestedStmt, ctx);
                } else {
                    stmt.actionStatement = undefined;
                }
            }
        } else {
            const actionSym = stmt.action?.text
                ? ctx.scopeManager.resolveAction?.(stmt.action.text, ctx.scopeManager.projectScope)
                : undefined;
            const params = actionSym?.parameters;
            const paramCount = params?.length ?? 0;

            for (let i = 0; i < stmt.args.length; i++) {
                let allowSpill = false;
                if (actionNorm === 'call') {
                    // Call : FuncName : Arg1 : Arg2 : ...
                    allowSpill = true;
                } else if (paramCount > 0 && params) {
                    const p = params[Math.min(i, paramCount - 1)];
                    allowSpill = i < paramCount - 1 || !!p?.IsVariableArgument;
                } else {
                    allowSpill = i < stmt.args.length - 1;
                }

                const spilled = rebindExpression(stmt.args[i], allowSpill, ctx);
                if (spilled.length > 0) {
                    stmt.args.splice(i + 1, 0, ...(packSpilledItems(spilled) as any[]));
                }
            }

            // Refresh typed statement shortcuts after args may have shifted
            if (stmt instanceof IfNode || stmt instanceof WhileNode) {
                stmt.condition = stmt.args[0];
            } else if (stmt instanceof ReturnNode) {
                stmt.returnValue = stmt.args[0];
            } else if (stmt instanceof SetNode) {
                stmt.targetVariable = stmt.args[0];
                stmt.valueExpression = stmt.args[1];
            } else if (stmt instanceof ExchangeNode) {
                stmt.var1 = stmt.args[0];
                stmt.var2 = stmt.args[1];
            } else if (stmt instanceof IncrementNode || stmt instanceof DecrementNode) {
                stmt.targetVariable = stmt.args[0];
                stmt.stepValue = stmt.args[1];
            }
        }

        if (stmt.args.length > 0) {
            stmt.end = stmt.args[stmt.args.length - 1].end;
        } else if (stmt.action) {
            stmt.end = stmt.action.end;
        }
    }

    // Always recurse into nested block statements
    if (stmt instanceof BlockStatementNode) {
        for (const child of stmt.statements || []) {
            bindStatement(child, ctx);
        }
        if (stmt instanceof IfNode) {
            for (const elseChild of stmt.elseStatements || []) {
                bindStatement(elseChild, ctx);
            }
        }
        if (stmt instanceof SwitchNode) {
            for (const c of stmt.cases || []) bindStatement(c, ctx);
            if (stmt.defaultCase) bindStatement(stmt.defaultCase, ctx);
        }
        if (stmt.endStatement) {
            bindStatement(stmt.endStatement, ctx);
        }
    } else if (stmt instanceof DoIfNode && stmt.actionStatement && !shouldBindArgs) {
        bindStatement(stmt.actionStatement, ctx);
    }
}

/**
 * Re-binds an expression node and returns any trailing colon arguments spilled out of a
 * rightmost fixed/zero-arity FunctionCallNode (when allowSpill is true).
 */
function rebindExpression(
    node: Node | undefined,
    allowSpill: boolean,
    ctx: BindingContext
): Node[] {
    if (!node) return [];

    if (node instanceof FunctionCallNode) {
        if (node.isParenCall) {
            for (const arg of node.arguments) {
                rebindExpression(arg, false, ctx);
            }
            return [];
        }
        const effectiveAllowSpill = allowSpill && !node.isParenthesized;
        return rebindFunctionCall(node, [...node.arguments], effectiveAllowSpill, ctx);
    }

    if (node instanceof UnaryExpressionNode) {
        const spilled = rebindExpression(node.right, allowSpill, ctx);
        if (node.right) node.end = node.right.end;
        return spilled;
    }

    if (node instanceof BinaryExpressionNode) {
        rebindExpression(node.left, false, ctx);
        const spilled = rebindExpression(node.right, allowSpill, ctx);
        if (node.right) node.end = node.right.end;
        return spilled;
    }

    if (node instanceof ConditionalExpressionNode) {
        rebindExpression(node.condition, false, ctx);
        if (node.elseBranch) {
            rebindExpression(node.thenBranch, false, ctx);
            const spilled = rebindExpression(node.elseBranch, allowSpill, ctx);
            node.end = node.elseBranch.end;
            return spilled;
        }
        const spilled = rebindExpression(node.thenBranch, allowSpill, ctx);
        if (node.thenBranch) node.end = node.thenBranch.end;
        return spilled;
    }

    if (node instanceof ListNode) {
        let lastSpilled: Node[] = [];
        for (let i = 0; i < node.values.length; i++) {
            const isLast = i === node.values.length - 1;
            const spilled = rebindExpression(node.values[i], isLast && allowSpill, ctx);
            if (isLast) lastSpilled = spilled;
        }
        if (node.values.length > 0) {
            node.end = node.values[node.values.length - 1].end;
        }
        return lastSpilled;
    }

    if (node instanceof ComplexMethodReferenceNode) {
        rebindExpression(node.primaryObject?.identifier, false, ctx);
        for (const spec of node.pathSpecs || []) {
            rebindExpression(spec.index, false, ctx);
            rebindExpression(spec.condition, false, ctx);
        }
        return [];
    }

    if (node instanceof MethodReferenceNode) {
        for (const spec of node.pathSpecs || []) {
            rebindExpression(spec.index, false, ctx);
            rebindExpression(spec.condition, false, ctx);
        }
        if (node.formula) {
            rebindExpression(node.formula, false, ctx);
        }
        return [];
    }

    return [];
}

function isKnownPrimaryObjectType(ident: IdentifierNode, ctx: BindingContext): boolean {
    const norm = normalizeTypeName(ident.text);
    if (!norm) return false;
    return !!ctx.scopeManager.resolveSchema?.(norm);
}

/**
 * Checks whether an unparenthesized colon token begins a parent Action slot (e.g. CALL, Display, Action)
 * rather than being consumed by a trailing optional $$Function parameter.
 */
function isOptionalSpillBoundary(node: Node, ctx: BindingContext): boolean {
    if (node.kind !== SyntaxKind.Identifier) return false;
    const norm = normalizeTypeName((node as IdentifierNode).text || '');
    if (!norm) return false;
    return norm === 'action' || !!ctx.scopeManager.globalScope?.actions?.has(norm);
}

function finalizeBoundFunctionCall(funcNode: FunctionCallNode, boundArgs: Node[]): void {
    funcNode.arguments = boundArgs as any[];
    funcNode.end = boundArgs.length > 0
        ? boundArgs[boundArgs.length - 1].end
        : funcNode.functionName.end;
}

/**
 * Core Tally-faithful colon-binding algorithm (mirrors tdlserver.dll 0x1800a60e0 / 0x1800a552f / 0x1800b384a).
 */
function rebindFunctionCall(
    funcNode: FunctionCallNode,
    incomingArgs: Node[],
    allowSpill: boolean,
    ctx: BindingContext
): Node[] {
    const funcName = funcNode.functionName?.text || '';
    const spec = resolveFunctionBindingSpec(funcName, ctx);

    // Unknown function: preserve flat args without destructive spilling
    if (!spec) {
        for (const arg of incomingArgs) {
            rebindExpression(arg, false, ctx);
        }
        funcNode.arguments = incomingArgs as any[];
        funcNode.end = incomingArgs.length > 0
            ? incomingArgs[incomingArgs.length - 1].end
            : funcNode.functionName.end;
        return [];
    }

    // Zero-parameter function (e.g. $$LastResult, $$IsLedger, $$Name, $$SelectedCmps)
    if (spec.totalParams === 0) {
        if (allowSpill) {
            funcNode.arguments = [];
            funcNode.end = funcNode.functionName.end;
            return incomingArgs;
        }
        // Single/trailing slot: keep excess args attached so validateFunctionArity reports TDL020
        for (const arg of incomingArgs) {
            rebindExpression(arg, false, ctx);
        }
        funcNode.arguments = incomingArgs as any[];
        funcNode.end = incomingArgs.length > 0
            ? incomingArgs[incomingArgs.length - 1].end
            : funcNode.functionName.end;
        return [];
    }

    // Variadic function (IsVariableArgument: e.g. $$Sprintf, $$CommaList, $$IsAnyEmpty)
    if (spec.isVariadic) {
        const boundArgs: Node[] = [];
        for (let i = 0; i < incomingArgs.length; i++) {
            const curr = incomingArgs[i];

            // Fold unparenthesized $Method:<KnownObjectType>:<ObjectIdExpr> inside variadic calls
            // (e.g. default_tdl commonformulae.tdl:624: $$Sprintf:@@Fmt:$Category:CostCentre:##CostCentreName)
            if (
                curr instanceof MethodReferenceNode &&
                !curr.isParenthesized &&
                !curr.objectName &&
                !curr.formula &&
                i + 2 < incomingArgs.length &&
                incomingArgs[i + 1].kind === SyntaxKind.Identifier &&
                isKnownPrimaryObjectType(incomingArgs[i + 1] as IdentifierNode, ctx)
            ) {
                const objTypeNode = incomingArgs[i + 1] as IdentifierNode;
                const objIdNode = incomingArgs[i + 2];
                rebindExpression(objIdNode, false, ctx);
                curr.objectName = objTypeNode;
                curr.formula = objIdNode as any;
                curr.end = objIdNode.end;
                boundMethodSpecs.add(curr);
                boundArgs.push(curr);
                i += 2;
                continue;
            }

            rebindExpression(curr, false, ctx);
            boundArgs.push(curr);
        }

        funcNode.arguments = boundArgs as any[];
        funcNode.end = boundArgs.length > 0
            ? boundArgs[boundArgs.length - 1].end
            : funcNode.functionName.end;
        return [];
    }

    // Fixed-arity function (K = spec.totalParams > 0, !spec.isVariadic)
    const K = spec.totalParams;
    const boundArgs: Node[] = [];

    // 1. Non-final parameter slots 0 .. K-2 (tdlserver.dll 0x1800a60e0 while ebx < TotalParameters)
    const nonFinalCount = Math.min(K - 1, incomingArgs.length);
    for (let i = 0; i < nonFinalCount; i++) {
        if (allowSpill && i >= spec.minParams && isOptionalSpillBoundary(incomingArgs[i], ctx)) {
            finalizeBoundFunctionCall(funcNode, boundArgs);
            return incomingArgs.slice(i);
        }
        rebindExpression(incomingArgs[i], false, ctx);
        boundArgs.push(incomingArgs[i]);
    }

    // Fewer args provided than K -> leave as-is for TDL021 check
    if (incomingArgs.length < K) {
        finalizeBoundFunctionCall(funcNode, boundArgs);
        return [];
    }

    // 2. Final parameter slot K-1 (tdlserver.dll 0x1800a61b1: cmp ebx, TotalParameters -> tail pass-through)
    const finalSlotNode = incomingArgs[K - 1];
    if (allowSpill && (K - 1) >= spec.minParams && isOptionalSpillBoundary(finalSlotNode, ctx)) {
        finalizeBoundFunctionCall(funcNode, boundArgs);
        return incomingArgs.slice(K - 1);
    }
    const rest = incomingArgs.slice(K);

    // Subcase 2a: Unparenthesized nested $$Function in final slot
    // (e.g. $$ReportObject:$$FilterValue:$Name:Coll:1:Filter, $$IsEmpty:$$Owner:$$FilterAmtTotal:...)
    if (
        rest.length > 0 &&
        finalSlotNode instanceof FunctionCallNode &&
        !finalSlotNode.isParenthesized &&
        !finalSlotNode.isParenCall
    ) {
        const innerIncoming = [...finalSlotNode.arguments, ...rest];
        const spilled = rebindFunctionCall(finalSlotNode, innerIncoming, allowSpill, ctx);
        boundArgs.push(finalSlotNode);
        funcNode.arguments = boundArgs as any[];
        funcNode.end = finalSlotNode.end;
        return spilled;
    }

    // Subcase 2b: Unparenthesized $Method:ObjectType:ObjectId in final slot
    // (e.g. $$IsSysNameEqual:NotApplicable:$ExciseRegistrationType:TaxUnit:($TaxUnitFromGodown:Godown:$Name))
    if (
        rest.length > 0 &&
        finalSlotNode instanceof MethodReferenceNode &&
        !finalSlotNode.isParenthesized &&
        !finalSlotNode.objectName &&
        !finalSlotNode.formula &&
        rest[0].kind === SyntaxKind.Identifier
    ) {
        const candidateObjType = rest[0] as IdentifierNode;
        const isActionKeyword = !!ctx.scopeManager.globalScope?.actions?.has(normalizeTypeName(candidateObjType.text));
        const shouldBindObjectSpec =
            (!allowSpill && !isActionKeyword) ||
            isKnownPrimaryObjectType(candidateObjType, ctx);

        if (shouldBindObjectSpec) {
            finalSlotNode.objectName = candidateObjType;
            finalSlotNode.end = candidateObjType.end;
            let consumed = 1;

            if (rest.length >= 2) {
                const formulaNode = rest[1];
                rebindExpression(formulaNode, false, ctx);
                finalSlotNode.formula = formulaNode as any;
                finalSlotNode.end = formulaNode.end;
                consumed = 2;
            }
            boundMethodSpecs.add(finalSlotNode);

            boundArgs.push(finalSlotNode);
            const extra = rest.slice(consumed);
            if (extra.length > 0) {
                if (allowSpill) {
                    funcNode.arguments = boundArgs as any[];
                    funcNode.end = finalSlotNode.end;
                    return extra;
                }
                for (const e of extra) {
                    rebindExpression(e, false, ctx);
                    boundArgs.push(e);
                }
            }
            funcNode.arguments = boundArgs as any[];
            funcNode.end = boundArgs[boundArgs.length - 1].end;
            return [];
        }
    }

    // Subcase 2c: Standard final argument
    rebindExpression(finalSlotNode, false, ctx);
    boundArgs.push(finalSlotNode);

    if (rest.length > 0) {
        if (allowSpill) {
            funcNode.arguments = boundArgs as any[];
            funcNode.end = finalSlotNode.end;
            return rest;
        }
        // Single/trailing slot: attach extra args so validateFunctionArity reports TDL020
        for (const e of rest) {
            rebindExpression(e, false, ctx);
            boundArgs.push(e);
        }
    }

    funcNode.arguments = boundArgs as any[];
    funcNode.end = boundArgs[boundArgs.length - 1].end;
    return [];
}
