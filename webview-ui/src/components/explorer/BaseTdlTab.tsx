import React, { useEffect, useState } from 'react';
import { BaseTdlIndexDTO, PaginatedListDTO, ScopeDetailsDTO, SlimSymbolDTO } from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';
import { VirtualList } from '../common/VirtualList';
import { SplitPane } from '../common/SplitPane';
import { ScopeDetailsView } from '../ScopeDetailsView';

interface BaseTdlTabProps {
    baseTdlIndex: BaseTdlIndexDTO | null;
    selectedScopeId?: string;
    onSelectScopeId: (scopeId: string) => void;
}

export const BaseTdlTab: React.FC<BaseTdlTabProps> = ({
    baseTdlIndex,
    selectedScopeId,
    onSelectScopeId
}) => {
    const [selectedDefType, setSelectedDefType] = useState<string>('Report');
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(1);
    const [listResult, setListResult] = useState<PaginatedListDTO<SlimSymbolDTO> | null>(null);
    const [details, setDetails] = useState<ScopeDetailsDTO | null>(null);
    const [loadingDetails, setLoadingDetails] = useState(false);
    const [onlyOverridden, setOnlyOverridden] = useState(false);

    useEffect(() => {
        if (baseTdlIndex?.definitionTypes.length) {
            const exists = baseTdlIndex.definitionTypes.some(t => t.defType === selectedDefType);
            if (!exists) {
                setSelectedDefType(baseTdlIndex.definitionTypes[0].defType);
            }
        }
    }, [baseTdlIndex, selectedDefType]);

    useEffect(() => {
        const timer = setTimeout(() => {
            sendWebviewRequest<PaginatedListDTO<SlimSymbolDTO>>('getGlobalList', 'globalListResult', {
                category: 'basetdl',
                subCategory: selectedDefType,
                page,
                limit: 50,
                query
            })
                .then(res => setListResult(res))
                .catch(() => {});
        }, 100);
        return () => clearTimeout(timer);
    }, [selectedDefType, page, query]);

    useEffect(() => {
        if (!selectedScopeId) {
            setDetails(null);
            return;
        }
        setLoadingDetails(true);
        sendWebviewRequest<ScopeDetailsDTO>('getScopeDetails', 'scopeDetailsResult', {
            scopeId: selectedScopeId
        })
            .then(res => {
                setDetails(res);
                setLoadingDetails(false);
            })
            .catch(() => setLoadingDetails(false));
    }, [selectedScopeId]);

    const displayedItems = (listResult?.items || []).filter(item =>
        onlyOverridden ? Boolean(item.hasProjectOverride) : true
    );
    const totalPages = listResult ? Math.max(1, Math.ceil(listResult.totalCount / listResult.limit)) : 1;

    const leftPane = (
        <>
            <div className="explorer-pane-controls">
                <select
                    className="explorer-select"
                    aria-label="Base TDL Definition Type"
                    value={selectedDefType}
                    onChange={e => {
                        setSelectedDefType(e.target.value);
                        setPage(1);
                    }}
                >
                    {(baseTdlIndex?.definitionTypes || []).map(t => (
                        <option key={t.defType} value={t.defType}>
                            {t.defType} ({t.count.toLocaleString()}
                            {t.overriddenCount > 0 ? ` • ${t.overriddenCount} modified` : ''})
                        </option>
                    ))}
                </select>

                <div className="explorer-search-box">
                    <span className="codicon codicon-search" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder={`Search Base ${selectedDefType}s...`}
                        value={query}
                        onChange={e => {
                            setQuery(e.target.value);
                            setPage(1);
                        }}
                    />
                    {query && (
                        <button
                            type="button"
                            className="omnibox-clear-btn"
                            aria-label="Clear Base TDL search"
                            onClick={() => {
                                setQuery('');
                                setPage(1);
                            }}
                        >
                            <span className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    )}
                </div>

                <label className="explorer-checkbox-row">
                    <input
                        type="checkbox"
                        checked={onlyOverridden}
                        onChange={e => setOnlyOverridden(e.target.checked)}
                    />
                    <span>Project overrides only</span>
                </label>

                <div className="explorer-count-row">
                    <span>
                        {listResult
                            ? `${displayedItems.length} shown of ${listResult.totalCount.toLocaleString()}`
                            : 'Loading…'}
                    </span>
                </div>
            </div>

            <div className="explorer-list-body">
                <VirtualList
                    items={displayedItems}
                    estimateSize={34}
                    height="100%"
                    getItemKey={item => item.id}
                    emptyState={
                        <div className="explorer-empty">
                            <span className="codicon codicon-library explorer-empty-icon" />
                            <span>No Base {selectedDefType} definitions matched.</span>
                        </div>
                    }
                    renderItem={item => {
                        const isSelected = selectedScopeId?.toLowerCase() === item.id.toLowerCase();
                        return (
                            <button
                                type="button"
                                className={`explorer-list-row ${isSelected ? 'selected' : ''}`}
                                onClick={() => onSelectScopeId(item.id)}
                                title={item.name}
                            >
                                <div className="explorer-list-row-left">
                                    <span className="codicon codicon-library" aria-hidden="true" />
                                    <span className="explorer-row-title">{item.name}</span>
                                </div>
                                <div className="explorer-row-badges">
                                    {item.hasProjectOverride && (
                                        <span className="explorer-badge badge-override">Overridden</span>
                                    )}
                                    <span className="explorer-badge">{item.definitionType}</span>
                                </div>
                            </button>
                        );
                    }}
                />
            </div>

            {listResult && listResult.totalCount > listResult.limit && (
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
                        {page} / {totalPages}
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
            <span>Loading Base TDL definition…</span>
        </div>
    ) : details ? (
        <ScopeDetailsView
            details={details}
            onNodeSelect={node => {
                if (node?.scopeId) onSelectScopeId(node.scopeId);
            }}
        />
    ) : (
        <div className="explorer-dashboard">
            <div className="explorer-dashboard-hero">
                <div>
                    <h2>
                        <span className="codicon codicon-library" style={{ color: 'var(--link-color)' }} />
                        Base TDL Library ({baseTdlIndex?.totalCount.toLocaleString() ?? '0'} definitions)
                    </h2>
                    <p>
                        Browse built-in Tally definitions, inspect read-only Base TDL source, generate{' '}
                        <code>#Modifier</code> stubs, or inspect merged project overrides.
                    </p>
                </div>
            </div>

            {baseTdlIndex && baseTdlIndex.definitionTypes.length > 0 && (
                <div className="section">
                    <h3 className="section-title">Base TDL Categories</h3>
                    <div className="explorer-stats-grid">
                        {baseTdlIndex.definitionTypes.map(t => (
                            <button
                                key={t.defType}
                                type="button"
                                className="explorer-stat-card interactive"
                                onClick={() => {
                                    setSelectedDefType(t.defType);
                                    setPage(1);
                                }}
                            >
                                <span className="explorer-stat-value">{t.count.toLocaleString()}</span>
                                <span className="explorer-stat-label">{t.defType}</span>
                                {t.overriddenCount > 0 && (
                                    <span className="explorer-badge badge-override" style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                                        {t.overriddenCount} overridden
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );

    return <SplitPane left={leftPane} right={rightPane} initialLeftWidth={320} />;
};
