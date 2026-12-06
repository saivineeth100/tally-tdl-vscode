import React, { useState } from "react";
import { vscode } from "../utils/vscode";
import { PaginatedListDTO, SchemaPropertyDetailDTO } from "../types";
import { sendWebviewRequest } from "../utils/vscodeRequest";

interface SchemaTreeNodeProps {
  prop: SchemaPropertyDetailDTO | any;
  scopeId: string;
  pathSegments?: string[];
  onOpenSchema?: (schemaName: string) => void;
}

export const SchemaTreeNode: React.FC<SchemaTreeNodeProps> = ({
  prop,
  scopeId,
  pathSegments = [],
  onOpenSchema
}) => {
  const propName: string = prop.name || prop.Name || "";
  const isComplex: boolean = Boolean(prop.isComplex ?? prop.IsComplex);
  const isRepeated: boolean = Boolean(prop.isRepeated ?? prop.IsRepeated);
  const objectName: string | undefined = prop.objectName ?? prop.ObjectName;
  const dataType: string | undefined = prop.dataType ?? prop.DataType;
  const isExtension: boolean = Boolean(prop.isExtension ?? prop.IsExtension);
  const udfId: number | undefined = prop.udfId ?? prop.UdfId;

  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState<SchemaPropertyDetailDTO[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [isFetching, setIsFetching] = useState(false);

  const currentPath = [...pathSegments, propName];
  const methodPath = `$${currentPath.join(".")}`;
  const xmlTagName = (() => {
    const clean = propName.trim().toUpperCase().replace(/\s+/g, "");
    return isRepeated && !clean.endsWith(".LIST") ? `<${clean}.LIST>` : `<${clean}>`;
  })();

  const loadPage = async (nextPage: number) => {
    if (!objectName) return;
    setIsFetching(true);
    try {
      const res = await sendWebviewRequest<PaginatedListDTO<SchemaPropertyDetailDTO>>(
        "getSchemaPropertiesPaginated",
        "schemaPropertiesPaginatedResult",
        {
          schemaName: objectName,
          page: nextPage,
          limit: 50
        }
      );
      setChildren(prev => (nextPage === 1 ? res.items : [...prev, ...res.items]));
      setTotalCount(res.totalCount);
      setPage(nextPage);
      setHasMore(res.hasMore);
    } catch {
      // Ignore timeout
    } finally {
      setIsFetching(false);
    }
  };

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isComplex || !objectName) return;

    const willExpand = !expanded;
    setExpanded(willExpand);

    if (willExpand && children.length === 0 && !isFetching) {
      void loadPage(1);
    }
  };

  return (
    <div className="schema-tree-node">
      <div
        className={`schema-tree-row ${isComplex ? "is-complex" : ""}`}
        onClick={handleToggle}
      >
        <div className="schema-tree-row-main">
          {isComplex ? (
            <span
              className={`codicon ${expanded ? "codicon-chevron-down" : "codicon-chevron-right"}`}
              style={{ fontSize: 12, width: 14, color: "var(--muted-text)" }}
              aria-hidden="true"
            />
          ) : (
            <span style={{ width: 14, display: "inline-block" }} />
          )}

          <span className="prop-name-token">{propName}</span>

          {isComplex ? (
            <span style={{ color: "var(--muted-text)" }}>
              {" → "}
              <button
                type="button"
                className="explorer-link-pill"
                onClick={e => {
                  if (onOpenSchema && objectName) {
                    e.stopPropagation();
                    onOpenSchema(objectName);
                  }
                }}
              >
                {objectName || "Object"}
              </button>
            </span>
          ) : (
            <span className="type-tag">
              : {dataType || objectName || "Unknown"}
              {dataType && objectName ? ` → ${objectName}` : ""}
            </span>
          )}

          {isComplex && <span className="explorer-badge badge-complex">Complex</span>}
          {isRepeated && <span className="explorer-badge badge-repeated">Repeated</span>}
          {(isExtension || udfId !== undefined) && (
            <span className="explorer-badge badge-udf">
              {udfId !== undefined ? `UDF #${udfId}` : "UDF / Ext"}
            </span>
          )}
        </div>

        <div className="explorer-row-badges">
          <button
            type="button"
            className="explorer-btn explorer-btn-sm"
            title={`Insert ${methodPath} at editor cursor`}
            onClick={e => {
              e.stopPropagation();
              vscode.postMessage({ command: "insertAtCursor", text: methodPath, isSnippet: false });
            }}
          >
            Insert $Path
          </button>
          <button
            type="button"
            className="explorer-btn explorer-btn-sm"
            title={`Copy ${xmlTagName}`}
            onClick={e => {
              e.stopPropagation();
              vscode.postMessage({ command: "copyText", text: xmlTagName });
            }}
          >
            <span className="codicon codicon-copy" aria-hidden="true" />
            XML
          </button>
        </div>
      </div>

      {expanded && isFetching && children.length === 0 && (
        <div style={{ paddingLeft: "32px", fontSize: "11px", color: "var(--muted-text)", marginTop: "4px" }}>
          Loading properties…
        </div>
      )}

      {expanded && children.length > 0 && (
        <div className="schema-tree-children">
          {children.map(childProp => (
            <SchemaTreeNode
              key={`${currentPath.join(".")}.${childProp.name}`}
              prop={childProp}
              scopeId={scopeId}
              pathSegments={currentPath}
              onOpenSchema={onOpenSchema}
            />
          ))}
          {hasMore && (
            <div style={{ padding: "6px 12px" }}>
              <button
                type="button"
                className="explorer-btn explorer-btn-sm"
                disabled={isFetching}
                onClick={e => {
                  e.stopPropagation();
                  void loadPage(page + 1);
                }}
              >
                {isFetching ? "Loading…" : `Load more (${children.length} of ${totalCount})`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
