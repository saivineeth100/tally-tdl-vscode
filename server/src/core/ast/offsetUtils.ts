/**
 * Shared AST offset-shifting utility used by incremental parsing and the XML adapter.
 */
import { Token } from '../lexer/token';

function isTokenLike(obj: unknown): obj is Token {
    return (
        obj !== null &&
        typeof obj === 'object' &&
        typeof (obj as Token).Kind === 'number' &&
        typeof (obj as Token).Start === 'number'
    );
}

function shiftTokenOffsets(token: Token, delta: number, visited: WeakSet<object>): void {
    if (visited.has(token)) return;
    visited.add(token);

    token.Start += delta;
    if (typeof token.FullStart === 'number') {
        token.FullStart += delta;
    }
    if (token.Leading) {
        for (const t of token.Leading) {
            shiftTokenOffsets(t, delta, visited);
        }
    }
    if (token.Trailing) {
        for (const t of token.Trailing) {
            shiftTokenOffsets(t, delta, visited);
        }
    }
}

const DIRECTIVE_OFFSET_KEYS = [
    'typeStart',
    'typeEnd',
    'defNameStart',
    'defNameEnd',
    'defTypeStart',
    'defTypeEnd'
] as const;

/**
 * Recursively shifts all positional offsets (`start`, `end`, embedded `Token`s,
 * `PathSpec`, `primaryObject`, and directive target spans) by `delta`.
 */
export function shiftAstOffsets(node: unknown, delta: number, visited: WeakSet<object> = new WeakSet()): void {
    if (!node || typeof node !== 'object' || delta === 0) return;
    if (visited.has(node)) return;

    if (isTokenLike(node)) {
        shiftTokenOffsets(node, delta, visited);
        return;
    }

    visited.add(node);

    if (Array.isArray(node)) {
        for (const item of node) {
            shiftAstOffsets(item, delta, visited);
        }
        return;
    }

    const record = node as Record<string, unknown>;
    if (typeof record.start === 'number') record.start += delta;
    if (typeof record.end === 'number') record.end += delta;

    for (const key of DIRECTIVE_OFFSET_KEYS) {
        if (typeof record[key] === 'number') {
            record[key] = (record[key] as number) + delta;
        }
    }

    for (const [key, value] of Object.entries(record)) {
        if (key === 'parent' || value === null || typeof value !== 'object') {
            continue;
        }
        shiftAstOffsets(value, delta, visited);
    }
}
