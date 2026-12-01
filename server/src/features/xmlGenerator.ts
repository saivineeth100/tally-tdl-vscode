import {
    SourceFile, ComplexObjectNode, StatementNode,
    BlockStatementNode, IfNode, SwitchNode
} from '../core/ast/ast';
import { Parser } from '../core/parser/parser';
import { isIncludeDefinitionType } from '../utils/normalizeUtils';
import * as fs from 'fs';

/**
 * Escapes XML special characters in a string.
 */
function escapeXml(unsafe: string): string {
    return unsafe.replace(/[<>&'"]/g, function (c) {
        switch (c) {
            case '<': return '&lt;';
            case '>': return '&gt;';
            case '&': return '&amp;';
            case '\'': return '&apos;';
            case '"': return '&quot;';
            default: return c;
        }
    });
}

/**
 * Generates TDL XML from a parsed SourceFile AST and original document text.
 */
export async function generateXml(
    ast: SourceFile,
    documentText: string,
    currentFsPath: string | null = null,
    resolveIncludePath?: (currentPath: string, name: string) => string | null,
    visitedFiles: Set<string> = new Set()
): Promise<string> {
    if (currentFsPath) {
        visitedFiles.add(currentFsPath);
    }
    let xml = '<TDL> <TDLMESSAGE>\n';
    xml += await generateXmlInner(ast, documentText, currentFsPath, resolveIncludePath, visitedFiles);
    xml += '</TDLMESSAGE>\n</TDL>';
    return xml;
}

async function generateXmlInner(
    ast: SourceFile,
    documentText: string,
    currentFsPath: string | null,
    resolveIncludePath: ((currentPath: string, name: string) => string | null) | undefined,
    visitedFiles: Set<string>
): Promise<string> {
    let xml = '';

    for (const def of ast.definitions) {
        if (!def.type || !def.name) continue;

        const typeName = def.type.text.toUpperCase();
        let name = def.name.text;

        if ((name.startsWith('"') && name.endsWith('"')) || (name.startsWith('\'') && name.endsWith('\''))) {
            name = name.slice(1, -1);
        }

        // Handle Include, Import, and @@Include recursively
        if (isIncludeDefinitionType(def.type.text)) {
            if (currentFsPath && resolveIncludePath) {
                const targetPath = resolveIncludePath(currentFsPath, name);
                if (targetPath && !visitedFiles.has(targetPath)) {
                    visitedFiles.add(targetPath);
                    try {
                        const content = await fs.promises.readFile(targetPath, 'utf8');
                        const parser = new Parser(content);
                        const includedAst = parser.parse();
                        xml += await generateXmlInner(includedAst, content, targetPath, resolveIncludePath, visitedFiles);
                    } catch {
                        // Ignore read errors
                    }
                }
            }
            continue;
        }

        // Determine Modifiers
        let isModify = 'No';
        let isOption = 'No';
        let isInitialize = 'No';

        if (def.modifier) {
            const mod = def.modifier.Text;
            if (mod === '#') isModify = 'Yes';
            else if (mod === '!') isOption = 'Yes';
            else if (mod === '*') isInitialize = 'Yes';
        }

        xml += `  <${typeName} NAME="${escapeXml(name)}" ISMODIFY="${isModify}" ISFIXED="No" ISINITIALIZE="${isInitialize}" ISOPTION="${isOption}" ISINTERNAL="No">\n`;

        for (const attr of def.attributes) {
            const tagName = attr.name.text.toUpperCase().replace(/\s+/g, '');
            const valueText = documentText.substring(attr.colon.Start + attr.colon.Text.length, attr.end).trim();
            xml += `   <${tagName}>${escapeXml(valueText)}</${tagName}>\n`;
        }

        if (def.complexObjects && def.complexObjects.length > 0) {
            xml += renderComplexObjects(def.complexObjects, documentText, 3);
        }

        if (def.statements && def.statements.length > 0) {
            xml += flattenStatements(def.statements, documentText);
        }

        xml += `  </${typeName}>\n`;
    }

    return xml;
}

function renderComplexObjects(objects: ComplexObjectNode[], documentText: string, indentSpaces: number): string {
    let result = '';
    const pad = ' '.repeat(indentSpaces);
    const childPad = ' '.repeat(indentSpaces + 1);

    for (const obj of objects) {
        const tagName = (obj.name?.text || 'OBJECT').toUpperCase().replace(/\s+/g, '');
        result += `${pad}<${tagName}>\n`;

        for (const attr of obj.attributes || []) {
            const attrTag = attr.name.text.toUpperCase().replace(/\s+/g, '');
            const valueText = documentText.substring(attr.colon.Start + attr.colon.Text.length, attr.end).trim();
            result += `${childPad}<${attrTag}>${escapeXml(valueText)}</${attrTag}>\n`;
        }

        if (obj.complexObjects && obj.complexObjects.length > 0) {
            result += renderComplexObjects(obj.complexObjects, documentText, indentSpaces + 1);
        }

        result += `${pad}</${tagName}>\n`;
    }

    return result;
}

/**
 * Recursively flattens statement blocks into sequential XML <ACTION> tags.
 */
function flattenStatements(statements: StatementNode[], documentText: string): string {
    let result = '';

    for (const stmt of statements) {
        if (stmt instanceof BlockStatementNode) {
            const endOffset = stmt.args.length > 0 ? stmt.args[stmt.args.length - 1].end : stmt.action.end;
            const startLineText = documentText.substring(stmt.start, endOffset).trim();
            result += `   <ACTION>${escapeXml(startLineText)}</ACTION>\n`;

            if (stmt.statements && stmt.statements.length > 0) {
                result += flattenStatements(stmt.statements, documentText);
            }

            if (stmt instanceof IfNode && stmt.elseStatements && stmt.elseStatements.length > 0) {
                result += flattenStatements(stmt.elseStatements, documentText);
            }

            if (stmt instanceof SwitchNode) {
                if (stmt.cases && stmt.cases.length > 0) {
                    result += flattenStatements(stmt.cases, documentText);
                }
                if (stmt.defaultCase) {
                    result += flattenStatements([stmt.defaultCase], documentText);
                }
            }

            if (stmt.endStatement) {
                const endStmtEndOffset = stmt.endStatement.args.length > 0
                    ? stmt.endStatement.args[stmt.endStatement.args.length - 1].end
                    : stmt.endStatement.action.end;
                const endLineText = documentText.substring(stmt.endStatement.start, endStmtEndOffset).trim();
                result += `   <ACTION>${escapeXml(endLineText)}</ACTION>\n`;
            }
        } else {
            const lineText = documentText.substring(stmt.start, stmt.end).trim();
            result += `   <ACTION>${escapeXml(lineText)}</ACTION>\n`;
        }
    }

    return result;
}
