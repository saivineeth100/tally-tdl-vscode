import React, { useEffect, useMemo, useState } from 'react';
import { ProjectIndexDTO, ScopeDetailsDTO, ScopeModifierContributorDTO, SymbolsResult } from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';
import { VirtualList } from '../common/VirtualList';
import { SplitPane } from '../common/SplitPane';
import { ScopeDetailsView } from '../ScopeDetailsView';
import { buildFolderTree } from '../../utils/treeUtils';
import { vscode } from '../../utils/vscode';

interface ProjectTabProps {
    projectIndex: ProjectIndexDTO | null;
    selectedProjectId?: string;
    selectedScopeId?: string;
    onSelectProject: (projectId: string) => void;
    onSelectScopeId: (scopeId: string) => void;
}

type ProjectSectionMode = 'byType' | 'byFile' | 'overrides';

export const ProjectTab: React.FC<ProjectTabProps> = ({
    projectIndex,
    selectedProjectId,
    selectedScopeId,
    onSelectProject,
    onSelectScopeId
}) => {
    const [mode, setMode] = useState<ProjectSectionMode>('byType');
    const [selectedKind, setSelectedKind] = useState<string>('');
    const [listQuery, setListQuery] = useState('');
    const [symbolsResult, setSymbolsResult] = useState<SymbolsResult | null>(null);
    const [page, setPage] = useState(1);
    const [details, setDetails] = useState<ScopeDetailsDTO | null>(null);
    const [loadingDetails, setLoadingDetails] = useState(false);

    const activeProjectId = selectedProjectId || projectIndex?.projectId;

    useEffect(() => {
        if (!projectIndex) return;
        if (!selectedKind && projectIndex.definitionTypes.length > 0) {
            setSelectedKind(projectIndex.definitionTypes[0].defType);
        }
    }, [projectIndex, selectedKind]);

    useEffect(() => {
        if (mode !== 'byType' || !selectedKind || !activeProjectId) return;
        const scopedRootId = `::proj::${encodeURIComponent(activeProjectId)}::project`;
        const timer = setTimeout(() => {
            sendWebviewRequest<SymbolsResult>('getSymbols', 'symbolsResult', {
                scopeId: scopedRootId,
                kind: selectedKind,
                page,
                limit: 50,
                query: listQuery,
                projectId: activeProjectId
            })
                .then(res => setSymbolsResult(res))
                .catch(() => {});
        }, 100);
        return () => clearTimeout(timer);
    }, [mode, selectedKind, activeProjectId, page, listQuery]);

    useEffect(() => {
        if (!selectedScopeId) {
            setDetails(null);
            return;
        }
        setLoadingDetails(true);
        sendWebviewRequest<ScopeDetailsDTO>('getScopeDetails', 'scopeDetailsResult', {
            scopeId: selectedScopeId,
            projectId: activeProjectId
        })
            .then(res => {
                setDetails(res);
                setLoadingDetails(false);
            })
            .catch(() => setLoadingDetails(false));
    }, [selectedScopeId, activeProjectId]);

    const fileNodes = useMemo(() => {
        if (!projectIndex?.files) return [];
        const q = listQuery.trim().toLowerCase();
        if (q) {
            return projectIndex.files
                .filter(f => (f.name || f.id).toLowerCase().includes(q))
                .map(f => ({
                    id: f.id,
                    name: f.name || f.id,
                    depth: 0,
                    isFolder: false
                }));
        }
        const tree = buildFolderTree([...projectIndex.files]);
        const flat: { id: string; name: string; depth: number; isFolder: boolean }[] = [];
        const walk = (nodes: any[], depth: number) => {
            for (const n of nodes) {
                flat.push({
                    id: n.id,
                    name: n.name || n.id,
                    depth,
                    isFolder: n.kind === 'Folder'
                });
                if (n.children?.length) walk(n.children, depth + 1);
            }
        };
        walk(tree, 0);
        return flat;
    }, [projectIndex, listQuery]);

    const filteredOverrides = useMemo<ScopeModifierContributorDTO[]>(() => {
        const list = projectIndex?.activeOverrides || [];
        const q = listQuery.trim().toLowerCase();
        return q
            ? list.filter(
                  o =>
                      o.targetId.toLowerCase().includes(q) ||
                      (o.summary || '').toLowerCase().includes(q) ||
                      (o.uri || '').toLowerCase().includes(q)
              )
            : list;
    }, [projectIndex, listQuery]);

    const openDefinition = (defType: string, name: string) => {
        const raw = `${defType}:${name}`;
        const targetId = activeProjectId
            ? `::proj::${encodeURIComponent(activeProjectId)}::${raw}`
            : raw;
        onSelectScopeId(targetId);
    };

    const totalPages = symbolsResult ? Math.max(1, Math.ceil(symbolsResult.totalCount / symbolsResult.limit)) : 1;

    const leftPane = (
        <>
            <div className="explorer-pane-controls">
                {projectIndex && projectIndex.projects.length > 0 && (
                    <select
                        className="explorer-select"
                        aria-label="Select Project"
                        value={activeProjectId || ''}
                        onChange={e => onSelectProject(e.target.value)}
                    >
                        {projectIndex.projects.map(p => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.kind})
                            </option>
                        ))}
                    </select>
                )}

                <div className="explorer-segmented" role="tablist" aria-label="Project View Mode">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'byType'}
                        className={mode === 'byType' ? 'active' : ''}
                        onClick={() => setMode('byType')}
                    >
                        By Type
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'byFile'}
                        className={mode === 'byFile' ? 'active' : ''}
                        onClick={() => setMode('byFile')}
                    >
                        Files ({projectIndex?.files.length ?? 0})
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'overrides'}
                        className={mode === 'overrides' ? 'active' : ''}
                        onClick={() => setMode('overrides')}
                    >
                        Overrides ({projectIndex?.activeOverrides.length ?? 0})
                    </button>
                </div>

                {mode === 'byType' && projectIndex && (
                    <select
                        className="explorer-select"
                        aria-label="Definition Type"
                        value={selectedKind}
                        onChange={e => {
                            setSelectedKind(e.target.value);
                            setPage(1);
                        }}
                    >
                        {projectIndex.definitionTypes.map(dt => (
                            <option key={dt.defType} value={dt.defType}>
                                {dt.defType} ({dt.count})
                            </option>
                        ))}
                        <option value="Variables">Variables ({projectIndex.summaryCounts.variables})</option>
                        <option value="Formulas">Formulas ({projectIndex.summaryCounts.formulas})</option>
                        <option value="Functions">Functions ({projectIndex.summaryCounts.functions})</option>
                        <option value="UDFs">UDFs ({projectIndex.summaryCounts.udfs})</option>
                    </select>
                )}

                <div className="explorer-search-box">
                    <span className="codicon codicon-filter" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder="Filter current list..."
                        value={listQuery}
                        onChange={e => {
                            setListQuery(e.target.value);
                            setPage(1);
                        }}
                    />
                    {listQuery && (
                        <button
                            type="button"
                            className="omnibox-clear-btn"
                            aria-label="Clear list filter"
                            onClick={() => {
                                setListQuery('');
                                setPage(1);
                            }}
                        >
                            <span className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    )}
                </div>

                <div className="explorer-count-row">
                    <span>
                        {mode === 'byType'
                            ? symbolsResult
                                ? `${symbolsResult.totalCount} ${selectedKind || 'items'}`
                                : 'Loading…'
                            : mode === 'byFile'
                              ? `${fileNodes.length} entries`
                              : `${filteredOverrides.length} overrides`}
                    </span>
                </div>
            </div>

            <div className="explorer-list-body">
                {mode === 'byType' && (
                    <VirtualList
                        items={symbolsResult?.symbols || []}
                        estimateSize={34}
                        height="100%"
                        getItemKey={(s, idx) => `${s.name}:${idx}`}
                        emptyState={
                            <div className="explorer-empty">
                                <span className="codicon codicon-symbol-misc explorer-empty-icon" />
                                <span>No {selectedKind || 'definitions'} matched your filter.</span>
                            </div>
                        }
                        renderItem={(s: any) => {
                            const isSelected = selectedScopeId?.toLowerCase().endsWith(`:${s.name.toLowerCase()}`);
                            const labelBadge = s.definitionType || s.kind;
                            return (
                                <button
                                    type="button"
                                    className={`explorer-list-row ${isSelected ? 'selected' : ''}`}
                                    onClick={() => openDefinition(s.definitionType || selectedKind, s.name)}
                                    title={s.name}
                                >
                                    <div className="explorer-list-row-left">
                                        <span className="codicon codicon-symbol-structure" aria-hidden="true" />
                                        <span className="explorer-row-title">{s.name}</span>
                                    </div>
                                    <div className="explorer-row-badges">
                                        {labelBadge && <span className="explorer-badge">{labelBadge}</span>}
                                    </div>
                                </button>
                            );
                        }}
                    />
                )}

                {mode === 'byFile' && (
                    <VirtualList
                        items={fileNodes}
                        estimateSize={30}
                        height="100%"
                        getItemKey={f => f.id}
                        emptyState={
                            <div className="explorer-empty">
                                <span className="codicon codicon-files explorer-empty-icon" />
                                <span>No project files matched.</span>
                            </div>
                        }
                        renderItem={f => {
                            const isSelected = selectedScopeId === f.id;
                            return (
                                <button
                                    type="button"
                                    className={`explorer-list-row ${isSelected ? 'selected' : ''}`}
                                    style={{ paddingLeft: `${8 + f.depth * 14}px` }}
                                    onClick={() => {
                                        if (!f.isFolder) onSelectScopeId(f.id);
                                    }}
                                    title={f.name}
                                >
                                    <div className="explorer-list-row-left">
                                        <span
                                            className={`codicon ${f.isFolder ? 'codicon-folder' : 'codicon-file-code'}`}
                                            aria-hidden="true"
                                        />
                                        <span className="explorer-row-title">{f.name}</span>
                                    </div>
                                </button>
                            );
                        }}
                    />
                )}

                {mode === 'overrides' && (
                    <VirtualList
                        items={filteredOverrides}
                        estimateSize={48}
                        height="100%"
                        getItemKey={(o, idx) => `${o.targetId}:${o.start}:${idx}`}
                        emptyState={
                            <div className="explorer-empty">
                                <span className="codicon codicon-diff explorer-empty-icon" />
                                <span>No active overrides matched.</span>
                            </div>
                        }
                        renderItem={ov => {
                            const cleanTarget = ov.targetId.replace(/^::proj::[^:]+::/, '');
                            const isSelected = selectedScopeId === ov.targetId;
                            return (
                                <div
                                    role="button"
                                    tabIndex={0}
                                    className={`explorer-list-row ${isSelected ? 'selected' : ''}`}
                                    onClick={() => onSelectScopeId(ov.targetId)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            onSelectScopeId(ov.targetId);
                                        }
                                    }}
                                >
                                    <div className="explorer-list-row-stack">
                                        <span className="explorer-row-title">{cleanTarget}</span>
                                        <span className="explorer-row-sub">{ov.summary || ov.uri}</span>
                                    </div>
                                    <div className="explorer-row-badges">
                                        <span className="explorer-badge badge-override">{ov.modifierKind}</span>
                                        {ov.uri && (
                                            <button
                                                type="button"
                                                className="explorer-btn explorer-btn-ghost explorer-btn-sm"
                                                title="Open override in editor"
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    vscode.postMessage({
                                                        command: 'goToDefinition',
                                                        uri: ov.uri,
                                                        start: ov.start,
                                                        end: ov.end,
                                                        projectId: activeProjectId
                                                    });
                                                }}
                                            >
                                                <span className="codicon codicon-go-to-file" aria-hidden="true" />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        }}
                    />
                )}
            </div>

            {mode === 'byType' && symbolsResult && symbolsResult.totalCount > symbolsResult.limit && (
                <div className="explorer-pagination">
                    <button
                        type="button"
                        className="explorer-btn explorer-btn-sm"
                        disabled={page <= 1}
                        onClick={() => setPage(p => Math.max(1, p - 1))}
                    >
                        <span className="codicon codicon-chevron-left" aria-hidden="true" />
                        Prev
                    </button>
                    <span>
                        {page} / {totalPages} ({symbolsResult.totalCount})
                    </span>
                    <button
                        type="button"
                        className="explorer-btn explorer-btn-sm"
                        disabled={page >= totalPages}
                        onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                    >
                        Next
                        <span className="codicon codicon-chevron-right" aria-hidden="true" />
                    </button>
                </div>
            )}
        </>
    );

    const rightPane = loadingDetails ? (
        <div className="loading">
            <div className="spinner" />
            <span>Loading definition details…</span>
        </div>
    ) : details ? (
        <ScopeDetailsView
            details={details}
            onNodeSelect={node => {
                if (node?.scopeId) onSelectScopeId(node.scopeId);
            }}
        />
    ) : projectIndex ? (
        <div className="explorer-dashboard">
            <div className="explorer-dashboard-hero">
                <div>
                    <h2>
                        <span className="codicon codicon-folder-library" style={{ color: 'var(--link-color)' }} />
                        {projectIndex.projectName || 'Active Project'}
                    </h2>
                    <p>
                        Select any definition, file, or override on the left to inspect its structural hierarchy,
                        modifier contributors, and effective merged attributes.
                    </p>
                </div>
            </div>

            <div className="explorer-stats-grid">
                <div className="explorer-stat-card">
                    <span className="explorer-stat-value">{projectIndex.summaryCounts.definitions}</span>
                    <span className="explorer-stat-label">Definitions</span>
                </div>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => setMode('byFile')}
                >
                    <span className="explorer-stat-value">{projectIndex.files.length}</span>
                    <span className="explorer-stat-label">Source Files</span>
                </button>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => setMode('overrides')}
                >
                    <span className="explorer-stat-value">{projectIndex.activeOverrides.length}</span>
                    <span className="explorer-stat-label">Active Overrides</span>
                </button>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => {
                        setMode('byType');
                        setSelectedKind('Variables');
                        setPage(1);
                    }}
                >
                    <span className="explorer-stat-value">{projectIndex.summaryCounts.variables}</span>
                    <span className="explorer-stat-label">Variables</span>
                </button>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => {
                        setMode('byType');
                        setSelectedKind('Formulas');
                        setPage(1);
                    }}
                >
                    <span className="explorer-stat-value">{projectIndex.summaryCounts.formulas}</span>
                    <span className="explorer-stat-label">Formulas</span>
                </button>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => {
                        setMode('byType');
                        setSelectedKind('Functions');
                        setPage(1);
                    }}
                >
                    <span className="explorer-stat-value">{projectIndex.summaryCounts.functions}</span>
                    <span className="explorer-stat-label">Functions</span>
                </button>
            </div>

            {projectIndex.definitionTypes.length > 0 && (
                <div className="section">
                    <h3 className="section-title">Jump to Definition Type</h3>
                    <div className="explorer-quick-chips">
                        {projectIndex.definitionTypes.map(dt => (
                            <button
                                key={dt.defType}
                                type="button"
                                className="explorer-quick-chip"
                                onClick={() => {
                                    setMode('byType');
                                    setSelectedKind(dt.defType);
                                    setPage(1);
                                }}
                            >
                                <span>{dt.defType}</span>
                                <span className="explorer-badge">{dt.count}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    ) : (
        <div className="explorer-empty">
            <span className="codicon codicon-telescope explorer-empty-icon" />
            <span>Select a definition, file, or override on the left to inspect its details.</span>
        </div>
    );

    return <SplitPane left={leftPane} right={rightPane} initialLeftWidth={320} />;
};
