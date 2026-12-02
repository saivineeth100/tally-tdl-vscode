import {
  SyntaxKind,
  ExpressionNode,
  IdentifierNode,
  LiteralNode,
  EmptyNode,
  FunctionCallNode,
  ListNode,
  BinaryExpressionNode,
  UnaryExpressionNode,
  ConditionalExpressionNode,
  ComplexMethodReferenceNode,
  PathSpec,
  VariableReferenceNode,
  FieldReferenceNode,
  MethodReferenceNode,
  FormulaReferenceNode} from "../ast/ast";
import { Token } from "../lexer/token";
import { TokenKind } from "../lexer/tokenKind";

import { ParserState } from "./ParserState";

const MAX_EXPRESSION_DEPTH = 200;

/**
 * ExpressionsParser is responsible for parsing mathematical, logical, and string expressions.
 * It also handles the parsing of basic literals, function calls, and variable/formula references.
 * It acts as the foundational parsing layer directly above ParserState.
 */
export class ExpressionsParser extends ParserState {
  private _exprDepth: number = 0;

  protected ParseLiteral(): LiteralNode | undefined {
    if (
      (this.CurrentToken.Kind as TokenKind) === TokenKind.StringLiteralToken ||
      (this.CurrentToken.Kind as TokenKind) === TokenKind.NumberToken
    ) {
      return new LiteralNode(this.EatToken());
    }

    return undefined;
  }

  protected ParseExpressionIdentifier(stopAtOperators: boolean = false): IdentifierNode | undefined {
    return this.ParseIdentifierWithSpaces(true, false, true, stopAtOperators);
  }

