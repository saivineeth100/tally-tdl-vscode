import React, { useEffect, useState } from "react";
import { vscode } from "../utils/vscode";
import { SchemaTreeNode } from "./SchemaTreeNode";
import { ScopeDetailsView } from "./ScopeDetailsView";
import { VirtualList } from "./common/VirtualList";
import { sendWebviewRequest } from "../utils/vscodeRequest";
import {
  PaginatedListDTO,
  SchemaPropertyDetailDTO,
  ScopeDetailsDTO,
  ScopeNode,
  SymbolsResult
} from "../types";

interface DetailsPanelProps {
  node: any;
  canGoBack?: boolean;
  onNodeSelect?: (node: any, path: string[]) => void;
  breadcrumbs?: string[];
}

const PAGE_SIZE = 50;

const DetailsPanel: React.FC<DetailsPanelProps> = ({
  node,
  canGoBack,
  onNodeSelect,
  breadcrumbs
}) => {
  const [symbolsResult, setSymbolsResult] = useState<SymbolsResult | null>(null);
  const [schemaPropsResult, setSchemaPropsResult] = useState<PaginatedListDTO<SchemaPropertyDetailDTO> | null>(null);
  const [scopeDetails, setScopeDetails] = useState<ScopeDetailsDTO | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [currentQuery, setCurrentQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isFetching, setIsFetching] = useState(false);
  const [viewStyle, setViewStyle] = useState<"list" | "tree">("list");
  const myReqId = React.useRef(`req_${Math.random().toString(36).substring(2, 9)}`);

  const isSingleSchema =
    node._type === "symbol-group" && typeof node.kind === "string" && node.kind.startsWith("Schema_");
  const schemaNameFromKind = isSingleSchema ? node.kind.substring(7) : "";

  useEffect(() => {
    myReqId.current = `req_${Math.random().toString(36).substring(2, 9)}`;

    if (node._type === "symbol-group") {
      setIsFetching(true);
      setCurrentPage(1);
      setCurrentQuery("");
      setDebouncedQuery("");
      setSymbolsResult(null);
      setSchemaPropsResult(null);
      setScopeDetails(null);

      const handleSymbolsResult = (e: any) => {
        if (!e.detail.reqId || e.detail.reqId === myReqId.current) {
          setSymbolsResult(e.detail.data);
          setIsFetching(false);
        }
      };

      window.addEventListener("symbolsResult", handleSymbolsResult as EventListener);
      return () => window.removeEventListener("symbolsResult", handleSymbolsResult as EventListener);
    } else {
      setSymbolsResult(null);
      setSchemaPropsResult(null);
      setScopeDetails(null);
      setIsFetching(true);

      const targetScopeId =
        node.scopeId ||
        node.id ||
        (node.name ? `${node.definitionType || node.kind}:${node.name}` : undefined);

      const handleScopeDetailsResult = (e: any) => {
        if (!e.detail.reqId || e.detail.reqId === myReqId.current) {
          if (e.detail.data) {
            setScopeDetails(e.detail.data);
          }
          setIsFetching(false);
        }
      };
      window.addEventListener("scopeDetailsResult", handleScopeDetailsResult as EventListener);

      if (targetScopeId) {
        vscode.postMessage({
          command: "getScopeDetails",
          scopeId: targetScopeId,
          projectId: node.projectId,
          reqId: myReqId.current
        });
      } else {
        setIsFetching(false);
      }

      return () =>
        window.removeEventListener("scopeDetailsResult", handleScopeDetailsResult as EventListener);
    }
  }, [node]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(currentQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [currentQuery]);

  useEffect(() => {
    if (node._type === "symbol-group") {
      fetchPage(1, debouncedQuery);
    }
  }, [debouncedQuery, node]);

  const fetchPage = (page: number, query: string) => {
    setIsFetching(true);
    setCurrentPage(page);

    if (isSingleSchema && schemaNameFromKind) {
      sendWebviewRequest<PaginatedListDTO<SchemaPropertyDetailDTO>>(
        "getSchemaPropertiesPaginated",
        "schemaPropertiesPaginatedResult",
        {
          schemaName: schemaNameFromKind,
          page,
          limit: PAGE_SIZE,
          query,
          projectId: node.projectId
        }
      )
        .then(res => {
          setSchemaPropsResult(res);
          setIsFetching(false);
        })
        .catch(() => setIsFetching(false));
      return;
    }

    vscode.postMessage({
      command: "getSymbols",
      scopeId: node.scopeId,
      kind: node.kind,
      page,
      limit: PAGE_SIZE,
      query,
      projectId: node.projectId,
      reqId: myReqId.current
    });
  };

  const handlePageChange = (delta: number) => {
    if (!isFetching) {
      fetchPage(currentPage + delta, currentQuery);
    }
  };

  const handleSearch = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      setDebouncedQuery(currentQuery);
    }
  };

  const handleGoToDefinition = (target: string | any, expectedType?: string) => {
    if (typeof target === "string") {
      const parts = target.split(":");
      if (parts.length >= 2) {
        vscode.postMessage({
          command: "goToDefinition",
          name: parts.slice(1).join(":"),
          expectedType: parts[0],
          projectId: node.projectId
        });
      } else {
        vscode.postMessage({
          command: "goToDefinition",
          name: target,
          expectedType: expectedType || "Unknown",
          projectId: node.projectId
        });
      }
    } else {
      vscode.postMessage({
        command: "goToDefinition",
        name: target.name,
        uri: target.uri,
        start: target.start,
        end: target.end,
        projectId: node.projectId,
        expectedType: target.definitionType || target.kind
      });
    }
  };

  if (node._type === "symbol-group") {
    let displayKind = node.kind || "";
    if (displayKind.startsWith("Attribute_")) displayKind = displayKind.substring(10);
    if (displayKind.startsWith("Schema_")) displayKind = displayKind.substring(7);
    if (displayKind.endsWith("Category")) displayKind = displayKind.replace("Category", "");

    let displayScopeId = node.scopeId || "";
    if (displayScopeId.endsWith("_Attributes")) displayScopeId = displayScopeId.replace("_Attributes", "");
    if (displayScopeId.endsWith("_Schemas")) displayScopeId = displayScopeId.replace("_Schemas", "");

    const totalCount = isSingleSchema
      ? schemaPropsResult?.totalCount ?? 0
      : symbolsResult?.totalCount ?? 0;
    const page = isSingleSchema ? schemaPropsResult?.page ?? 1 : symbolsResult?.page ?? 1;
    const limit = isSingleSchema ? schemaPropsResult?.limit ?? PAGE_SIZE : symbolsResult?.limit ?? PAGE_SIZE;
    const totalPages = Math.ceil(totalCount / limit) || 1;
    const startIdx = totalCount > 0 ? (page - 1) * limit + 1 : 0;
    const endIdx = Math.min(page * limit, totalCount);

    const schemaItems = schemaPropsResult?.items || [];
    const symbolItems = symbolsResult?.symbols || [];

    return (
      <div className="explorer-detail-body" style={{ overflowY: "hidden", display: "flex", flexDirection: "column" }}>
        <div
          style={{
            background: "var(--bg-color)",
            paddingBottom: "12px",
            borderBottom: "1px solid var(--border-color)"
          }}
        >
          <div className="header-row" style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "12px" }}>
            {canGoBack && (
              <button
                type="button"
                className="explorer-btn"
                onClick={() => window.dispatchEvent(new Event("goBack"))}
                title="Go Back"
              >
                ← Back
              </button>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
              <h1 className="node-title">{displayKind}</h1>
              <div className="node-subtitle">under {displayScopeId}</div>
            </div>
            {isSingleSchema && (
              <div className="explorer-view-toggle" style={{ marginLeft: "auto" }}>
                <button
                  type="button"
                  className={viewStyle === "list" ? "active" : ""}
                  onClick={() => setViewStyle("list")}
                >
                  List View
                </button>
                <button
                  type="button"
                  className={viewStyle === "tree" ? "active" : ""}
                  onClick={() => setViewStyle("tree")}
                >
                  Tree View
                </button>
              </div>
            )}
          </div>

          <div className="toolbar" style={{ display: "flex", gap: "12px", alignItems: "center" }}>
            <div className="explorer-search-box" style={{ flex: 1 }}>
              <span className="codicon codicon-search" aria-hidden="true" />
              <input
                type="text"
                placeholder={`Search ${displayKind}...`}
                value={currentQuery}
                onChange={e => setCurrentQuery(e.target.value)}
                onKeyDown={handleSearch}
              />
            </div>

            <div className="pagination">
              <span className="pagination-text">
                {totalCount > 0 ? `${startIdx}-${endIdx} of ${totalCount}` : "0 items"}
              </span>
              <button
                type="button"
                className="explorer-btn explorer-btn-sm"
                onClick={() => handlePageChange(-1)}
                disabled={page <= 1}
              >
                &lt;
              </button>
              <button
                type="button"
                className="explorer-btn explorer-btn-sm"
                onClick={() => handlePageChange(1)}
                disabled={page >= totalPages}
              >
                &gt;
              </button>
            </div>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, marginTop: 12 }}>
          {isFetching && !symbolsResult && !schemaPropsResult ? (
            <div style={{ textAlign: "center", marginTop: "20px" }}>
              <div className="spinner" />
              <div className="loading">Loading...</div>
            </div>
          ) : isSingleSchema ? (
            schemaItems.length === 0 ? (
              <div className="empty-state">No schema properties found</div>
            ) : viewStyle === "tree" ? (
              <div style={{ height: "100%", overflowY: "auto", paddingRight: 8 }}>
                {schemaItems.map(prop => (
                  <SchemaTreeNode
                    key={prop.name}
                    prop={prop}
                    scopeId={node.scopeId}
                    onOpenSchema={targetSchema => {
                      window.location.hash = `#${encodeURIComponent(node.scopeId)}/Schema_${encodeURIComponent(targetSchema)}`;
                    }}
                  />
                ))}
              </div>
            ) : (
              <VirtualList
                items={schemaItems}
                estimateSize={46}
                height="100%"
                getItemKey={p => p.name}
                renderItem={prop => (
                  <div className="explorer-prop-row">
                    <div className="explorer-prop-main">
                      <span className="prop-name-token">{prop.name}</span>
                      {prop.dataType && <span className="type-tag">{prop.dataType}</span>}
                      {prop.objectName && (
                        <button
                          type="button"
                          className="explorer-link-pill"
                          onClick={() => {
                            window.location.hash = `#${encodeURIComponent(node.scopeId)}/Schema_${encodeURIComponent(prop.objectName!)}`;
                          }}
                        >
                          → {prop.objectName}
                        </button>
                      )}
                      {prop.isComplex && <span className="explorer-badge badge-complex">Complex</span>}
                      {prop.isRepeated && <span className="explorer-badge badge-repeated">Repeated</span>}
                      {prop.isExtension && <span className="explorer-badge badge-udf">UDF</span>}
                    </div>
                    <div className="explorer-row-badges">
                      <button
                        type="button"
                        className="explorer-btn explorer-btn-sm"
                        onClick={() =>
                          vscode.postMessage({
                            command: "insertAtCursor",
                            text: `$${prop.name}`,
                            isSnippet: false
                          })
                        }
                      >
                        Insert ${prop.name}
                      </button>
                    </div>
                  </div>
                )}
              />
            )
          ) : symbolItems.length === 0 ? (
            <div className="empty-state">No symbols found</div>
          ) : (
            <VirtualList
              items={symbolItems}
              estimateSize={56}
              height="100%"
              className="references-list"
              getItemKey={(s, idx) => `${s.name}:${idx}`}
              renderItem={(s: any) => (
                <div
                  className="reference-item"
                  style={{ flexDirection: "column", alignItems: "stretch", cursor: "pointer" }}
                  onClick={() => {
                    if (node.kind === "SchemasCategory") {
                      window.location.hash = `#${encodeURIComponent(node.scopeId)}/Schema_${encodeURIComponent(s.name)}`;
                    } else if (node.kind === "AttributesCategory") {
                      window.location.hash = `#${encodeURIComponent(node.scopeId)}/Attribute_${encodeURIComponent(s.name)}`;
                    } else if (onNodeSelect && breadcrumbs) {
                      const rawId = `${s.definitionType || s.kind}:${s.name}`;
                      const sWithScope = {
                        ...s,
                        scopeId: node.projectId
                          ? `::proj::${encodeURIComponent(node.projectId)}::${rawId}`
                          : rawId,
                        projectId: node.projectId,
                        id: rawId,
                        _type: "definition-details"
                      };
                      onNodeSelect(sWithScope, [...breadcrumbs, s.name]);
                    } else {
                      handleGoToDefinition(s);
                    }
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="ref-path">{s.name}</span>
                    <div>
                      {s.structuralChildren && s.structuralChildren.length > 0 && (
                        <span className="badge">{s.structuralChildren.length} Children</span>
                      )}
                      {s.usedDefinitions && s.usedDefinitions.length > 0 && (
                        <span className="badge">{s.usedDefinitions.length} Uses</span>
                      )}
                      {s.modifiersCount ? (
                        <span className="explorer-badge badge-override">
                          {s.modifiersCount} Modifiers
                        </span>
                      ) : null}
                      <span className="badge">{s.definitionType || s.kind || "Unknown"}</span>
                    </div>
                  </div>
                  {s.description && (
                    <div style={{ fontSize: "11px", color: "var(--muted-text)", marginTop: 4 }}>
                      {s.description}
                    </div>
                  )}
                </div>
              )}
            />
          )}
        </div>
      </div>
    );
  }

  if (isFetching && !scopeDetails) {
    return (
      <div className="loading">
        <div className="spinner" />
        <span>Loading scope details…</span>
      </div>
    );
  }

  if (scopeDetails) {
    return (
      <ScopeDetailsView
        details={scopeDetails}
        canGoBack={canGoBack}
        onNodeSelect={onNodeSelect}
        breadcrumbs={breadcrumbs}
      />
    );
  }

  const displayNode: ScopeNode | any = node;
  return (
    <div className="explorer-empty">
      <span>Select a definition or category to inspect ({displayNode?.name || "Idle"}).</span>
    </div>
  );
};

export default DetailsPanel;
