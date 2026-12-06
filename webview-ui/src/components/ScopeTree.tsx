import React, { useMemo, useState } from "react";
import { vscode } from "../utils/vscode";
import { ScopeNode } from "../types";
import {
  FlattenedTreeRow,
  NormalizedTreeState,
  flattenVisibleTree,
  normalizeScopeRoots
} from "../utils/normalizedTreeStore";
import { VirtualList } from "./common/VirtualList";

interface ScopeTreeProps {
  data?: ScopeNode;
  treeState?: NormalizedTreeState;
  onSelectNode: (node: any, path: string[]) => void;
  height?: number | string;
}

function formatNodeDisplay(row: FlattenedTreeRow) {
  const { node, isSymbolGroup } = row;
  const currentId = isSymbolGroup ? node.kind : node.id || node.name || "Unknown";
  const displayName = isSymbolGroup ? currentId : node.name || currentId;

  let displayNodeKind = node.kind || "";
  if (displayNodeKind.endsWith("Category")) displayNodeKind = displayNodeKind.replace("Category", "");

  let displayNodeId = displayName;
  if (displayNodeId.endsWith("_Attributes")) displayNodeId = "Attributes";
  if (displayNodeId.endsWith("_Schemas")) displayNodeId = "Schemas";
  if (displayNodeId.endsWith("_Definitions")) displayNodeId = "Definitions";
  if (displayNodeId.endsWith("_Structural")) displayNodeId = "Structural Hierarchy";
  if (displayNodeId.endsWith("_Files")) displayNodeId = "Files";

  if (isSymbolGroup) {
    if (displayNodeId.startsWith("Attribute_")) displayNodeId = displayNodeId.substring(10);
    if (displayNodeId.startsWith("Schema_")) displayNodeId = displayNodeId.substring(7);
  }

  const showBadge =
    Boolean(displayNodeKind) &&
    displayNodeKind.toLowerCase() !== displayNodeId.toLowerCase() &&
    !isSymbolGroup &&
    !row.isLoadingRow;

  return { currentId, displayNodeId, displayNodeKind, showBadge };
}

const ScopeTree: React.FC<ScopeTreeProps> = ({ data, treeState, onSelectNode, height = '100%' }) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string>("");

  const effectiveState = useMemo<NormalizedTreeState | null>(() => {
    if (treeState) return treeState;
    if (data) return normalizeScopeRoots([data]);
    return null;
  }, [treeState, data]);

  const rows = useMemo(() => {
    if (!effectiveState) return [];
    return flattenVisibleTree(effectiveState, expandedIds);
  }, [effectiveState, expandedIds]);

  if (!effectiveState || rows.length === 0) return null;

  const handleRowClick = (row: FlattenedTreeRow) => {
    if (row.isLoadingRow) return;
    const { node, isSymbolGroup, parentScopeId } = row;
    const currentId = isSymbolGroup ? node.kind : node.id || node.name || "Unknown";
    const hasChildren =
      !isSymbolGroup &&
      (node.hasChildren ||
        (node.childIds && node.childIds.length > 0) ||
        (node.children && node.children.length > 0) ||
        (node.symbolGroups && node.symbolGroups.length > 0));

    if (hasChildren) {
      setExpandedIds(prev => {
        const next = new Set(prev);
        if (next.has(currentId)) {
          next.delete(currentId);
        } else {
          next.add(currentId);
          if (node.hasChildren && !node._childrenLoaded) {
            vscode.postMessage({
              command: "getChildren",
              scopeId: currentId
            });
          }
        }
        return next;
      });
    }

    setSelectedKey(row.rowKey);

    if (isSymbolGroup && parentScopeId) {
      window.location.hash = `#${encodeURIComponent(parentScopeId)}/${encodeURIComponent(node.kind)}`;
      onSelectNode({ _type: "symbol-group", kind: node.kind, scopeId: parentScopeId }, [
        parentScopeId,
        node.kind
      ]);
    } else if (node.kind === "AttributesCategory" || node.kind === "SchemasCategory") {
      window.location.hash = `#${encodeURIComponent(node.id)}/${encodeURIComponent(node.kind)}`;
      onSelectNode({ _type: "symbol-group", kind: node.kind, scopeId: node.id }, [node.id]);
    } else if (
      node.kind === "Structural Hierarchy" ||
      node.kind === "DefinitionsCategory" ||
      node.kind === "FilesCategory" ||
      node.kind === "Folder"
    ) {
      // Folder container only expands/collapses
    } else {
      window.location.hash = `#${encodeURIComponent(node.id)}`;
      onSelectNode({ _type: "scope", scopeId: node.id, projectId: node.projectId }, [
        node.name || node.id
      ]);
    }
  };

  return (
    <VirtualList
      items={rows}
      estimateSize={30}
      height={height}
      getItemKey={row => row.rowKey}
      renderItem={row => {
        if (row.isLoadingRow) {
          return (
            <div
              style={{
                padding: "4px 16px",
                fontSize: 12,
                color: "var(--muted-text)",
                fontStyle: "italic",
                paddingLeft: (row.depth + 1) * 16
              }}
            >
              Loading...
            </div>
          );
        }

        const { node, depth, isSymbolGroup, symbolCount } = row;
        const { currentId, displayNodeId, displayNodeKind, showBadge } = formatNodeDisplay(row);
        const isOpen = expandedIds.has(currentId);
        const hasChildren =
          !isSymbolGroup &&
          (node.hasChildren ||
            (node.childIds && node.childIds.length > 0) ||
            (node.children && node.children.length > 0) ||
            (node.symbolGroups && node.symbolGroups.length > 0));

        return (
          <div
            className={`tree-item ${isOpen ? "open" : ""} ${isSymbolGroup ? "symbol-group" : ""} ${
              selectedKey === row.rowKey ? "selected" : ""
            }`}
            onClick={() => handleRowClick(row)}
            data-type={isSymbolGroup ? "symbol-group" : "scope"}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            <span className={`caret ${hasChildren ? "has-children" : ""}`}>
              {hasChildren ? (
                <span
                  className={`codicon ${isOpen ? "codicon-chevron-down" : "codicon-chevron-right"}`}
                  style={{ fontSize: 12 }}
                  aria-hidden="true"
                />
              ) : null}
            </span>
            <span className="node-label">
              {displayNodeId}
            </span>
            {showBadge && <span className="badge">{displayNodeKind}</span>}
            {isSymbolGroup && <span className="badge">{symbolCount}</span>}
          </div>
        );
      }}
    />
  );
};

export default ScopeTree;
