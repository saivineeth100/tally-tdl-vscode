import { Diagnostic } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
    AttributeNode,
    DefinitionNode,
    IdentifierNode,
    ListNode,
    LiteralNode,
    Node,
    SyntaxKind,
} from '../core/ast/ast';
import { DiagnosticRules, createDiagnostic } from '../diagnostics';
import { ScopeManager } from '../semantics/scopeManager';
import {
    SYSTEM_DEFINITION_NAMES_LOWER,
    SYSTEM_MODIFIABLE_SUBTYPES,
    SYSTEM_SCOPE_EVENTS,
} from '../semantics/scopeManager/types';
import { isValidDataType } from '../utils/dataTypeUtils';
import { normalizeTypeName } from '../utils/normalizeUtils';
import { validateActionArgs } from './arityValidation';
import { validateBinaryExpression, walkAndValidateExpression } from './expressionValidation';

export interface SystemValidationState {
    seenFormulas: Set<string>;
    seenSysIds: Set<string>;
    seenErrorIds: Set<string>;
    seenQueryMaps: Set<string>;
}

export function createSystemValidationState(): SystemValidationState {
    return {
        seenFormulas: new Set<string>(),
        seenSysIds: new Set<string>(),
        seenErrorIds: new Set<string>(),
        seenQueryMaps: new Set<string>(),
    };
}

const EXPLICIT_VAR_ATTRS = new Set([
    'variable', 'variables', 'listvariable', 'listvariables', 'listvar', 'staticvariable',
]);

const PREFIXED_PAIR_SUBTYPES: Record<string, {
    prefixKeys: ReadonlySet<string>;
    label: string;
    idLabel: string;
    requireValue: boolean;
    stateKey: 'seenSysIds' | 'seenErrorIds' | 'seenQueryMaps' | null;
}> = {
    tdlname: {
        prefixKeys: new Set(['tdlname', 'tdlnames', 'systemname']),
        label: 'TDL Names',
        idLabel: 'Sys ID',
        requireValue: true,
        stateKey: 'seenSysIds',
    },
    tdlnames: {
        prefixKeys: new Set(['tdlname', 'tdlnames', 'systemname']),
        label: 'TDL Names',
        idLabel: 'Sys ID',
        requireValue: true,
        stateKey: 'seenSysIds',
    },
    platform: {
        prefixKeys: new Set(['platform']),
        label: 'Platform',
        idLabel: 'Platform ID',
        requireValue: true,
        stateKey: null,
    },
    errornames: {
        prefixKeys: new Set(['errornames', 'errorname']),
        label: 'Error Names',
        idLabel: 'Error ID',
        requireValue: false,
        stateKey: 'seenErrorIds',
    },
    aggregatequerymap: {
        prefixKeys: new Set(['aggregatequerymap']),
        label: 'Aggregate Query Map',
        idLabel: 'Map String',
        requireValue: true,
        stateKey: 'seenQueryMaps',
    },
};

function validateExpr(
    node: Node,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    defScopeId: string,
    projectNodes?: Set<string>,
    expectedType?: string
): void {
    validateBinaryExpression(node, doc, scopeManager, diagnostics);
    walkAndValidateExpression(node, doc, scopeManager, diagnostics, defScopeId, projectNodes, expectedType);
}

function validateTypeNode(
    typeNode: Node,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    projectNodes?: Set<string>,
    allowAggregate = false,
    allowVariableRef = false
): void {
    if (typeNode.kind === SyntaxKind.Empty) return;

    const cleanVal = doc
        .getText({ start: doc.positionAt(typeNode.start), end: doc.positionAt(typeNode.end) })
        .replace(/^["']|["']$/g, '')
        .trim();
    if (!cleanVal || cleanVal.startsWith('##') || cleanVal.startsWith('$') || cleanVal.startsWith('@')) {
        return;
    }

    if (isValidDataType(cleanVal) || (allowAggregate && normalizeTypeName(cleanVal) === 'aggregate')) {
        return;
    }

    if (allowVariableRef) {
        const currentScope = scopeManager.getScopeAt(doc.uri, typeNode.start) || scopeManager.projectScope;
        const defs = scopeManager.resolveDefinition(cleanVal, 'Variable', currentScope, projectNodes);
        if (defs && defs.length > 0) return;
    }

    diagnostics.push(createDiagnostic(
        DiagnosticRules.InvalidDataType,
        { start: doc.positionAt(typeNode.start), end: doc.positionAt(typeNode.end) },
        cleanVal
    ));
}

function getPlainNodeText(node: Node): string {
    if (node.kind === SyntaxKind.Identifier) return (node as IdentifierNode).text.trim();
    if (node.kind === SyntaxKind.Literal) return String((node as LiteralNode).value ?? '').trim();
    return '';
}

function validateFormulaSubtype(
    def: DefinitionNode,
    attr: AttributeNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    state: SystemValidationState,
    diagnostics: Diagnostic[],
    defScopeId: string,
    projectNodes?: Set<string>
): void {
    const modText = def.modifier?.Text || '';
    const isModifierBlock = modText.includes('#') || modText.includes('*');
    if (!isModifierBlock) {
        const key = normalizeTypeName(attr.name.text);
        if (state.seenFormulas.has(key)) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.DuplicateDefinition,
                { start: doc.positionAt(attr.name.start), end: doc.positionAt(attr.name.end) },
                attr.name.text
            ));
        } else {
            state.seenFormulas.add(key);
        }
    }

    for (const val of attr.value) {
        validateExpr(val, doc, scopeManager, diagnostics, defScopeId, projectNodes);
    }
}

