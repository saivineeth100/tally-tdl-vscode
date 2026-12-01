import { TokenKind } from "../lexer/tokenKind";

export class TokenStringMaps {

    static KEYWORDS = new Map<string, TokenKind>([]);
    static RESERVED_WORDS = new Map<string, TokenKind>([
        ["TRUE", TokenKind.TrueToken],
        ["ON", TokenKind.OnToken],
        ["YES", TokenKind.YesToken],
        ["FALSE", TokenKind.FalseToken],
        ["OFF", TokenKind.OffToken],
        ["NO", TokenKind.NoToken],

        ["IN", TokenKind.InToken],
        ["NULL", TokenKind.NullToken],
        ["BETWEEN", TokenKind.BetweenToken],
        ["AND", TokenKind.AndToken],
        ["OR", TokenKind.OrToken],
        ["NOT", TokenKind.NotToken],

        ["IF", TokenKind.IfToken],
        ["THEN", TokenKind.ThenToken],
        ["ELSE", TokenKind.ElseToken],

        ["EQUAL", TokenKind.EqualToken],
        ["EQUALS", TokenKind.EqualsKeywordToken],
        ["LESS", TokenKind.LessToken],
        ["LESSER", TokenKind.LesserToken],
        ["GREATER", TokenKind.GreaterToken],
        ["MORE", TokenKind.MoreToken],
        ["THAN", TokenKind.ThanToken],

        ["CONTAINS", TokenKind.ContainsToken],
        ["CONTAINING", TokenKind.ContainingToken],
        ["STARTING", TokenKind.StartingToken],
        ["ENDING", TokenKind.EndingToken],
        ["BEGINNING", TokenKind.BeginningToken],
        ["BEGINS", TokenKind.BeginsToken],
        ["WITH", TokenKind.WithToken],
        ["LIKE", TokenKind.LikeToken],
    ]);
    static OPERATORS_AND_PUNCTUATORS = new Map<string, TokenKind>([
        ["[", TokenKind.OpenSquareBracketToken],
        ["]", TokenKind.CloseSquareBracketToken],
        ["!", TokenKind.ExclamationToken],
        ["#", TokenKind.HashToken],
        ["##", TokenKind.DoubleHashToken],
        ["$", TokenKind.DollarToken],
        ["$$", TokenKind.DoubleDollarToken],
        ["@@", TokenKind.DoubleAtTheRateToken],
        ["@", TokenKind.AtTheRateToken],
        [":", TokenKind.ColonToken],
        ["/*", TokenKind.OpenCommentSlashToken],
        ["*/", TokenKind.CloseCommentSlashToken],
        ["/", TokenKind.SlashToken],
        ["_", TokenKind.UnderScoreToken],



        ["+", TokenKind.PlusToken],
        ["-", TokenKind.MinusToken],
        ["/", TokenKind.DivisionToken],
        ["*", TokenKind.AsteriskToken],
        ["=", TokenKind.EqualsToken],
        ["<", TokenKind.LessThanToken],
        [">", TokenKind.GreaterThanToken],

    ]);
}