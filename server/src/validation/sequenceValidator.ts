import { Diagnostic } from "vscode-languageserver";
import { TextDocument } from 'vscode-languageserver-textdocument';
import { BlockStatementNode, IdentifierNode, IfNode, LiteralNode, SourceFile, StatementNode, SwitchNode, SyntaxKind } from "../core/ast/ast";
import { compareLabels, incrementLabel, inferNumericStep, matchesSequencePattern, parseLabel } from '../utils/labelUtils';
import { DiagnosticRules, createDiagnosticWithData, LabelSequenceData } from '../diagnostics';

const STANDARD_ROUND_STEPS = new Set([5, 10, 20, 25, 50, 100, 1000]);

function extractLabelText(stmt: StatementNode): string {
    if (!stmt.label) return '';
    if (stmt.label.kind === SyntaxKind.Identifier) {
        return (stmt.label as IdentifierNode).text;
    }
    if (stmt.label.kind === SyntaxKind.Literal) {
        return (stmt.label as LiteralNode).token.Text;
    }
    return '';
}

function getNumericValueForStepCheck(label: string): number | null {
    const parsed = parseLabel(label);
    if (!parsed) return null;
    if (parsed.kind === 'numeric' || parsed.kind === 'alphaNumeric') {
        return parsed.value;
    }
    return null;
}

/**
 * Infers the dominant positive step size across a function's ordered statements:
 * - Prefers any positive step observed at least twice across matching numeric/alphaNumeric labels.
 * - Accepts a single standard round step (5, 10, 20, 25, 50, 100, 1000) when both endpoints align on step multiples.
 * - Falls back to step 1 otherwise (preserving detection of single-pair gaps like 001 -> 003).
 */
function inferFunctionStepSize(statements: StatementNode[]): number {
    const stepCounts = new Map<number, number>();
    let firstAlignedRoundStep: number | null = null;
    let prevLabel: string | null = null;

    for (const stmt of statements) {
        const label = extractLabelText(stmt);
        if (!label) continue;

        const parsed = parseLabel(label);
        if (parsed?.kind === 'numericAlpha') {
            continue;
        }

        if (prevLabel !== null) {
            const step = inferNumericStep(prevLabel, label);
            if (step !== null && step > 0) {
                stepCounts.set(step, (stepCounts.get(step) ?? 0) + 1);
                if (firstAlignedRoundStep === null && STANDARD_ROUND_STEPS.has(step)) {
                    const prevNum = getNumericValueForStepCheck(prevLabel);
                    const currNum = getNumericValueForStepCheck(label);
                    if (prevNum !== null && currNum !== null && prevNum % step === 0 && currNum % step === 0) {
                        firstAlignedRoundStep = step;
                    }
                }
            }
        }

        prevLabel = label;
    }

    let bestRepeatedStep: number | null = null;
    let bestCount = 1;
    for (const [step, count] of stepCounts.entries()) {
        if (count > bestCount) {
            bestCount = count;
            bestRepeatedStep = step;
        }
    }

    if (bestRepeatedStep !== null) return bestRepeatedStep;
    if (firstAlignedRoundStep !== null) return firstAlignedRoundStep;
    return 1;
}

export function validateLabelSequences(sourceFile: SourceFile, doc: TextDocument): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];

    for (const def of sourceFile.definitions) {
        if (!def.type || def.type.text.toUpperCase() !== 'FUNCTION') continue;

        const allStatements: StatementNode[] = [];
        function collectStatements(statements: StatementNode[]) {
            for (const stmt of statements) {
                allStatements.push(stmt);
                if (stmt instanceof BlockStatementNode) {
                    collectStatements(stmt.statements);
                    if (stmt.endStatement) {
                        allStatements.push(stmt.endStatement);
                    }
                }
                if (stmt instanceof IfNode && stmt.elseStatements) {
                    collectStatements(stmt.elseStatements);
                }
                if (stmt instanceof SwitchNode) {
                    for (const caseNode of stmt.cases) {
                        collectStatements([caseNode]);
                    }
                    if (stmt.defaultCase) {
                        collectStatements([stmt.defaultCase]);
                    }
                }
            }
        }
        collectStatements(def.statements);
        allStatements.sort((a, b) => a.start - b.start);

        const stepToUse = inferFunctionStepSize(allStatements);
        let previousLabel: string | null = null;
        let numericAnchorLabel: string | null = null;

        for (const stmt of allStatements) {
            const currentLabel = extractLabelText(stmt);
            if (!currentLabel) continue;

            const currParsed = parseLabel(currentLabel);

            if (previousLabel !== null && currParsed) {
                const prevParsed = parseLabel(previousLabel);

                // Sub-label insertion (e.g., 18 -> 18A -> 18B -> 19)
                if (currParsed.kind === 'numericAlpha') {
                    if (prevParsed && (prevParsed.kind === 'numeric' || prevParsed.kind === 'numericAlpha')) {
                        if (prevParsed.kind === 'numeric' && currParsed.numValue === prevParsed.value) {
                            numericAnchorLabel = previousLabel;
                        }
                        const cmp = compareLabels(previousLabel, currentLabel);
                        if (cmp !== null && cmp >= 0) {
                            const expectedLabel = incrementLabel(previousLabel);
                            diagnostics.push(
                                createDiagnosticWithData<LabelSequenceData>(
                                    DiagnosticRules.BrokenLabelSeqence,
                                    { start: doc.positionAt(stmt.label!.start), end: doc.positionAt(stmt.label!.end) },
                                    { expectedLabel },
                                    expectedLabel
                                )
                            );
                        }
                    }
                    previousLabel = currentLabel;
                    continue;
                }

                // Resuming baseline sequence right after `numericAlpha` insertions
                const baseline =
                    numericAnchorLabel !== null &&
                    prevParsed?.kind === 'numericAlpha' &&
                    currParsed.kind === 'numeric'
                        ? numericAnchorLabel
                        : previousLabel;
                numericAnchorLabel = null;

                if (matchesSequencePattern(currentLabel, baseline)) {
                    const effectiveStep = currParsed.kind === 'alpha' ? 1 : stepToUse;
                    const expectedLabel = incrementLabel(baseline, effectiveStep);
                    if (currentLabel !== expectedLabel) {
                        diagnostics.push(
                            createDiagnosticWithData<LabelSequenceData>(
                                DiagnosticRules.BrokenLabelSeqence,
                                { start: doc.positionAt(stmt.label!.start), end: doc.positionAt(stmt.label!.end) },
                                { expectedLabel },
                                expectedLabel
                            )
                        );
                    }
                }
            }

            previousLabel = currentLabel;
        }
    }

    return diagnostics;
}
