import { Diagnostic, DiagnosticSeverity } from "vscode-languageserver";
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
    SourceFile,
    SyntaxKind,
    IdentifierNode,
    LiteralNode,
    FunctionCallNode,
    BinaryExpressionNode,
    UnaryExpressionNode,
    ConditionalExpressionNode,
    VariableReferenceNode,
    MethodReferenceNode,
    ListNode,
    Node,
    StatementNode,
    BreakNode,
    ContinueNode,
    ReturnNode,
    SetNode,
    ExchangeNode,
    IncrementNode,
    DecrementNode,
    WhileNode,
    WalkNode,
    ForNode,
    DoIfNode,
    SwitchNode,
    CaseNode,
    DefaultNode,
    BlockStatementNode,
    DefinitionNode,
    InUseDirectiveNode,
    DefTypeDirectiveNode,
} from '../core/ast/ast';
import { getChildStatements } from '../core/ast/astQuery';
import { BLOCK_ENDERS, BLOCK_OPENERS, getSetTargetDotsCount } from '../utils/blockUtils';
import { createSystemValidationState, validateSystemDefinition } from './systemValidation';

import { normalizeTypeName } from '../utils/normalizeUtils';
import { normalizeUri } from '../utils/uri';
import {
    ScopeManager,
    cloneRuntimeContext,
    inferDeclarativeDataContext,
    resolveCollectionSchema,
    resolveSchemaMember,
    walkProceduralFunctionContexts
} from '../semantics/scopeManager';
import { bindSourceFileCalls } from '../semantics/functionCallBinder';
import { validateLabelSequences } from './sequenceValidator';
import { validateDefinitionAttributes, validateSchemaObject } from "./attributeValidation";
import { walkAndValidateExpression } from "./expressionValidation";
import { DiagnosticRules, createDiagnostic, createDiagnosticWithData, MissingDefinitionData, MissingEndStatementData, ModifierMissingTargetData, UndefinedVariableData } from '../diagnostics';
import { URI } from 'vscode-uri';
import { DocumentLoader } from '../services/documentLoader';
import { DocumentStateStore } from '../services/documentStateStore';
import { logger } from '../logger';

export * from '../diagnostics';
export * from './validationUtils';
export * from './attributeValidation';
export * from './expressionValidation';
import { validateActionArity } from './arityValidation';
import { SymbolKind } from 'tally-tdl-shared';

/**
 * Validates a source file across all ProjectContexts that own it,
 * aggregating & deduplicating shared diagnostics while tagging project-specific ones.
 */
export async function validateSourceFileForProjects(
    sourceFile: SourceFile,
    doc: TextDocument,
    projects: import('../services/projectRegistry').ProjectContext[],
    resolveIncludePath?: (currentPath: string, name: string) => string | null,
    includeGraphManager?: import('../services/includeGraphManager').IncludeGraphManager
): Promise<Diagnostic[]> {
    if (!projects || projects.length === 0) {
        return [];
    }
    if (projects.length === 1) {
        return validateSourceFile(sourceFile, doc, undefined, projects[0].scopeManager, resolveIncludePath, includeGraphManager, projects[0].id);
    }

    const perProject = await Promise.all(
        projects.map(async (proj) => ({
            proj,
            diags: await validateSourceFile(sourceFile, doc, undefined, proj.scopeManager, resolveIncludePath, includeGraphManager, proj.id)
        }))
    );

    const grouped = new Map<string, { diag: Diagnostic; projectNames: string[]; tagged: Diagnostic[] }>();
    for (const { proj, diags } of perProject) {
        for (const d of diags) {
            const key = `${String(d.code ?? '')}|${d.range.start.line}:${d.range.start.character}-${d.range.end.line}:${d.range.end.character}|${d.message}`;
            let entry = grouped.get(key);
            if (!entry) {
                entry = { diag: d, projectNames: [], tagged: [] };
                grouped.set(key, entry);
            }
            if (!entry.projectNames.includes(proj.name)) {
                entry.projectNames.push(proj.name);
                entry.tagged.push({ ...d, message: `[${proj.name}] ${d.message}` });
            }
        }
    }

    const merged: Diagnostic[] = [];
    for (const entry of grouped.values()) {
        if (entry.projectNames.length === projects.length) {
            merged.push(entry.diag);
        } else {
            merged.push(...entry.tagged);
        }
    }
    return merged;
}

/**
 * Validate an entire source file within a single ProjectContext's ScopeManager.
 * Runs all metadata-based and semantic validations.
 */
