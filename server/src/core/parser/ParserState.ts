import { IdentifierNode } from "../ast/ast";
import { Token } from "../lexer/token";
import { TokenKind } from "../lexer/tokenKind";
import { Lexer } from "../lexer/lexer";
import { DiagnosticError } from "../ast/ast";
import { DiagnosticRule } from "../../diagnostics/utils";
import { formatDiagnosticMessage } from "../../diagnostics/utils";

/**
 * Manages the token stream state for the parser, providing utility methods to
 * traverse, match, and expect specific tokens. Also tracks diagnostic errors.
 */
export class ParserState {
  public _tokens: Token[];
  public _tokensLength: number;
  public _currentTokenIndex: number = 0;
  public _currentToken: Token | null = null;
  public _text: string;

  /** Collection of syntax errors encountered during parsing */
  public errors: DiagnosticError[] = [];

  /** True while parsing colon-separated arguments of an outer $$Func:... call */
  protected _inColonArgList: boolean = false;

  /** True when inside ConditionalExpression or prefix reference where operators/keywords must stop identifiers */
  protected _stopAtExpressionKeywords: boolean = false;

  /**
   * Initializes the ParserState by running the Lexer on the provided input text.
   * @param input The raw TDL source code string.
   */
  constructor(input: string) {
    this._text = input;
    const lexer = new Lexer(input);
    this._tokens = lexer.Generate();
    this._tokensLength = this._tokens.length;
    for (const diag of lexer.diagnostics) {
      this.errors.push({
        message: diag.message,
        start: diag.start,
        end: diag.start + diag.length,
        code: diag.code || 'TDL1000'
      });
    }
  }

  /**
   * Retrieves the current token in the token stream.
   * Lazily fetches if not already cached.
   */
  public get CurrentToken(): Token {
    return (this._currentToken ??= this.FetchCurrentToken());
  }

  /**
   * Retrieves the previously consumed token.
   */
  public get PreviousToken(): Token {
    return this._tokens[this._currentTokenIndex - 1];
  }

  /**
   * Fetches the current token directly from the array.
   */
  public FetchCurrentToken(): Token {
    if (this._currentTokenIndex >= this._tokensLength) {
      return this._tokens[this._tokensLength - 1];
    }
    return this._tokens[this._currentTokenIndex];
  }

  /**
   * Checks if the current token matches the given kind.
   * @param kind The TokenKind to check against.
   */
  public match(kind: TokenKind): boolean {
    return !this.isAtEnd() && this.CurrentToken.Kind === kind;
  }

  /**
   * Asserts that the current token matches the expected kind, and consumes it.
   * If it does not match, records a diagnostic error and does not consume.
   * @param kind The expected TokenKind.
   * @param message The error message to report on failure.
   * @returns The consumed Token, or undefined if it did not match.
   */
  public Expect(kind: TokenKind, message: string, errorPos?: number): Token | undefined {
    if (this.match(kind)) {
      this.MoveToNextToken();
      return this.PreviousToken;
    }
    const fallbackStart = this.PreviousToken ? this.PreviousToken.Start + this.PreviousToken.Length : this.CurrentToken.Start;
    const start = errorPos !== undefined ? errorPos : fallbackStart;
    const end = errorPos !== undefined ? errorPos : fallbackStart;
    this.addError(message, start, end, 'TDL1003'); // Missing expected token default
    return undefined;
  }

  /**
   * Asserts that the current token matches the expected kind, and consumes it.
   * If it does not match, records a diagnostic error and returns a missing token.
   * @param kind The expected TokenKind.
   * @param message The error message to report on failure.
   * @returns The consumed Token, or a MissingToken if it did not match.
   */
  public ExpectAndRecover(kind: TokenKind, message: string, errorPos?: number): Token {
    const token = this.Expect(kind, message, errorPos);
    if (token) return token;
    return this.createMissingToken(kind);
  }

  /**
   * Consumes the current token and advances the stream.
   * @returns The consumed token.
   */
  public EatToken(): Token {
    const token = this.CurrentToken;
    this.MoveToNextToken();
    return token;
  }

  /**
   * Checks if the token stream has reached the End Of File token.
   */
  public isAtEnd(): boolean {
    return this.CurrentToken.Kind === TokenKind.EndOfFileToken;
  }

  /**
   * Advances the token stream by one.
   */
  public MoveToNextToken() {
    this._currentTokenIndex++;
    this._currentToken = null;
  }

  /**
   * Records a diagnostic error at a specific position.
   * @param message The error message.
   * @param start The start offset of the error.
   * @param end The end offset of the error.
   */
  public addError(message: string, start: number, end: number, code: string = 'TDL1001') {
    this.errors.push({ message, start, end, code });
  }

  /**
   * Records a diagnostic error using a predefined rule.
   */
  public reportDiagnostic(rule: DiagnosticRule, start: number, end: number, ...args: any[]) {
    this.addError(formatDiagnosticMessage(rule, ...args), start, end, rule.code);
  }

