import { TextEdit, FormattingOptions, Range, Position, CancellationToken } from 'vscode-languageserver';
import { SourceFile, DefinitionNode, AttributeNode, ComplexObjectNode, StatementNode, BlockStatementNode, Node, SyntaxKind, IfNode, SwitchNode, IdentifierNode, LiteralNode } from '../core/ast/ast';
import { TokenKind } from '../core/lexer/tokenKind';
import { Token } from '../core/lexer/token';
import { FormattingRules } from './formatting/formattingRules';
import { logger } from '../logger';
import { isInsertCollectionObject, getSetTargetDotsCount, isSetTarget } from '../utils/blockUtils';

interface TokenContext {
    indentDepth: number;
    isDefinitionHeader: boolean;
    casing: "definitionType" | "attributeName" | "boolean" | "none";
    isDefinitionColon: boolean;
    isAttributeColon: boolean;
    isStatementLabelColon: boolean;
    isStatement?: boolean;
    actionIndentDepth: number;
    isOperator: boolean;
    isComma: boolean;
    blankLinesBefore: number;
    alignToColumn?: number;
    attributeKeyWidth?: number;
    alignColonsStrategy?: "tabStop" | "longestKey" | "fixed";
}

const defaultContext: TokenContext = {
    indentDepth: 0,
    isDefinitionHeader: false,
    casing: "none",
    isDefinitionColon: false,
    isAttributeColon: false,
    isStatementLabelColon: false,
    isStatement: false,
    actionIndentDepth: 0,
    isOperator: false,
    isComma: false,
    blankLinesBefore: -1
};

function isOperatorToken(token: Token): boolean {
    return [
        TokenKind.PlusToken,
        TokenKind.LineContinuationToken,
        TokenKind.MinusToken,
        TokenKind.AsteriskToken,
        TokenKind.MultiplyToken,
        TokenKind.SlashToken,
        TokenKind.DivisionToken,
        TokenKind.PercentToken,
        TokenKind.EqualsToken,
        TokenKind.NotEqualsToken,
        TokenKind.LessThanToken,
        TokenKind.GreaterThanToken,
        TokenKind.LessThanEqualsToken,
        TokenKind.GreaterThanEqualsToken,
        TokenKind.OrToken,
        TokenKind.AndToken,
        TokenKind.NotToken
    ].includes(token.Kind);
}

function getTokensInRange(tokens: Token[], start: number, end: number): Token[] {
    return tokens.filter(t => t.Start >= start && t.Start < end);
}

function applyCasing(text: string, casing: "preserve" | "uppercase" | "lowercase" | "titlecase"): string {
    if (casing === "preserve") return text;
    if (casing === "uppercase") return text.toUpperCase();
    if (casing === "lowercase") return text.toLowerCase();
    if (casing === "titlecase") {
        return text.split(/\s+/).map(word => {
            if (word.length === 0) return word;
            return word[0].toUpperCase() + word.substring(1).toLowerCase();
        }).join(" ");
    }
    return text;
}