export async function validateSourceFile(
    sourceFile: SourceFile,
    doc: TextDocument,
    symbolTable?: any,
    scopeManager?: ScopeManager,
    resolveIncludePath?: (currentPath: string, name: string) => string | null,
    includeGraphManager?: import('../services/includeGraphManager').IncludeGraphManager,
    projectId?: string
): Promise<Diagnostic[]> {
    const diagnostics: Diagnostic[] = [];
    const isXml = doc.languageId === 'xml' || doc.languageId === 'tdlxml' || doc.uri.toLowerCase().endsWith('.xml') || doc.uri.toLowerCase().endsWith('.tdlxml');

    let projectNodes: Set<string> | undefined;
    if (includeGraphManager) {
        projectNodes = includeGraphManager.getProjectNodes(doc.uri, projectId);
    }

    if (!scopeManager) {
        return diagnostics;
    }

    // Phase 2: Idempotently bind colon-separated $$Function args & object specs using ScopeManager
    bindSourceFileCalls(sourceFile, scopeManager, projectNodes);

    // Validate file-level directives (Deftype, InUse, Unknown)
    let seenFileDeftype = false;
    for (const dir of sourceFile.directives) {
        if (dir.kind === SyntaxKind.DefTypeDirective) {
            const defTypeDir = dir as DefTypeDirectiveNode;
            if (seenFileDeftype) {
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.InvalidPreprocessorDirective,
                    { start: doc.positionAt(dir.start), end: doc.positionAt(dir.end) },
                    `Duplicate pre-processor specification '<DefType: ${defTypeDir.defType}>'.`
                ));
            }
            seenFileDeftype = true;
            if (!scopeManager.isKnownDefinitionType(defTypeDir.defType)) {
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.UnknownDefinitionType,
                    { start: doc.positionAt(defTypeDir.defTypeStart), end: doc.positionAt(defTypeDir.defTypeEnd) },
                    defTypeDir.defType
                ));
            }
        } else if (dir.kind === SyntaxKind.UnknownDirective) {
            diagnostics.push(createDiagnostic(
                DiagnosticRules.InvalidPreprocessorDirective,
                { start: doc.positionAt(dir.start), end: doc.positionAt(dir.end) },
                `Invalid pre-processor directive '${dir.name}'.`
            ));
        }
    }

    let reportedCircularInclude = false;
    const unsupportedPlaceholderTypes = new Set(['system', 'include', 'import', 'object']);
    const systemValidationState = createSystemValidationState();

    for (const def of sourceFile.definitions) {
        if (def.type) {
            const normalizedType = normalizeTypeName(def.type.text);
            
            const isTdlDefinition = 
                definitionTypeToSymbolKind(normalizedType, scopeManager) !== SymbolKind.Unknown ||
                normalizedType === 'include' ||
                normalizedType === 'import' ||
                normalizedType === 'system' ||
                scopeManager.globalScope.definitions.has(normalizedType) ||
                scopeManager.globalScope.attributes.has(normalizedType) ||
                scopeManager.definitionTypeLabels.has(normalizedType);

            if (!isTdlDefinition && scopeManager.resolveSchema(normalizedType)) {
                validateSchemaObject(def, def.type.text, doc, scopeManager, diagnostics);
                continue;
            }
            
            // Check for circular includes (emit at most once per file)
            if (!reportedCircularInclude && (normalizedType === 'include' || normalizedType === 'import')) {
                if (def.name && includeGraphManager) {
                    if (includeGraphManager.hasCircularIncludes(doc.uri)) {
                        reportedCircularInclude = true;
                        diagnostics.push(createDiagnostic(
                            DiagnosticRules.CircularInclude,
                            { start: doc.positionAt(def.name.start), end: doc.positionAt(def.name.end) },
                            def.name.text
                        ));
                    }
                }
            }

            const hasDeftypeDirective = sourceFile.directives.some(d => d.kind === SyntaxKind.DefTypeDirective);
            const isImplicitDeftype = hasDeftypeDirective && !def.colon;

            if (!isImplicitDeftype) {
                const isKnownType =
                    isTdlDefinition ||
                    scopeManager.isKnownDefinitionType(normalizedType);

                if (!isKnownType) {
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.UnknownDefinitionType,
                        { start: doc.positionAt(def.type.start), end: doc.positionAt(def.type.end) },
                        def.type.text
                    ));
                }
            }

            // Placeholder (!!) header modifier rules (T0055/T0056)
            if (def.modifier?.Text === '!!') {
                if (unsupportedPlaceholderTypes.has(normalizedType)) {
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.InvalidPlaceholderModifier,
                        { start: doc.positionAt(def.modifier.Start), end: doc.positionAt(def.modifier.Start + def.modifier.Length) },
                        def.name?.text || def.type.text,
                        `not supported for definition type '${def.type.text}'.`
                    ));
                } else if (def.attributes.length > 0 || def.statements.length > 0) {
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.InvalidPlaceholderModifier,
                        { start: doc.positionAt(def.modifier.Start), end: doc.positionAt(def.modifier.Start + def.modifier.Length) },
                        def.name?.text || def.type.text,
                        'attributes or statements are not supported on placeholder definitions.'
                    ));
                }
            }

            // System definitions use subtype-specific Pass-2 rules
            if (normalizedType === 'system') {
                validateSystemDefinition(def, doc, scopeManager, systemValidationState, diagnostics, projectNodes);
                continue;
            }
        }

        // Validate attributes
        diagnostics.push(...validateDefinitionAttributes(def, doc, scopeManager, projectNodes));

        // Validate duplicate definitions and modifiers
        if (!isXml && !def.isIncomplete && def.name && def.type) {
            const defType = def.type.text;
            const defName = def.name.text;
            const kind = definitionTypeToSymbolKind(defType, scopeManager);
            const lowerDefType = defType.toLowerCase();

            // Skip duplicate checks for Include and Import
            if (lowerDefType !== 'include' && lowerDefType !== 'import') {
                const normType = normalizeTypeName(defType);
                const normName = normalizeTypeName(defName);
                const typeMap = scopeManager.globalScope.definitions.get(normType);
                const existsInMetadata = typeMap ? typeMap.has(normName) : false;

                if (!def.modifier || def.modifier.Text === '!') {
                    // Rule 1: No duplicate new definitions allowed (including optional '!' modifiers)
                    if (existsInMetadata) {
                        const startPos = doc.positionAt(def.name.start);
                        const endPos = doc.positionAt(def.name.end);

                        const ruleToUse = (def.modifier && def.modifier.Text === '!')
                            ? DiagnosticRules.InvalidOptionalModifier
                            : DiagnosticRules.DuplicateDefinition;

                        diagnostics.push(createDiagnostic(
                            ruleToUse,
                            { start: startPos, end: endPos },
                            defName
                        ));
                    } else if (scopeManager) {
                        // Check against current Project Scope only (strictly isolated from other projects)
                        const allOccurrences = scopeManager.findGlobalSymbolsByName(defName, projectNodes);

                        const duplicates = allOccurrences.filter((sym: any) =>
                            !sym.isModifier &&
                            sym.definitionType && sym.definitionType.toLowerCase() === lowerDefType
                        );

                        if (duplicates.length > 1) {
                            logger.info(`[Debug] Duplicate def found for ${defName}. Duplicates are in: ${duplicates.map((d: any) => d.uri).join(', ')}`);
                            const startPos = doc.positionAt(def.name.start);
                            const endPos = doc.positionAt(def.name.end);

                            const ruleToUse = (def.modifier && def.modifier.Text === '!')
                                ? DiagnosticRules.InvalidOptionalModifier
                                : DiagnosticRules.DuplicateDefinition;

                            diagnostics.push(createDiagnostic(
                                ruleToUse,
                                { start: startPos, end: endPos },
                                defName
                            ));
                        }
                    }
                } else if (def.modifier.Text !== '@' && def.modifier.Text !== '@@') {
                    // Rule 2: Modifiers (#, *, !!) must modify an existing target in metadata, external libs, or current project
                    const resolvedTargets = scopeManager.resolveDefinition(defName, defType, scopeManager.projectScope, projectNodes);
                    const hasTarget =
                        existsInMetadata ||
                        (normType === 'object' && !!scopeManager.resolveSchema(defName)) ||
                        (normType === 'function' && !!scopeManager.resolveFunction(defName, scopeManager.projectScope, projectNodes)) ||
                        resolvedTargets.some(t => !t.isModifier);

                    if (!hasTarget) {
                        if (def.modifier.Text === '*') {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.ReinitializeMissingTarget,
                                { start: doc.positionAt(def.name.start), end: doc.positionAt(def.name.end) },
                                defType,
                                defName
                            ));
                        } else {
                            diagnostics.push(createDiagnosticWithData<ModifierMissingTargetData>(
                                DiagnosticRules.ModifierMissingTarget,
                                { start: doc.positionAt(def.name.start), end: doc.positionAt(def.name.end) },
                                { name: defName, type: defType },
                                defName
                            ));
                        }
                    }
                }
            }
        }
        
        // Validate directives
        if (def.directives && scopeManager) {
            for (const dir of def.directives) {
                if (dir.kind === SyntaxKind.InUseDirective) {
                    const inUseDir = dir as InUseDirectiveNode;
                    for (const target of inUseDir.targets) {
                        let targetDefType = target.typeName;
                        let targetDefName = target.defName;
                        
                        if (!targetDefType) {
                            targetDefType = def.type ? def.type.text : '';
                        }
                        
                        if (targetDefType && targetDefName) {
                            if (!scopeManager.isKnownDefinitionType(targetDefType)) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.UnknownDefinitionType,
                                    { start: doc.positionAt(target.typeStart || dir.start), end: doc.positionAt(target.typeEnd || dir.end) },
                                    targetDefType
                                ));
                            } else {
                                const resolvedDefs = scopeManager.resolveDefinition(targetDefName, targetDefType, scopeManager.projectScope, projectNodes);
                                const exists = resolvedDefs && resolvedDefs.length > 0;
                                
                                if (!exists) {
                                    diagnostics.push(createDiagnosticWithData<MissingDefinitionData>(
                                        DiagnosticRules.MissingDefinition,
                                        { start: doc.positionAt(target.defNameStart || dir.start), end: doc.positionAt(target.defNameEnd || dir.end) },
                                        { name: targetDefName, type: targetDefType },
                                        targetDefName,
                                        targetDefType
                                    ));
                                } else if (projectNodes && includeGraphManager) {
                                    const resolvedDef = resolvedDefs[0];
                                    if (resolvedDef.uri && resolvedDef.uri !== 'global:metadata' && !resolvedDef.uri.startsWith('basetdl://')) {
                                        const normUri = normalizeUri(resolvedDef.uri);
                                        if (!projectNodes.has(normUri)) {
                                            const diag = createDiagnosticWithData<MissingDefinitionData>(
                                                DiagnosticRules.MissingDefinition,
                                                { start: doc.positionAt(target.defNameStart || dir.start), end: doc.positionAt(target.defNameEnd || dir.end) },
                                                { name: targetDefName, type: targetDefType },
                                                targetDefName,
                                                targetDefType
                                            );
                                            diag.message = `${targetDefType} "${targetDefName}" is defined in a file not included in the project.`;
                                            diag.severity = DiagnosticSeverity.Warning;
                                            diagnostics.push(diag);
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.InvalidPreprocessorDirective,
                        { start: doc.positionAt(dir.start), end: doc.positionAt(dir.end) },
                        `Preprocessor directive '<${dir.name}>' is not supported in definition scope.`
                    ));
                }
            }
        }

        // Linker checks per definition: Use cycle (TDL2023), Option/Switch cycle & modifier kind (TDL2029/TDL2033/TDL2034), Function parameter order (TDL4012)
        if (scopeManager && def.type) {
            const defTypeText = def.type.text;
            const normDefType = normalizeTypeName(defTypeText);
            const normDefName = def.name ? normalizeTypeName(def.name.text) : '';
            const selfDefId = normDefName ? `${normDefType}:${normDefName}` : '';
            const defScope = scopeManager.getScopeAt(doc.uri, def.start) || scopeManager.projectScope;
            const isFunctionDef = normDefType === 'function';
            let seenOptionalParam = false;

            for (const attr of def.attributes || []) {
                const attrNorm = normalizeTypeName(attr.name.text);

                // TDL4012: Mandatory Function Parameter after Optional Parameter
                if (isFunctionDef && (attrNorm === 'parameter' || attrNorm === 'parameters') && attr.value.length > 0) {
                    let colonCount = 0;
                    for (let i = 1; i < attr.value.length; i++) {
                        if (doc.getText({ start: doc.positionAt(attr.value[i - 1].end), end: doc.positionAt(attr.value[i].start) }).includes(':')) {
                            colonCount++;
                        }
                    }
                    const hasDefault = colonCount >= 2;
                    if (!hasDefault && seenOptionalParam) {
                        const paramName = attr.value[0].kind === SyntaxKind.Identifier
                            ? (attr.value[0] as IdentifierNode).text
                            : attr.name.text;
                        diagnostics.push(createDiagnostic(
                            DiagnosticRules.MandatoryParameterAfterOptional,
                            { start: doc.positionAt(attr.value[0].start), end: doc.positionAt(attr.value[0].end) },
                            paramName,
                            def.name?.text || 'Function'
                        ));
                    } else if (hasDefault) {
                        seenOptionalParam = true;
                    }
                }

                // TDL2023: Recursive Use
                if (attrNorm === 'use' && selfDefId) {
                    for (const val of attr.value) {
                        if (val.kind !== SyntaxKind.Identifier) continue;
                        const targetName = (val as IdentifierNode).text;
                        const targetId = `${normDefType}:${normalizeTypeName(targetName)}`;
                        if (targetId === selfDefId || hasUseCycle(selfDefId, targetId, scopeManager)) {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.RecursiveUse,
                                { start: doc.positionAt(val.start), end: doc.positionAt(val.end) },
                                targetName
                            ));
                        } else {
                            const resolved = scopeManager.resolveDefinition(targetName, defTypeText, defScope, projectNodes);
                            if (resolved.some(r => r.isOptional) && !resolved.some(r => !r.isOptional && !r.isModifier)) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.OptionalUsedDirectly,
                                    { start: doc.positionAt(val.start), end: doc.positionAt(val.end) },
                                    defTypeText,
                                    targetName
                                ));
                            }
                        }
                    }
                }

                // TDL2029 & TDL2033: Option / Switch checks
                if ((attrNorm === 'option' || attrNorm === 'switch') && attr.value.length > 0) {
                    const targetNode = attr.value[0].kind === SyntaxKind.Identifier
                        ? (attr.value[0] as IdentifierNode)
                        : (attrNorm === 'switch' && attr.value.length > 1 && attr.value[1].kind === SyntaxKind.Identifier
                            ? (attr.value[1] as IdentifierNode)
                            : undefined);
                    if (targetNode) {
                        const targetName = targetNode.text;
                        const targetNorm = normalizeTypeName(targetName);
                        const modifierLabel = attrNorm === 'option' ? 'Option' : 'Switch';
                        if (normDefName && targetNorm === normDefName) {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.RecursiveOptionOrSwitch,
                                { start: doc.positionAt(targetNode.start), end: doc.positionAt(targetNode.end) },
                                defTypeText,
                                targetName,
                                modifierLabel
                            ));
                        } else {
                            const resolved = scopeManager.resolveDefinition(targetName, defTypeText, defScope, projectNodes);
                            if (resolved.length > 0 && !resolved.some(r => r.isOptional)) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.NonOptionalInOptionOrSwitch,
                                    { start: doc.positionAt(targetNode.start), end: doc.positionAt(targetNode.end) },
                                    defTypeText,
                                    targetName,
                                    modifierLabel
                                ));
                            }
                        }
                    }
                }

                // TDL2034: Direct instantiation of optional (!) definitions via structural attributes
                const directChildType = STRUCTURAL_ATTR_TO_DEF[attrNorm];
                if (directChildType && !['add', 'delete', 'replace', 'local'].includes(attrNorm)) {
                    for (const val of attr.value) {
                        if (val.kind !== SyntaxKind.Identifier) continue;
                        const childName = (val as IdentifierNode).text;
                        const resolved = scopeManager.resolveDefinition(childName, directChildType, defScope, projectNodes);
                        if (resolved.some(r => r.isOptional) && !resolved.some(r => !r.isOptional && !r.isModifier)) {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.OptionalUsedDirectly,
                                { start: doc.positionAt(val.start), end: doc.positionAt(val.end) },
                                directChildType,
                                childName
                            ));
                        }
                    }
                }
            }
        }
        
        // Check for undefined variables in attributes and statements
        if (scopeManager) {
            const scope = scopeManager.getScopeAt(doc.uri, def.start);
            if (scope) {
                const loopIterators = new Set<string>();
                const defScopeIdForProc = `${def.type?.text || ''}:${def.name?.text || ''}`;
                const normDefTypeForProc = normalizeTypeName(def.type?.text || '');
                const proceduralContexts = normDefTypeForProc === 'function' && def.statements
                    ? walkProceduralFunctionContexts(scopeManager, def, scope)
                    : undefined;
                const defRuntimeContext = proceduralContexts
                    ? undefined
                    : inferDeclarativeDataContext(scopeManager, scope);
                const checkVariable = (node: Node) => {
                    if (!node) return;
                    if (node.kind === SyntaxKind.VariableReference) {
                        const varRef = node as VariableReferenceNode;
                        const varName = varRef.variableName?.text || '';
                        if (varName) {
                            const normVar = normalizeTypeName(varName);
                            const isLoopIter = loopIterators.has(normVar);
                            const resolved = isLoopIter ? undefined : scopeManager.resolveVariable(varName, scope, projectNodes);
                            if (!isLoopIter && !resolved) {
                                diagnostics.push(createDiagnosticWithData<UndefinedVariableData>(
                                    DiagnosticRules.UndefinedVariable,
                                    { start: doc.positionAt(node.start), end: doc.positionAt(node.end) },
                                    { name: varName, isVariable: true },
                                    varRef.variableName.text
                                ));
                            }
                        }
                    } else if (node.kind === SyntaxKind.FunctionCall) {
                        for (const arg of (node as FunctionCallNode).arguments) {
                            checkVariable(arg);
                        }
                    } else if (node.kind === SyntaxKind.List) {
                        for (const item of (node as ListNode).values) {
                            checkVariable(item);
                        }
                    } else if (node.kind === SyntaxKind.BinaryExpression && 'left' in node && 'right' in node) {
                        const binExpr = node as BinaryExpressionNode;
                        if (binExpr.left) checkVariable(binExpr.left);
                        if (binExpr.right) checkVariable(binExpr.right);
                    } else if (node.kind === SyntaxKind.UnaryExpression && 'right' in node) {
                        const unExpr = node as UnaryExpressionNode;
                        if (unExpr.right) checkVariable(unExpr.right);
                    } else if (node.kind === SyntaxKind.ConditionalExpression) {
                        const condExpr = node as ConditionalExpressionNode;
                        if (condExpr.condition) checkVariable(condExpr.condition);
                        if (condExpr.thenBranch) checkVariable(condExpr.thenBranch);
                        if (condExpr.elseBranch) checkVariable(condExpr.elseBranch);
                    }
                };

                for (const attr of def.attributes) {
                    for (const val of attr.value) {
                        checkVariable(val);
                    }
                }

                const labels = new Set<string>();
                const checkStatement = (stmt: BlockStatementNode | SwitchNode | CaseNode | DefaultNode | DoIfNode | ReturnNode | BreakNode | ContinueNode | SetNode | ExchangeNode | IncrementNode | DecrementNode | WhileNode | WalkNode | ForNode | import('../core/ast/ast').StatementNode, inLoop: boolean = false) => {
                    if (stmt instanceof BreakNode || stmt instanceof ContinueNode) {
                        if (!inLoop) {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.InvalidLoopStatement,
                                { start: doc.positionAt(stmt.start), end: doc.positionAt(stmt.end) },
                                stmt.action?.text
                            ));
                        }
                    }

                    if (stmt instanceof ReturnNode) {
                        if (def.type.text.toUpperCase() !== "FUNCTION") {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.InvalidReturn,
                                { start: doc.positionAt(stmt.start), end: doc.positionAt(stmt.end) }
                            ));
                        }
                    }

                    if (stmt instanceof SetNode || stmt instanceof ExchangeNode || stmt instanceof IncrementNode || stmt instanceof DecrementNode) {
                        if (stmt.args.length < 1) {
                            diagnostics.push(createDiagnostic(
                                DiagnosticRules.MissingTargetVariable,
                                { start: doc.positionAt(stmt.start), end: doc.positionAt(stmt.end) },
                                stmt.action?.text
                            ));
                        } else {
                            const arg1 = stmt.args[0];
                            if (arg1.kind !== SyntaxKind.VariableReference && arg1.kind !== SyntaxKind.Identifier && arg1.kind !== SyntaxKind.FieldReference) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.InvalidTargetVariable,
                                    { start: doc.positionAt(arg1.start || stmt.start), end: doc.positionAt(arg1.end || stmt.end) },
                                    stmt.action?.text
                                ));
                            }
                        }

                        if (stmt instanceof SetNode || stmt instanceof ExchangeNode) {
                            if (stmt.args.length === 1) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.MissingArgument,
                                    { start: doc.positionAt(stmt.start), end: doc.positionAt(stmt.end) },
                                    stmt.action?.text,
                                    2
                                ));
                            }
                            if (stmt instanceof ExchangeNode && stmt.args.length >= 2) {
                                const arg2 = stmt.args[1];
                                if (arg2.kind !== SyntaxKind.VariableReference && arg2.kind !== SyntaxKind.Identifier && arg2.kind !== SyntaxKind.FieldReference) {
                                    diagnostics.push(createDiagnostic(
                                        DiagnosticRules.InvalidExchangeArgument,
                                        { start: doc.positionAt(arg2.start || stmt.start), end: doc.positionAt(arg2.end || stmt.end) }
                                    ));
                                }
                            }
                        }
                    }

                    if (stmt.label) {
                        let labelText = '';
                        if (stmt.label.kind === SyntaxKind.Identifier) {
                            labelText = stmt.label.text;
                        } else if (stmt.label.kind === SyntaxKind.Literal) {
                            labelText = stmt.label.value?.toString() || '';
                        }

                        if (labelText) {
                            const normalizedLabel = labelText.toLowerCase();
                            if (labels.has(normalizedLabel)) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.DuplicateLabel,
                                    { start: doc.positionAt(stmt.label.start), end: doc.positionAt(stmt.label.end) },
                                    labelText
                                ));
                            } else {
                                labels.add(normalizedLabel);
                            }
                        }
                    }

                    if (stmt.action) {
                        const actionName = stmt.action.text;
                        const normAction = actionName.trim().toUpperCase().replace(/\s+/g, '');
                        const isControlConstruct =
                            stmt instanceof BlockStatementNode ||
                            stmt instanceof CaseNode ||
                            stmt instanceof DefaultNode ||
                            normAction in BLOCK_OPENERS ||
                            BLOCK_ENDERS.has(normAction);
                        if (!isControlConstruct) {
                            const foundAction = scopeManager.globalScope.actions.get(normalizeTypeName(actionName));
                            if (!foundAction) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.UnknownAction,
                                    { start: doc.positionAt(stmt.action.start), end: doc.positionAt(stmt.action.end) },
                                    actionName
                                ));
                            } else {
                                validateActionArity(stmt, doc, scopeManager, diagnostics);
                            }
                        }
                    }

                    const defScopeId = defScopeIdForProc;
                    const stmtState = proceduralContexts?.statementContexts.get(stmt as StatementNode);
                    const stmtCtx = stmtState?.contextBefore ?? defRuntimeContext;
                    const actionNorm = stmt.action ? normalizeTypeName(stmt.action.text) : '';

                    if (proceduralContexts && stmt.args && stmt.args.length > 0) {
                        const firstArg = stmt.args[0];
                        const getStaticArg = (n: Node | undefined): string | undefined => {
                            if (!n) return undefined;
                            if (n.kind === SyntaxKind.Literal) {
                                return String((n as LiteralNode).value ?? '').replace(/^["']|["']$/g, '').trim();
                            }
                            if (n.kind === SyntaxKind.Identifier) {
                                const id = n as IdentifierNode;
                                if (id.isIncomplete) return undefined;
                                return id.text.replace(/^["']|["']$/g, '').trim();
                            }
                            return undefined;
                        };
                        const firstText = getStaticArg(firstArg);
                        const isDynamicArg = firstText
                            ? (firstText.startsWith('$') || firstText.startsWith('#') || firstText.startsWith('@'))
                            : false;

                        if (actionNorm === 'newobject' && firstText && !isDynamicArg) {
                            if (!scopeManager.resolveSchema(firstText)) {
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.UnknownSchemaWarning,
                                    { start: doc.positionAt(firstArg.start), end: doc.positionAt(firstArg.end) },
                                    firstText
                                ));
                            }
                        } else if (actionNorm === 'insertcollectionobject' && firstText && !isDynamicArg && stmtCtx && stmtCtx.targetSchemaStack.length > 0) {
                            const targetSchema = stmtCtx.targetSchemaStack[0];
                            const hasMember = resolveSchemaMember(scopeManager, targetSchema, firstText, stmtCtx.collectionComputedMethods);
                            const hasCollection = resolveCollectionSchema(scopeManager, firstText, stmtCtx.targetSchemaStack).schemaName;
                            if (!hasMember && !hasCollection) {
                                const schemaObj = scopeManager.resolveSchema(targetSchema);
                                diagnostics.push(createDiagnostic(
                                    DiagnosticRules.UnknownSubCollectionProperty,
                                    { start: doc.positionAt(firstArg.start), end: doc.positionAt(firstArg.end) },
                                    firstText,
                                    schemaObj?.name || targetSchema
                                ));
                            }
                        } else if (actionNorm === 'settarget') {
                            const dotsCount = getSetTargetDotsCount(stmt as StatementNode);
                            if (dotsCount >= 2) {
                                const pops = dotsCount - 1;
                                if (!stmtCtx || pops >= stmtCtx.targetSchemaStack.length) {
                                    diagnostics.push(createDiagnostic(
                                        DiagnosticRules.InvalidTargetContextPop,
                                        { start: doc.positionAt(firstArg.start), end: doc.positionAt(firstArg.end) }
                                    ));
                                }
                            } else if (dotsCount === 0 && firstText && !isDynamicArg && stmtCtx && stmtCtx.targetSchemaStack.length > 0) {
                                const normFirst = normalizeTypeName(firstText);
                                if (!['primary', 'new', 'owner', 'baseowner', 'current'].includes(normFirst) && !scopeManager.resolveSchema(firstText)) {
                                    const firstSeg = firstText.split('.')[0]?.trim();
                                    const targetSchema = stmtCtx.targetSchemaStack[0];
                                    if (firstSeg && !resolveSchemaMember(scopeManager, targetSchema, firstSeg, stmtCtx.collectionComputedMethods)) {
                                        const schemaObj = scopeManager.resolveSchema(targetSchema);
                                        diagnostics.push(createDiagnostic(
                                            DiagnosticRules.UnknownSubCollectionProperty,
                                            { start: doc.positionAt(firstArg.start), end: doc.positionAt(firstArg.end) },
                                            firstSeg,
                                            schemaObj?.name || targetSchema
                                        ));
                                    }
                                }
                            }
                        } else if (actionNorm === 'setvalue' && stmtCtx && stmtCtx.targetSchemaStack.length > 0) {
                            const targetSchema = stmtCtx.targetSchemaStack[0];
                            if (firstText && !isDynamicArg && firstArg.kind === SyntaxKind.Identifier) {
                                if (!resolveSchemaMember(scopeManager, targetSchema, firstText, stmtCtx.collectionComputedMethods)) {
                                    const schemaObj = scopeManager.resolveSchema(targetSchema);
                                    diagnostics.push(createDiagnostic(
                                        DiagnosticRules.UnknownPropertyWarning,
                                        { start: doc.positionAt(firstArg.start), end: doc.positionAt(firstArg.end) },
                                        firstText,
                                        schemaObj?.name || targetSchema
                                    ));
                                }
                            }
                        } else if (actionNorm === 'modifyobject' && firstText && !isDynamicArg && firstArg.kind === SyntaxKind.Identifier && stmtCtx && stmtCtx.targetSchemaStack.length > 0) {
                            const segments = firstText.split('.').map(s => s.trim()).filter(Boolean);
                            let currSchema: string | undefined = stmtCtx.targetSchemaStack[0];
                            for (const seg of segments) {
                                if (!currSchema) break;
                                const resolved = resolveSchemaMember(scopeManager, currSchema, seg, stmtCtx.collectionComputedMethods);
                                if (!resolved) {
                                    const schemaObj = scopeManager.resolveSchema(currSchema);
                                    diagnostics.push(createDiagnostic(
                                        DiagnosticRules.UnknownPropertyWarning,
                                        { start: doc.positionAt(firstArg.start), end: doc.positionAt(firstArg.end) },
                                        seg,
                                        schemaObj?.name || currSchema
                                    ));
                                    break;
                                }
                                currSchema = resolved.targetSchemaName;
                            }
                        }
                    }

                    if (stmt instanceof DoIfNode) {
                        if (stmt.condition) {
                            checkVariable(stmt.condition);
                            walkAndValidateExpression(stmt.condition, doc, scopeManager, diagnostics, defScopeId, projectNodes, undefined, stmtCtx);
                        }
                    } else if (stmt.args) {
                        for (let argIdx = 0; argIdx < stmt.args.length; argIdx++) {
                            const arg = stmt.args[argIdx];
                            checkVariable(arg);
                            let argCtx = stmtCtx;
                            if (
                                argIdx === 0 &&
                                (actionNorm === 'setvalue' || actionNorm === 'modifyobject') &&
                                stmtCtx &&
                                stmtCtx.targetSchemaStack.length > 0 &&
                                arg.kind === SyntaxKind.MethodReference &&
                                !('primaryObject' in arg) &&
                                !(arg as MethodReferenceNode).objectName
                            ) {
                                argCtx = cloneRuntimeContext(stmtCtx);
                                argCtx.sourceSchemaStack = [...stmtCtx.targetSchemaStack];
                            }
                            walkAndValidateExpression(arg, doc, scopeManager, diagnostics, defScopeId, projectNodes, undefined, argCtx);
                        }
                    }

                    const isLoop = stmt instanceof WhileNode || stmt instanceof WalkNode || stmt instanceof ForNode;
                    let addedLoopIter: string | undefined;
                    if (stmt instanceof ForNode && stmt.iteratorVariable?.text) {
                        const normIter = normalizeTypeName(stmt.iteratorVariable.text);
                        if (!loopIterators.has(normIter)) {
                            loopIterators.add(normIter);
                            addedLoopIter = normIter;
                        }
                    }

                    for (const childStmt of getChildStatements(stmt)) {
                        const childInLoop = childStmt === (stmt instanceof DoIfNode ? stmt.actionStatement : undefined)
                            ? inLoop
                            : (inLoop || isLoop);
                        checkStatement(childStmt, childInLoop);
                    }

                    if (addedLoopIter) {
                        loopIterators.delete(addedLoopIter);
                    }

                    if (stmt instanceof BlockStatementNode && !stmt.endStatement) {
                        const expectedEnd = formatExpectedBlockEnd(stmt.action?.text || '');
                        diagnostics.push(createDiagnosticWithData<MissingEndStatementData>(
                            DiagnosticRules.MissingEndStatement,
                            { start: doc.positionAt(stmt.start), end: doc.positionAt(stmt.end) },
                            { expectedEnd },
                            expectedEnd.replace(/^End\s+/i, '')
                        ));
                    }
                };

                if (def.statements) {
                    for (const stmt of def.statements) {
                        checkStatement(stmt);
                    }
                }
            }
        }
    }
    
    // Add sequence validation
    diagnostics.push(...validateLabelSequences(sourceFile, doc));

    return diagnostics;
}

