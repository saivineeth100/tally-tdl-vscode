import { Diagnostic } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { FunctionCallNode, StatementNode, SyntaxKind } from '../core/ast/ast';
import { ScopeManager } from '../semantics/scopeManager';
import { normalizeTypeName } from '../utils/normalizeUtils';
import { DiagnosticRules, createDiagnostic } from '../diagnostics';
import { TDLParameter } from 'tally-tdl-shared';

/**
 * Built-in TDL functions whose runtime colon splitting and polymorphism in `tdlserver.dll`
 * bypass fixed min/max arity checks (`tdl_lexer_and_scilexer_guide.md` §7.3).
 */
export const ARITY_BYPASS_BUILTINS: ReadonlySet<string> = new Set([
    'initvalue',
    'evaluate',
    'date',
    'inwords',
    'isexploded',
    'string',
    'readini',
    'getinfofromhierarchy',
    'getbatchinfofromhierarchy',
    'timestamptodatetime',
]);

export function isArityBypassBuiltin(funcName: string): boolean {
    const clean = normalizeTypeName(funcName.replace(/^\$\$/, ''));
    return ARITY_BYPASS_BUILTINS.has(clean);
}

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

    if (isArityBypassBuiltin(funcName)) return;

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
    validateActionArgs(stmt.action, stmt.args ?? [], doc, scopeManager, diagnostics);
}

/**
 * Validate action keyword and argument count for statements or event entries.
 */
export function validateActionArgs(
    actionNode: import('../core/ast/ast').IdentifierNode,
    args: readonly unknown[],
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[]
): void {
    const actionName = actionNode.text;
    const action = scopeManager.resolveAction(actionName, scopeManager.projectScope);
    if (!action || !action.parameters) return;

    const { min } = getArityBounds(action.parameters);
    const actual = args.length;

    if (actual < min) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.MissingParameters,
            { start: doc.positionAt(actionNode.start), end: doc.positionAt(actionNode.end) },
            actionName, min, actual
        ));
    }
    // Don't warn on too many — TDL is lenient with trailing args
}
