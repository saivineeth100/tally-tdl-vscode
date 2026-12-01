/**
 * Strips circular `parent` links from AST nodes before snapshot serialization.
 */
export function cleanAST(node: unknown): unknown {
    if (Array.isArray(node)) {
        return node.map(cleanAST);
    }
    if (node !== null && typeof node === 'object') {
        const copy: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node)) {
            if (key === 'parent') continue;
            copy[key] = cleanAST(value);
        }
        return copy;
    }
    return node;
}
