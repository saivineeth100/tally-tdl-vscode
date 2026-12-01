/**
 * Parser procedural block grouping, statement node types, aliases, and block-ender boundary tests.
 */
import { describe, it, expect } from 'vitest';
import { Parser } from '../../../core/parser/parser';
import {
    BatchPostNode,
    BreakNode,
    CaseNode,
    ContinueNode,
    DecrementNode,
    DefaultNode,
    DoIfNode,
    ExchangeNode,
    ForNode,
    IfNode,
    IncrementNode,
    MsgBoxNode,
    ReturnNode,
    SetNode,
    StartBlockNode,
    SwitchNode,
    UnzipNode,
    WalkNode,
    WhileNode,
    ZipNode,
} from '../../../core/ast/ast';
import { cleanAST } from './utils';

describe('Parser - Procedural Block Success Cases', () => {

    describe('1. Conditional Constructs', () => {
        it('should parse IF-ENDIF block', () => {
            const tdl = `
[Function : SimpleIf]
01 : IF : ##A > ##B
02 :   LOG : "A is greater"
03 : ENDIF
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse IF-ELSE-ENDIF block with nested IFs', () => {
            const tdl = `
[Function : NestedIfElse]
01 : IF : ##A > ##B
02 :   IF : ##A > ##C
03 :     RETURN : ##A
04 :   ELSE
05 :     RETURN : ##C
06 :   END IF
07 : ELSE
08 :   IF : ##B > ##C
09 :     RETURN : ##B
10 :   ELSE
11 :     RETURN : ##C
12 :   END IF
13 : END IF
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse DO IF construct', () => {
            const tdl = `
[Function: DoIfTest]
01 : DO IF : ##A > ##B : LOG : "A is greater"
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });
    });

    describe('2. Looping Constructs', () => {
        it('should parse WHILE-ENDWHILE block', () => {
            const tdl = `
[Function: WhileLoopTest]
01 : WHILE : NOT $$IsEmpty:##Row
02 :   LOG : ##Row
03 :   INCREMENT : Row
04 : END WHILE
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse WALK COLLECTION block', () => {
            const tdl = `
[Function: WalkCollTest]
01 : WALK COLLECTION : MyLedgerColl
02 :   IF : $$IsEmpty:$Name
03 :     CONTINUE
04 :   END IF
05 :   LOG : $Name
06 : END WALK
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse FOR COLLECTION block', () => {
            const tdl = `
[Function: ForCollTest]
01 : FOR COLLECTION : i : Group : $ClosingBalance > 1000
02 :   LOG : ##i
03 : END FOR
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse FOR IN block', () => {
            const tdl = `
[Function: ForInTest]
10 : FOR IN : KeyVar : CVEmp
20 :   IF : ($$IsSysName:##KeyVar)
30 :     CONTINUE
40 :   END IF
50 : END FOR
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse FOR RANGE block', () => {
            const tdl = `
[Function: ForRangeTest]
10 : FOR RANGE : IteratorVar : Number : 1 : ##CompVarCount : 1
20 :   LOG : ##IteratorVar
30 :   BREAK
40 : END FOR
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse FOR TOKEN block', () => {
            const tdl = `
[Function: ForTokenTest]
01 : FOR TOKEN : TokenVar : "Tally : Shopper" : ":"
02 :   LOG : ##TokenVar
03 : END FOR
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse FOR RANGE block with custom step', () => {
            const tdl = `
[Function: ForRangeTest]
01 : FOR RANGE : IteratorVar : Number : 2 : 10 : 2
02 :   LOG : ##IteratorVar
03 : END FOR
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            const forNode = sourceFile.definitions[0].statements[0] as ForNode;
            expect(forNode).toBeInstanceOf(ForNode);
            expect(forNode.iteratorVariable?.text).toBe('IteratorVar');
            expect(forNode.statements).toHaveLength(1);
            expect(forNode.endStatement?.action.text.toUpperCase()).toBe('END FOR');
        });

        it('should parse complex nested block structure', () => {
            const tdl = `
[Function: ComplexNestedTest]
01 : FOR COLLECTION : i : Group
02 :   IF : ##i > 10
03 :     WHILE : ##i < 20
04 :       LOG : ##i
05 :       INCREMENT : i
06 :     END WHILE
07 :   END IF
08 : END FOR
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });
    });

    describe('3. Control Constructs & Actions', () => {
        it('should parse START BLOCK - END BLOCK', () => {
            const tdl = `
[Function: StartBlockTest]
01 : START BLOCK
02 :   LOG : "Inside Block"
03 : END BLOCK
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse BREAK and CONTINUE and RETURN statements', () => {
            const tdl = `
[Function: ControlTest]
01 : WHILE : True
02 :   BREAK
03 :   CONTINUE
04 :   RETURN : False
05 : END WHILE
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse SET, EXCHANGE, INCREMENT, DECREMENT actions', () => {
            const tdl = `
[Function: ActionTest]
01 : SET       : MyVar : 100
02 : EXCHANGE  : Var1  : Var2
03 : INCREMENT : MyVar : 10
04 : DECREMENT : MyVar : 5
`;
            const parser = new Parser(tdl);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse WHILE Loop with LessThan operator and Progress blocks', () => {
            const input = `[Function: TSPL Smp Async MsgBox Actions]
        10: Start Msg Box : "Status" : "Message"
        20:   Start Progress : 300 : "Company" : "Creating Ledgers" : "Please wait"
        30:     While : ##Counter < 300
        40:       Log : "Doing work"
        50:     End While
        60:   End Progress
        70: End Msg Box
        `;
            const parser = new Parser(input);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });

        it('should parse all START/END block pairs correctly', () => {
            const input = `[Function: StartEndBlocksTest]
        01: Start Batch Post
        02:   Start Zip : "test.zip"
        03:     Start Unzip : "test.zip"
        04:       Start Block
        05:         Log : "Doing work"
        06:       End Block
        07:     End Unzip
        08:   End Zip
        09: End Batch Post
        `;
            const parser = new Parser(input);
            const sourceFile = parser.parse();
            expect(sourceFile.errors).toEqual([]);
            expect(cleanAST(sourceFile)).toMatchSnapshot();
        });
    });

    describe('4. Typed AST Nodes, Aliases & False Ender Prevention', () => {
        it('constructs dedicated AST node classes for control flow, loops, and variable statements', () => {
            const tdl = `[Function: TypedNodesTest]
00 : IF : True
01 :   WHILE : True
02 :     BREAK
03 :     CONTINUE
04 :   END WHILE
05 :   FOR COLL : x : Coll1
06 :     LOG : ##x
07 :   END FOR
08 :   WALK COLLECTION : Coll2
09 :     LOG : $Name
10 :   END WALK
11 :   DO IF : ##Ok : LOG : "Inline"
12 :   SWITCH : ##Mode
13 :     CASE : 1
14 :       SET : V1 : 10
15 :     DEFAULT
16 :       EXCHANGE : V1 : V2
17 :   END SWITCH
18 :   INCREMENT : V1 : 1
18A :  DECREMENT : V2 : 1
19 :   START BATCH POST : 50
20 :     START MSG BOX : "T" : "M"
21 :     END MSG
22 :     START ZIP : "a.zip"
23 :     END ZIP
24 :     START UNZIP : "a.zip"
25 :     END UNZIP
26 :     START BLOCK
27 :     END BLOCK
28 :   END BATCH POST
29 :   RETURN : ##V1
30 : ENDIF`;
            const sourceFile = new Parser(tdl).parse();
            expect(sourceFile.errors).toEqual([]);

            const fn = sourceFile.definitions[0];
            const ifNode = fn.statements[0];
            expect(ifNode).toBeInstanceOf(IfNode);

            const body = (ifNode as IfNode).statements;
            expect(body[0]).toBeInstanceOf(WhileNode);
            expect((body[0] as WhileNode).statements[0]).toBeInstanceOf(BreakNode);
            expect((body[0] as WhileNode).statements[1]).toBeInstanceOf(ContinueNode);

            expect(body[1]).toBeInstanceOf(ForNode);
            expect(body[2]).toBeInstanceOf(WalkNode);
            expect(body[3]).toBeInstanceOf(DoIfNode);

            const switchNode = body[4] as SwitchNode;
            expect(switchNode).toBeInstanceOf(SwitchNode);
            expect(switchNode.cases[0]).toBeInstanceOf(CaseNode);
            expect(switchNode.cases[0].statements[0]).toBeInstanceOf(SetNode);
            expect(switchNode.defaultCase).toBeInstanceOf(DefaultNode);
            expect(switchNode.defaultCase!.statements[0]).toBeInstanceOf(ExchangeNode);

            expect(body[5]).toBeInstanceOf(IncrementNode);
            expect(body[6]).toBeInstanceOf(DecrementNode);

            const batchNode = body[7] as BatchPostNode;
            expect(batchNode).toBeInstanceOf(BatchPostNode);
            expect(batchNode.statements[0]).toBeInstanceOf(MsgBoxNode);
            expect(batchNode.statements[1]).toBeInstanceOf(ZipNode);
            expect(batchNode.statements[2]).toBeInstanceOf(UnzipNode);
            expect(batchNode.statements[3]).toBeInstanceOf(StartBlockNode);
            expect(body[8]).toBeInstanceOf(ReturnNode);
        });

        it('parses START BANK REQUEST, START SUB, START XSUB, START VAT SESSION and ignores non-block END actions like END REPORT', () => {
            const tdl = `[Function: ExtraBlocksAndEndReport]
00 : IF : ##Flag
10 :   END REPORT
20 :   START BANK REQUEST
30 :     LOG : "Bank"
40 :   END BANK REQUEST
50 :   START SUB
60 :   END SUB
70 :   START XSUB
80 :   END XSUB
90 :   START VAT SESSION
100 :  END VAT SESSION
110 : ENDIF`;
            const sourceFile = new Parser(tdl).parse();
            expect(sourceFile.errors).toEqual([]);

            const fn = sourceFile.definitions[0];
            expect(fn.statements).toHaveLength(1);
            const ifNode = fn.statements[0] as IfNode;
            expect(ifNode).toBeInstanceOf(IfNode);
            expect(ifNode.endStatement?.action.text.toUpperCase()).toBe('ENDIF');
            expect(ifNode.statements).toHaveLength(5);
            expect(ifNode.statements[0].action.text.toUpperCase()).toBe('END REPORT');
            expect(ifNode.statements[1]).toBeInstanceOf(StartBlockNode);
            expect(ifNode.statements[2]).toBeInstanceOf(StartBlockNode);
            expect(ifNode.statements[3]).toBeInstanceOf(StartBlockNode);
            expect(ifNode.statements[4]).toBeInstanceOf(StartBlockNode);
        });
    });
});
