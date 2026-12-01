import { LexerState } from "./LexerState";

/**
 * Handles the scanning of structural tokens, such as strings, numbers, and identifiers.
 */
export class TokenScanner {
    private state: LexerState;

    /**
     * Initializes the TokenScanner with a reference to the LexerState.
     * @param state The state object managing the token stream.
     */
    constructor(state: LexerState) {
        this.state = state;
    }

    /**
     * Scans a string literal starting from the current position.
     * @param quoteChar The character used to enclose the string (usually `"`).
     * @returns The extracted string literal text, including the enclosing quotes.
     */
    public ScanText(quoteChar: string = "\""): string {
        let result = "";
        let start_pos = this.state._pos;
        while (this.state._pos < this.state._endOfFilePos) {
            const char = this.state.Peek();

            if (char === '+') {
                // Check if it's a line continuation (TDL allows splitting strings across lines using +)
                if (this.state.IsLineContinuationAfterPlus(this.state._pos + 1)) {
                    // Consume `+` and advance past optional comments/whitespace up to and including the line break
                    this.state._pos++;
                    while (this.state._pos < this.state._endOfFilePos) {
                        const c = this.state._contents[this.state._pos];
                        if (c === ' ' || c === '\t') {
                            this.state._pos++;
                        } else if (c === ';') {
                            while (this.state._pos < this.state._endOfFilePos) {
                                const sc = this.state._contents[this.state._pos];
                                if (sc === '\n' || sc === '\r') break;
                                this.state._pos++;
                            }
                            break;
                        } else if (c === '/' && this.state._pos + 1 < this.state._endOfFilePos && this.state._contents[this.state._pos + 1] === '*') {
                            const closeIdx = this.state._contents.indexOf('*/', this.state._pos + 2);
                            this.state._pos = closeIdx === -1 ? this.state._endOfFilePos : closeIdx + 2;
                        } else {
                            break;
                        }
                    }
                    if (this.state._pos < this.state._endOfFilePos && this.state._contents[this.state._pos] === '\r') this.state._pos++;
                    if (this.state._pos < this.state._endOfFilePos && this.state._contents[this.state._pos] === '\n') this.state._pos++;

                    // Skip leading horizontal whitespace on the continuation line
                    while (this.state._pos < this.state._endOfFilePos) {
                        const c = this.state.Peek();
                        if (c === ' ' || c === '\t') {
                            this.state._pos++;
                        } else {
                            break;
                        }
                    }
                    continue;
                }
            }

            if (char === '\n' || char === '\r') {
                this.state.diagnostics.push({ message: 'Unclosed string literal', start: start_pos - 1, length: this.state._pos - start_pos + 1, code: 'TDL1000' });
                break; // Unclosed string, stop at newline
            }
            if (char === quoteChar) {
                if (this.state._pos + 1 < this.state._endOfFilePos && this.state._contents[this.state._pos + 1] === char) {
                    // Escaped quote ("" or ''), store unescaped single quote in Value while raw Text preserves both
                    result += char;
                    this.state._pos += 2;
                    continue;
                }
                break; // Found closing quote, lexer.ts will consume it
            } else {
                result += char;
                this.state._pos++;
            }
        }
        
        // If we reached EOF without a closing quote or a newline
        if (this.state._pos >= this.state._endOfFilePos) {
            const lastChar = this.state._contents[this.state._pos - 1];
            if (lastChar !== '\n' && lastChar !== '\r' && lastChar !== quoteChar) {
                this.state.diagnostics.push({ message: 'Unclosed string literal', start: start_pos - 1, length: this.state._pos - start_pos + 1, code: 'TDL1000' });
            }
        }
        
        return result;
    }

    /**
     * Scans a numeric sequence, including optional decimal points.
     * @returns The extracted number as a string.
     */
    public ScanDigits(): string {
        let start_pos = this.state._pos;
        while (this.state._pos < this.state._endOfFilePos && this.state.IsDigitChar(this.state.Peek())) {
            this.state._pos++;
        }
        if (this.state._pos < this.state._endOfFilePos && this.state.Peek() === '.' &&
            this.state._pos + 1 < this.state._endOfFilePos && this.state.IsDigitChar(this.state._contents[this.state._pos + 1])) {
            this.state._pos++; // consume '.'
            while (this.state._pos < this.state._endOfFilePos && this.state.IsDigitChar(this.state.Peek())) {
                this.state._pos++;
            }
        }
        return this.state.GetText(start_pos);
    }

    /**
     * Scans an identifier (e.g., keyword, definition type, or name).
     * Stops at the first non-name character (like spaces, brackets, operators).
     * @returns The extracted identifier string.
     */
    public ScanIdentifier(): string {
        let start_pos = this.state._pos;
        while (this.state._pos < this.state._endOfFilePos) {
            let charCode = this.state.Peek();
            if (this.state.IsNameNonDigitChar(charCode) || this.state.IsDigitChar(charCode) || charCode === "_") {
                this.state._pos++;
                continue;
            }
            break;
        }
        return this.state.GetText(start_pos);
    }
}
