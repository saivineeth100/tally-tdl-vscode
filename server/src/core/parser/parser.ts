import { DefinitionsParser } from "./DefinitionsParser";
import {
  SourceFile,
  AttributeNode,
  StatementNode,
  DefinitionNode,
  IdentifierNode,
  Node,
  CommentNode} from "../ast/ast";
import { Token } from "../lexer/token";
import { TokenKind } from "../lexer/tokenKind";
import { shiftAstOffsets } from "../ast/offsetUtils";

/**
 * The TDL Parser.
 * It is responsible for consuming structural Tokens emitted by the Lexer
 * and transforming them into a semantically meaningful Abstract Syntax Tree (AST).
 *
 * Parsing logic is modularized across ExpressionsParser, StatementsParser, and DefinitionsParser
 * via a linear class inheritance chain.
 */
export class Parser extends DefinitionsParser {
  private _oldSourceFile?: SourceFile;

  constructor(text: string, oldSourceFile?: SourceFile) {
    super(text);
    this._oldSourceFile = oldSourceFile;
  }

  public parse(): SourceFile {
    const sourceFile = new SourceFile(0, 0);
    this.parseInternal(sourceFile);
    return sourceFile;
  }

  public parseStandaloneAttributes(): AttributeNode[] {
    const dummyDef = new DefinitionNode(
      0,
      0,
      new Token(TokenKind.OpenSquareBracketToken, 0, 0, 0),
      new IdentifierNode([], "Dummy"),
      new Token(TokenKind.CloseSquareBracketToken, 0, 0, 0),
    );
    this.ParseAttributes(dummyDef);
    return dummyDef.attributes;
  }

  public parseStandaloneStatements(): StatementNode[] {
    const dummyDef = new DefinitionNode(
      0,
      0,
      new Token(TokenKind.OpenSquareBracketToken, 0, 0, 0),
      new IdentifierNode([], "Dummy"),
      new Token(TokenKind.CloseSquareBracketToken, 0, 0, 0),
    );
    while (!this.isAtEnd()) {
      this.ParseStatement(dummyDef);
      // Move to next token if not consumed by ParseStatement
      if (
        this.CurrentToken.Kind === TokenKind.LineFeed ||
        this.CurrentToken.Kind === TokenKind.CarriageReturn ||
        this.CurrentToken.Kind === TokenKind.CarriageReturnLineFeed
      ) {
        this.MoveToNextToken();
      } else if (!this.isAtEnd() && dummyDef.statements.length === 0) {
        this.MoveToNextToken();
      }
    }
    return dummyDef.statements;
  }

  public groupStatements(statements: StatementNode[]): StatementNode[] {
    return this.GroupStatements(statements);
  }

