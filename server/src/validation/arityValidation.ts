import { Diagnostic } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { FunctionCallNode, StatementNode, SyntaxKind } from '../core/ast/ast';
import { ScopeManager } from '../semantics/scopeManager';
import { normalizeTypeName } from '../utils/normalizeUtils';
import { DiagnosticRules, createDiagnostic } from '../diagnostics';
import { TDLParameter } from 'tally-tdl-shared';

/**
 * Compute colon-argument arity bounds for a parameter list.
 * Mirrors tdlserver.dll (0x1800a552f vs 0x1800a55c0):
 * - Last mandatory parameter defines `min`.
 * - Only `IsVariableArgument` makes colon arity unbounded (`max: null`).
 * - `IsList` accepts comma-separated items inside a single colon slot, so colon `max` stays bounded.
 */
export function getArityBounds(params: TDLParameter[]): { min: number, max: number | null } {
    let lastMandatory = -1;
    let hasVarArgs = false;
    for (let i = 0; i < params.length; i++) {
        if (params[i].IsMandatory) lastMandatory = i;
        if (params[i].IsVariableArgument) hasVarArgs = true;
    }
    return {
        min: lastMandatory + 1,
        max: hasVarArgs ? null : params.length
    };
}

/**
 * Validate function call arity
 */
export function validateFunctionArity(
    funcNode: FunctionCallNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    projectScope?: Set<string>
): void {
    const funcName = funcNode.functionName?.text?.replace(/^\$\$/, '');
    if (!funcName) return;

    const scope = scopeManager.getScopeAt(doc.uri, funcNode.start) || scopeManager.projectScope;
    if (!scope) return;

    const func = scopeManager.resolveFunction(funcName, scope, projectScope);
    if (!func || !func.parameters) return;

    const { min, max } = getArityBounds(func.parameters);
    const actual = funcNode.arguments?.length ?? 0;

    if (actual < min) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.MissingParameters,
            { start: doc.positionAt(funcNode.start), end: doc.positionAt(funcNode.end) },
            `$$${func.name}`, min, actual
        ));
    } else if (max !== null && actual > max) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.TooManyParameters,
            { start: doc.positionAt(funcNode.start), end: doc.positionAt(funcNode.end) },
            `$$${func.name}`, max, actual
        ));
    }
}

/**
 * Validate action statement arity
 */
export function validateActionArity(
    stmt: StatementNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[]
): void {
    if (!stmt.action) return;
    const actionName = stmt.action.text;
    const action = scopeManager.resolveAction(actionName, scopeManager.projectScope);
    if (!action || !action.parameters) return;

    const { min, max } = getArityBounds(action.parameters);
    const actual = stmt.args?.length ?? 0;

    if (actual < min) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.MissingParameters,
            { start: doc.positionAt(stmt.action.start), end: doc.positionAt(stmt.action.end) },
            actionName, min, actual
        ));
    }
    // Don't warn on too many — TDL is lenient with trailing args
}
