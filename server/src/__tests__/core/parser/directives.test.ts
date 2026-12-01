/**
 * Parser inline and file-level directive tests (<InUse>, <DefType>, error handling).
 */
import { describe, expect, it } from "vitest";
import { Parser } from "../../../core/parser/parser";
import { cleanAST } from "./utils";
import { InUseDirectiveNode, UnknownDirectiveNode, DefTypeDirectiveNode } from "../../../core/ast/ast";

describe("Parser - Inline Directives", () => {
    it("should correctly parse inline directives inside definitions", () => {
        const tdl = `
[Function: Test Directives]
    <InUse: Collection: RMColl>
    01: SET: MyVar: 10
`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        expect(sourceFile.errors.length).toBe(0);
        
        const def = sourceFile.definitions[0];
        expect(def.directives.length).toBe(1);
        
        const dir1 = def.directives[0] as InUseDirectiveNode;
        expect(dir1.name).toBe("InUse");
        expect(dir1.targets.length).toBe(1);
        expect(dir1.targets[0].typeName).toBe("Collection");
        expect(dir1.targets[0].defName).toBe("RMColl");

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    it("should not confuse relational operators for directives", () => {
        const tdl = `
[Function: Relational Check]
    01: IF: $$Value < 10
    02:     SET: Status: "Low"
    03: END IF
`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        expect(sourceFile.errors.length).toBe(0);
        
        const def = sourceFile.definitions[0];
        expect(def.directives.length).toBe(0); // `<` here is a math operator
        
        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    it("should correctly parse file level directives", () => {
        const tdl = `
<Deftype: Variable>
<Deftype: Function>

[Variable: MyVar]
    Type: String
`;
        const parser = new Parser(tdl);
        const sourceFile = parser.parse();
        expect(sourceFile.errors.length).toBe(0);
        
        expect(sourceFile.directives.length).toBe(2);
        
        const dir1 = sourceFile.directives[0] as DefTypeDirectiveNode;
        expect(dir1.name).toBe("Deftype");
        expect(dir1.defType).toBe("Variable");

        const dir2 = sourceFile.directives[1] as DefTypeDirectiveNode;
        expect(dir2.name).toBe("Deftype");
        expect(dir2.defType).toBe("Function");

        const def = sourceFile.definitions[0];
        expect(def.type.text).toBe("Variable");

        expect(cleanAST(sourceFile)).toMatchSnapshot();
    });

    it("should inherit shared definition type in multi-target InUse directives", () => {
        const tdl = `[Report: MainRep]
    <InUse: Report: SubRep1, SubRep2, Form: MainForm>
    Form: MainForm`;
        const sourceFile = new Parser(tdl).parse();

        expect(sourceFile.errors).toEqual([]);
        const dir = sourceFile.definitions[0].directives[0] as InUseDirectiveNode;
        expect(dir.targets).toHaveLength(3);
        expect(dir.targets.map(t => ({ typeName: t.typeName, defName: t.defName }))).toEqual([
            { typeName: "Report", defName: "SubRep1" },
            { typeName: "Report", defName: "SubRep2" },
            { typeName: "Form", defName: "MainForm" },
        ]);
    });

    it("should emit TDL1003 error on unclosed directive before newline or EOF", () => {
        const unclosedEol = new Parser("[Report: BadDir]\n    <InUse: Report: Rep1\n    Title: \"After\"").parse();
        expect(unclosedEol.errors.some(e => e.code === "TDL1003")).toBe(true);

        const unclosedEof = new Parser("<Deftype: Variable").parse();
        expect(unclosedEof.errors.some(e => e.code === "TDL1003")).toBe(true);
    });
});
