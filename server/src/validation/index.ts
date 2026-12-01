import { Diagnostic, DiagnosticSeverity } from "vscode-languageserver";
import { TextDocument } from 'vscode-languageserver-textdocument';
import { SourceFile, SyntaxKind, IdentifierNode, FunctionCallNode, BinaryExpressionNode, Node, BreakNode, ContinueNode, ReturnNode, SetNode, ExchangeNode, IncrementNode, DecrementNode, WhileNode, WalkNode, ForNode, DoIfNode, BlockStatementNode, InUseDirectiveNode, DefTypeDirectiveNode } from '../core/ast/ast';

import { normalizeTypeName } from '../utils/normalizeUtils';
import { normalizeUri } from '../utils/uri';
import { ScopeManager } from '../semantics/scopeManager';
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

    // Validate file-level directives (Deftype)
    for (const dir of sourceFile.directives) {
        if (dir.kind === SyntaxKind.DefTypeDirective) {
            const defTypeDir = dir as DefTypeDirectiveNode;
            if (!scopeManager.isKnownDefinitionType(defTypeDir.defType)) {
                diagnostics.push(createDiagnostic(
                    DiagnosticRules.UnknownDefinitionType,
                    { start: doc.positionAt(defTypeDir.defTypeStart), end: doc.positionAt(defTypeDir.defTypeEnd) },
                    defTypeDir.defType
                ));
            }
        }
    }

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
            
            // Check for circular includes
            if (normalizedType === 'include' || normalizedType === 'import') {
                if (def.name && includeGraphManager) {
                    if (includeGraphManager.hasCircularIncludes(doc.uri)) {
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

            // System definitions use a different attribute structure, validate sub-type and skip them
            if (normalizedType === 'system') {
                if (def.modifier) {
                    diagnostics.push(createDiagnostic(
                        DiagnosticRules.InvalidModifierForSystem,
                        { start: doc.positionAt(def.modifier.Start), end: doc.positionAt(def.modifier.Start + def.modifier.Length) }
                    ));
                }
                if (def.name) {
                    const normalizedName = normalizeTypeName(def.name.text);
                    if (!SYSTEM_DEFINITION_NAMES_LOWER.includes(normalizedName)) {
                        diagnostics.push(createDiagnostic(
                            DiagnosticRules.UnknownDefinitionType,
                            { start: doc.positionAt(def.name.start), end: doc.positionAt(def.name.end) },
                            def.name.text
                        ));
                    }
                }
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
                } else {
                    // Rule 2: Modifiers (#, *, etc.) must modify an existing target in metadata, external libs, or current project
                    const resolvedTargets = scopeManager.resolveDefinition(defName, defType, scopeManager.projectScope, projectNodes);
                    const hasTarget =
                        existsInMetadata ||
                        (normType === 'object' && !!scopeManager.resolveSchema(defName)) ||
                        (normType === 'function' && !!scopeManager.resolveFunction(defName, scopeManager.projectScope, projectNodes)) ||
                        resolvedTargets.some(t => !t.isModifier);

                    if (!hasTarget) {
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
                }
            }
        }
        
        // Check for undefined variables in attributes and statements
        if (scopeManager) {
            const scope = scopeManager.getScopeAt(doc.uri, def.start);
            if (scope) {
                const checkVariable = (node: Node) => {
                    if (node.kind === SyntaxKind.Identifier) {
                        const ident = node as IdentifierNode;
                        if (ident.text.startsWith('##') || ident.text.startsWith('#')) {
                            const isVariable = ident.text.startsWith('##');
                            const varName = ident.text.replace(/^##?/, '');
                            const resolved = isVariable
                                ? scopeManager.resolveVariable(varName, scope, projectNodes)
                                : scopeManager.resolveFormula(varName, scope, projectNodes);
                            if (!resolved) {
                                diagnostics.push(createDiagnosticWithData<UndefinedVariableData>(
                                    DiagnosticRules.UndefinedVariable,
                                    { start: doc.positionAt(node.start), end: doc.positionAt(node.end) },
                                    { name: varName, isVariable },
                                    ident.text
                                ));
                            }
                        }
                    } else if (node.kind === SyntaxKind.FunctionCall) {
                        for (const arg of (node as FunctionCallNode).arguments) {
                            checkVariable(arg);
                        }
                    } else if (node.kind === SyntaxKind.Statement && 'operator' in node) {
                        const binExpr = node as BinaryExpressionNode;
                        if (binExpr.left) checkVariable(binExpr.left);
                        if (binExpr.right) checkVariable(binExpr.right);
                    }
                };

                for (const attr of def.attributes) {
                    for (const val of attr.value) {
                        checkVariable(val);
                    }
                }

                const labels = new Set<string>();
                const checkStatement = (stmt: any, inLoop: boolean = false) => {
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
                            if (stmt.args.length < 2) {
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
                            labelText = stmt.label.value?.toString();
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
                        // Actions are already indexed by alias key in metadataLoader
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
                    
                    const defScopeId = `${def.type?.text || ''}:${def.name?.text || ''}`;
                    if (stmt instanceof DoIfNode) {
                        if (stmt.condition) {
                            checkVariable(stmt.condition);
                            walkAndValidateExpression(stmt.condition, doc, scopeManager, diagnostics, defScopeId, projectNodes);
                        }
                    } else if (stmt.args) {
                        for (const arg of stmt.args) {
                            checkVariable(arg);
                            walkAndValidateExpression(arg, doc, scopeManager, diagnostics, defScopeId, projectNodes);
                        }
                    }

                    const isLoop = stmt instanceof WhileNode || stmt instanceof WalkNode || stmt instanceof ForNode;
                    if (stmt.statements) {
                        for (const s of stmt.statements) checkStatement(s, inLoop || isLoop);
                    }
                    if (stmt.elseStatements) {
                        for (const s of stmt.elseStatements) checkStatement(s, inLoop || isLoop);
                    }
                    if (stmt.endStatement) {
                        checkStatement(stmt.endStatement, inLoop || isLoop);
                    }
                    if (stmt instanceof DoIfNode && stmt.actionStatement) {
                        checkStatement(stmt.actionStatement, inLoop);
                    }
                    if (stmt instanceof BlockStatementNode) {
                        const blockStmt = stmt;
                        if (!blockStmt.endStatement) {
                            let expectedEnd = 'End Block';
                            const actText = stmt.action.text.toLowerCase();
                            if (actText === 'if') expectedEnd = 'End If';
                            else if (actText === 'while') expectedEnd = 'End While';
                            else if (actText === 'walk collection') expectedEnd = 'End Walk';
                            else if (actText.startsWith('for ')) expectedEnd = 'End For';
                            else if (actText === 'start block') expectedEnd = 'End Block';
                            
                            const diag = createDiagnosticWithData<MissingEndStatementData>(
                                DiagnosticRules.MissingEndStatement,
                                { start: doc.positionAt(stmt.start), end: doc.positionAt(stmt.end) },
                                { expectedEnd },
                                expectedEnd.replace('End ', '')
                            );
                            diagnostics.push(diag);
                        }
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

import { definitionTypeToSymbolKind, SYSTEM_DEFINITION_NAMES_LOWER } from '../semantics/scopeManager/types';
