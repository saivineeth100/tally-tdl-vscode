import { Token } from "../lexer/token";
import { CharacterCodes } from "./characterCodes";

/**
 * Represents a diagnostic error or warning generated during lexical analysis.
 * Useful for highlighting illegal characters or unclosed strings in the editor.
 */
export interface LexicalDiagnostic {
    code?: string;
    message: string;
    start: number;
    length: number;
}

/**
 * Manages the core state of the lexer, including the raw character stream, current position,
 * and diagnostic tracking. Also provides low-level character inspection utilities.
 */
export class LexerState {
    public _contents: string;
    public _pos: number = 0;
    public _endOfFilePos: number;
    public tokens: Token[] = [];
    
    /** Collection of lexical errors encountered during tokenization */
    public diagnostics: LexicalDiagnostic[] = [];

    /**
     * Initializes a new LexerState with the given source content.
     * @param content The raw TDL source code string.
     */
    constructor(content: string) {
        this._contents = content;
        this._endOfFilePos = this._contents.length;
    }

    /**
     * Retrieves the character at the current position.
     * @returns A single character string, or an empty string if at EOF.
     */
    public Peek(): string {
        return this._pos < this._endOfFilePos ? this._contents[this._pos] : "";
    }

    /**
     * Retrieves the numeric UTF-16 code unit at `_pos + offset`, or NaN if out of bounds.
     */
    public PeekCharCode(offset: number = 0): number {
        const idx = this._pos + offset;
        return idx < this._endOfFilePos ? this._contents.charCodeAt(idx) : Number.NaN;
    }

    /**
     * Checks whether a `+` character ending at `afterPlusPos` acts as a line continuation
     * (followed only by horizontal whitespace, optional `/* ... *\/` or `; ...` comments, and a line break or EOF).
     */
    public IsLineContinuationAfterPlus(afterPlusPos: number): boolean {
        let p = afterPlusPos;
        while (p < this._endOfFilePos) {
            const ch = this._contents[p];
            if (ch === ' ' || ch === '\t') {
                p++;
            } else if (ch === '\n' || ch === '\r' || ch === ';') {
                return true;
            } else if (ch === '/' && p + 1 < this._endOfFilePos && this._contents[p + 1] === '*') {
                const closeIdx = this._contents.indexOf('*/', p + 2);
                if (closeIdx === -1) {
                    return true;
                }
                p = closeIdx + 2;
            } else {
                return false;
            }
        }
        return true;
    }

    /**
     * Retrieves a substring of the contents from the given start position to the current position.
     * @param start The starting index.
     * @returns The extracted substring.
     */
    public GetText(start: number): string {
        return this._contents.substring(start, this._pos);
    }

    /**
     * Checks if the character is a valid starting character for an identifier.
     * @param char The character to check.
     */
    public IsNameStart(char: string): boolean {
        return this._pos < this._endOfFilePos && this.IsNameNonDigitChar(char);
    }

    /**
     * Checks if the character is a valid non-digit character for an identifier.
     * @param char The character to check.
     */
    public IsNameNonDigitChar(char: string): boolean {
        return this.IsNonDigitChar(char);
    }

    /**
     * Checks if the character is a basic alphabet letter or underscore.
     * @param char The character to check.
     */
    public IsNonDigitChar(char: string): boolean {
        if (char.length === 0) return false;
        const code = char.charCodeAt(0);
        return (
            (code >= CharacterCodes.a && code <= CharacterCodes.z) ||
            (code >= CharacterCodes.A && code <= CharacterCodes.Z) ||
            code === CharacterCodes.Underscore
        );
    }

    /**
     * Checks if the character is a numeric digit (0-9).
     * @param char The character to check.
     */
    public IsDigitChar(char: string): boolean {
        if (char.length === 0) return false;
        const code = char.charCodeAt(0);
        return code >= CharacterCodes._0 && code <= CharacterCodes._9;
    }

    /**
     * Checks if the numeric character code is a non-zero digit (1-9).
     * @param charcode The character code.
     */
    public IsNonZeroDigitChar(charcode: number): boolean {
        return (charcode > CharacterCodes._0 && charcode <= CharacterCodes._9);
    }
}