function validateVariableSubtype(
    attr: AttributeNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    defScopeId: string,
    projectNodes?: Set<string>
): void {
    const attrNorm = normalizeTypeName(attr.name.text);
    const fullText = doc.getText();

    if (EXPLICIT_VAR_ATTRS.has(attrNorm)) {
        // Explicit syntax: Variable / List Variable : <VarNames> : <TypeOrVarDef> [: <InitExpr>]
        let colonSlot = 0;
        let typeNode: Node | undefined;
        const exprNodes: Node[] = [];

        for (let i = 0; i < attr.value.length; i++) {
            const node = attr.value[i];
            if (i > 0 && fullText.substring(attr.value[i - 1].end, node.start).includes(':')) {
                colonSlot++;
            }
            if (colonSlot === 1 && !typeNode) {
                typeNode = node;
            } else if (colonSlot >= 2) {
                exprNodes.push(node);
            }
        }

        if (typeNode) {
            validateTypeNode(typeNode, doc, scopeManager, diagnostics, projectNodes, false, true);
        }

        for (const expr of exprNodes) {
            validateExpr(expr, doc, scopeManager, diagnostics, defScopeId, projectNodes);
        }
        return;
    }

    // Shorthand syntax: <VarName> : <InitExpr>  OR  <VarName> : <DataType> : <InitExpr>
    if (
        attr.value.length >= 2 &&
        attr.value[0].kind === SyntaxKind.Identifier &&
        fullText.substring(attr.value[0].end, attr.value[1].start).includes(':')
    ) {
        validateTypeNode(attr.value[0], doc, scopeManager, diagnostics, projectNodes, false, true);
        for (const expr of attr.value.slice(1)) {
            validateExpr(expr, doc, scopeManager, diagnostics, defScopeId, projectNodes);
        }
        return;
    }

    for (const val of attr.value) {
        validateExpr(val, doc, scopeManager, diagnostics, defScopeId, projectNodes);
    }
}

function validateUdfSubtype(
    attr: AttributeNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    projectNodes?: Set<string>
): void {
    if (attr.value.length < 2) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.InvalidSystemEntrySyntax,
            { start: doc.positionAt(attr.name.start), end: doc.positionAt(attr.end) },
            'UDF',
            attr.name.text,
            'expected <DataType> : <UDFNumber>'
        ));
        return;
    }

    validateTypeNode(attr.value[0], doc, scopeManager, diagnostics, projectNodes, true, false);

    const idxNode = attr.value[1];
    if (idxNode.kind === SyntaxKind.Literal) {
        const rawVal = (idxNode as { value?: unknown }).value;
        const numId = typeof rawVal === 'number' ? rawVal : Number(rawVal);
        if (!Number.isInteger(numId) || numId < 1 || numId > 59999 || (numId >= 10000 && numId <= 20000)) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.UdfIndexOutOfRange,
                { start: doc.positionAt(idxNode.start), end: doc.positionAt(idxNode.end) },
                String(rawVal ?? ''),
                attr.name.text
            ));
        }
    }

    if (attr.value.length >= 3) {
        const repeatNode = attr.value[2];
        diagnostics.push(createDiagnostic(
            DiagnosticRules.UnsupportedUdfRepeatFlag,
            { start: doc.positionAt(repeatNode.start), end: doc.positionAt(repeatNode.end) },
            attr.name.text
        ));
    }
}