  protected ParseExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    if (this._exprDepth >= MAX_EXPRESSION_DEPTH) {
      this.addError(
        `Maximum expression nesting depth (${MAX_EXPRESSION_DEPTH}) exceeded`,
        this.CurrentToken.Start,
        this.CurrentToken.Start + this.CurrentToken.Length,
        'TDL1005'
      );
      return undefined;
    }
    this._exprDepth++;
    try {
      return this.ParseConditionalExpression();
    } finally {
      this._exprDepth--;
    }
  }

  protected CheckNewLineBeforeCurrentToken(): boolean {
    if (this.PreviousToken?.Kind === TokenKind.LineContinuationToken) {
      return false;
    }
    return (
      (this.CurrentToken.Kind as TokenKind) === TokenKind.LineFeed ||
      (this.CurrentToken.Kind as TokenKind) === TokenKind.CarriageReturn ||
      (this.CurrentToken.Kind as TokenKind) === TokenKind.CarriageReturnLineFeed ||
      this.HasNewLine(this.PreviousToken, true) ||
      this.HasNewLine(this.CurrentToken, false)
    );
  }

  /**
   * Consumes any `+` line-continuation tokens and their following newline/space tokens
   * (matching tdlserver.dll's 0x180076FA0 logical-line folding inside expressions).
   */
  protected SkipLineContinuations(): boolean {
    let skipped = false;
    while (!this.isAtEnd()) {
      const k = this.CurrentToken.Kind as TokenKind;
      if (k === TokenKind.LineContinuationToken) {
        this.MoveToNextToken();
        skipped = true;
        while (!this.isAtEnd()) {
          const nk = this.CurrentToken.Kind as TokenKind;
          if (
            nk === TokenKind.LineFeed ||
            nk === TokenKind.CarriageReturn ||
            nk === TokenKind.CarriageReturnLineFeed ||
            nk === TokenKind.SpaceToken
          ) {
            this.MoveToNextToken();
          } else {
            break;
          }
        }
      } else {
        break;
      }
    }
    return skipped;
  }

  /**
   * Peeks past any `+` line-continuation tokens + newlines without advancing the cursor.
   * Used before binary/colon/closing operators so non-operator continuations (e.g. `If ... + \n Then`)
   * stay intact for ParseValues.
   */
  protected PeekTokenAfterContinuations(): { token: Token; hasContinuation: boolean } {
    let idx = this._currentTokenIndex;
    let hasContinuation = false;
    while (idx < this._tokensLength) {
      const k = this._tokens[idx].Kind as TokenKind;
      if (k === TokenKind.LineContinuationToken) {
        hasContinuation = true;
        idx++;
        while (idx < this._tokensLength) {
          const nk = this._tokens[idx].Kind as TokenKind;
          if (
            nk === TokenKind.LineFeed ||
            nk === TokenKind.CarriageReturn ||
            nk === TokenKind.CarriageReturnLineFeed ||
            nk === TokenKind.SpaceToken
          ) {
            idx++;
          } else {
            break;
          }
        }
      } else {
        break;
      }
    }
    const token = idx < this._tokensLength ? this._tokens[idx] : this._tokens[this._tokensLength - 1];
    return { token, hasContinuation };
  }

  protected ConsumeContinuationsIfMatches(predicate: (kind: TokenKind) => boolean): boolean {
    const { token, hasContinuation } = this.PeekTokenAfterContinuations();
    if (hasContinuation) {
      if (predicate(token.Kind as TokenKind)) {
        this.SkipLineContinuations();
        return true;
      }
      return false;
    }
    return !this.CheckNewLineBeforeCurrentToken() && predicate(this.CurrentToken.Kind as TokenKind);
  }

  /**
   * Parses `IF <condition> THEN <thenBranch> [ELSE <elseBranch>]` expressions.
   * Precedence hierarchy (lowest to highest, matching TDL doc 004):
   *   Conditional (IF..THEN..ELSE) < OR < AND < NOT / ! < Comparison & String < Add/Sub < Mul/Div < Primary
   */
  protected ParseConditionalExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    if ((this.CurrentToken.Kind as TokenKind) === TokenKind.IfToken) {
      const savedIndex = this._currentTokenIndex;
      const savedToken = this._currentToken;
      const prevStop = this._stopAtExpressionKeywords;
      this._stopAtExpressionKeywords = true;

      try {
        const ifTok = this.EatToken();
        this.SkipLineContinuations();

        const condition = this.ParseLogicalOrExpression();
        if (condition && this.ConsumeContinuationsIfMatches(k => k === TokenKind.ThenToken)) {
          this.EatToken(); // Eat THEN
          this.SkipLineContinuations();

          const thenBranch = this.ParseConditionalExpression();
          if (thenBranch) {
            let elseBranch: ExpressionNode | LiteralNode | IdentifierNode | undefined;
            if (this.ConsumeContinuationsIfMatches(k => k === TokenKind.ElseToken)) {
              this.EatToken(); // Eat ELSE
              this.SkipLineContinuations();
              elseBranch = this.ParseConditionalExpression();
            }

            const end = elseBranch ? elseBranch.end : thenBranch.end;
            return new ConditionalExpressionNode(ifTok.Start, end, condition, thenBranch, elseBranch);
          }
        }
      } finally {
        this._stopAtExpressionKeywords = prevStop;
      }

      // Not a well-formed IF..THEN expression -> backtrack cleanly
      this._currentTokenIndex = savedIndex;
      this._currentToken = savedToken;
    }

    return this.ParseLogicalOrExpression();
  }

  protected ParseLogicalOrExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    let left = this.ParseLogicalAndExpression();

    while (left && this.ConsumeContinuationsIfMatches(k => k === TokenKind.OrToken)) {
      const op = this.EatToken();
      this.SkipLineContinuations();

      const right = this.ParseLogicalAndExpression();
      if (!right) break;

      left = new BinaryExpressionNode(left.start, right.end, left, op, right);
    }

    return left;
  }

  protected ParseLogicalAndExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    let left = this.ParseLogicalNotExpression();

    while (left && this.ConsumeContinuationsIfMatches(k => k === TokenKind.AndToken)) {
      const op = this.EatToken();
      this.SkipLineContinuations();

      const right = this.ParseLogicalNotExpression();
      if (!right) break;

      left = new BinaryExpressionNode(left.start, right.end, left, op, right);
    }

    return left;
  }

  protected ParseLogicalNotExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    const k = this.CurrentToken.Kind as TokenKind;
    if (k === TokenKind.NotToken || k === TokenKind.ExclamationToken) {
      const op = this.EatToken();
      this.SkipLineContinuations();

      const right = this.ParseLogicalNotExpression();
      if (right) {
        return new UnaryExpressionNode(op.Start, right.end, op, right);
      }

      return undefined;
    }

    return this.ParseComparisonAndStringExpression();
  }

  protected IsComparisonOrStringStart(kind: TokenKind): boolean {
    if (
      kind === TokenKind.EqualsToken ||
      kind === TokenKind.LessThanToken ||
      kind === TokenKind.GreaterThanToken ||
      kind === TokenKind.LessThanEqualsToken ||
      kind === TokenKind.GreaterThanEqualsToken ||
      kind === TokenKind.NotEqualsToken ||
      kind === TokenKind.InToken ||
      kind === TokenKind.BetweenToken ||
      kind === TokenKind.NullToken ||
      kind === TokenKind.EqualToken ||
      kind === TokenKind.EqualsKeywordToken ||
      kind === TokenKind.ContainsToken ||
      kind === TokenKind.ContainingToken ||
      kind === TokenKind.StartingToken ||
      kind === TokenKind.StartingWithToken ||
      kind === TokenKind.EndingToken ||
      kind === TokenKind.EndingWithToken ||
      kind === TokenKind.BeginningToken ||
      kind === TokenKind.BeginsToken ||
      kind === TokenKind.BeginningWithToken ||
      kind === TokenKind.LikeToken
    ) {
      return true;
    }
    if (
      kind === TokenKind.LessToken ||
      kind === TokenKind.LesserToken ||
      kind === TokenKind.GreaterToken ||
      kind === TokenKind.MoreToken
    ) {
      const next = this.PeekNextToken();
      return next?.Kind === TokenKind.ThanToken;
    }
    return false;
  }

  protected ConsumeCompoundOperatorToken(): Token {
    const first = this.EatToken();
    const firstOrigText = first.Text;
    const firstKind = first.Kind as TokenKind;

    // Compound string prefix operators: Starting With / Ending With / Beginning With / Begins With
    if (
      firstKind === TokenKind.StartingToken ||
      firstKind === TokenKind.EndingToken ||
      firstKind === TokenKind.BeginningToken ||
      firstKind === TokenKind.BeginsToken
    ) {
      const next = this.CurrentToken;
      if (next && (next.Kind === TokenKind.WithToken || next.Text.toUpperCase() === "WITH")) {
        const withTok = this.EatToken();
        const combinedKind =
          firstKind === TokenKind.StartingToken
            ? TokenKind.StartingWithToken
            : firstKind === TokenKind.EndingToken
              ? TokenKind.EndingWithToken
              : TokenKind.BeginningWithToken;
        const composite = new Token(
          combinedKind,
          first.FullStart,
          first.Start,
          withTok.Start + withTok.Length - first.Start
        );
        composite.Text = `${firstOrigText} ${withTok.Text}`;
        composite.Trailing = withTok.Trailing;
        return composite;
      }
      return first;
    }

    // Compound word comparison operators: Less Than / Lesser Than / Greater Than / More Than
    if (
      firstKind === TokenKind.LessToken ||
      firstKind === TokenKind.LesserToken ||
      firstKind === TokenKind.GreaterToken ||
      firstKind === TokenKind.MoreToken
    ) {
      const next = this.CurrentToken;
      if (next && next.Kind === TokenKind.ThanToken) {
        const thanTok = this.EatToken();
        const combinedKind =
          firstKind === TokenKind.LessToken || firstKind === TokenKind.LesserToken
            ? TokenKind.LessThanToken
            : TokenKind.GreaterThanToken;
        const composite = new Token(
          combinedKind,
          first.FullStart,
          first.Start,
          thanTok.Start + thanTok.Length - first.Start
        );
        composite.Text = `${firstOrigText} ${thanTok.Text}`;
        composite.Trailing = thanTok.Trailing;
        return composite;
      }
      return first;
    }

    if (firstKind === TokenKind.EqualToken || firstKind === TokenKind.EqualsKeywordToken) {
      const normalized = new Token(TokenKind.EqualsToken, first.FullStart, first.Start, first.Length);
      normalized.Text = firstOrigText;
      normalized.Trailing = first.Trailing;
      return normalized;
    }

    return first;
  }

  protected ParseComparisonAndStringExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    let left = this.ParseArithmeticAddSubExpression();

    while (left && this.ConsumeContinuationsIfMatches(k => this.IsComparisonOrStringStart(k))) {
      const op = this.ConsumeCompoundOperatorToken();

      // Postfix Null check: e.g. `#Field Null` or `$$Method Null`
      if (op.Kind === TokenKind.NullToken) {
        left = new UnaryExpressionNode(left.start, op.Start + op.Length, op, left);
        continue;
      }

      this.SkipLineContinuations();

      // `IN (v1, v2, ...)` parenthesized value list
      if (op.Kind === TokenKind.InToken && (this.CurrentToken.Kind as TokenKind) === TokenKind.OpenParenToken) {
        this.EatToken(); // Eat (
        const items: (ExpressionNode | LiteralNode | IdentifierNode)[] = [];
        const prevInColon = this._inColonArgList;
        this._inColonArgList = false;

        try {
          while (!this.isAtEnd() && (this.CurrentToken.Kind as TokenKind) !== TokenKind.CloseParenToken) {
            this.SkipLineContinuations();
            const item = this.ParseConditionalExpression() || this.ParseLiteral() || this.ParseExpressionIdentifier();
            if (item) {
              items.push(item);
            }
            this.SkipLineContinuations();
            if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CommaToken) {
              this.EatToken();
            } else if ((this.CurrentToken.Kind as TokenKind) !== TokenKind.CloseParenToken) {
              break;
            }
          }
          let listEnd = this.PreviousToken.Start + this.PreviousToken.Length;
          if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CloseParenToken) {
            listEnd = this.CurrentToken.Start + 1;
            this.EatToken();
          }
          const listStart = items.length > 0 ? items[0].start : op.Start + op.Length;
          const right = items.length > 0 ? new ListNode(listStart, listEnd, items) : new ListNode(listStart, listEnd, []);
          left = new BinaryExpressionNode(left.start, listEnd, left, op, right);
        } finally {
          this._inColonArgList = prevInColon;
        }
        continue;
      }

      // `BETWEEN <low> AND <high>`
      if (op.Kind === TokenKind.BetweenToken) {
        const low = this.ParseArithmeticAddSubExpression();
        if (!low) break;

        if (this.ConsumeContinuationsIfMatches(k => k === TokenKind.AndToken)) {
          const andTok = this.EatToken();
          this.SkipLineContinuations();
          const high = this.ParseArithmeticAddSubExpression();
          if (high) {
            const rangeNode = new BinaryExpressionNode(low.start, high.end, low, andTok, high);
            left = new BinaryExpressionNode(left.start, high.end, left, op, rangeNode);
            continue;
          }
        }
        left = new BinaryExpressionNode(left.start, low.end, left, op, low);
        continue;
      }

      const right = this.ParseArithmeticAddSubExpression();
      if (!right) break;

      left = new BinaryExpressionNode(left.start, right.end, left, op, right);
    }

    return left;
  }

  protected ParseArithmeticAddSubExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    let left = this.ParseArithmeticMulDivExpression();

    while (
      left &&
      this.ConsumeContinuationsIfMatches(k => k === TokenKind.PlusToken || k === TokenKind.MinusToken)
    ) {
      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.PlusToken) {
        const hasNewline =
          this.HasNewLine(this.PreviousToken, true) ||
          this.HasNewLine(this.CurrentToken, false) ||
          this.HasNewLine(this.CurrentToken, true);

        if (hasNewline) {
          break;
        }
      }

      const op = this.EatToken();
      this.SkipLineContinuations();

      const right = this.ParseArithmeticMulDivExpression();
      if (!right) break;

      left = new BinaryExpressionNode(left.start, right.end, left, op, right);
    }

    return left;
  }

  protected ParseArithmeticMulDivExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    let left = this.ParsePrimaryExpression();

    while (
      left &&
      this.ConsumeContinuationsIfMatches(
        k => k === TokenKind.AsteriskToken || k === TokenKind.DivisionToken || k === TokenKind.PercentToken
      )
    ) {
      const op = this.EatToken();
      if (op.Kind === TokenKind.PercentToken && this.CheckNewLineBeforeCurrentToken()) {
        // Trailing percentage dimension modifier, e.g. `Height : Grow 25%` or `Width : 25%`
        left = new UnaryExpressionNode(left.start, op.Start + op.Length, op, left);
        continue;
      }

      this.SkipLineContinuations();

      const right = this.ParsePrimaryExpression();
      if (!right) {
        if (op.Kind === TokenKind.PercentToken) {
          left = new UnaryExpressionNode(left.start, op.Start + op.Length, op, left);
          continue;
        }
        break;
      }

      left = new BinaryExpressionNode(left.start, right.end, left, op, right);
    }

    return left;
  }

  protected isAtLineBreak(): boolean {
    const k = this.CurrentToken.Kind as TokenKind;
    return (
      k === TokenKind.LineFeed ||
      k === TokenKind.CarriageReturn ||
      k === TokenKind.CarriageReturnLineFeed ||
      k === TokenKind.EndOfFileToken ||
      this.HasNewLine(this.PreviousToken, true) ||
      this.HasNewLine(this.CurrentToken, false)
    );
  }

  protected ParseDottedSubscript(): { indexExpr: any; conditionExpr: any } {
    this.EatToken(); // Eat [
    const prevInColon = this._inColonArgList;
    this._inColonArgList = false;

    let indexExpr = undefined;
    let conditionExpr = undefined;

    try {
      if (
        (this.CurrentToken.Kind as TokenKind) !== TokenKind.CommaToken &&
        (this.CurrentToken.Kind as TokenKind) !== TokenKind.CloseSquareBracketToken
      ) {
        indexExpr =
          this.ParseExpression() ||
          this.ParseLiteral() ||
          this.ParseExpressionIdentifier();
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CommaToken) {
        this.EatToken(); // Eat ,
        conditionExpr =
          this.ParseExpression() ||
          this.ParseLiteral() ||
          this.ParseExpressionIdentifier();
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CloseSquareBracketToken) {
        this.EatToken(); // Eat ]
      }
    } finally {
      this._inColonArgList = prevInColon;
    }

    return { indexExpr, conditionExpr };
  }

  protected ParseDottedObjectPath(
    start: number,
    typeNode: IdentifierNode,
    idNode: any
  ): ComplexMethodReferenceNode {
    const pathSpecs: PathSpec[] = [];
    let methodName: IdentifierNode | undefined;

    while (!this.isAtEnd()) {
      const prevEnd = this.PreviousToken.Start + this.PreviousToken.Length;

      if (
        pathSpecs.length === 0 &&
        !methodName &&
        (this.CurrentToken.Kind as TokenKind) === TokenKind.OpenSquareBracketToken &&
        prevEnd === this.CurrentToken.Start
      ) {
        const { indexExpr, conditionExpr } = this.ParseDottedSubscript();
        pathSpecs.push({
          collectionName: typeNode,
          index: indexExpr,
          condition: conditionExpr,
        });
        continue;
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.DotToken) {
        if (prevEnd !== this.CurrentToken.Start) break;

        this.EatToken(); // Eat .
        if (this.isAtLineBreak()) break;

        let ident: IdentifierNode | undefined;
        if (
          (this.CurrentToken.Kind as TokenKind) === TokenKind.AsteriskToken ||
          this.CurrentToken.Text === '?'
        ) {
          const wildTok = this.EatToken();
          ident = new IdentifierNode([wildTok], wildTok.Text);
        } else {
          ident = this.ParseIdentifierWithSpaces(false, false, false, true);
        }
        if (!ident) break;

        if ((this.CurrentToken.Kind as TokenKind) === TokenKind.OpenSquareBracketToken) {
          // Don't swallow unrelated brackets (e.g., next definition)
          if (ident.end !== this.CurrentToken.Start) {
            methodName = ident;
            break;
          }

          const { indexExpr, conditionExpr } = this.ParseDottedSubscript();
          pathSpecs.push({
            collectionName: ident,
            index: indexExpr,
            condition: conditionExpr,
          });
        } else {
          if ((this.CurrentToken.Kind as TokenKind) === TokenKind.DotToken) {
            pathSpecs.push({ collectionName: ident });
          } else {
            methodName = ident;
            break;
          }
        }
      } else {
        break;
      }
    }

    const endPos = this.PreviousToken.Start + this.PreviousToken.Length;
    const node = new ComplexMethodReferenceNode(
      start,
      endPos,
      { type: typeNode, identifier: idNode },
      methodName,
    );
    node.pathSpecs = pathSpecs;
    return node;
  }

  protected ParseReferenceFormula(): any | undefined {
    const expr =
      this.ParseExpression() ||
      this.ParseLiteral() ||
      this.ParseExpressionIdentifier();
    
    if (!expr) return undefined;

    if ((this.CurrentToken.Kind as TokenKind) === TokenKind.ColonToken) {
      const savedIndex = this._currentTokenIndex;
      this.EatToken(); // Eat :

      const chainedObjectName = this.ParseIdentifierWithSpaces();
      if (chainedObjectName) {
        const chainedNode = new MethodReferenceNode(expr.start, chainedObjectName.end, expr as any);
        chainedNode.objectName = chainedObjectName;

        if ((this.CurrentToken.Kind as TokenKind) === TokenKind.ColonToken) {
          this.EatToken(); // Eat :
          chainedNode.formula = this.ParseReferenceFormula();
          if (chainedNode.formula) {
            chainedNode.end = chainedNode.formula.end;
          }
        }
        return chainedNode;
      } else {
        this._currentTokenIndex = savedIndex;
      }
    }

    return expr;
  }

  /**
   * Parses `$Method`, `$.*`, `_$Method`, `__$Method`, or `$(Type, Id).Path` references.
   */
  protected ParseMethodReference(start: number, ancestorDepth?: number): MethodReferenceNode | ComplexMethodReferenceNode | undefined {
    const next = this.PeekNextToken();
    let parsedNode: MethodReferenceNode | ComplexMethodReferenceNode | undefined;

    if (next && next.Kind === TokenKind.OpenParenToken) {
      // Complex method: $(Type, Id).Collection[index, condition].Method
      this.EatToken(); // Eat $
      this.EatToken(); // Eat (

      const prevInColon = this._inColonArgList;
      this._inColonArgList = false;
      let typeNode: IdentifierNode | undefined;
      let idNode: ExpressionNode | LiteralNode | IdentifierNode | undefined = undefined;

      try {
        this.SkipLineContinuations();
        typeNode = this.ParseIdentifierWithSpaces();

        this.SkipLineContinuations();
        if (typeNode && (this.CurrentToken.Kind as TokenKind) === TokenKind.CommaToken) {
          this.EatToken(); // Eat ,
          this.SkipLineContinuations();
          idNode =
            this.ParseExpression() ||
            this.ParseLiteral() ||
            this.ParseExpressionIdentifier();
        }

        this.SkipLineContinuations();
        if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CloseParenToken) {
          this.EatToken(); // Eat )
        }
      } finally {
        this._inColonArgList = prevInColon;
      }

      if (typeNode) {
        parsedNode = this.ParseDottedObjectPath(start, typeNode, idNode);
      }
    } else if (next && (this.IsIdentifierToken(next.Kind) || next.Kind === TokenKind.DotToken)) {
      this.EatToken(); // Eat $

      // Support relative object dot prefixes: $.Method, $..Method, $...Method, $.*
      let relativeDepth = 0;
      while ((this.CurrentToken.Kind as TokenKind) === TokenKind.DotToken) {
        this.EatToken();
        relativeDepth++;
      }

      let isWildcard = false;
      let methodName: IdentifierNode | undefined;
      if (relativeDepth > 0 && (this.CurrentToken.Kind as TokenKind) === TokenKind.AsteriskToken) {
        const starTok = this.EatToken();
        methodName = new IdentifierNode([starTok], starTok.Text);
        isWildcard = true;
      } else {
        methodName = this.ParseIdentifierWithSpaces(false, false, false, true);
      }

      if (methodName) {
        const pathSpecs: PathSpec[] = [];

        while (!this.isAtEnd()) {
          const prevEnd = this.PreviousToken.Start + this.PreviousToken.Length;

          if ((this.CurrentToken.Kind as TokenKind) === TokenKind.OpenSquareBracketToken) {
            if (prevEnd !== this.CurrentToken.Start) break;

            const { indexExpr, conditionExpr } = this.ParseDottedSubscript();

            if (methodName) {
              pathSpecs.push({
                collectionName: methodName,
                index: indexExpr,
                condition: conditionExpr
              });
            }
            methodName = undefined;
          } else if ((this.CurrentToken.Kind as TokenKind) === TokenKind.DotToken) {
            if (prevEnd !== this.CurrentToken.Start) break;

            this.EatToken(); // Eat .
            let ident: IdentifierNode | undefined;
            if ((this.CurrentToken.Kind as TokenKind) === TokenKind.AsteriskToken) {
              const starTok = this.EatToken();
              ident = new IdentifierNode([starTok], starTok.Text);
              isWildcard = true;
            } else {
              ident = this.ParseIdentifierWithSpaces(false, false, false, true);
            }
            if (!ident) break;

            if (methodName) {
              pathSpecs.push({ collectionName: methodName });
            }

            methodName = ident;
            if (isWildcard) break;
          } else {
            break;
          }
        }

        if (!methodName) methodName = this.createMissingIdentifier();
        parsedNode = new MethodReferenceNode(start, methodName.end, methodName);
        if (pathSpecs.length > 0) parsedNode.pathSpecs = pathSpecs;
        if (relativeDepth > 0) parsedNode.relativeDepth = relativeDepth;
        if (ancestorDepth !== undefined && ancestorDepth > 0) parsedNode.ancestorDepth = ancestorDepth;
        if (isWildcard) parsedNode.isWildcard = true;
      }
    }

    if (parsedNode) {
      // Only consume :ObjectName[:Formula] when NOT inside an outer $$Func:... colon-arg list.
      if (
        !this._inColonArgList &&
        !this.CheckNewLineBeforeCurrentToken() &&
        (this.CurrentToken.Kind as TokenKind) === TokenKind.ColonToken
      ) {
        const savedIndex = this._currentTokenIndex;
        this.EatToken(); // Eat :

        const objectName = this.ParseIdentifierWithSpaces(false, false, false, true);
        if (objectName) {
          (parsedNode as MethodReferenceNode).objectName = objectName;
          parsedNode.end = objectName.end;

          if (
            !this.CheckNewLineBeforeCurrentToken() &&
            (this.CurrentToken.Kind as TokenKind) === TokenKind.ColonToken
          ) {
            this.EatToken(); // Eat :
            (parsedNode as MethodReferenceNode).formula = this.ParseReferenceFormula();
            if ((parsedNode as MethodReferenceNode).formula) {
              parsedNode.end = (parsedNode as MethodReferenceNode).formula!.end;
            }
          }
        } else {
          this._currentTokenIndex = savedIndex;
        }
      }
      return parsedNode;
    }

    return undefined;
  }

  protected ParsePrimaryExpression(): ExpressionNode | LiteralNode | IdentifierNode | undefined {
    const start = this.CurrentToken.Start;
    const currentToken = this.CurrentToken;
    const kind = currentToken.Kind;

    switch (kind) {
      // Backtracked `IF` without `THEN`: emit plain identifier instead of re-entering ParseConditionalExpression
      case TokenKind.IfToken: {
        const tok = this.EatToken();
        return new IdentifierNode([tok], tok.Text);
      }

      // Unary Minus
      case TokenKind.MinusToken: {
        const op = this.EatToken();
        const right = this.ParsePrimaryExpression();
        if (right) return new UnaryExpressionNode(op.Start, right.end, op, right);
        return undefined;
      }

      // Unary Plus
      case TokenKind.PlusToken: {
        const op = this.EatToken();
        const right = this.ParsePrimaryExpression();
        if (right) return new UnaryExpressionNode(op.Start, right.end, op, right);
        return undefined;
      }

      // Parenthesized Expression or Object Context
      case TokenKind.OpenParenToken: {
        const openParenToken = this.EatToken(); // Eat (
        const prevInColon = this._inColonArgList;
        this._inColonArgList = false;

        let expr1: any;
        let expr2: any;
        let isCommaContext = false;

        try {
          this.SkipLineContinuations();
          expr1 =
            this.ParseExpression() ||
            this.ParseLiteral() ||
            this.ParseExpressionIdentifier();

          this.SkipLineContinuations();
          let tokenAfterExpr1 = this.FetchCurrentToken();
          if (tokenAfterExpr1.Kind === TokenKind.CommaToken) {
            isCommaContext = true;
            this.EatToken(); // Eat ,
            this.SkipLineContinuations();

            expr2 =
              this.ParseExpression() ||
              this.ParseLiteral() ||
              this.ParseExpressionIdentifier();

            this.SkipLineContinuations();
            let tokenAfterExpr2 = this.FetchCurrentToken();
            if (tokenAfterExpr2.Kind === TokenKind.CloseParenToken) {
              this.EatToken(); // Eat )
            }
          } else {
            if (tokenAfterExpr1.Kind === TokenKind.CloseParenToken) {
              this.EatToken(); // Eat )
            }
          }
        } finally {
          this._inColonArgList = prevInColon;
        }

        if (isCommaContext) {
          // Object Context: (Type, Id).Collection[Index, Condition].Method
          const tokenAfterClose = this.FetchCurrentToken();
          const closePrevEnd = this.PreviousToken ? this.PreviousToken.Start + this.PreviousToken.Length : -1;
          if (
            expr1 &&
            expr1.kind === SyntaxKind.Identifier &&
            closePrevEnd === tokenAfterClose.Start &&
            !this.isAtLineBreak() &&
            (tokenAfterClose.Kind === TokenKind.DotToken ||
              tokenAfterClose.Kind === TokenKind.OpenSquareBracketToken)
          ) {
            return this.ParseDottedObjectPath(openParenToken.Start, expr1 as IdentifierNode, expr2);
          }

          // Fallback for standalone (Type, Id) without dotted path
          const endPos = this.PreviousToken
            ? this.PreviousToken.Start + this.PreviousToken.Text.length
            : this.CurrentToken.Start;
          const text = this._text.substring(openParenToken.Start, endPos);
          const tokens = this._tokens.filter(t => t.Start >= openParenToken.Start && t.Start < endPos);
          return new IdentifierNode(tokens, text);
        } else {
          const tokenAfterParen = this.FetchCurrentToken();
          const parenPrevEnd = this.PreviousToken ? this.PreviousToken.Start + this.PreviousToken.Length : -1;
          if (
            parenPrevEnd === tokenAfterParen.Start &&
            !this.isAtLineBreak() &&
            (tokenAfterParen.Kind === TokenKind.DotToken ||
              tokenAfterParen.Kind === TokenKind.OpenSquareBracketToken)
          ) {
             let pathText = "";
             const pathTokens: any[] = [];
             
             let loopToken2 = this.FetchCurrentToken();
             while (
               !this.HasNewLine(loopToken2, false) &&
               (this.IsIdentifierToken(loopToken2.Kind) ||
               loopToken2.Kind === TokenKind.DotToken ||
               loopToken2.Kind === TokenKind.OpenSquareBracketToken ||
               loopToken2.Kind === TokenKind.CloseSquareBracketToken ||
               loopToken2.Kind === TokenKind.SpaceToken)
             ) {
               pathText += this.CurrentToken.Text;
               pathTokens.push(this.EatToken());
               loopToken2 = this.FetchCurrentToken();
             }
             const endPos = pathTokens.length > 0 
               ? pathTokens[pathTokens.length - 1].Start + pathTokens[pathTokens.length - 1].Text.length
               : (this.PreviousToken ? this.PreviousToken.Start + this.PreviousToken.Text.length : this.CurrentToken.Start);
             const text = this._text.substring(openParenToken.Start, endPos);
             const tokens = this._tokens.filter(t => t.Start >= openParenToken.Start && t.Start < endPos);
             
             return new IdentifierNode(tokens, text);
          }

          if (
            expr1 &&
            (expr1.kind === SyntaxKind.FunctionCall ||
              expr1.kind === SyntaxKind.MethodReference)
          ) {
            Object.defineProperty(expr1, 'isParenthesized', {
              value: true,
              enumerable: false,
              writable: true,
              configurable: true
            });
          }

          return expr1;
        }
      }

      // Function Call $$Func:Arg:Arg or $$Func(expr):arg2:arg3
      case TokenKind.DoubleDollarToken: {
        const next = this.PeekNextToken();

        if (next && (this.IsIdentifierToken(next.Kind) || next.Kind === TokenKind.DotToken)) {
          this.EatToken(); // Eat $$

          const funcName = this.ParseIdentifierWithSpaces(false, false, true, true);

          if (funcName) {
            const funcNode = new FunctionCallNode(start, funcName.end, funcName);

            // Check for parenthesized call syntax: $$Func(Arg1, Arg2)
            if ((this.CurrentToken.Kind as TokenKind) === TokenKind.OpenParenToken) {
              Object.defineProperty(funcNode, 'isParenCall', {
                value: true,
                enumerable: false,
                writable: true,
                configurable: true
              });
              this.EatToken(); // Eat (
              const prevInColon = this._inColonArgList;
              this._inColonArgList = false;

              try {
                while (
                  (this.CurrentToken.Kind as TokenKind) !== TokenKind.CloseParenToken &&
                  (this.CurrentToken.Kind as TokenKind) !== TokenKind.EndOfFileToken
                ) {
                  const arg =
                    this.ParseExpression() ||
                    this.ParseLiteral() ||
                    this.ParseExpressionIdentifier(true);

                  if (arg) {
                    funcNode.arguments.push(arg);
                  }

                  if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CommaToken) {
                    this.EatToken(); // Eat ,
                  } else if ((this.CurrentToken.Kind as TokenKind) !== TokenKind.CloseParenToken) {
                    break;
                  }
                }

                if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CloseParenToken) {
                  funcNode.end = this.CurrentToken.Start + 1;
                  this.EatToken(); // Eat )
                }
              } finally {
                this._inColonArgList = prevInColon;
              }
            }

            // Collect subsequent colon arguments (supports both `$$Func:arg1:arg2` and `$$Func(arg1):arg2:arg3`)
            if (
              !this._inColonArgList &&
              this.ConsumeContinuationsIfMatches(k => k === TokenKind.ColonToken)
            ) {
              const prevInColon = this._inColonArgList;
              this._inColonArgList = true;

              try {
                while (this.ConsumeContinuationsIfMatches(k => k === TokenKind.ColonToken)) {
                  const colonIdx = this._currentTokenIndex;
                  const colonTok = this.EatToken(); // Eat :
                  this.SkipLineContinuations();

                  const arg =
                    (this.CurrentToken.Kind as TokenKind) === TokenKind.IfToken
                      ? this.ParseConditionalExpression()
                      : (
                          this.ParsePrimaryExpression() ||
                          this.ParseLiteral() ||
                          this.ParseExpressionIdentifier(true)
                        );

                  if (arg) {
                    funcNode.arguments.push(arg);
                    funcNode.end = arg.end;
                  } else {
                    if ((this.CurrentToken.Kind as TokenKind) === TokenKind.ColonToken) {
                      funcNode.arguments.push(new EmptyNode(colonTok.Start + 1));
                      continue;
                    }
                    // Restore unconsumed ':' so outer ParseValues sees the separator
                    this._currentTokenIndex = colonIdx;
                    this._currentToken = null;
                    break;
                  }
                }
              } finally {
                this._inColonArgList = prevInColon;
              }
            }

            return funcNode;
          }
        }
        break;
      }

      // Variable ##Var
      case TokenKind.DoubleHashToken: {
        const next = this.PeekNextToken();

        if (next && (this.IsIdentifierToken(next.Kind) || next.Kind === TokenKind.DotToken)) {
          this.EatToken();
          const varName = this.ParseIdentifierWithSpaces(true, false, true, true);
          if (varName) return new VariableReferenceNode(start, varName.end, varName);
        }
        break;
      }

      // Field #
      case TokenKind.HashToken: {
        const next = this.PeekNextToken();

        if (next && (this.IsIdentifierToken(next.Kind) || next.Kind === TokenKind.DotToken)) {
          this.EatToken();
          const fieldName = this.ParseIdentifierWithSpaces(true, false, true, true);
          if (fieldName) return new FieldReferenceNode(start, fieldName.end, fieldName);
        }
        break;
      }

      // Method $
      case TokenKind.DollarToken: {
        const methodRef = this.ParseMethodReference(start);
        if (methodRef) return methodRef;
        break;
      }

      // Formula @ or @@
      case TokenKind.AtTheRateToken:
      case TokenKind.DoubleAtTheRateToken: {
        const next = this.PeekNextToken();
        const isGlobal = kind === TokenKind.DoubleAtTheRateToken;

        if (next && (this.IsIdentifierToken(next.Kind) || next.Kind === TokenKind.DotToken)) {
          this.EatToken();
          const formulaName = this.ParseIdentifierWithSpaces(true, false, true, true);
          if (formulaName) {
            return new FormulaReferenceNode(start, formulaName.end, formulaName, isGlobal);
          }
        } else {
          this.EatToken();
          const emptyIdent = this.createMissingIdentifier();
          return new FormulaReferenceNode(start, start + (isGlobal ? 2 : 1), emptyIdent, isGlobal);
        }
        break;
      }

      // Literal String / Number / Null (do NOT enter multi-word identifier lookahead!)
      case TokenKind.StringLiteralToken:
      case TokenKind.NumberToken:
      case TokenKind.NullToken: {
        return new LiteralNode(this.EatToken());
      }

      // Boolean Literals (may start multi-word identifier like `On Form Accept Modify Object`, unless stopped at operator)
      case TokenKind.TrueToken:
      case TokenKind.FalseToken:
      case TokenKind.YesToken:
      case TokenKind.NoToken:
      case TokenKind.OnToken:
      case TokenKind.OffToken: {
        const nextTok = this.PeekNextToken();
        if (
          nextTok &&
          !this._stopAtExpressionKeywords &&
          !this.HasNewLine(this.CurrentToken, true) &&
          !this.HasNewLine(nextTok, false) &&
          this.IsIdentifierToken(nextTok.Kind) &&
          !this.IsExpressionStopToken(nextTok.Kind)
        ) {
          return this.ParseIdentifierWithSpaces(true);
        }
        return new LiteralNode(this.EatToken());
      }

      // Identifier (or ancestor method `_$Method` / `__$Method`)
      default: {
        if (
          kind === TokenKind.IdentifierToken &&
          /^_+$/.test(currentToken.Text)
        ) {
          const nextTok = this.PeekNextToken();
          if (
            nextTok &&
            nextTok.Kind === TokenKind.DollarToken &&
            nextTok.Start === currentToken.Start + currentToken.Length
          ) {
            const underscoreTok = this.EatToken();
            const methodRef = this.ParseMethodReference(start, underscoreTok.Text.length);
            if (methodRef) return methodRef;
            return new IdentifierNode([underscoreTok], underscoreTok.Text);
          }
        }
        if (this.IsIdentifierToken(kind) || kind === TokenKind.DotToken) {
          return this.ParseIdentifierWithSpaces(true, false, true, this._stopAtExpressionKeywords);
        }
        return undefined;
      }
    }

    return undefined;
  }

  protected ExpectIdentifierAndRecover(allowBrackets: boolean = false, allowKeywords: boolean = false, errorMessage: string): IdentifierNode {
    const ident = this.ParseIdentifierWithSpaces(allowBrackets, allowKeywords);
    if (ident) return ident;

    this.addError(errorMessage, this.CurrentToken.Start, this.CurrentToken.Start);
    return this.createMissingIdentifier();
  }

  protected ParseIdentifierWithSpaces(
    allowBrackets: boolean = false,
    allowKeywords: boolean = false,
    allowDots: boolean = true,
    stopAtOperators: boolean = false
  ): IdentifierNode | undefined {
    const identifierTokens: Token[] = [];
    let text = "";
    let bracketDepth = 0;

    while (!this.isAtEnd()) {
      // Don't break on newline if we are inside brackets
      if (
        this.HasNewLine(this.PreviousToken, true) ||
        this.HasNewLine(this.CurrentToken, false)
      ) {
        if (identifierTokens.length > 0 && bracketDepth === 0) break;
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.SpaceToken) {
        if (identifierTokens.length > 0) {
          const hasSpace =
            this.HasSpace(this.PreviousToken, true) ||
            this.HasSpace(this.CurrentToken, false);

          if (hasSpace) text += " ";
        }
        this.MoveToNextToken();
        continue;
      }

      let isBracket = false;
      if (allowBrackets) {
        if (
          (this.CurrentToken.Kind as TokenKind) === TokenKind.OpenSquareBracketToken ||
          (this.CurrentToken.Kind as TokenKind) === TokenKind.OpenParenToken
        ) {
          bracketDepth++;
          isBracket = true;
        } else if (
          (this.CurrentToken.Kind as TokenKind) === TokenKind.CloseSquareBracketToken ||
          (this.CurrentToken.Kind as TokenKind) === TokenKind.CloseParenToken
        ) {
          if (bracketDepth > 0) {
            bracketDepth--;
            isBracket = true;
          } else {
            break;
          }
        }
      }

      // If we are inside brackets, or we just processed a closing bracket, consume the token
      if (bracketDepth > 0 || isBracket) {
        if (identifierTokens.length > 0 && !isBracket && bracketDepth > 0) {
          const hasSpace =
            this.HasSpace(this.PreviousToken, true) ||
            this.HasSpace(this.CurrentToken, false);
          if (hasSpace && text[text.length - 1] !== " ") text += " ";
        }

        identifierTokens.push(this.CurrentToken);
        text += this.CurrentToken.Text;
        this.MoveToNextToken();
        continue;
      }

      const currentKind = this.CurrentToken.Kind as TokenKind;
      if (!allowKeywords && stopAtOperators && this.IsExpressionStopToken(currentKind)) {
        break;
      }
      if (
        !allowKeywords &&
        currentKind === TokenKind.InToken &&
        identifierTokens.length > 0 &&
        this.PeekNextNonSpaceToken()?.Kind === TokenKind.OpenParenToken
      ) {
        break;
      }

      if (
        this.IsIdentifierToken(currentKind) ||
        (allowDots && currentKind === TokenKind.DotToken) ||
        (allowDots && currentKind === TokenKind.AsteriskToken && this.PreviousToken.Kind === TokenKind.DotToken) ||
        (allowKeywords && this.IsKeywordToken(currentKind))
      ) {
        if (identifierTokens.length > 0) {
          const hasSpace =
            this.HasSpace(this.PreviousToken, true) ||
            this.HasSpace(this.CurrentToken, false);

          if (hasSpace && text[text.length - 1] !== " ") text += " ";
        }

        identifierTokens.push(this.CurrentToken);
        text += this.CurrentToken.Text;
        this.MoveToNextToken();
        continue;
      }

      break;
    }

    if (identifierTokens.length > 0) {
      return new IdentifierNode(identifierTokens, text);
    }

    return undefined;
  }

  protected ParseFileNameWithSpaces(): IdentifierNode | undefined {
    const identifierTokens: Token[] = [];

    let text = "";

    while (!this.isAtEnd()) {
      if (
        this.HasNewLine(this.PreviousToken, true) ||
        this.HasNewLine(this.CurrentToken, false)
      ) {
        if (identifierTokens.length > 0) break;
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.SpaceToken) {
        if (identifierTokens.length > 0) text += " ";

        this.MoveToNextToken();

        continue;
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.CloseSquareBracketToken) {
        break;
      }

      // Accept ANY token for a filename

      if (identifierTokens.length > 0) {
        const hasSpace =
          this.HasSpace(this.PreviousToken, true) ||
          this.HasSpace(this.CurrentToken, false);

        if (hasSpace) text += " ";
      }

      identifierTokens.push(this.CurrentToken);

      text += this.CurrentToken.Text;

      this.MoveToNextToken();
    }

    if (identifierTokens.length > 0) {
      return new IdentifierNode(identifierTokens, text.trim());
    }

    return undefined;
  }

  protected HasSpace(
    token: Token | null | undefined,
    checkTrailing: boolean,
  ): boolean {
    if (!token) return false;

    const trivia = checkTrailing ? token.Trailing : token.Leading;

    if (!trivia) return false;

    for (const t of trivia) {
      if (t.Kind === TokenKind.SpaceToken) return true;
    }

    return false;
  }

  protected PeekNextToken(): Token | undefined {
    if (this._currentTokenIndex + 1 < this._tokensLength) {
      return this._tokens[this._currentTokenIndex + 1];
    }

    return undefined;
  }
  protected ParseValues(
    colonToken: Token,
    ignoreCommas: boolean = false
  ): (
    | IdentifierNode
    | LiteralNode
    | ExpressionNode
    | ListNode
    | EmptyNode
  )[] {
    const values: (
      | IdentifierNode
      | LiteralNode
      | ExpressionNode
      | ListNode
      | EmptyNode
    )[] = [];

    let currentList: (
      | IdentifierNode
      | LiteralNode
      | ExpressionNode
      | EmptyNode
    )[] = [];

    let expectValue = true;

    let lastSignificantToken: Token = colonToken;

    // Loop token logic is simpler:

    // We either have Content (Identifier/Expression/Literal)

    // Or Separators (Comma, Colon)

    // Or Line Breaks/Ends.

    while (!this.isAtEnd()) {
      // 1. Check for Line Ends/Breaks BEFORE skipping spaces!
      // This is crucial because SpaceToken might have the newline in its trivia!
      if (
        (this.CurrentToken.Kind as TokenKind) === TokenKind.LineFeed ||
        (this.CurrentToken.Kind as TokenKind) === TokenKind.CarriageReturn ||
        (this.CurrentToken.Kind as TokenKind) === TokenKind.CarriageReturnLineFeed ||
        this.HasNewLine(this.PreviousToken, true) ||
        this.HasNewLine(this.CurrentToken, false)
      ) {
        // If previous was separator, check continuation
        if (
          lastSignificantToken.Kind === TokenKind.CommaToken ||
          lastSignificantToken.Kind === TokenKind.LineContinuationToken
        ) {
          // Implicit continuation only works if explicit separator was present
          if (
            (this.CurrentToken.Kind as TokenKind) === TokenKind.LineFeed ||
            (this.CurrentToken.Kind as TokenKind) === TokenKind.CarriageReturn ||
            (this.CurrentToken.Kind as TokenKind) === TokenKind.CarriageReturnLineFeed
          ) {
            this.MoveToNextToken();
            continue;
          }
          // Fall through for implicit/trivia newline
        } else {
          break; // End of line, end of values
        }
      }

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.SpaceToken) {
        this.MoveToNextToken();
        continue;
      }

      // 2. Line Continuation (+)
      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.LineContinuationToken) {
        this.EatToken();

        lastSignificantToken = this.PreviousToken;

        while (!this.isAtEnd()) {
          const k = (this.CurrentToken.Kind as TokenKind);

          if (
            k === TokenKind.LineFeed ||
            k === TokenKind.CarriageReturn ||
            k === TokenKind.CarriageReturnLineFeed
          ) {
            this.MoveToNextToken();
          } else {
            break;
          }
        }

        continue;
      }

      // 3. Separators

      if ((this.CurrentToken.Kind as TokenKind) === TokenKind.ColonToken) {
        // Flush current list to values

        if (currentList.length > 1) {
          values.push(
            new ListNode(
              currentList[0].start,
              currentList[currentList.length - 1].end,
              [...currentList],
            ),
          );
        } else if (currentList.length === 1) {
          values.push(currentList[0]);
        } else if (expectValue) {
          values.push(new EmptyNode(this.CurrentToken.Start));
        }

        currentList = [];

        this.EatToken();

        lastSignificantToken = this.PreviousToken;

        expectValue = true;

        continue;
      } else if (!ignoreCommas && (this.CurrentToken.Kind as TokenKind) === TokenKind.CommaToken) {
        // Flush current list to values

        if (currentList.length > 1) {
          values.push(
            new ListNode(
              currentList[0].start,
              currentList[currentList.length - 1].end,
              [...currentList],
            ),
          );
        } else if (currentList.length === 1) {
          values.push(currentList[0]);
        } else if (expectValue) {
          values.push(new EmptyNode(this.CurrentToken.Start));
        }

        currentList = [];

        this.EatToken();

        lastSignificantToken = this.PreviousToken;

        expectValue = true;

        continue;
      }

      // 4. Content

      const expr = this.ParseExpression();

      if (expr) {
        currentList.push(expr);

        lastSignificantToken = this.PreviousToken; // Approximation, ParseExpression consumes tokens

        expectValue = false;
      } else {
        // Fallback identifier - consume token if it's not a separator
        const token = this.EatToken();
        currentList.push(new IdentifierNode([token], token.Text));
        lastSignificantToken = token;
        expectValue = false;
      }
    }

    // Flush remaining list

    if (currentList.length > 1) {
      const start = currentList[0].start;

      const end = currentList[currentList.length - 1].end;

      values.push(new ListNode(start, end, [...currentList]));
    } else if (currentList.length === 1) {
      values.push(currentList[0]);
    } else if (expectValue && values.length > 0) {
      // Only push empty if we were expecting a value (trailing colon/comma) BUT make sure it's valid context

      // e.g. "Key: " -> values empty. expectValue=true.

      // If values.length > 0 means we had at least one colon previously.

      values.push(new EmptyNode(this.PreviousToken.Start + 1));
    }

    return values;
  }
}