function applyCasingToIdentifier(text: string, casing: "preserve" | "uppercase" | "lowercase" | "titlecase"): string {
    if (casing === "preserve") return text;
    const prefixMatch = text.match(/^([#$@!]+)/);
    const prefix = prefixMatch ? prefixMatch[1] : "";
    const wordPart = text.substring(prefix.length);
    return prefix + applyCasing(wordPart, casing);
}

function getSpacingString(spacing: "space" | "tab" | "none", indentString: string): string {
    if (spacing === "space") return " ";
    if (spacing === "tab") return indentString;
    return "";
}

function isWhitespaceToken(token: Token): boolean {
    return token.Kind === TokenKind.SpaceToken ||
           token.Kind === TokenKind.LineFeed ||
           token.Kind === TokenKind.CarriageReturn ||
           token.Kind === TokenKind.CarriageReturnLineFeed;
}

function getFormattedSegmentLength(text: string, startToken: Token, endToken: Token): number {
    const startPos = startToken.Start + startToken.Text.length;
    const endPos = endToken.Start;
    if (startPos >= endPos) return 0;
    const rawText = text.substring(startPos, endPos);
    return rawText.trim().replace(/\s+/g, ' ').length;
}

function computeAlignColumn(maxKeyWidth: number, strategy: string, tabSize: number, fixedColumn: number): number {
    switch (strategy) {
        case "tabStop":
            return Math.ceil((maxKeyWidth + 1) / tabSize) * tabSize;
        case "longestKey":
            return maxKeyWidth + 1;
        case "fixed":
            return Math.max(fixedColumn, maxKeyWidth + 1);
        default:
            return maxKeyWidth + 1;
    }
}

function generateAlignmentPadding(
    keyWidth: number, 
    alignColumn: number, 
    insertSpaces: boolean, 
    tabSize: number,
    strategy: "tabStop" | "longestKey" | "fixed"
): string {
    const spacesNeeded = alignColumn - keyWidth;
    if (spacesNeeded <= 0) return ' '; // At minimum 1 space
    if (insertSpaces) {
        return ' '.repeat(spacesNeeded);
    } else {
        if (strategy === "tabStop") {
            const tabsNeeded = Math.ceil(spacesNeeded / tabSize);
            return '\t'.repeat(tabsNeeded);
        } else {
            return ' '.repeat(spacesNeeded);
        }
    }
}

export function formatDocument(
    text: string, 
    sourceFile: SourceFile, 
    options: FormattingOptions, 
    rules: FormattingRules,
    cancelToken?: CancellationToken
): TextEdit[] {
    // logger.info(`[Formatting] rules: ${JSON.stringify(rules)}, options: ${JSON.stringify(options)}`);
    const lineIndents: (number | string)[] = new Array(sourceFile.lineOffsets.length).fill(0);
    const indentString = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';

    const originalLines = text.split(/\r?\n/);
    const continuationLineStarts = new Map<number, number>();
    const linePrefixMap = new Map<number, string>();
    function getOriginalLeadingWhitespace(lineNum: number): string {
        if (lineNum >= 0 && lineNum < originalLines.length) {
            const line = originalLines[lineNum];
            const match = line.match(/^([ \t]*)/);
            return match ? match[1] : "";
        }
        return "";
    }

    function getRelativeIndent(lineNum: number, startLineNum: number, formattedDepth: number): string {
        const startIndent = getOriginalLeadingWhitespace(startLineNum);
        const lineIndent = getOriginalLeadingWhitespace(lineNum);
        
        let extra = "";
        if (lineIndent.startsWith(startIndent)) {
            extra = lineIndent.substring(startIndent.length);
        } else {
            extra = lineIndent;
        }
        
        const baseIndent = indentString.repeat(formattedDepth);
        return baseIndent + extra;
    }



    function getLineFromOffset(offset: number) {
        let low = 0;
        let high = sourceFile.lineOffsets.length - 1;
        while (low <= high) {
            const mid = Math.floor((low + high) / 2);
            if (sourceFile.lineOffsets[mid] > offset) high = mid - 1;
            else low = mid + 1;
        }
        return high;
    }

    const contextMap = new Map<Token, TokenContext>();

    function traverseAST(node: Node, depth: number, baseDepth: number, alignColumns?: number[], stmtAlignColumn?: number, stmtOffset: number = 0): number {
        if (!node) return stmtOffset;

        if (node.kind === SyntaxKind.Definition) {
            const def = node as DefinitionNode;
            const headerEnd = def.closeBracket ? def.closeBracket.Start + def.closeBracket.Text.length : def.end;
            const headerTokens = getTokensInRange(sourceFile.tokens, def.start, headerEnd);
            for (const token of headerTokens) {
                const isTypeToken = def.type?.tokens?.[0] && token.Start === def.type.tokens[0].Start;
                const isDefColon = def.colon && token.Start === def.colon.Start;
                contextMap.set(token, {
                    indentDepth: 0,
                    isDefinitionHeader: true,
                    casing: isTypeToken ? "definitionType" : "none",
                    isDefinitionColon: !!isDefColon,
                    isAttributeColon: false,
                    isStatementLabelColon: false,
                    actionIndentDepth: 0,
                    isOperator: false,
                    isComma: false,
                    blankLinesBefore: -1
                });
            }

            if (headerTokens.length > 0) {
                const first = headerTokens[0];
                const ctx = contextMap.get(first);
                if (ctx) {
                    ctx.blankLinesBefore = rules.blankLinesBetweenDefinitions;
                }
            }

            const bodyDepth = rules.indentDefinitionBody ? 1 : 0;
            const startLine = getLineFromOffset(def.start);
            const endLine = getLineFromOffset(def.end);
            for (let j = startLine + 1; j <= endLine; j++) {
                const current = lineIndents[j];
                const currentNum = typeof current === 'number' ? current : 0;
                lineIndents[j] = Math.max(currentNum, bodyDepth);
            }

            let defAlignColumns: number[] = [];
            if (rules.alignColons) {
                const attrsWithColons = def.attributes.map(attr => {
                    const tokens = getTokensInRange(sourceFile.tokens, attr.start, attr.end);
                    const colons = tokens.filter(t => t.Kind === TokenKind.ColonToken);
                    return { attr, tokens, colons };
                });
                const maxColons = Math.max(...attrsWithColons.map(a => a.colons.length), 0);
                if (maxColons > 0) {
                    let maxKeyWidth = 0;
                    for (const a of attrsWithColons) {
                        if (a.attr.name) {
                            maxKeyWidth = Math.max(maxKeyWidth, a.attr.name.text.length);
                        }
                    }
                    const indentOffset = bodyDepth * options.tabSize;
                    const firstAlignColumn = computeAlignColumn(indentOffset + maxKeyWidth, rules.alignColonsStrategy, options.tabSize, indentOffset + rules.alignColonsColumn);
                    defAlignColumns.push(firstAlignColumn);

                    if (rules.alignMultiColonChains) {
                        for (let j = 1; j < maxColons; j++) {
                            const prevAlign = defAlignColumns[j - 1];
                            let maxSegWidth = 0;
                            for (const a of attrsWithColons) {
                                if (a.colons.length > j) {
                                    const segLength = getFormattedSegmentLength(text, a.colons[j - 1], a.colons[j]);
                                    maxSegWidth = Math.max(maxSegWidth, segLength);
                                }
                            }
                            const minPos = prevAlign + 2 + maxSegWidth;
                            const nextAlign = computeAlignColumn(minPos, 'tabStop', options.tabSize, minPos + 1);
                            defAlignColumns.push(nextAlign);
                        }
                    }
                }
            }

            let stmtAlignColumn = 0;
            if (rules.alignColons) {
                let maxLabelWidth = 0;
                const collectLabels = (node: Node) => {
                    if (node instanceof StatementNode) {
                        if (node.label) {
                            let labelText = '';
                            if (node.label.kind === SyntaxKind.Identifier) {
                                labelText = (node.label as IdentifierNode).text;
                            } else if (node.label.kind === SyntaxKind.Literal) {
                                labelText = (node.label as LiteralNode).token.Text;
                            }
                            if (labelText) {
                                maxLabelWidth = Math.max(maxLabelWidth, labelText.length);
                            }
                        }
                    }
                    if (node instanceof BlockStatementNode) {
                        for (const sub of node.statements) {
                            collectLabels(sub);
                        }
                        if (node.endStatement) {
                            collectLabels(node.endStatement);
                        }
                    }
                    if (node instanceof IfNode) {
                        if (node.elseStatements) {
                            for (const sub of node.elseStatements) {
                                collectLabels(sub);
                            }
                        }
                    }
                    if (node instanceof SwitchNode) {
                        for (const caseNode of node.cases) {
                            collectLabels(caseNode);
                        }
                        if (node.defaultCase) {
                            collectLabels(node.defaultCase);
                        }
                    }
                };

                for (const stmt of def.statements) {
                    collectLabels(stmt);
                }

                if (maxLabelWidth > 0) {
                    stmtAlignColumn = computeAlignColumn(maxLabelWidth, rules.alignLabelsStrategy, options.tabSize, rules.alignColonsColumn);
                }
            }

            const children = [
                ...def.attributes,
                ...def.complexObjects,
                ...def.statements,
                ...def.directives
            ].sort((a, b) => a.start - b.start);

            let isFirstChild = true;
            let currentStmtOffset = 0;
            for (const child of children) {
                currentStmtOffset = traverseAST(child, bodyDepth, bodyDepth, defAlignColumns, stmtAlignColumn, currentStmtOffset);
                const childTokens = getTokensInRange(sourceFile.tokens, child.start, child.end);
                if (childTokens.length > 0) {
                    const first = childTokens[0];
                    const ctx = contextMap.get(first);
                    if (ctx) {
                        if (isFirstChild) {
                            ctx.blankLinesBefore = rules.blankLinesAfterDefinitionHeader;
                        } else if (child.kind === SyntaxKind.Attribute) {
                            ctx.blankLinesBefore = rules.blankLinesBetweenAttributes;
                        }
                    }
                }
                isFirstChild = false;
            }
        } else if (node.kind === SyntaxKind.Attribute) {
            const attr = node as AttributeNode;
            const attrTokens = getTokensInRange(sourceFile.tokens, attr.start, attr.end);
            const colons = attrTokens.filter(t => t.Kind === TokenKind.ColonToken);
            for (const token of attrTokens) {
                let casing: "attributeName" | "boolean" | "none" = "none";
                if (attr.name && token.Start >= attr.name.start && token.Start < attr.name.end) {
                    casing = "attributeName";
                } else if (token.Kind === TokenKind.YesToken || token.Kind === TokenKind.NoToken || token.Kind === TokenKind.TrueToken || token.Kind === TokenKind.FalseToken) {
                    casing = "boolean";
                }

                const isFirstAttrColon = attr.colon && token.Start === attr.colon.Start;
                const isOperator = isOperatorToken(token);
                const isComma = token.Kind === TokenKind.CommaToken;

                let alignToColumn: number | undefined = undefined;
                let attributeKeyWidth: number | undefined = undefined;
                let alignColonsStrategy: "tabStop" | "longestKey" | "fixed" | undefined = undefined;
                let isAnyAttributeColon = false;

                if (token.Kind === TokenKind.ColonToken && alignColumns && alignColumns.length > 0) {
                    const colonIdx = colons.findIndex(c => c.Start === token.Start);
                    if (colonIdx >= 0 && colonIdx < alignColumns.length) {
                        isAnyAttributeColon = true;
                        alignToColumn = alignColumns[colonIdx];
                        if (colonIdx === 0) {
                            const indentOffset = depth * options.tabSize;
                            attributeKeyWidth = indentOffset + (attr.name ? attr.name.text.length : 0);
                            alignColonsStrategy = rules.alignColonsStrategy;
                        } else {
                            const prevAlign = alignColumns[colonIdx - 1];
                            const segLength = getFormattedSegmentLength(text, colons[colonIdx - 1], colons[colonIdx]);
                            attributeKeyWidth = prevAlign + 2 + segLength;
                            alignColonsStrategy = 'tabStop';
                        }
                    }
                }

                contextMap.set(token, {
                    indentDepth: depth,
                    isDefinitionHeader: false,
                    casing,
                    isDefinitionColon: false,
                    isAttributeColon: !!isFirstAttrColon,
                    isStatementLabelColon: false,
                    actionIndentDepth: 0,
                    isOperator,
                    isComma,
                    blankLinesBefore: -1,
                    alignToColumn,
                    attributeKeyWidth,
                    alignColonsStrategy
                });
            }

            const startLine = getLineFromOffset(attr.start);
            const endLine = getLineFromOffset(attr.end);
            if (startLine <= endLine) {
                lineIndents[startLine] = Math.max((lineIndents[startLine] as number) || 0, depth);
                for (let j = startLine + 1; j <= endLine; j++) {
                    const originalLineText = originalLines[j] ? originalLines[j].trimStart() : "";
                    if (originalLineText.startsWith('+')) {
                        continuationLineStarts.set(j, startLine);
                    } else {
                        lineIndents[j] = getRelativeIndent(j, startLine, depth);
                    }
                }
            }
        } else if (node.kind === SyntaxKind.ComplexObject) {
            const obj = node as ComplexObjectNode;
            const headerTokens = getTokensInRange(sourceFile.tokens, obj.start, obj.name ? obj.name.end : obj.start + 10);
            for (const token of headerTokens) {
                contextMap.set(token, {
                    indentDepth: depth,
                    isDefinitionHeader: false,
                    casing: "none",
                    isDefinitionColon: false,
                    isAttributeColon: false,
                    isStatementLabelColon: false,
                    actionIndentDepth: 0,
                    isOperator: false,
                    isComma: false,
                    blankLinesBefore: -1
                });
            }

            const startLine = getLineFromOffset(obj.start);
            const endLine = getLineFromOffset(obj.end);
            for (let j = startLine; j <= endLine; j++) {
                const current = lineIndents[j];
                const currentNum = typeof current === 'number' ? current : 0;
                lineIndents[j] = Math.max(currentNum, depth);
            }

            const bodyDepth = rules.indentComplexObjectBody ? depth + 1 : depth;

            let objAlignColumns: number[] = [];
            if (rules.alignColons) {
                const attrsWithColons = obj.attributes.map(attr => {
                    const tokens = getTokensInRange(sourceFile.tokens, attr.start, attr.end);
                    const colons = tokens.filter(t => t.Kind === TokenKind.ColonToken);
                    return { attr, tokens, colons };
                });
                const maxColons = Math.max(...attrsWithColons.map(a => a.colons.length), 0);
                if (maxColons > 0) {
                    let maxKeyWidth = 0;
                    for (const a of attrsWithColons) {
                        if (a.attr.name) {
                            maxKeyWidth = Math.max(maxKeyWidth, a.attr.name.text.length);
                        }
                    }
                    const indentOffset = bodyDepth * options.tabSize;
                    const firstAlignColumn = computeAlignColumn(indentOffset + maxKeyWidth, rules.alignColonsStrategy, options.tabSize, indentOffset + rules.alignColonsColumn);
                    objAlignColumns.push(firstAlignColumn);

                    if (rules.alignMultiColonChains) {
                        for (let j = 1; j < maxColons; j++) {
                            const prevAlign = objAlignColumns[j - 1];
                            let maxSegWidth = 0;
                            for (const a of attrsWithColons) {
                                if (a.colons.length > j) {
                                    const segLength = getFormattedSegmentLength(text, a.colons[j - 1], a.colons[j]);
                                    maxSegWidth = Math.max(maxSegWidth, segLength);
                                }
                            }
                            const minPos = prevAlign + 2 + maxSegWidth;
                            const nextAlign = computeAlignColumn(minPos, 'tabStop', options.tabSize, minPos + 1);
                            objAlignColumns.push(nextAlign);
                        }
                    }
                }
            }

            const children = [
                ...obj.attributes,
                ...obj.complexObjects
            ].sort((a, b) => a.start - b.start);

            for (const child of children) {
                traverseAST(child, bodyDepth, baseDepth, objAlignColumns);
            }
        } else if (node instanceof StatementNode) {
            const stmt = node as StatementNode;
            const stmtTokens = getTokensInRange(sourceFile.tokens, stmt.start, stmt.end);

            let currentOffset = stmtOffset;
            const isInsert = isInsertCollectionObject(stmt);

            if (isInsert) {
                // Format this statement at currentOffset, then increment offset
            } else if (isSetTarget(stmt)) {
                const dotsCount = getSetTargetDotsCount(stmt);
                if (dotsCount > 0) {
                    const popLevel = Math.max(0, dotsCount - 1);
                    currentOffset = Math.max(0, currentOffset - popLevel);
                } else {
                    currentOffset = 0;
                }
            }

            const stmtDepth = depth + currentOffset;

            let bodyDepth = stmtDepth;
            if (stmt instanceof BlockStatementNode) {
                bodyDepth = rules.indentBlockStatementBody ? stmtDepth + 1 : stmtDepth;
                const block = stmt as BlockStatementNode;
                let nestedOffset = 0;
                for (const subStmt of block.statements) {
                    nestedOffset = traverseAST(subStmt, bodyDepth, baseDepth, alignColumns, stmtAlignColumn, nestedOffset);
                }
                if (block.endStatement) {
                    traverseAST(block.endStatement, stmtDepth, baseDepth, alignColumns, stmtAlignColumn, nestedOffset);
                }
            }

            if (stmt instanceof IfNode) {
                const ifNode = stmt as IfNode;
                if (ifNode.elseStatements) {
                    for (const elseSubStmt of ifNode.elseStatements) {
                        const isElseKeyword = elseSubStmt.action && 
                            elseSubStmt.action.text.toUpperCase().replace(/\s+/g, '') === 'ELSE';
                        const subDepth = isElseKeyword ? stmtDepth : bodyDepth;
                        traverseAST(elseSubStmt, subDepth, baseDepth, alignColumns, stmtAlignColumn, 0);
                    }
                }
            }

            if (stmt instanceof SwitchNode) {
                const switchNode = stmt as SwitchNode;
                for (const caseNode of switchNode.cases) {
                    traverseAST(caseNode, bodyDepth, baseDepth, alignColumns, stmtAlignColumn, 0);
                }
                if (switchNode.defaultCase) {
                    traverseAST(switchNode.defaultCase, bodyDepth, baseDepth, alignColumns, stmtAlignColumn, 0);
                }
            }

            let labelColonToken: Token | undefined;
            let labelText = '';
            if (stmt.label) {
                const afterLabelTokens = getTokensInRange(sourceFile.tokens, stmt.label.end, stmt.end);
                labelColonToken = afterLabelTokens.find(t => t.Kind === TokenKind.ColonToken);

                if (stmt.label.kind === SyntaxKind.Identifier) {
                    labelText = (stmt.label as IdentifierNode).text;
                } else if (stmt.label.kind === SyntaxKind.Literal) {
                    labelText = (stmt.label as LiteralNode).token.Text;
                }
            }

            for (const token of stmtTokens) {
                if (!contextMap.has(token)) {
                    let casing: "boolean" | "none" = "none";
                    if (token.Kind === TokenKind.YesToken || token.Kind === TokenKind.NoToken || token.Kind === TokenKind.TrueToken || token.Kind === TokenKind.FalseToken) {
                        casing = "boolean";
                    }
                    const isOperator = isOperatorToken(token);
                    const isComma = token.Kind === TokenKind.CommaToken;

                    let tokenIndent = stmtDepth;
                    let isStatementLabelColon = false;
                    let actionIndentDepth = 0;
                    let tokenAlignToColumn: number | undefined = undefined;
                    let tokenKeyWidth: number | undefined = undefined;

                    if (stmt.label) {
                        if (token.Start < stmt.label.end) {
                            tokenIndent = rules.indentBlockStatementBody ? baseDepth : stmtDepth;
                        } else if (labelColonToken && token.Start === labelColonToken.Start) {
                            tokenIndent = rules.indentBlockStatementBody ? baseDepth : stmtDepth;
                            isStatementLabelColon = true;
                            actionIndentDepth = rules.indentBlockStatementBody ? Math.max(0, stmtDepth - baseDepth) : 0;
                            if (stmtAlignColumn) {
                                tokenAlignToColumn = stmtAlignColumn;
                                tokenKeyWidth = labelText.length;
                            }
                        } else {
                            tokenIndent = stmtDepth;
                        }
                    }

                    contextMap.set(token, {
                        indentDepth: tokenIndent,
                        isDefinitionHeader: false,
                        casing,
                        isDefinitionColon: false,
                        isAttributeColon: false,
                        isStatementLabelColon,
                        isStatement: true,
                        actionIndentDepth,
                        isOperator,
                        isComma,
                        blankLinesBefore: -1,
                        alignToColumn: tokenAlignToColumn,
                        attributeKeyWidth: tokenKeyWidth
                    });
                }
            }

            const startLine = getLineFromOffset(stmt.start);
            if (stmt instanceof BlockStatementNode) {
                const current = lineIndents[startLine];
                const currentNum = typeof current === 'number' ? current : 0;
                lineIndents[startLine] = Math.max(currentNum, (stmt.label && rules.indentBlockStatementBody) ? baseDepth : stmtDepth);
            } else {
                const endLine = getLineFromOffset(stmt.end);
                const currentStart = lineIndents[startLine];
                const currentStartNum = typeof currentStart === 'number' ? currentStart : 0;
                lineIndents[startLine] = Math.max(currentStartNum, (stmt.label && rules.indentBlockStatementBody) ? baseDepth : stmtDepth);
                for (let j = startLine + 1; j <= endLine; j++) {
                    const originalLineText = originalLines[j] ? originalLines[j].trimStart() : "";
                    if (originalLineText.startsWith('+')) {
                        continuationLineStarts.set(j, startLine);
                    } else {
                        const currentJ = lineIndents[j];
                        const currentJNum = typeof currentJ === 'number' ? currentJ : 0;
                        lineIndents[j] = Math.max(currentJNum, stmtDepth);
                    }
                }
            }

            if (isInsert) {
                currentOffset += 1;
            }

            stmtOffset = currentOffset;
        } else if (node.kind === SyntaxKind.Directive) {
            const dirTokens = getTokensInRange(sourceFile.tokens, node.start, node.end);
            for (const token of dirTokens) {
                contextMap.set(token, {
                    indentDepth: depth,
                    isDefinitionHeader: false,
                    casing: "none",
                    isDefinitionColon: false,
                    isAttributeColon: false,
                    isStatementLabelColon: false,
                    actionIndentDepth: 0,
                    isOperator: false,
                    isComma: false,
                    blankLinesBefore: -1
                });
            }

            const startLine = getLineFromOffset(node.start);
            const endLine = getLineFromOffset(node.end);
            for (let j = startLine; j <= endLine; j++) {
                const current = lineIndents[j];
                const currentNum = typeof current === 'number' ? current : 0;
                lineIndents[j] = Math.max(currentNum, depth);
            }
        }
        return stmtOffset;
    }

    let isFirstDef = true;
    for (const def of sourceFile.definitions) {
        traverseAST(def, 0, 0);
        if (isFirstDef) {
            const firstToken = getTokensInRange(sourceFile.tokens, def.start, def.end)[0];
            if (firstToken) {
                const ctx = contextMap.get(firstToken);
                if (ctx) ctx.blankLinesBefore = 0;
            }
            isFirstDef = false;
        }
    }
    for (const dir of sourceFile.directives) {
        traverseAST(dir, 0, 0);
    }

    let formattedText = "";
    let atLineStart = true;
    let multilineIndentString = "";
    let multilineStartLine = -1;
    let skipNextSpace = false;
    let consecutiveNewlines = 0;

    // Detect newline type from source text
    const usesCRLF = text.includes('\r\n');
    const newlineType = usesCRLF ? '\r\n' : '\n';

    function processTrivia(triviaList: Token[], contextLine: number) {
        if (!triviaList) return;

        for (let i = 0; i < triviaList.length; i++) {
            const trivia = triviaList[i];
            switch (trivia.Kind) {
                case TokenKind.LineFeed:
                case TokenKind.CarriageReturn:
                case TokenKind.CarriageReturnLineFeed:
                    if (rules.trimTrailingWhitespace) {
                        while (formattedText.endsWith(' ') || formattedText.endsWith('\t')) {
                            formattedText = formattedText.slice(0, -1);
                        }
                    }
                    
                    const maxNewlines = rules.maxConsecutiveBlankLines + 1;
                    if (consecutiveNewlines >= maxNewlines) {
                        continue;
                    }
                    
                    formattedText += trivia.Text;
                    atLineStart = true;
                    skipNextSpace = false;
                    consecutiveNewlines++;
                    break;

                case TokenKind.SpaceToken:
                    if (skipNextSpace) {
                        skipNextSpace = false;
                        continue;
                    }
                    if (atLineStart) {
                        // ignore leading space
                    } else {
                        formattedText += trivia.Text;
                    }
                    break;

                case TokenKind.SingleLineComment:
                case TokenKind.MultiLineComment:
                    consecutiveNewlines = 0;
                    if (atLineStart) {
                        const line = getLineFromOffset(trivia.Start);
                        const level = lineIndents[line] || 0;
                        if (typeof level === 'string') {
                            formattedText += level;
                        } else if (typeof level === 'number' && level > 0) {
                            formattedText += indentString.repeat(level);
                        }
                        atLineStart = false;
                    }
                    formattedText += trivia.Text;
                    if (trivia.Text.endsWith('\n') || trivia.Text.endsWith('\r')) {
                        atLineStart = true;
                    }
                    break;

                default:
                    formattedText += trivia.Text;
            }
        }
    }

    for (const token of sourceFile.tokens) {
        if (cancelToken?.isCancellationRequested) return [];

        const tokenLine = getLineFromOffset(token.Start);
        const ctx = contextMap.get(token) || defaultContext;

        // A. Leading Trivia
        processTrivia(token.Leading, tokenLine);

        // B. Apply Indentation (if still at start after leading trivia)
        if (atLineStart && token.Kind !== TokenKind.EndOfFileToken) {
            // Enforce blank lines before this token if requested
            if (ctx.blankLinesBefore >= 0 && formattedText.length > 0) {
                const neededNewlines = ctx.blankLinesBefore + 1;
                if (consecutiveNewlines < neededNewlines) {
                    const diff = neededNewlines - consecutiveNewlines;
                    formattedText += newlineType.repeat(diff);
                    consecutiveNewlines = neededNewlines;
                } else if (consecutiveNewlines > neededNewlines) {
                    const diff = consecutiveNewlines - neededNewlines;
                    for (let d = 0; d < diff; d++) {
                        if (formattedText.endsWith('\r\n')) {
                            formattedText = formattedText.slice(0, -2);
                        } else if (formattedText.endsWith('\n') || formattedText.endsWith('\r')) {
                            formattedText = formattedText.slice(0, -1);
                        }
                    }
                    consecutiveNewlines = neededNewlines;
                }
            }
            if (continuationLineStarts.has(tokenLine)) {
                const parentLine = continuationLineStarts.get(tokenLine)!;
                const parentPrefix = linePrefixMap.get(parentLine);
                if (parentPrefix) {
                    formattedText += parentPrefix.replace(/[^\s]/g, ' ');
                } else {
                    const indent = lineIndents[tokenLine];
                    if (typeof indent === 'string') {
                        formattedText += indent;
                    } else if (typeof indent === 'number' && indent > 0) {
                        formattedText += indentString.repeat(indent);
                    }
                }
            } else {
                const indent = lineIndents[tokenLine];
                if (typeof indent === 'string') {
                    formattedText += indent;
                } else if (typeof indent === 'number' && indent > 0) {
                    formattedText += indentString.repeat(indent);
                }
            }
            
            const currentLineStart = Math.max(formattedText.lastIndexOf('\n'), formattedText.lastIndexOf('\r')) + 1;
            const linePrefix = formattedText.substring(currentLineStart);
            if (!linePrefixMap.has(tokenLine)) {
                linePrefixMap.set(tokenLine, linePrefix);
            }

            atLineStart = false;
            consecutiveNewlines = 0;
        }

        // C. Token Text
        if (token.Kind === TokenKind.EndOfFileToken) {
            continue;
        }

        consecutiveNewlines = 0;

        // Custom spacing: spacing around operators
        if (ctx.isOperator && rules.spaceAroundOperators) {
            if (!formattedText.endsWith(' ') && !formattedText.endsWith('\t') && !formattedText.endsWith('\n') && !atLineStart) {
                formattedText += " ";
            }
        }

        // Custom spacing: spacing before colons
        if (token.Kind === TokenKind.ColonToken) {
            if (ctx.alignToColumn !== undefined && ctx.attributeKeyWidth !== undefined) {
                const strategy = ctx.isStatementLabelColon ? rules.alignLabelsStrategy : (ctx.alignColonsStrategy || rules.alignColonsStrategy);
                const padding = generateAlignmentPadding(ctx.attributeKeyWidth, ctx.alignToColumn, options.insertSpaces, options.tabSize, strategy);
                while (formattedText.endsWith(' ') || formattedText.endsWith('\t')) {
                    formattedText = formattedText.slice(0, -1);
                }
                formattedText += padding;
                formattedText += token.Text;
                
                let spaceAfter = getSpacingString(rules.spaceAfterColon, indentString);
                if (ctx.isStatementLabelColon) {
                    spaceAfter = " " + indentString.repeat(ctx.actionIndentDepth);
                }
                if (spaceAfter !== "") {
                    formattedText += spaceAfter;
                }
                if (ctx.isAttributeColon || ctx.isStatementLabelColon) {
                    const currentLineStart = Math.max(formattedText.lastIndexOf('\n'), formattedText.lastIndexOf('\r')) + 1;
                    const linePrefix = formattedText.substring(currentLineStart);
                    linePrefixMap.set(tokenLine, linePrefix);
                }
                skipNextSpace = true;
                processTrivia(token.Trailing, tokenLine);
                continue;
            }

            let spaceBefore = " ";
            let spaceAfter = " ";
            if (ctx.isDefinitionColon) {
                spaceBefore = getSpacingString(rules.spaceBeforeDefinitionColon, indentString);
                spaceAfter = getSpacingString(rules.spaceAfterDefinitionColon, indentString);
            } else if (ctx.isAttributeColon) {
                spaceBefore = getSpacingString(rules.spaceBeforeColon, indentString);
                spaceAfter = getSpacingString(rules.spaceAfterColon, indentString);
            } else if (ctx.isStatementLabelColon) {
                spaceBefore = " ";
                spaceAfter = " " + indentString.repeat(ctx.actionIndentDepth);
            }

            if (spaceBefore === "") {
                while (formattedText.endsWith(' ') || formattedText.endsWith('\t')) {
                    formattedText = formattedText.slice(0, -1);
                }
            } else if (spaceBefore === "\t") {
                while (formattedText.endsWith(' ') || formattedText.endsWith('\t')) {
                    formattedText = formattedText.slice(0, -1);
                }
                if (!formattedText.endsWith('\n') && !atLineStart) {
                    formattedText += "\t";
                }
            } else {
                if (ctx.isStatementLabelColon || ctx.isStatement) {
                    while (formattedText.endsWith(' ') || formattedText.endsWith('\t')) {
                        formattedText = formattedText.slice(0, -1);
                    }
                }
                if (!formattedText.endsWith(spaceBefore) && !formattedText.endsWith('\n') && !atLineStart) {
                    formattedText += spaceBefore;
                }
            }

            formattedText += token.Text;

            if (spaceAfter !== "") {
                formattedText += spaceAfter;
            }
            if (ctx.isAttributeColon || ctx.isStatementLabelColon) {
                const currentLineStart = Math.max(formattedText.lastIndexOf('\n'), formattedText.lastIndexOf('\r')) + 1;
                const linePrefix = formattedText.substring(currentLineStart);
                linePrefixMap.set(tokenLine, linePrefix);
            }
            skipNextSpace = true; // Always tell next trivia to skip its first space to discard original spacing
            
            // D. Trailing Trivia
            processTrivia(token.Trailing, tokenLine);
            continue;
        }

        // Apply casing
        let tokenText = token.Text;
        if (ctx.casing === "definitionType") {
            tokenText = applyCasingToIdentifier(tokenText, rules.definitionTypeCasing);
        } else if (ctx.casing === "attributeName") {
            tokenText = applyCasingToIdentifier(tokenText, rules.attributeNameCasing);
        } else if (ctx.casing === "boolean") {
            tokenText = applyCasingToIdentifier(tokenText, rules.booleanKeywordCasing);
        }

        formattedText += tokenText;

        // Custom spacing: spacing after operator/comma
        if (ctx.isOperator && rules.spaceAroundOperators) {
            formattedText += " ";
            skipNextSpace = true;
        }
        if (ctx.isComma && rules.spaceAfterComma) {
            formattedText += " ";
            skipNextSpace = true;
        }

        if (!(ctx.isOperator && rules.spaceAroundOperators) && !(ctx.isComma && rules.spaceAfterComma)) {
            skipNextSpace = false;
        }
        // D. Trailing Trivia
        processTrivia(token.Trailing, tokenLine);
    }

    // Ensure final newline
    if (rules.insertFinalNewline) {
        if (formattedText.length > 0 && !formattedText.endsWith('\n') && !formattedText.endsWith('\r')) {
            formattedText += newlineType;
        }
    }

    const lines = text.split(/\r?\n/);
    const lastLine = lines[lines.length - 1];
    const endPosition = Position.create(lines.length - 1, lastLine.length);
    
    return [
        TextEdit.replace(
            Range.create(Position.create(0, 0), endPosition),
            formattedText
        )
    ];
}
