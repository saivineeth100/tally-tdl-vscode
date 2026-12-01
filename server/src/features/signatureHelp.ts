import { SignatureHelp, Position, SignatureInformation, ParameterInformation } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { ScopeManager } from '../semantics/scopeManager';

interface LogicalSegment {
    text: string;
    startOffset: number;
}

/**
 * Extracts the logical line segment ending at `offset`, joining across TDL `+` line continuations
 * and respecting string quotes (`"` / `'`).
 */
function extractLogicalLineBeforeOffset(text: string, offset: number): LogicalSegment {
    let cursor = offset - 1;

    while (cursor >= 0 && offset - cursor < 2000) {
        const ch = text[cursor];
        if (ch === '\n' || ch === '\r') {
            // Check whether the previous non-empty line ended with `+` continuation
            let prev = cursor - 1;
            if (ch === '\n' && prev >= 0 && text[prev] === '\r') {
                prev--;
            }
            while (prev >= 0 && (text[prev] === ' ' || text[prev] === '\t')) {
                prev--;
            }
            if (prev >= 0 && text[prev] === '+') {
                cursor = prev - 1;
                continue;
            }
            return { text: text.substring(cursor + 1, offset), startOffset: cursor + 1 };
        }
        if (ch === '[' || ch === ']') {
            // Only treat brackets as structural boundaries when outside string quotes
            let inQuote: string | null = null;
            for (let i = cursor + 1; i < offset; i++) {
                const q = text[i];
                if (q === '"' || q === "'") {
                    if (inQuote === q) inQuote = null;
                    else if (!inQuote) inQuote = q;
                }
            }
            // If we are inside an unclosed string right after this bracket? Check backward parity
            let quotesBeforeLine = 0;
            let lineStart = text.lastIndexOf('\n', cursor) + 1;
            let activeQuote: string | null = null;
            for (let i = lineStart; i <= cursor; i++) {
                const q = text[i];
                if (q === '"' || q === "'") {
                    if (activeQuote === q) activeQuote = null;
                    else if (!activeQuote) {
                        activeQuote = q;
                        quotesBeforeLine++;
                    }
                }
            }
            void quotesBeforeLine;
            if (!activeQuote) {
                return { text: text.substring(cursor + 1, offset), startOffset: cursor + 1 };
            }
        }
        cursor--;
    }

    return { text: text.substring(0, offset), startOffset: 0 };
}

/**
 * Splits a string on `:` outside string quotes and tracks open parentheses depth.
 */
function findActiveFunctionCall(segment: string): { functionName: string; colonCount: number } | null {
    // Walk forward so string quotes & paren nesting are always exact
    let inString: string | null = null;
    const stack: { startIdx: number; parenDepth: number; colonCount: number; inParens: boolean }[] = [];

    for (let i = 0; i < segment.length; i++) {
        const ch = segment[i];
        if (inString) {
            if (ch === inString) {
                inString = null;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            inString = ch;
            continue;
        }
        if (ch === '$' && i + 1 < segment.length && segment[i + 1] === '$') {
            stack.push({ startIdx: i + 2, parenDepth: 0, colonCount: 0, inParens: false });
            i++; // consume second $
            continue;
        }
        if (stack.length > 0) {
            const top = stack[stack.length - 1];
            if (ch === '(') {
                if (top.colonCount === 0 && top.parenDepth === 0) {
                    top.inParens = true;
                }
                top.parenDepth++;
            } else if (ch === ')') {
                if (top.parenDepth > 0) {
                    top.parenDepth--;
                    if (top.inParens && top.parenDepth === 0) {
                        stack.pop();
                    }
                } else {
                    stack.pop();
                }
            } else if (ch === ':' && top.parenDepth === 0) {
                top.colonCount++;
            } else if (ch === ',' && top.parenDepth === 1 && top.inParens) {
                top.colonCount++;
            }
        }
    }

    for (let s = stack.length - 1; s >= 0; s--) {
        const top = stack[s];
        const rawAfter = segment.substring(top.startIdx);
        const match = rawAfter.match(/^([a-zA-Z0-9_ ]+?)(?=\s*[:(]|$)/);
        if (match && match[1].trim()) {
            return { functionName: match[1].trim(), colonCount: Math.max(0, top.colonCount - (top.inParens ? 0 : 1)) };
        }
    }
    return null;
}

export function provideSignatureHelp(
    doc: TextDocument,
    position: Position,
    scopeManager: ScopeManager
): SignatureHelp | null {
    const text = doc.getText();
    const offset = doc.offsetAt(position);
    const segment = extractLogicalLineBeforeOffset(text, offset);

    const activeFn = findActiveFunctionCall(segment.text);
    if (activeFn) {
        const scope = scopeManager.getScopeAt(doc.uri, offset) || scopeManager.projectScope;
        const func = scopeManager.resolveFunction(activeFn.functionName, scope);
        if (func) {
            const parameters: ParameterInformation[] = (func.parameters || []).map(p => ({
                label: p.ParameterType || 'Parameter',
                documentation: p.DataType ? `Data Type: ${p.DataType}` : undefined
            }));

            const signature: SignatureInformation = {
                label: `$$${func.name}${func.parameters && func.parameters.length > 0 ? ':' + func.parameters.map(p => p.ParameterType).join(':') : ''}`,
                documentation: func.description,
                parameters
            };

            return {
                signatures: [signature],
                activeSignature: 0,
                activeParameter: Math.min(activeFn.colonCount, Math.max(0, parameters.length - 1))
            };
        }
    }

    // Fallback: Action statement signature help
    const parts: string[] = [];
    let currentPart = '';
    let inString = false;
    let stringChar = '';
    let parenDepth = 0;

    for (let i = 0; i < segment.text.length; i++) {
        const c = segment.text[i];
        if (inString) {
            currentPart += c;
            if (c === stringChar) {
                inString = false;
            }
        } else {
            if (c === '"' || c === "'") {
                inString = true;
                stringChar = c;
                currentPart += c;
            } else if (c === '(') {
                parenDepth++;
                currentPart += c;
            } else if (c === ')') {
                if (parenDepth > 0) parenDepth--;
                currentPart += c;
            } else if (c === ':' && parenDepth === 0) {
                parts.push(currentPart);
                currentPart = '';
            } else {
                currentPart += c;
            }
        }
    }
    parts.push(currentPart);

    const scope = scopeManager.getScopeAt(doc.uri, offset) || scopeManager.projectScope;
    for (let i = parts.length - 2; i >= 0; i--) {
        const possibleActionName = parts[i].trim();
        if (!possibleActionName) continue;
        const action = scopeManager.resolveAction(possibleActionName, scope);
        if (action) {
            const parameters: ParameterInformation[] = (action.parameters || []).map(p => ({
                label: p.ParameterType || 'Parameter',
                documentation: p.IsConstant ? `Constant. Type: ${p.ParameterType}` : undefined
            }));

            const signature: SignatureInformation = {
                label: `Action: ${action.name}${action.parameters && action.parameters.length > 0 ? ':' + action.parameters.map(p => p.ParameterType).join(':') : ''}`,
                documentation: action.description,
                parameters
            };

            const activeParamIndex = parts.length - 1 - i - 1;

            return {
                signatures: [signature],
                activeSignature: 0,
                activeParameter: Math.min(Math.max(0, activeParamIndex), Math.max(0, parameters.length - 1))
            };
        }
    }

    return null;
}
