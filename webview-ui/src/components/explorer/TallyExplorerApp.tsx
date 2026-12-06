import React, { useEffect, useState } from 'react';
import {
    BaseTdlIndexDTO,
    DocsIndexDTO,
    ExplorerSearchHitDTO,
    ProjectIndexDTO,
    ScopeNode
} from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';
import { OmniboxSearch } from './OmniboxSearch';
import { ProjectTab } from './ProjectTab';
import { BaseTdlTab } from './BaseTdlTab';
import { SchemasTab } from './SchemasTab';
import { DocsCategory, DocsReferenceTab } from './DocsReferenceTab';
import { ScopeDebugTab } from './ScopeDebugTab';

export type ExplorerTabId = 'project' | 'basetdl' | 'schemas' | 'docs' | 'debug';

export interface ExplorerFocusTarget {
    tab?: ExplorerTabId;
    category?: DocsCategory;
    scopeId?: string;
    projectId?: string;
    query?: string;
    schemaName?: string;
    defType?: string;
    name?: string;
}

interface TallyExplorerAppProps {
    initialScopeData: ScopeNode[] | ScopeNode | null;
    initialProjectIndex: ProjectIndexDTO | null;
    initialBaseTdlIndex: BaseTdlIndexDTO | null;
    initialDocsIndex: DocsIndexDTO | null;
    initialShowDebugTab?: boolean;
    initialFocusTarget?: ExplorerFocusTarget;
}

