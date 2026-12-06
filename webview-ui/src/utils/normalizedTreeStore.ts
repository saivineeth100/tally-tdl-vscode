import { ScopeNode } from '../types';
import { buildFolderTree } from './treeUtils';

export interface NormalizedTreeState {
    rootIds: string[];
    nodesById: Record<string, ScopeNode>;
}

export interface FlattenedTreeRow {
    rowKey: string;
    node: ScopeNode;
    depth: number;
    parentScopeId: string;
    isSymbolGroup: boolean;
    symbolCount?: number;
    isLoadingRow?: boolean;
}

export function normalizeScopeRoots(roots: ScopeNode[]): NormalizedTreeState {
    const nodesById: Record<string, ScopeNode> = {};
    const rootIds: string[] = [];

    const visit = (node: ScopeNode) => {
        const childIds: string[] = [];
        if (node.children && node.children.length > 0) {
            for (const c of node.children) {
                childIds.push(c.id);
                visit(c);
            }
        }
        nodesById[node.id] = {
            ...node,
            childIds
        };
    };

    for (const root of roots || []) {
        rootIds.push(root.id);
        visit(root);
    }

    return { rootIds, nodesById };
}

export function insertNodeChildren(
    state: NormalizedTreeState,
    parentId: string,
    rawChildren: ScopeNode[]
): NormalizedTreeState {
    const parent = state.nodesById[parentId];
    if (!parent) return state;

    const preparedChildren =
        parent.kind === 'FilesCategory' || parentId === 'project_Files' || parentId.endsWith('_Files')
            ? buildFolderTree(rawChildren)
            : rawChildren;

    const nextNodesById: Record<string, ScopeNode> = { ...state.nodesById };
    const childIds: string[] = [];

    const registerSubtree = (node: ScopeNode) => {
        const subIds: string[] = [];
        if (node.children && node.children.length > 0) {
            for (const c of node.children) {
                subIds.push(c.id);
                registerSubtree(c);
            }
        }
        nextNodesById[node.id] = {
            ...node,
            childIds: subIds
        };
    };

    for (const child of preparedChildren) {
        childIds.push(child.id);
        registerSubtree(child);
    }

    nextNodesById[parentId] = {
        ...parent,
        children: preparedChildren,
        childIds,
        _childrenLoaded: true
    };

    return {
        rootIds: state.rootIds,
        nodesById: nextNodesById
    };
}

export function flattenVisibleTree(
    state: NormalizedTreeState,
    expandedIds: Set<string>
): FlattenedTreeRow[] {
    const rows: FlattenedTreeRow[] = [];

    const walk = (nodeId: string, depth: number, parentScopeId: string) => {
        const node = state.nodesById[nodeId];
        if (!node) return;
        rows.push({
            rowKey: `node:${node.id}`,
            node,
            depth,
            parentScopeId,
            isSymbolGroup: false
        });

        if (!expandedIds.has(node.id)) return;

        const childIds = node.childIds || node.children?.map(c => c.id) || [];
        for (const cid of childIds) {
            walk(cid, depth + 1, node.id);
        }

        if (node.symbolGroups && node.symbolGroups.length > 0) {
            const sortedGroups = [...node.symbolGroups].sort((a, b) => a.kind.localeCompare(b.kind));
            for (const group of sortedGroups) {
                rows.push({
                    rowKey: `group:${node.id}:${group.kind}`,
                    node: {
                        id: `${node.id}::${group.kind}`,
                        name: group.kind,
                        kind: group.kind,
                        symbolGroups: [],
                        children: []
                    },
                    depth: depth + 1,
                    parentScopeId: node.id,
                    isSymbolGroup: true,
                    symbolCount: group.count
                });
            }
        }

        if (node.hasChildren && !node._childrenLoaded) {
            rows.push({
                rowKey: `loading:${node.id}`,
                node: {
                    id: `loading:${node.id}`,
                    name: 'Loading...',
                    kind: 'Loading',
                    symbolGroups: [],
                    children: []
                },
                depth: depth + 1,
                parentScopeId: node.id,
                isSymbolGroup: false,
                isLoadingRow: true
            });
        }
    };

    for (const rootId of state.rootIds) {
        walk(rootId, 0, rootId);
    }

    return rows;
}
