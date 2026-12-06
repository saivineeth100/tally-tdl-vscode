import React, { useState, useEffect } from "react";
import { vscode } from "../utils/vscode";
import {
  ScopeDetailsDTO,
  ScopeDetailChild,
  ScopeDetailVariable,
  ScopeDetailFormula,
  ScopeModifierContributorDTO
} from "../types";
import { EffectiveViewTab } from "./EffectiveViewTab";

interface ScopeDetailsViewProps {
  details: ScopeDetailsDTO;
  canGoBack?: boolean;
  onNodeSelect?: (node: any, path: string[]) => void;
  breadcrumbs?: string[];
}

export const ScopeDetailsView: React.FC<ScopeDetailsViewProps> = ({
  details,
  canGoBack,
  onNodeSelect,
  breadcrumbs = []
}) => {
  const [filterQuery, setFilterQuery] = useState("");
  const [activeSubTab, setActiveSubTab] = useState<"overview" | "modifiers" | "effective">("overview");

  useEffect(() => {
    setActiveSubTab("overview");
    setFilterQuery("");
  }, [details.id]);

  const handleGoToSource = () => {
    vscode.postMessage({
      command: "goToDefinition",
      name: details.name,
      uri: details.uri,
      start: details.start,
      end: details.end,
      projectId: details.projectId,
      expectedType: details.definitionType || details.kind
    });
  };

  const handleGenerateModifierStub = () => {
    vscode.postMessage({
      command: "generateModifierStub",
      definitionType: details.definitionType || details.kind,
      name: details.name,
      modifierKind: "#"
    });
  };

  const handleDrillDown = (child: ScopeDetailChild) => {
    if (onNodeSelect) {
      const childNode = {
        _type: "definition-details",
        id: child.id,
        scopeId: child.id,
        projectId: details.projectId,
        name: child.name,
        definitionType: child.definitionType,
        uri: child.uri,
        start: child.start,
        end: child.end
      };
      onNodeSelect(childNode, [...breadcrumbs, child.name]);
    } else {
      vscode.postMessage({
        command: "goToDefinition",
        name: child.name,
        uri: child.uri,
        start: child.start,
        end: child.end,
        projectId: details.projectId,
        expectedType: child.definitionType
      });
    }
  };

  const handleNavigateToTarget = (target: string, expectedType?: string) => {
    let cleanTarget = target;
    let targetProjectId = details.projectId;
    if (cleanTarget.startsWith("::proj::")) {
      const sep = cleanTarget.indexOf("::", 8);
      if (sep !== -1) {
        targetProjectId = decodeURIComponent(cleanTarget.slice(8, sep));
        cleanTarget = cleanTarget.slice(sep + 2);
      }
    }
    const parts = cleanTarget.split(":");
    const type = parts.length > 1 ? parts[0] : expectedType || "Unknown";
    const name = parts.length > 1 ? parts.slice(1).join(":") : cleanTarget;

    if (onNodeSelect) {
      const rawId = cleanTarget.includes(":") ? cleanTarget : `${type}:${name}`;
      const namespacedId = targetProjectId
        ? `::proj::${encodeURIComponent(targetProjectId)}::${rawId}`
        : rawId;
      const targetNode = {
        _type: "definition-details",
        id: namespacedId,
        scopeId: namespacedId,
        projectId: targetProjectId,
        name,
        definitionType: type
      };
      onNodeSelect(targetNode, [...breadcrumbs, name]);
    } else {
      vscode.postMessage({
        command: "goToDefinition",
        name,
        projectId: targetProjectId,
        expectedType: type
      });
    }
  };

  const q = filterQuery.toLowerCase().trim();

  const variablesList: ScopeDetailVariable[] = details.variables || [];
  const filteredVariables = q
    ? variablesList.filter(
        (v: ScopeDetailVariable) =>
          v.name.toLowerCase().includes(q) ||
          (v.dataType && v.dataType.toLowerCase().includes(q)) ||
          (v.value && v.value.toLowerCase().includes(q))
      )
    : variablesList;

  const formulasList: ScopeDetailFormula[] = details.formulas || [];
  const filteredFormulas = q
    ? formulasList.filter(
        (f: ScopeDetailFormula) =>
          f.name.toLowerCase().includes(q) ||
          (f.value && f.value.toLowerCase().includes(q))
      )
    : formulasList;

  const filteredChildrenByType: Record<string, ScopeDetailChild[]> = {};
  const childrenMap: Record<string, ScopeDetailChild[]> = details.childrenByType || {};
  for (const [type, children] of Object.entries(childrenMap)) {
    const list: ScopeDetailChild[] = children || [];
    const matching = q
      ? list.filter(
          (c: ScopeDetailChild) =>
            c.name.toLowerCase().includes(q) ||
            c.definitionType.toLowerCase().includes(q) ||
            type.toLowerCase().includes(q)
        )
      : list;
    if (matching.length > 0) {
      filteredChildrenByType[type] = matching;
    }
  }

  const fetchedList: string[] = details.fetchedFields || [];
  const filteredFetchedFields = q
    ? fetchedList.filter((f: string) => f.toLowerCase().includes(q))
    : fetchedList;

  const computedList: string[] = details.computedFields || [];
  const filteredComputedFields = q
    ? computedList.filter((f: string) => f.toLowerCase().includes(q))
    : computedList;

  const totalChildrenCount = Object.values(childrenMap).reduce(
    (sum: number, list: ScopeDetailChild[]) => sum + (list ? list.length : 0),
    0
  );

  const hasAnyContent =
    totalChildrenCount > 0 ||
    variablesList.length > 0 ||
    formulasList.length > 0 ||
    fetchedList.length > 0 ||
    computedList.length > 0 ||
    (details.usedDefinitions && details.usedDefinitions.length > 0);

  const isProjectDef =
    details.id !== "global" &&
    details.id !== "project" &&
    details.id !== "system";

  const modifiersList: ScopeModifierContributorDTO[] = details.modifiers || [];
  const modifiersBadgeCount = modifiersList.length || details.modifiersCount || 0;
  const isBaseTdl = Boolean(details.uri?.startsWith("basetdl://"));

  const formatFileDisplay = (raw: string): string => {
    let clean = raw.replace(/^file:(?:file:\/\/\/?)?/i, "").replace(/^file:\/\/\/?/i, "");
    try {
      clean = decodeURIComponent(clean);
    } catch {
      // keep raw
    }
    return clean;
  };

  const isFileScope = details.kind === "File";
  const displayName = isFileScope && details.name.includes(":/")
    ? formatFileDisplay(details.name).split(/[\\/]/).pop() || details.name
    : details.name;
  const rawSubId = details.id ? details.id.replace(/^::proj::[^:]+::/, "") : "";
  const displaySubId = isFileScope ? formatFileDisplay(rawSubId) : rawSubId;

  return (
    <div className="scope-details-view">
      {/* Sticky Header */}
      <div className="scope-header-sticky">
        <div className="header-row">
          <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0, flex: 1 }}>
            {canGoBack && (
              <button
                type="button"
                className="explorer-btn"
                onClick={() => window.dispatchEvent(new Event("goBack"))}
                title="Go Back"
              >
                <span className="codicon codicon-arrow-left" aria-hidden="true" />
                Back
              </button>
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                <h1 className="node-title">{displayName}</h1>
                <span className="scope-type-pill">
                  {details.definitionType || details.kind}
                </span>
                {modifiersBadgeCount > 0 && (
                  <button
                    type="button"
                    className="explorer-badge badge-override"
                    onClick={() => setActiveSubTab("modifiers")}
                    title="View all modifiers, variants & Local overrides"
                    style={{ cursor: "pointer" }}
                  >
                    {modifiersBadgeCount} Modifiers
                  </button>
                )}
              </div>
              <div className="node-subtitle">
                <span>{details.kind} Scope</span>
                {details.projectName && <span>• {details.projectName}</span>}
                {displaySubId && displaySubId !== displayName && (
                  <span style={{ fontFamily: "var(--font-mono)", opacity: 0.75 }}>
                    ({displaySubId})
                  </span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", flexShrink: 0 }}>
            {isProjectDef && details.definitionType && (
              <button
                type="button"
                className="explorer-btn"
                onClick={handleGenerateModifierStub}
                title="Insert [#Type: Name] modifier stub at active editor cursor"
              >
                <span className="codicon codicon-add" aria-hidden="true" />
                #Modifier Stub
              </button>
            )}
            {isProjectDef && (
              <button
                type="button"
                className="explorer-btn explorer-btn-primary"
                onClick={handleGoToSource}
                title={isBaseTdl ? "Open Base TDL preview" : "Jump to source code"}
              >
                <span className="codicon codicon-go-to-file" aria-hidden="true" />
                {isBaseTdl ? "View Base Preview" : "Go to Source"}
              </button>
            )}
          </div>
        </div>

        {/* Sub-Tabs Bar */}
        <div className="explorer-subtabs" role="tablist" aria-label="Definition Detail Tabs">
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "overview"}
            className={`explorer-subtab-btn ${activeSubTab === "overview" ? "active" : ""}`}
            onClick={() => setActiveSubTab("overview")}
          >
            <span className="codicon codicon-preview" aria-hidden="true" />
            Overview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "modifiers"}
            className={`explorer-subtab-btn ${activeSubTab === "modifiers" ? "active" : ""}`}
            onClick={() => setActiveSubTab("modifiers")}
          >
            <span className="codicon codicon-diff" aria-hidden="true" />
            Modifiers ({modifiersBadgeCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === "effective"}
            className={`explorer-subtab-btn ${activeSubTab === "effective" ? "active" : ""}`}
            onClick={() => setActiveSubTab("effective")}
          >
            <span className="codicon codicon-layers" aria-hidden="true" />
            Effective Merged View
          </button>
        </div>
      </div>

      {activeSubTab === "effective" && (
        <EffectiveViewTab scopeId={details.id} projectId={details.projectId} />
      )}

      {activeSubTab === "modifiers" && (
        <div className="section">
          <h3 className="section-title">Modifiers, Variants & Local Overrides ({modifiersList.length})</h3>
          {modifiersList.length === 0 ? (
            <div className="empty-state">
              <span className="codicon codicon-diff explorer-empty-icon" />
              <span>
                No <code>#Modifier</code>, <code>*Reinitialize</code>, <code>Option</code>, <code>Switch</code>, or{" "}
                <code>Local</code> contributors found targeting {details.name}.
              </span>
            </div>
          ) : (
            <div className="references-list">
              {modifiersList.map((mod, idx) => (
                <div
                  key={idx}
                  className="reference-item card-interactive"
                  onClick={() => {
                    if (mod.uri) {
                      vscode.postMessage({
                        command: "goToDefinition",
                        uri: mod.uri,
                        start: mod.start,
                        end: mod.end,
                        projectId: mod.projectId
                      });
                    }
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className="explorer-badge badge-override">{mod.modifierKind}</span>
                      <span className="ref-path">{mod.summary || mod.targetId}</span>
                      {mod.condition && <span className="explorer-badge badge-use">when {mod.condition}</span>}
                    </div>
                    {mod.uri && (
                      <span
                        style={{
                          fontSize: 11,
                          color: "var(--muted-text)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {mod.uri}
                      </span>
                    )}
                  </div>
                  <span className="explorer-btn explorer-btn-sm">
                    Jump
                    <span className="codicon codicon-arrow-right" aria-hidden="true" />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeSubTab === "overview" && (
        <>
          <div className="cards-grid scope-properties-grid">
            <div className="card">
              <span className="card-label">Scope Level</span>
              <span className="card-value">{details.definitionType || details.kind}</span>
            </div>

            {(details.objectScope || details.inferredObjectScope) && (
              <div
                className="card card-interactive"
                onClick={() =>
                  handleNavigateToTarget(details.objectScope || details.inferredObjectScope!, "Schema")
                }
              >
                <span className="card-label">
                  {details.objectScope ? "Linked Schema" : "Inferred Schema"}
                </span>
                <span className="card-value link-text" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <span className="codicon codicon-symbol-class" aria-hidden="true" />
                  {details.objectScope || details.inferredObjectScope}
                </span>
              </div>
            )}

            {details.collectionScope && (
              <div
                className="card card-interactive"
                onClick={() => handleNavigateToTarget(details.collectionScope!, "Collection")}
              >
                <span className="card-label">Linked Collection</span>
                <span className="card-value link-text" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <span className="codicon codicon-database" aria-hidden="true" />
                  {details.collectionScope}
                </span>
              </div>
            )}

            {details.structuralParents && details.structuralParents.length > 0 && (
              <div className="card">
                <span className="card-label">Parent Scope</span>
                <span className="card-value">
                  {details.structuralParents.map((p: string, idx: number) => (
                    <span key={idx}>
                      <a
                        href="#"
                        className="link-text"
                        onClick={e => {
                          e.preventDefault();
                          handleNavigateToTarget(p);
                        }}
                      >
                        {p.replace(/^::proj::[^:]+::/, "")}
                      </a>
                      {idx < details.structuralParents!.length - 1 ? ", " : ""}
                    </span>
                  ))}
                </span>
              </div>
            )}
          </div>

          {hasAnyContent && (
            <div className="explorer-search-box">
              <span className="codicon codicon-filter" aria-hidden="true" />
              <input
                type="text"
                placeholder={`Filter components, variables, formulas in ${details.name}...`}
                value={filterQuery}
                onChange={e => setFilterQuery(e.target.value)}
              />
              {filterQuery && (
                <button
                  type="button"
                  className="omnibox-clear-btn"
                  onClick={() => setFilterQuery("")}
                  title="Clear filter"
                  aria-label="Clear detail filter"
                >
                  <span className="codicon codicon-close" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {Object.keys(filteredChildrenByType).length > 0 && (
            <div className="section">
              <h3 className="section-title">
                Structural Components (
                {Object.values(filteredChildrenByType).reduce((acc, l) => acc + l.length, 0)})
              </h3>
              <div className="structural-groups-container">
                {Object.entries(filteredChildrenByType).map(([type, children]) => (
                  <div key={type} className="structural-type-group">
                    <div className="structural-type-header">
                      <span className="structural-type-name">{type}s</span>
                      <span className="explorer-badge">{children.length}</span>
                    </div>
                    <div className="structural-children-grid">
                      {children.map((child, idx) => (
                        <div
                          key={idx}
                          className="child-card card-interactive"
                          onClick={() => handleDrillDown(child)}
                          title={`Inspect ${child.definitionType} ${child.name}`}
                        >
                          <div className="child-card-header">
                            <span className="child-name">{child.name}</span>
                            <span className="codicon codicon-arrow-right child-arrow" aria-hidden="true" />
                          </div>
                          <div className="child-card-meta">
                            <span className="explorer-badge badge-child-type">{child.definitionType}</span>
                            {child.childCount !== undefined && child.childCount > 0 && (
                              <span className="explorer-badge badge-child-count">
                                {child.childCount} Sub-items
                              </span>
                            )}
                            {child.description && (
                              <span className="child-desc" title={child.description}>
                                {child.description}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {filteredVariables.length > 0 && (
            <div className="section">
              <h3 className="section-title">Variables ({filteredVariables.length})</h3>
              <div className="scope-table-card">
                <table className="scope-data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Data Type</th>
                      <th>Value / Default</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredVariables.map((v: ScopeDetailVariable, idx: number) => (
                      <tr key={idx}>
                        <td className="table-col-name">
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <code>{v.name}</code>
                            {v.isSystemVariable && <span className="explorer-badge badge-system">System</span>}
                          </div>
                        </td>
                        <td className="table-col-type">
                          <span className="type-tag">{v.dataType || "Variable"}</span>
                        </td>
                        <td className="table-col-value">
                          {v.value !== undefined ? <code>{v.value}</code> : <span className="muted-dash">—</span>}
                        </td>
                        <td className="table-col-desc">
                          {v.description || <span className="muted-dash">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {filteredFormulas.length > 0 && (
            <div className="section">
              <h3 className="section-title">Formulas ({filteredFormulas.length})</h3>
              <div className="scope-table-card">
                <table className="scope-data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Expression / Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredFormulas.map((f: ScopeDetailFormula, idx: number) => (
                      <tr key={idx}>
                        <td className="table-col-name">
                          <code>{f.name}</code>
                        </td>
                        <td className="table-col-value">
                          {f.value !== undefined ? (
                            <code className="formula-code">{f.value}</code>
                          ) : (
                            <span className="muted-dash">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {(filteredFetchedFields.length > 0 || filteredComputedFields.length > 0) && (
            <div className="section">
              <h3 className="section-title">
                Field Declarations ({filteredFetchedFields.length + filteredComputedFields.length})
              </h3>
              <div className="cards-grid">
                {filteredFetchedFields.length > 0 && (
                  <div className="field-group-card">
                    <span className="card-label">Fetched Fields ({filteredFetchedFields.length})</span>
                    <div className="pills-container">
                      {filteredFetchedFields.map((field: string, idx: number) => (
                        <span key={idx} className="field-pill field-pill-fetched">
                          {field}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {filteredComputedFields.length > 0 && (
                  <div className="field-group-card">
                    <span className="card-label">Computed Fields ({filteredComputedFields.length})</span>
                    <div className="pills-container">
                      {filteredComputedFields.map((field: string, idx: number) => (
                        <span key={idx} className="field-pill field-pill-computed">
                          {field}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {details.usedDefinitions && details.usedDefinitions.length > 0 && (
            <div className="section">
              <h3 className="section-title">Used Definitions ({details.usedDefinitions.length})</h3>
              <div className="references-list">
                {details.usedDefinitions.map((useId: string, idx: number) => (
                  <div
                    key={idx}
                    className="reference-item card-interactive"
                    onClick={() => handleNavigateToTarget(useId, "Use")}
                    title={`Inspect ${useId}`}
                  >
                    <span className="ref-path">{useId.replace(/^::proj::[^:]+::/, "")}</span>
                    <span className="explorer-badge badge-use">Use</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!hasAnyContent && (
            <div className="empty-state">
              <span className="codicon codicon-info explorer-empty-icon" />
              <span>No child components, variables, formulas, or field declarations found in this scope.</span>
            </div>
          )}
        </>
      )}
    </div>
  );
};