  /**
   * Checks if a specific TokenKind represents an identifier in the context of TDL.
   * Includes literal numbers, keywords, and definition types as valid identifiers.
   * @param kind The TokenKind to check.
   */
  public IsIdentifierToken(kind: TokenKind): boolean {
    if (kind === TokenKind.IdentifierToken || kind === TokenKind.NumberToken)
      return true;
    if (kind >= 700) return true; // DefTypes like Form, Report
    if (kind >= 400 && kind < 500) return true; // Keywords like True, False, And, Or
    if (kind === TokenKind.WithToken || kind === TokenKind.InToken) return true; // Allow everyday words "With"/"In" inside multi-word names unless stopped
    return false;
  }

  /**
   * Peeks the next non-whitespace/non-continuation token after the current token without advancing state.
   */
  public PeekNextNonSpaceToken(): Token | undefined {
    let i = this._currentTokenIndex + 1;
    while (i < this._tokensLength) {
      const k = this._tokens[i].Kind;
      if (k !== TokenKind.SpaceToken && k !== TokenKind.LineContinuationToken) {
        return this._tokens[i];
      }
      i++;
    }
    return undefined;
  }

  public IsKeywordToken(kind: TokenKind): boolean {
    if (kind >= 503 && kind <= 525) return true; // In, Null, Between, Equal, Less, Greater, If, Then, Else...
    if (kind >= 550 && kind <= 565) return true; // Contains, Starting, Ending, Beginning, Begins, With, Like
    return false;
  }

  /**
   * Tokens that terminate prefix references and conditional sub-expressions cleanly.
   */
  public IsExpressionStopToken(kind: TokenKind): boolean {
    return (
      kind === TokenKind.AndToken ||
      kind === TokenKind.OrToken ||
      kind === TokenKind.NotToken ||
      kind === TokenKind.ExclamationToken ||
      kind === TokenKind.IfToken ||
      kind === TokenKind.ThenToken ||
      kind === TokenKind.ElseToken ||
      kind === TokenKind.InToken ||
      kind === TokenKind.BetweenToken ||
      kind === TokenKind.NullToken ||
      kind === TokenKind.EqualToken ||
      kind === TokenKind.EqualsKeywordToken ||
      kind === TokenKind.LessToken ||
      kind === TokenKind.LesserToken ||
      kind === TokenKind.GreaterToken ||
      kind === TokenKind.MoreToken ||
      kind === TokenKind.ThanToken ||
      (kind >= 550 && kind <= 565)
    );
  }

  /**
   * Checks whether a specific Token has a line break in its Leading or Trailing trivia.
   * @param token The Token to inspect.
   * @param trailing If true, checks the Trailing trivia; otherwise checks Leading.
   */
  public HasNewLine(token: Token, trailing: boolean): boolean {
    if (!token) return false;
    // Line continuations absorb newlines logically, so we act as if there is no newline
    if (token.Kind === TokenKind.LineContinuationToken) return false;

    // Checking for new lines in "Leading" and "Trailing" trivia
    const trivia = trailing ? token.Trailing : token.Leading;
    if (trivia) {
      for (let i = 0; i < trivia.length; i++) {
        const k = trivia[i].Kind;
        if (
          k === TokenKind.LineFeed ||
          k === TokenKind.CarriageReturn ||
          k === TokenKind.CarriageReturnLineFeed
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Peeks ahead in the token stream by the specified offset.
   * @param offset The number of tokens to look ahead (default is 1 for the next token).
   */
  public peek(offset: number = 1): Token {
    const peekIndex = this._currentTokenIndex + offset;
    if (peekIndex >= this._tokensLength) {
      return this._tokens[this._tokensLength - 1];
    }
    return this._tokens[peekIndex];
  }

  /**
   * Recovers from a parse error by consuming tokens until a synchronization boundary is reached.
   * Synchronization tokens include EOF, Start/End of Definition, and NewLines.
   */
  public sync(): void {
    if (this.isAtEnd()) return;

    const isSyncPoint = (token: Token) => {
      // If the token is the first token on a new line, it's a sync point
      // (Unless it's the very first token we are evaluating and we haven't moved yet... wait!
      // If the current token has a newline before it, it IS the start of a new line.)
      const prevHasNL = this.HasNewLine(this.PreviousToken, true);
      const currHasNL = this.HasNewLine(token, false);
      if (prevHasNL || currHasNL || this.PreviousToken?.Kind === TokenKind.Unknown) {
        return true;
      }
      if (token.Kind === TokenKind.OpenSquareBracketToken) {
        return true;
      }
      if (token.Kind === TokenKind.EndOfFileToken) {
        return true;
      }
      return false;
    };

    if (isSyncPoint(this.CurrentToken)) {
      return;
    }

    this.MoveToNextToken();

    while (!this.isAtEnd()) {
      if (isSyncPoint(this.CurrentToken)) {
        return;
      }
      this.MoveToNextToken();
    }
  }

  public createMissingToken(kind: TokenKind): Token {
    return new Token(kind, this.CurrentToken.Start, this.CurrentToken.Start, 0);
  }

  public createMissingIdentifier(): IdentifierNode {
    const t = this.createMissingToken(TokenKind.IdentifierToken);
    const ident = new IdentifierNode([t], "");
    ident.isIncomplete = true;
    return ident;
  }
}
