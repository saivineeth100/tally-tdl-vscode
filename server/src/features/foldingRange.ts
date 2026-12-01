import { FoldingRange, FoldingRangeKind } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { BlockStatementNode, ComplexObjectNode, SourceFile, StatementNode } from '../core/ast/ast';
import { getChildStatements } from '../core/ast/astQuery';

export function provideFoldingRanges(sourceFile: SourceFile, doc: TextDocument): FoldingRange[] {
    const ranges: FoldingRange[] = [];

    const pushLineRange = (startOffset: number, endOffset: number, kind: FoldingRangeKind) => {
        const startPos = doc.positionAt(startOffset);
        const endPos = doc.positionAt(endOffset);
        if (startPos.line < endPos.line) {
            ranges.push({
                startLine: startPos.line,
                endLine: endPos.line,
                kind,
            });
        }
    };

    const collectStatementFolds = (stmts: StatementNode[]) => {
        for (const stmt of stmts) {
            if (stmt instanceof BlockStatementNode) {
                pushLineRange(stmt.start, stmt.end, FoldingRangeKind.Region);
            }
            const children = getChildStatements(stmt);
            if (children.length > 0) {
                collectStatementFolds(children);
            }
        }
    };

    const collectComplexObjectFolds = (objs: ComplexObjectNode[]) => {
        for (const obj of objs) {
            pushLineRange(obj.start, obj.end, FoldingRangeKind.Region);
            if (obj.complexObjects?.length) {
                collectComplexObjectFolds(obj.complexObjects);
            }
        }
    };

    // Fold definitions, nested procedural blocks, and XML ComplexObjects
    for (const def of sourceFile.definitions) {
        pushLineRange(def.start, def.end, FoldingRangeKind.Region);
        if (def.statements?.length) {
            collectStatementFolds(def.statements);
        }
        if (def.complexObjects?.length) {
            collectComplexObjectFolds(def.complexObjects);
        }
    }

    // Fold comments (consecutive full-line single-line comments or multi-line block comments)
    let currentCommentBlockStart = -1;
    let lastCommentLine = -1;

    const flushCommentBlock = () => {
        if (currentCommentBlockStart !== -1 && currentCommentBlockStart < lastCommentLine) {
            ranges.push({
                startLine: currentCommentBlockStart,
                endLine: lastCommentLine,
                kind: FoldingRangeKind.Comment,
            });
        }
        currentCommentBlockStart = -1;
        lastCommentLine = -1;
    };

    for (const comment of sourceFile.comments) {
        const startPos = doc.positionAt(comment.start);
        const endPos = doc.positionAt(comment.end);

        if (comment.isMultiLine) {
            flushCommentBlock();
            if (startPos.line < endPos.line) {
                ranges.push({
                    startLine: startPos.line,
                    endLine: endPos.line,
                    kind: FoldingRangeKind.Comment,
                });
            }
            continue;
        }

        // Skip inline trailing comments on code lines (e.g. `Title: "X" ; comment`)
        const linePrefix = doc.getText({
            start: { line: startPos.line, character: 0 },
            end: startPos,
        });
        if (linePrefix.trim().length > 0) {
            flushCommentBlock();
            continue;
        }

        if (currentCommentBlockStart === -1) {
            currentCommentBlockStart = startPos.line;
            lastCommentLine = endPos.line;
        } else if (startPos.line === lastCommentLine + 1) {
            lastCommentLine = endPos.line;
        } else {
            flushCommentBlock();
            currentCommentBlockStart = startPos.line;
            lastCommentLine = endPos.line;
        }
    }

    flushCommentBlock();

    return ranges;
}
