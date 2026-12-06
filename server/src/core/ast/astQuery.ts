import {
    SourceFile,
    DefinitionNode,
    AttributeNode,
    ComplexObjectNode,
    Node,
    SyntaxKind,
    StatementNode,
    BlockStatementNode,
    IfNode,
    SwitchNode,
    DoIfNode,
    FunctionCallNode,
    ListNode,
    BinaryExpressionNode,
    UnaryExpressionNode,
    ConditionalExpressionNode,
    VariableReferenceNode,
    FieldReferenceNode,
    MethodReferenceNode,
    ComplexMethodReferenceNode,
    FormulaReferenceNode
} from '../ast/ast';

/**
 * Returns all direct child statements of a statement node, across `BlockStatementNode`,
 * `IfNode.elseStatements`, `SwitchNode.cases`/`defaultCase`, `endStatement`, and `DoIfNode.actionStatement`.
 */
export function getChildStatements(stmt: StatementNode): StatementNode[] {
    const children: StatementNode[] = [];

    if ('statements' in stmt && Array.isArray((stmt as BlockStatementNode).statements)) {
        children.push(...(stmt as BlockStatementNode).statements);
    }
    if ('elseStatements' in stmt && Array.isArray((stmt as IfNode).elseStatements)) {
        children.push(...(stmt as IfNode).elseStatements);
    }
    if ('cases' in stmt && Array.isArray((stmt as SwitchNode).cases)) {
        children.push(...(stmt as SwitchNode).cases);
    }
    if ('defaultCase' in stmt && (stmt as SwitchNode).defaultCase) {
        children.push((stmt as SwitchNode).defaultCase!);
    }
    if ('actionStatement' in stmt && (stmt as DoIfNode).actionStatement) {
        children.push((stmt as DoIfNode).actionStatement!);
    }
    if ('endStatement' in stmt && (stmt as BlockStatementNode).endStatement) {
        children.push((stmt as BlockStatementNode).endStatement!);
    }

    return children;
}

/**
 * Find the definition containing the given offset.
 * Uses binary search on definition start offsets for O(log n) performance.
 */