const STRUCTURAL_ATTR_TO_DEF: Record<string, string> = {
    form: 'Form',
    forms: 'Form',
    part: 'Part',
    parts: 'Part',
    line: 'Line',
    lines: 'Line',
    field: 'Field',
    fields: 'Field',
    rightfield: 'Field',
    rightfields: 'Field',
    leftfield: 'Field',
    leftfields: 'Field',
    bottomtoolbarbutton: 'Button',
    bottomtoolbarbuttons: 'Button',
    button: 'Button',
    buttons: 'Button',
    key: 'Key',
    keys: 'Key',
    menu: 'Menu',
};

function hasUseCycle(startDefId: string, nextDefId: string, scopeManager: ScopeManager): boolean {
    const visited = new Set<string>([scopeManager.normalizeScopeId(startDefId)]);
    const queue = [scopeManager.normalizeScopeId(nextDefId)];

    while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current)) return true;
        visited.add(current);

        const parents = scopeManager.useInheritance.get(current);
        if (!parents) continue;
        for (const p of parents) {
            if (p === scopeManager.normalizeScopeId(startDefId)) return true;
            if (!visited.has(p)) queue.push(p);
        }
    }
    return false;
}

function formatExpectedBlockEnd(openerAction: string): string {
    const norm = openerAction.trim().toUpperCase().replace(/\s+/g, '');
    const rawEnd = BLOCK_OPENERS[norm] || 'END BLOCK';
    if (rawEnd.startsWith('END ')) {
        return rawEnd.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    }
    if (rawEnd.startsWith('END') && rawEnd.length > 3) {
        const tail = rawEnd.slice(3);
        return `End ${tail.charAt(0).toUpperCase()}${tail.slice(1).toLowerCase()}`;
    }
    return 'End Block';
}

import { definitionTypeToSymbolKind } from '../semantics/scopeManager/types';
