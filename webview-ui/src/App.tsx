import React, { useEffect, useState } from "react";
import { vscode } from "./utils/vscode";
import { ApiPlayground } from "./components/playground/ApiPlayground";
import {
  BaseTdlIndexDTO,
  DocsIndexDTO,
  ProjectIndexDTO,
  ScopeNode,
  WebviewMessage
} from "./types";
import { ErrorBoundary } from "./components/ErrorBoundary";
import {
  ExplorerFocusTarget,
  TallyExplorerApp
} from "./components/explorer/TallyExplorerApp";

const FORWARDED_EVENTS = new Set([
  "symbolsResult",
  "scopeNodeResult",
  "scopeDetailsResult",
  "searchExplorerResult",
  "projectIndexResult",
  "baseTdlIndexResult",
  "docsIndexResult",
  "globalListResult",
  "schemaPropertiesPaginatedResult",
  "effectiveDefinitionResult",
  "childrenResult",
  "scopeDidChange",
  "configUpdate",
  "focusTarget"
]);

const App = () => {
  const [currentView, setCurrentView] = useState<"scopeExplorer" | "apiPlayground" | null>(() => {
    if (typeof (window as any).__INITIAL_VIEW__ === "string") {
      return (window as any).__INITIAL_VIEW__;
    }
    const urlParams = new URLSearchParams(window.location.search);
    const viewParam = urlParams.get("view");
    if (viewParam === "apiPlayground" || viewParam === "scopeExplorer") return viewParam;
    const state = vscode.getState() as { view?: "scopeExplorer" | "apiPlayground" } | undefined;
    return state?.view || null;
  });

  const [treeData, setTreeData] = useState<ScopeNode[] | null>(() => {
    const state = vscode.getState() as { treeData?: ScopeNode[] } | undefined;
    return state?.treeData || null;
  });
  const [projectIndex, setProjectIndex] = useState<ProjectIndexDTO | null>(null);
  const [baseTdlIndex, setBaseTdlIndex] = useState<BaseTdlIndexDTO | null>(null);
  const [docsIndex, setDocsIndex] = useState<DocsIndexDTO | null>(null);
  const [showDebugTab, setShowDebugTab] = useState<boolean>(false);
  const [focusTarget, setFocusTarget] = useState<ExplorerFocusTarget | undefined>(undefined);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data as WebviewMessage;
      if (!message || !message.command) return;

      if (message.command === "setView") {
        if (message.view === "apiPlayground" || message.view === "scopeExplorer") {
          setCurrentView(message.view);
          const prevState = vscode.getState() || {};
          vscode.setState({ ...prevState, view: message.view });
        }
        return;
      }

      if (message.command === "render") {
        if (message.data) {
          setTreeData(message.data);
          const prevState = vscode.getState() || {};
          vscode.setState({ ...prevState, treeData: message.data });
        }
        if (message.projectIndex !== undefined) setProjectIndex(message.projectIndex);
        if (message.baseTdlIndex !== undefined) setBaseTdlIndex(message.baseTdlIndex);
        if (message.docsIndex !== undefined) setDocsIndex(message.docsIndex);
        if (typeof message.showDebugTab === "boolean") setShowDebugTab(message.showDebugTab);
        if (message.focusTarget) setFocusTarget(message.focusTarget);
        return;
      }

      if (FORWARDED_EVENTS.has(message.command)) {
        window.dispatchEvent(new CustomEvent(message.command, { detail: message }));
      }
    };

    window.addEventListener("message", handleMessage);
    vscode.postMessage({ command: "ready" });

    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, []);

  if (!currentView) {
    return (
      <div className="view-loading-wrapper">
        <div className="view-loading-spinner"></div>
        <div className="view-loading-text">Loading...</div>
      </div>
    );
  }

  if (currentView === "apiPlayground") {
    return (
      <ErrorBoundary>
        <ApiPlayground />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <TallyExplorerApp
        initialScopeData={treeData}
        initialProjectIndex={projectIndex}
        initialBaseTdlIndex={baseTdlIndex}
        initialDocsIndex={docsIndex}
        initialShowDebugTab={showDebugTab}
        initialFocusTarget={focusTarget}
      />
    </ErrorBoundary>
  );
};

export default App;