  private parseInternal(sourceFile: SourceFile) {
    const start = 0;
    const end =
      this._tokens.length > 0 ? this._tokens[this._tokensLength - 1].Start : 0;
    sourceFile.start = start;
    sourceFile.end = end;
    sourceFile.tokens = this._tokens;
    sourceFile.text = this._text;

    // Compute Line Offsets immediately
    sourceFile.lineOffsets = [0];
    for (let i = 0; i < this._text.length; i++) {
      if (this._text[i] === "\n") {
        sourceFile.lineOffsets.push(i + 1);
      }
    }

    // Extract comments from Token Trivia
    for (const token of this._tokens) {
      if (token.Leading) {
        for (const trivia of token.Leading) {
          if (
            trivia.Kind === TokenKind.SingleLineComment ||
            trivia.Kind === TokenKind.MultiLineComment
          ) {
            const isMulti = trivia.Kind === TokenKind.MultiLineComment;
            sourceFile.comments.push(
              new CommentNode(
                trivia.Start,
                trivia.Start + trivia.Length,
                trivia.Text,
                isMulti,
              ),
            );
          }
        }
      }
      if (token.Trailing) {
        for (const trivia of token.Trailing) {
          if (
            trivia.Kind === TokenKind.SingleLineComment ||
            trivia.Kind === TokenKind.MultiLineComment
          ) {
            const isMulti = trivia.Kind === TokenKind.MultiLineComment;
            sourceFile.comments.push(
              new CommentNode(
                trivia.Start,
                trivia.Start + trivia.Length,
                trivia.Text,
                isMulti,
              ),
            );
          }
        }
      }
    }

    let oldDefs = this._oldSourceFile ? this._oldSourceFile.definitions : [];
    let oldDefIndex = 0;

    while (!this.isAtEnd()) {
      // Ignore top level newlines
      if (
        this.CurrentToken.Kind === TokenKind.LineFeed ||
        this.CurrentToken.Kind === TokenKind.CarriageReturn ||
        this.CurrentToken.Kind === TokenKind.CarriageReturnLineFeed ||
        this.CurrentToken.Kind === TokenKind.SpaceToken
      ) {
        this.MoveToNextToken();
        continue;
      }

      // Find chunk boundary
      let chunkStartTokenIdx = this._currentTokenIndex;
      let chunkStartOffset = this.CurrentToken.Start;
      let nextIdx = chunkStartTokenIdx + 1;
      
      while (nextIdx < this._tokensLength && this._tokens[nextIdx].Kind !== TokenKind.OpenSquareBracketToken) {
          nextIdx++;
      }
      
      let chunkEndOffset = nextIdx < this._tokensLength ? this._tokens[nextIdx].Start : this._text.length;
      let currentChunkText = this._text.substring(chunkStartOffset, chunkEndOffset);
      
      let matchedOldDef: DefinitionNode | undefined = undefined;
      
      if (oldDefs && oldDefs.length > 0) {
          // Look ahead to handle insertions without losing sync
          for (let i = oldDefIndex; i < Math.min(oldDefIndex + 5, oldDefs.length); i++) {
              let oldDef = oldDefs[i];
              let nextOldDef = i + 1 < oldDefs.length ? oldDefs[i + 1] : undefined;
              let oldChunkEnd = nextOldDef ? nextOldDef.start : this._oldSourceFile!.text.length;
              let oldChunkText = this._oldSourceFile!.text.substring(oldDef.start, oldChunkEnd);
              
              if (oldChunkText === currentChunkText) {
                  matchedOldDef = oldDef;
                  oldDefIndex = i + 1;
                  break;
              }
          }
      }

      if (matchedOldDef) {
          // Chunk is identical! Reuse AST node and shift offsets
          let delta = chunkStartOffset - matchedOldDef.start;
          if (delta !== 0) {
              shiftAstOffsets(matchedOldDef, delta);
          }
          sourceFile.definitions.push(matchedOldDef);
          
          // Advance lexer to the end of this chunk
          while (this._currentTokenIndex < nextIdx) {
              this.MoveToNextToken();
          }
      } else {
        if (this.CurrentToken.Kind === TokenKind.LessThanToken) {
            const directiveNode = this.ConsumeDirective();
            if (directiveNode) {
                sourceFile.directives.push(directiveNode);
            }
            continue;
        }

        if (this.CurrentToken.Kind === TokenKind.OpenSquareBracketToken) {
          const defNode = this.ParseDefinitionStatement();
          if (defNode) {
            sourceFile.definitions.push(defNode);
          }
        } else {
          // Top-level construct outside any definition: detect stray attributes (TDL1006) vs unexpected token (TDL1002)
          const firstToken = this.CurrentToken;
          let hasColonOnLine = false;
          let lineEnd = firstToken.Start + firstToken.Length;
          let lookahead = 0;
          while (this._currentTokenIndex + lookahead < this._tokensLength) {
            const tok = this.peek(lookahead);
            if (
              tok.Kind === TokenKind.EndOfFileToken ||
              tok.Kind === TokenKind.LineFeed ||
              tok.Kind === TokenKind.CarriageReturn ||
              tok.Kind === TokenKind.CarriageReturnLineFeed ||
              tok.Kind === TokenKind.OpenSquareBracketToken ||
              tok.Kind === TokenKind.LessThanToken
            ) {
              break;
            }
            if (lookahead > 0 && (this.HasNewLine(this.peek(lookahead - 1), true) || this.HasNewLine(tok, false))) {
              break;
            }
            if (tok.Kind === TokenKind.ColonToken) {
              hasColonOnLine = true;
            }
            lineEnd = tok.Start + tok.Length;
            lookahead++;
          }

          if (hasColonOnLine) {
            this.addError(
              `Attribute '${firstToken.Text}' declared outside any definition`,
              firstToken.Start,
              lineEnd,
              'TDL1006'
            );
          } else {
            this.addError(
              `Unexpected top level token: ${firstToken.Text}`,
              firstToken.Start,
              firstToken.Start + firstToken.Length,
              'TDL1002'
            );
          }

          // Advance past the consumed stray line
          for (let i = 0; i < Math.max(1, lookahead); i++) {
            if (!this.isAtEnd()) this.MoveToNextToken();
          }
        }
      }
    }
    sourceFile.errors = this.errors;
    this.setParentReferences(sourceFile);
  }

  private setParentReferences(node: Node, parent?: Node) {
    node.parent = parent;
    for (const child of this.getChildren(node)) {
      if (child) {
        this.setParentReferences(child, node);
      }
    }
  }

  private getChildren(node: Node): Node[] {
    const children: Node[] = [];
    for (const key of Object.keys(node)) {
      if (key === "parent" || key === "tokens") continue;
      const value = (node as any)[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === "object") {
            if ("kind" in item) {
              children.push(item);
            } else {
              for (const subVal of Object.values(item)) {
                if (subVal && typeof subVal === "object" && "kind" in subVal) {
                  children.push(subVal as Node);
                }
              }
            }
          }
        }
      } else if (value && typeof value === "object") {
        if ("kind" in value) {
          children.push(value);
        } else if (key === "primaryObject") {
          for (const subVal of Object.values(value)) {
            if (subVal && typeof subVal === "object" && "kind" in subVal) {
              children.push(subVal as Node);
            }
          }
        }
      }
    }
    return children;
  }
}