export const TallyExplorerApp: React.FC<TallyExplorerAppProps> = ({
    initialScopeData,
    initialProjectIndex,
    initialBaseTdlIndex,
    initialDocsIndex,
    initialShowDebugTab = false,
    initialFocusTarget
}) => {
    const [activeTab, setActiveTab] = useState<ExplorerTabId>(initialFocusTarget?.tab || 'project');
    const [scopeData, setScopeData] = useState<ScopeNode[] | ScopeNode | null>(initialScopeData);
    const [projectIndex, setProjectIndex] = useState<ProjectIndexDTO | null>(initialProjectIndex);
    const [baseTdlIndex, setBaseTdlIndex] = useState<BaseTdlIndexDTO | null>(initialBaseTdlIndex);
    const [docsIndex, setDocsIndex] = useState<DocsIndexDTO | null>(initialDocsIndex);
    const [configShowDebug, setConfigShowDebug] = useState<boolean>(initialShowDebugTab);
    const [manualDebugToggle, setManualDebugToggle] = useState<boolean>(false);

    const [selectedProjectId, setSelectedProjectId] = useState<string | undefined>(
        initialFocusTarget?.projectId || initialProjectIndex?.projectId
    );
    const [selectedProjectScopeId, setSelectedProjectScopeId] = useState<string | undefined>(
        initialFocusTarget?.tab === 'project' ? initialFocusTarget.scopeId : undefined
    );
    const [selectedBaseScopeId, setSelectedBaseScopeId] = useState<string | undefined>(
        initialFocusTarget?.tab === 'basetdl' ? initialFocusTarget.scopeId : undefined
    );
    const [pinnedSchemaName, setPinnedSchemaName] = useState<string | undefined>(initialFocusTarget?.schemaName);
    const [docsFocus, setDocsFocus] = useState<{
        category: DocsCategory;
        query: string;
        name?: string;
    }>({
        category: initialFocusTarget?.category || 'functions',
        query: initialFocusTarget?.query || '',
        name: initialFocusTarget?.name
    });
    const [omniboxQuery, setOmniboxQuery] = useState<string | undefined>(initialFocusTarget?.query);

    const isDebugTabVisible = configShowDebug || manualDebugToggle || activeTab === 'debug';

    const applyFocusTarget = (target?: ExplorerFocusTarget) => {
        if (!target) return;
        if (target.projectId) {
            setSelectedProjectId(target.projectId);
        }
        if (target.tab) {
            setActiveTab(target.tab);
        }
        if (target.tab === 'project' && target.scopeId) {
            setSelectedProjectScopeId(target.scopeId);
        } else if (target.tab === 'basetdl' && target.scopeId) {
            setSelectedBaseScopeId(target.scopeId);
        } else if (target.tab === 'schemas' && target.schemaName) {
            setPinnedSchemaName(target.schemaName);
        } else if (target.tab === 'docs') {
            setDocsFocus({
                category: target.category || 'functions',
                query: target.query ?? target.name ?? '',
                name: target.name
            });
        }
        if (target.query !== undefined) {
            setOmniboxQuery(target.query);
        }
    };

    useEffect(() => {
        setScopeData(initialScopeData);
    }, [initialScopeData]);

    useEffect(() => {
        if (initialProjectIndex) {
            setProjectIndex(initialProjectIndex);
            setSelectedProjectId(prev => prev || initialProjectIndex.projectId);
        }
    }, [initialProjectIndex]);

    useEffect(() => {
        if (initialBaseTdlIndex) setBaseTdlIndex(initialBaseTdlIndex);
    }, [initialBaseTdlIndex]);

    useEffect(() => {
        if (initialDocsIndex) setDocsIndex(initialDocsIndex);
    }, [initialDocsIndex]);

    useEffect(() => {
        setConfigShowDebug(initialShowDebugTab);
    }, [initialShowDebugTab]);

    useEffect(() => {
        applyFocusTarget(initialFocusTarget);
    }, [initialFocusTarget]);

    useEffect(() => {
        const handleScopeDidChange = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (!detail) return;
            if (detail.data) setScopeData(detail.data);
            if (detail.projectIndex) setProjectIndex(detail.projectIndex);
            if (detail.baseTdlIndex) setBaseTdlIndex(detail.baseTdlIndex);
        };

        const handleConfigUpdate = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail && typeof detail.showDebugTab === 'boolean') {
                setConfigShowDebug(detail.showDebugTab);
            }
        };

        const handleFocusTarget = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            applyFocusTarget(detail?.target || detail);
        };

        window.addEventListener('scopeDidChange', handleScopeDidChange);
        window.addEventListener('configUpdate', handleConfigUpdate);
        window.addEventListener('focusTarget', handleFocusTarget);
        return () => {
            window.removeEventListener('scopeDidChange', handleScopeDidChange);
            window.removeEventListener('configUpdate', handleConfigUpdate);
            window.removeEventListener('focusTarget', handleFocusTarget);
        };
    }, []);

    const handleSelectProject = (projectId: string) => {
        setSelectedProjectId(projectId);
        setSelectedProjectScopeId(undefined);
        sendWebviewRequest<ProjectIndexDTO>('getProjectIndex', 'projectIndexResult', {
            projectId
        })
            .then(idx => setProjectIndex(idx))
            .catch(() => {});
    };

    const handleSelectOmniboxHit = (hit: ExplorerSearchHitDTO) => {
        if (hit.category === 'project') {
            if (hit.projectId) {
                setSelectedProjectId(hit.projectId);
            }
            if (hit.scopeId) {
                setSelectedProjectScopeId(hit.scopeId);
            }
            setActiveTab('project');
        } else if (hit.category === 'basetdl') {
            if (hit.scopeId) {
                setSelectedBaseScopeId(hit.scopeId);
            }
            setActiveTab('basetdl');
        } else if (hit.category === 'schemas') {
            setPinnedSchemaName(hit.name);
            setActiveTab('schemas');
        } else if (hit.category === 'functions' || hit.category === 'actions' || hit.category === 'attributes') {
            setDocsFocus({
                category: hit.category,
                query: hit.name,
                name: hit.name
            });
            setActiveTab('docs');
        }
    };

    const projectBadge = projectIndex
        ? `${projectIndex.projects.length > 1 ? `${projectIndex.projects.length} projects` : `${projectIndex.summaryCounts.definitions} defs`}`
        : undefined;

    return (
        <div className="explorer-shell">
            <header className="explorer-header">
                <div className="explorer-header-top">
                    <div className="explorer-brand">
                        <span className="codicon codicon-telescope explorer-brand-icon" aria-hidden="true" />
                        <span className="explorer-brand-title">Tally TDL Explorer</span>
                        {projectIndex?.projectName && (
                            <span className="explorer-project-pill" title={projectIndex.projectName}>
                                {projectIndex.projectName}
                            </span>
                        )}
                    </div>

                    <div className="explorer-omnibox-slot">
                        <OmniboxSearch
                            activeProjectId={selectedProjectId}
                            onSelectHit={handleSelectOmniboxHit}
                            externalQuery={omniboxQuery}
                        />
                    </div>

                    <div className="explorer-header-actions">
                        <button
                            type="button"
                            className={`explorer-btn explorer-btn-ghost ${isDebugTabVisible ? 'active' : ''}`}
                            title="Toggle Raw Scope Debug Tab"
                            onClick={() => setManualDebugToggle(v => !v)}
                        >
                            <span className="codicon codicon-bug" aria-hidden="true" />
                            <span>Debug</span>
                        </button>
                    </div>
                </div>

                <nav className="explorer-tabs" aria-label="Tally Explorer Tabs">
                    <button
                        type="button"
                        className={`explorer-tab ${activeTab === 'project' ? 'active' : ''}`}
                        onClick={() => setActiveTab('project')}
                    >
                        <span className="codicon codicon-folder-library" aria-hidden="true" />
                        <span>Project</span>
                        {projectBadge ? <span className="explorer-tab-count">{projectBadge}</span> : null}
                    </button>
                    <button
                        type="button"
                        className={`explorer-tab ${activeTab === 'basetdl' ? 'active' : ''}`}
                        onClick={() => setActiveTab('basetdl')}
                    >
                        <span className="codicon codicon-library" aria-hidden="true" />
                        <span>Base TDL</span>
                        {baseTdlIndex ? (
                            <span className="explorer-tab-count">{baseTdlIndex.totalCount.toLocaleString()}</span>
                        ) : null}
                    </button>
                    <button
                        type="button"
                        className={`explorer-tab ${activeTab === 'schemas' ? 'active' : ''}`}
                        onClick={() => setActiveTab('schemas')}
                    >
                        <span className="codicon codicon-symbol-class" aria-hidden="true" />
                        <span>Schemas</span>
                    </button>
                    <button
                        type="button"
                        className={`explorer-tab ${activeTab === 'docs' ? 'active' : ''}`}
                        onClick={() => setActiveTab('docs')}
                    >
                        <span className="codicon codicon-book" aria-hidden="true" />
                        <span>Docs / Reference</span>
                    </button>
                    {isDebugTabVisible && (
                        <button
                            type="button"
                            className={`explorer-tab ${activeTab === 'debug' ? 'active' : ''}`}
                            onClick={() => setActiveTab('debug')}
                        >
                            <span className="codicon codicon-debug-alt" aria-hidden="true" />
                            <span>Scope Debug</span>
                        </button>
                    )}
                </nav>
            </header>

            <main className="explorer-body">
                {activeTab === 'project' && (
                    <ProjectTab
                        projectIndex={projectIndex}
                        selectedProjectId={selectedProjectId}
                        selectedScopeId={selectedProjectScopeId}
                        onSelectProject={handleSelectProject}
                        onSelectScopeId={setSelectedProjectScopeId}
                    />
                )}

                {activeTab === 'basetdl' && (
                    <BaseTdlTab
                        baseTdlIndex={baseTdlIndex}
                        selectedScopeId={selectedBaseScopeId}
                        onSelectScopeId={setSelectedBaseScopeId}
                    />
                )}

                {activeTab === 'schemas' && (
                    <SchemasTab
                        activeProjectId={selectedProjectId}
                        pinnedSchemaName={pinnedSchemaName}
                        onSelectSchema={setPinnedSchemaName}
                    />
                )}

                {activeTab === 'docs' && (
                    <DocsReferenceTab
                        docsIndex={docsIndex}
                        initialCategory={docsFocus.category}
                        initialQuery={docsFocus.query}
                        initialSelectedName={docsFocus.name}
                    />
                )}

                {activeTab === 'debug' && isDebugTabVisible && <ScopeDebugTab scopeData={scopeData} />}
            </main>
        </div>
    );
};