function validateKeysSubtype(
    attr: AttributeNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    defScopeId: string,
    projectNodes?: Set<string>
): void {
    const attrNorm = normalizeTypeName(attr.name.text);
    if (attrNorm !== 'key' && attrNorm !== 'keys') {
        for (const val of attr.value) {
            validateExpr(val, doc, scopeManager, diagnostics, defScopeId, projectNodes);
        }
        return;
    }

    const checkKeyNode = (nodes: Node[]) => {
        for (const node of nodes) {
            if (node.kind === SyntaxKind.List) {
                checkKeyNode((node as ListNode).values);
            } else if (node.kind === SyntaxKind.Identifier) {
                const ident = node as IdentifierNode;
                const currentScope = scopeManager.getScopeAt(doc.uri, ident.start) || scopeManager.projectScope;
                const keyDefs = scopeManager.resolveDefinition(ident.text, 'Key', currentScope, projectNodes);
                const btnDefs = keyDefs && keyDefs.length > 0
                    ? keyDefs
                    : scopeManager.resolveDefinition(ident.text, 'Button', currentScope, projectNodes);
                if (!btnDefs || btnDefs.length === 0) {
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.MissingDefinition,
                        { start: doc.positionAt(ident.start), end: doc.positionAt(ident.end) },
                        ident.text,
                        'Key'
                    ));
                }
            }
        }
    };
    checkKeyNode(attr.value);
}

function validateEventsSubtype(
    attr: AttributeNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    diagnostics: Diagnostic[],
    defScopeId: string,
    projectNodes?: Set<string>
): void {
    if (attr.value.length < 3) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.MissingSystemEventAction,
            { start: doc.positionAt(attr.name.start), end: doc.positionAt(attr.end) },
            attr.name.text
        ));
        return;
    }

    const eventNode = attr.value[0];
    if (eventNode.kind === SyntaxKind.Identifier) {
        const normEvent = normalizeTypeName((eventNode as IdentifierNode).text);
        if (!SYSTEM_SCOPE_EVENTS.has(normEvent)) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.InvalidEventForScope,
                { start: doc.positionAt(eventNode.start), end: doc.positionAt(eventNode.end) },
                (eventNode as IdentifierNode).text,
                'Events'
            ));
        }
    }

    // Slot layout: <EventType> : [<Condition> :] <ActionKeyword> [: <ActionArgs...>]
    const slot1 = attr.value[1];
    const slot2 = attr.value[2];
    const slot1ActionNorm = slot1.kind === SyntaxKind.Identifier
        ? normalizeTypeName((slot1 as IdentifierNode).text)
        : '';
    const slot2ActionNorm = slot2.kind === SyntaxKind.Identifier
        ? normalizeTypeName((slot2 as IdentifierNode).text)
        : '';

    const isActionInSlot1 =
        attr.value.length === 3 &&
        !!slot1ActionNorm &&
        scopeManager.globalScope.actions.has(slot1ActionNorm) &&
        !(slot2ActionNorm && scopeManager.globalScope.actions.has(slot2ActionNorm));

    let actionIndex = isActionInSlot1 ? 1 : 2;
    if (!isActionInSlot1) {
        validateExpr(slot1, doc, scopeManager, diagnostics, defScopeId, projectNodes, 'Logical');
    }

    // Support explicit `Action : <RealAction> : <Args...>` wrapper form
    if (
        attr.value[actionIndex]?.kind === SyntaxKind.Identifier &&
        normalizeTypeName((attr.value[actionIndex] as IdentifierNode).text) === 'action' &&
        attr.value.length > actionIndex + 1 &&
        attr.value[actionIndex + 1].kind === SyntaxKind.Identifier
    ) {
        actionIndex++;
    }

    const actionNode = attr.value[actionIndex];
    const actionArgs = attr.value.slice(actionIndex + 1);

    if (actionNode?.kind === SyntaxKind.Identifier) {
        const actionIdent = actionNode as IdentifierNode;
        const foundAction = scopeManager.globalScope.actions.get(normalizeTypeName(actionIdent.text));
        if (!foundAction) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.UnknownAction,
                { start: doc.positionAt(actionIdent.start), end: doc.positionAt(actionIdent.end) },
                actionIdent.text
            ));
        } else {
            validateActionArgs(actionIdent, actionArgs, doc, scopeManager, diagnostics);
        }
    } else if (actionNode) {
        validateExpr(actionNode, doc, scopeManager, diagnostics, defScopeId, projectNodes);
    }

    for (const arg of actionArgs) {
        validateExpr(arg, doc, scopeManager, diagnostics, defScopeId, projectNodes);
    }
}

