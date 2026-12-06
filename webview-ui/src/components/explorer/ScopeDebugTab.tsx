import React, { useEffect, useState } from 'react';
import ScopeTree from '../ScopeTree';
import DetailsPanel from '../DetailsPanel';
import { SplitPane } from '../common/SplitPane';
import { ScopeNode } from '../../types';
import {
    NormalizedTreeState,
    insertNodeChildren,
    normalizeScopeRoots
} from '../../utils/normalizedTreeStore';
import { buildFolderTree } from '../../utils/treeUtils';

interface ScopeDebugTabProps {
    scopeData: ScopeNode[] | ScopeNode | null;
}

export const ScopeDebugTab: React.FC<ScopeDebugTabProps> = ({ scopeData }) => {
    const normalizeInput = (input: ScopeNode[] | ScopeNode | null): NormalizedTreeState | null => {
        if (!input) return null;
        const roots = Array.isArray(input) ? input : [input];
        return roots.length > 0 ? normalizeScopeRoots(roots) : null;
    };

    const [treeState, setTreeState] = useState<NormalizedTreeState | null>(() => normalizeInput(scopeData));
    const [selectedNode, setSelectedNode] = useState<any>(null);
    const [breadcrumbs, setBreadcrumbs] = useState<string[]>([]);

    useEffect(() => {
        setTreeState(normalizeInput(scopeData));
    }, [scopeData]);

    useEffect(() => {
        const handleChildrenResult = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (!detail || !detail.scopeId || !Array.isArray(detail.children)) return;
            setTreeState(prev => {
                if (!prev) return prev;
                const target = prev.nodesById[detail.scopeId];
                const nextChildren =
                    target?.kind === 'FilesCategory' || detail.scopeId === 'project_Files'
                        ? buildFolderTree(detail.children)
                        : detail.children;
                return insertNodeChildren(prev, detail.scopeId, nextChildren);
            });
        };
        window.addEventListener('childrenResult', handleChildrenResult);
        return () => window.removeEventListener('childrenResult', handleChildrenResult);
    }, []);

    if (!scopeData || !treeState) {
        return (
            <div className="explorer-empty" style={{ width: '100%' }}>
                <span className="codicon codicon-debug-alt explorer-empty-icon" />
                <span>Raw Scope Tree data is not loaded yet.</span>
            </div>
        );
    }

    const leftPane = (
        <div className="explorer-list-body">
            <ScopeTree
                treeState={treeState}
                onSelectNode={(node, path) => {
                    setSelectedNode(node);
                    setBreadcrumbs(path);
                }}
                height="100%"
            />
        </div>
    );

    const rightPane = selectedNode ? (
        <DetailsPanel
            node={selectedNode}
            breadcrumbs={breadcrumbs}
            onNodeSelect={(node, path) => {
                setSelectedNode(node);
                setBreadcrumbs(path);
            }}
        />
    ) : (
        <div className="explorer-empty">
            <span className="codicon codicon-debug-alt explorer-empty-icon" />
            <span>
                Scope Debug Inspector — select any raw ScopeManager node on the left to inspect AST children, symbol
                groups, and serialized attributes.
            </span>
        </div>
    );

    return <SplitPane left={leftPane} right={rightPane} initialLeftWidth={340} />;
};