export function findDefinitionAtOffset(sourceFile: SourceFile, offset: number): DefinitionNode | undefined {
    const defs = sourceFile.definitions;
    if (defs.length === 0) return undefined;

    let low = 0, high = defs.length - 1;
    let result: DefinitionNode | undefined;

    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (defs[mid].start <= offset) {
            if (defs[mid].end >= offset) result = defs[mid];
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return result;
}

function findAttributeInComplexObjects(complexObjects: ComplexObjectNode[] | undefined, offset: number): AttributeNode | undefined {
    if (!complexObjects) return undefined;
    for (const obj of complexObjects) {
        if (offset < obj.start || offset > obj.end) continue;
        const direct = obj.attributes.find(a => offset >= a.start && offset <= a.end);
        if (direct) return direct;
        const nested = findAttributeInComplexObjects(obj.complexObjects, offset);
        if (nested) return nested;
    }
    return undefined;
}

/**
 * Find the attribute containing the given offset within a definition (including nested ComplexObjects).
 */
export function findAttributeAtOffset(def: DefinitionNode, offset: number): AttributeNode | undefined {
    const direct = def.attributes.find(a => offset >= a.start && offset <= a.end);
    if (direct) return direct;
    return findAttributeInComplexObjects(def.complexObjects, offset);
}

/**
 * Find the statement containing the given offset within a definition.
 * Recursively searches nested block statements (`IF`/`ELSE`, `SWITCH`/`CASE`/`DEFAULT`, `DO IF`, `endStatement`).
 */
export function findStatementAtOffset(def: DefinitionNode, offset: number): StatementNode | undefined {
    if (!def.statements) return undefined;

    function search(stmts: StatementNode[]): StatementNode | undefined {
        for (const stmt of stmts) {
            const children = getChildStatements(stmt);
            const inner = children.length > 0 ? search(children) : undefined;
            if (inner) return inner;

            if (offset >= stmt.start && offset <= stmt.end) {
                return stmt;
            }
        }
        return undefined;
    }

    return search(def.statements);
}

/**
 * Find the deepest AST node at the given offset.
 * Recursively traverses function arguments, binary/unary/conditional expressions, lists, and method references.
 */
export function findNodeAtOffset(nodes: Node[], offset: number): Node | undefined {
    for (const node of nodes) {
        if (!node || offset < node.start || offset > node.end) continue;

        if (node.kind === SyntaxKind.FunctionCall) {
            const func = node as FunctionCallNode;
            const deeper = findNodeAtOffset(func.arguments || [], offset);
            if (deeper) return deeper;
            if (func.functionName && offset >= func.functionName.start && offset <= func.functionName.end) {
                return func.functionName;
            }
        }

        if (node.kind === SyntaxKind.List) {
            const list = node as ListNode;
            if (list.values) {
                const deeper = findNodeAtOffset(list.values, offset);
                if (deeper) return deeper;
            }
        }

        if (node.kind === SyntaxKind.BinaryExpression) {
            const bin = node as BinaryExpressionNode;
            const children: Node[] = [];
            if (bin.left) children.push(bin.left);
            if (bin.right) children.push(bin.right);
            const deeper = findNodeAtOffset(children, offset);
            if (deeper) return deeper;
        }

        if (node.kind === SyntaxKind.UnaryExpression) {
            const un = node as UnaryExpressionNode;
            if (un.right) {
                const deeper = findNodeAtOffset([un.right], offset);
                if (deeper) return deeper;
            }
        }

        if (node.kind === SyntaxKind.ConditionalExpression) {
            const cond = node as ConditionalExpressionNode;
            const children: Node[] = [cond.condition, cond.thenBranch];
            if (cond.elseBranch) children.push(cond.elseBranch);
            const deeper = findNodeAtOffset(children, offset);
            if (deeper) return deeper;
        }

        if (node.kind === SyntaxKind.MethodReference) {
            const m = node as MethodReferenceNode & Partial<ComplexMethodReferenceNode>;
            if (m.primaryObject?.identifier) {
                const deeper = findNodeAtOffset([m.primaryObject.identifier], offset);
                if (deeper) return deeper;
            }
            if (m.pathSpecs) {
                for (const spec of m.pathSpecs) {
                    if (spec.collectionName && offset >= spec.collectionName.start && offset <= spec.collectionName.end) {
                        return spec.collectionName;
                    }
                    if (spec.index) {
                        const deeper = findNodeAtOffset([spec.index], offset);
                        if (deeper) return deeper;
                    }
                    if (spec.condition) {
                        const deeper = findNodeAtOffset([spec.condition], offset);
                        if (deeper) return deeper;
                    }
                }
            }
            if (m.objectName && offset >= m.objectName.start && offset <= m.objectName.end) {
                return m.objectName;
            }
            if (m.formula) {
                const deeper = findNodeAtOffset([m.formula], offset);
                if (deeper) return deeper;
            }
            if (m.methodName && offset >= m.methodName.start && offset <= m.methodName.end) {
                return m.methodName;
            }
        }

        return node;
    }
    return undefined;
}

/**
 * Find function call at offset, including parameter index.
 * Recursively searches nested function calls and containing expressions.
 */
export function findFunctionAtOffset(
    nodes: Node[],
    offset: number
): { funcNode: FunctionCallNode; paramIndex: number; onFuncName: boolean } | undefined {
    for (const node of nodes) {
        if (!node || offset < node.start || offset > node.end) continue;

        if (node.kind === SyntaxKind.FunctionCall) {
            const func = node as FunctionCallNode;

            for (let i = 0; i < (func.arguments?.length ?? 0); i++) {
                const arg = func.arguments[i];
                if (offset >= arg.start && offset <= arg.end) {
                    const deeper = findFunctionAtOffset([arg], offset);
                    if (deeper) return deeper;
                    return { funcNode: func, paramIndex: i, onFuncName: false };
                }
            }

            const onName =
                func.functionName &&
                offset >= func.functionName.start &&
                offset <= func.functionName.end;
            return { funcNode: func, paramIndex: -1, onFuncName: !!onName };
        }

        if (node.kind === SyntaxKind.BinaryExpression) {
            const bin = node as BinaryExpressionNode;
            return findFunctionAtOffset([bin.left, bin.right], offset);
        }

        if (node.kind === SyntaxKind.UnaryExpression) {
            const un = node as UnaryExpressionNode;
            return findFunctionAtOffset([un.right], offset);
        }

        if (node.kind === SyntaxKind.ConditionalExpression) {
            const cond = node as ConditionalExpressionNode;
            const children: Node[] = [cond.condition, cond.thenBranch];
            if (cond.elseBranch) children.push(cond.elseBranch);
            return findFunctionAtOffset(children, offset);
        }

        if (node.kind === SyntaxKind.List) {
            return findFunctionAtOffset((node as ListNode).values || [], offset);
        }

        if (node.kind === SyntaxKind.MethodReference) {
            const m = node as MethodReferenceNode & Partial<ComplexMethodReferenceNode>;
            const children: Node[] = [];
            if (m.primaryObject?.identifier) children.push(m.primaryObject.identifier);
            if (m.pathSpecs) {
                for (const spec of m.pathSpecs) {
                    if (spec.index) children.push(spec.index);
                    if (spec.condition) children.push(spec.condition);
                }
            }
            if (m.formula) children.push(m.formula);
            return findFunctionAtOffset(children, offset);
        }
    }
    return undefined;
}

/**
 * Walk all AST nodes in a SourceFile (definitions, directives, complexObjects, attributes,
 * statements including ELSE/SWITCH/CASE/DEFAULT/endStatement, and expressions).
 */
export function walkAST(
    sourceFile: SourceFile,
    visitor: (node: Node, parent?: Node, def?: DefinitionNode) => void
): void {
    function walkNode(n: Node, parent: Node | undefined, def: DefinitionNode | undefined): void {
        if (!n) return;
        visitor(n, parent, def);
        if (n.kind === SyntaxKind.FunctionCall) {
            const func = n as FunctionCallNode;
            if (func.functionName) walkNode(func.functionName, n, def);
            for (const arg of func.arguments || []) walkNode(arg, n, def);
        } else if (n.kind === SyntaxKind.List) {
            for (const val of (n as ListNode).values || []) walkNode(val, n, def);
        } else if (n.kind === SyntaxKind.BinaryExpression) {
            const bin = n as BinaryExpressionNode;
            if (bin.left) walkNode(bin.left, n, def);
            if (bin.right) walkNode(bin.right, n, def);
        } else if (n.kind === SyntaxKind.UnaryExpression) {
            const un = n as UnaryExpressionNode;
            if (un.right) walkNode(un.right, n, def);
        } else if (n.kind === SyntaxKind.ConditionalExpression) {
            const cond = n as ConditionalExpressionNode;
            walkNode(cond.condition, n, def);
            walkNode(cond.thenBranch, n, def);
            if (cond.elseBranch) walkNode(cond.elseBranch, n, def);
        } else if (n.kind === SyntaxKind.VariableReference) {
            const v = n as VariableReferenceNode;
            if (v.variableName) walkNode(v.variableName, n, def);
        } else if (n.kind === SyntaxKind.FieldReference) {
            const f = n as FieldReferenceNode;
            if (f.fieldName) walkNode(f.fieldName, n, def);
        } else if (n.kind === SyntaxKind.MethodReference) {
            const m = n as MethodReferenceNode & Partial<ComplexMethodReferenceNode>;
            if (m.methodName) walkNode(m.methodName, n, def);
            if (m.primaryObject) {
                if (m.primaryObject.type) walkNode(m.primaryObject.type, n, def);
                if (m.primaryObject.identifier) walkNode(m.primaryObject.identifier, n, def);
            }
            if (m.pathSpecs) {
                for (const spec of m.pathSpecs) {
                    if (spec.collectionName) walkNode(spec.collectionName, n, def);
                    if (spec.index) walkNode(spec.index, n, def);
                    if (spec.condition) walkNode(spec.condition, n, def);
                }
            }
            if (m.objectName) walkNode(m.objectName, n, def);
            if (m.formula) walkNode(m.formula, n, def);
        } else if (n.kind === SyntaxKind.FormulaReference) {
            const f = n as FormulaReferenceNode;
            if (f.formulaName) walkNode(f.formulaName, n, def);
        }
    }

    function walkAttribute(attr: AttributeNode, parent: Node, def: DefinitionNode): void {
        visitor(attr, parent, def);
        if (attr.name) visitor(attr.name, attr, def);
        for (const val of attr.value) {
            walkNode(val, attr, def);
        }
    }

    function walkComplexObject(obj: ComplexObjectNode, parent: Node, def: DefinitionNode): void {
        visitor(obj, parent, def);
        if (obj.name) visitor(obj.name, obj, def);
        for (const attr of obj.attributes || []) {
            walkAttribute(attr, obj, def);
        }
        for (const nested of obj.complexObjects || []) {
            walkComplexObject(nested, obj, def);
        }
    }

    function walkStatement(stmt: StatementNode, parent: Node | undefined, def: DefinitionNode | undefined): void {
        visitor(stmt, parent, def);
        if (stmt.action) walkNode(stmt.action, stmt, def);
        for (const arg of stmt.args || []) walkNode(arg, stmt, def);
        for (const child of getChildStatements(stmt)) {
            walkStatement(child, stmt, def);
        }
    }

    for (const dir of sourceFile.directives || []) {
        visitor(dir, sourceFile, undefined);
    }

    for (const def of sourceFile.definitions) {
        visitor(def, sourceFile, def);
        if (def.type) visitor(def.type, def, def);
        if (def.name) visitor(def.name, def, def);

        for (const dir of def.directives || []) {
            visitor(dir, def, def);
        }
        for (const attr of def.attributes || []) {
            walkAttribute(attr, def, def);
        }
        for (const complexObj of def.complexObjects || []) {
            walkComplexObject(complexObj, def, def);
        }
        for (const stmt of def.statements || []) {
            walkStatement(stmt, def, def);
        }
    }
}
