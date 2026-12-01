/**
 * Shared typed helper utilities for semantic token test suites.
 */
import { Parser } from '../../../core/parser/parser';
import { getSemanticTokens, SemanticToken } from '../../../features/semanticTokens/semanticTokens';
import { testScopeManager } from '../../test-setup';

/**
 * Parses a TDL snippet and returns the generated semantic tokens using the loaded test metadata.
 */
export function parseAndGetTokens(tdl: string): SemanticToken[] {
    const parser = new Parser(tdl);
    const sourceFile = parser.parse();
    return getSemanticTokens(sourceFile, testScopeManager);
}

/**
 * Finds a semantic token starting at a specific character offset.
 */
export function findTokenAtOffset(tokens: SemanticToken[], startOffset: number): SemanticToken | undefined {
    return tokens.find(t => t.startChar === startOffset);
}