function validatePrefixedPairSubtype(
    subtypeNorm: string,
    attr: AttributeNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    state: SystemValidationState,
    diagnostics: Diagnostic[],
    defScopeId: string,
    projectNodes?: Set<string>
): void {
    const spec = PREFIXED_PAIR_SUBTYPES[subtypeNorm];
    const attrNorm = normalizeTypeName(attr.name.text);
    const isExplicitPrefix = spec.prefixKeys.has(attrNorm);

    if (isExplicitPrefix && spec.requireValue && attr.value.length < 2) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.InvalidSystemEntrySyntax,
            { start: doc.positionAt(attr.name.start), end: doc.positionAt(attr.end) },
            spec.label,
            attr.name.text,
            `expected <${spec.idLabel}> : <Value>`
        ));
    }

    const idText = isExplicitPrefix ? getPlainNodeText(attr.value[0]) : attr.name.text;
    const idPosNode = isExplicitPrefix ? attr.value[0] : attr.name;

    if (spec.stateKey && idText) {
        const seenSet = state[spec.stateKey];
        const normId = normalizeTypeName(idText);
        if (seenSet.has(normId)) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.DuplicateSystemEntry,
                { start: doc.positionAt(idPosNode.start), end: doc.positionAt(idPosNode.end) },
                spec.idLabel,
                idText,
                spec.label
            ));
        } else {
            seenSet.add(normId);
        }
    }

    const exprValues = isExplicitPrefix ? attr.value.slice(1) : attr.value;
    for (const val of exprValues) {
        validateExpr(val, doc, scopeManager, diagnostics, defScopeId, projectNodes);
    }
}

/**
 * Validates `[System: <Subtype>]` definition headers and Pass-2 body entries
 * according to `tdl_lexer_and_scilexer_guide.md` §§5.1, 3–5.
 */
export function validateSystemDefinition(
    def: DefinitionNode,
    doc: TextDocument,
    scopeManager: ScopeManager,
    state: SystemValidationState,
    diagnostics: Diagnostic[],
    projectNodes?: Set<string>
): void {
    const normalizedName = def.name ? normalizeTypeName(def.name.text) : '';

    if (def.modifier) {
        const modText = def.modifier.Text;
        if (modText.includes('!')) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.InvalidModifierForSystem,
                { start: doc.positionAt(def.modifier.Start), end: doc.positionAt(def.modifier.Start + def.modifier.Length) }
            ));
        } else {
            const hasModifyOrReinit = modText.includes('#') || modText.includes('*');
            const isOnlyConst = modText === '@' || modText === '@@';
            if (!isOnlyConst && (!hasModifyOrReinit || !SYSTEM_MODIFIABLE_SUBTYPES.has(normalizedName))) {
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.IgnoredSystemModifier,
                    { start: doc.positionAt(def.modifier.Start), end: doc.positionAt(def.modifier.Start + def.modifier.Length) },
                    modText,
                    def.name?.text || 'System'
                ));
            }
        }
    }

    if (def.name && !SYSTEM_DEFINITION_NAMES_LOWER.includes(normalizedName)) {
        diagnostics.push(createDiagnostic(
            DiagnosticRules.UnknownDefinitionType,
            { start: doc.positionAt(def.name.start), end: doc.positionAt(def.name.end) },
            def.name.text
        ));
    }

    const defScopeId = `System:${def.name?.text || ''}`;

    for (const attr of def.attributes || []) {
        if (attr.value.length === 0 || attr.value.every(v => v.kind === SyntaxKind.Empty)) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.EmptyAttributeValue,
                { start: doc.positionAt(attr.name.start), end: doc.positionAt(attr.name.end) },
                attr.name.text,
                ` in System:${def.name?.text || ''}`
            ));
            continue;
        }

        if (normalizedName === 'formula' || normalizedName === 'formulae' || normalizedName === 'formulas') {
            validateFormulaSubtype(def, attr, doc, scopeManager, state, diagnostics, defScopeId, projectNodes);
        } else if (normalizedName === 'variable' || normalizedName === 'variables') {
            validateVariableSubtype(attr, doc, scopeManager, diagnostics, defScopeId, projectNodes);
        } else if (normalizedName === 'udf') {
            validateUdfSubtype(attr, doc, scopeManager, diagnostics, projectNodes);
        } else if (normalizedName === 'event' || normalizedName === 'events') {
            validateEventsSubtype(attr, doc, scopeManager, diagnostics, defScopeId, projectNodes);
        } else if (normalizedName === 'formkeys' || normalizedName === 'menukeys') {
            validateKeysSubtype(attr, doc, scopeManager, diagnostics, defScopeId, projectNodes);
        } else if (normalizedName in PREFIXED_PAIR_SUBTYPES) {
            validatePrefixedPairSubtype(normalizedName, attr, doc, scopeManager, state, diagnostics, defScopeId, projectNodes);
        }
    }
}
