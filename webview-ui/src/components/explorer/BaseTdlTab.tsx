import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    BaseTdlIndexDTO,
    ExplorerSearchHitDTO,
    ExplorerSearchResultDTO,
    PaginatedListDTO,
    ScopeDetailsDTO,
    SlimSymbolDTO
} from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';
import { VirtualList } from '../common/VirtualList';
import { SplitPane } from '../common/SplitPane';
import { ScopeDetailsView } from '../ScopeDetailsView';

interface BaseTdlTabProps {
    baseTdlIndex: BaseTdlIndexDTO | null;
    selectedScopeId?: string;
    onSelectScopeId: (scopeId: string) => void;
}

interface BaseTypeBucketState {
    items: SlimSymbolDTO[];
    totalCount: number;
    page: number;
    loading: boolean;
}

type BaseTreeRow =
    | {
          rowType: 'category';
          key: string;
          defType: string;
          count: number;
          overriddenCount: number;
          isExpanded: boolean;
      }
    | { rowType: 'loading'; key: string; defType: string }
    | {
          rowType: 'item';
          key: string;
          id: string;
          name: string;
          defType: string;
          hasProjectOverride?: boolean;
      }
    | {
          rowType: 'loadMore';
          key: string;
          defType: string;
          loadedCount: number;
          totalCount: number;
          loading: boolean;
      };

export const BaseTdlTab: React.FC<BaseTdlTabProps> = ({
    baseTdlIndex,
    selectedScopeId,
    onSelectScopeId
}) => {
    const [query, setQuery] = useState('');
    const [onlyOverridden, setOnlyOverridden] = useState(false);

    // All Base TDL definition types collapsed by default
    const [expandedTypes, setExpandedTypes] = useState<Set<string>>(() => new Set());
    const [typeBuckets, setTypeBuckets] = useState<Record<string, BaseTypeBucketState>>({});

    // Search state
    const [searchHits, setSearchHits] = useState<ExplorerSearchHitDTO[] | null>(null);
    const [overriddenSearchBuckets, setOverriddenSearchBuckets] = useState<Record<string, BaseTypeBucketState>>({});
    const [searching, setSearching] = useState(false);
    const [searchCollapsedTypes, setSearchCollapsedTypes] = useState<Set<string>>(() => new Set());

    // Details state
    const [details, setDetails] = useState<ScopeDetailsDTO | null>(null);
    const [loadingDetails, setLoadingDetails] = useState(false);

    const bucketKeyFor = useCallback(
        (defType: string, overriddenFlag: boolean) => `${defType}::${overriddenFlag ? 'ov' : 'all'}`,
        []
    );

    const loadTypePage = useCallback(
        (defType: string, pageNum: number, append: boolean, overriddenFlag: boolean) => {
            const key = bucketKeyFor(defType, overriddenFlag);
            setTypeBuckets(prev => ({
                ...prev,
                [key]: {
                    items: append ? prev[key]?.items || [] : [],
                    totalCount: prev[key]?.totalCount || 0,
                    page: pageNum,
                    loading: true
                }
            }));

            sendWebviewRequest<PaginatedListDTO<SlimSymbolDTO>>('getGlobalList', 'globalListResult', {
                category: 'basetdl',
                subCategory: defType,
                page: pageNum,
                limit: 50,
                query: '',
                onlyOverridden: overriddenFlag
            })
                .then(res => {
                    setTypeBuckets(prev => {
                        const existing = append ? prev[key]?.items || [] : [];
                        const fetched = (res.items || []).filter(item =>
                            overriddenFlag ? Boolean(item.hasProjectOverride) : true
                        );
                        return {
                            ...prev,
                            [key]: {
                                items: [...existing, ...fetched],
                                totalCount: res.totalCount,
                                page: res.page || pageNum,
                                loading: false
                            }
                        };
                    });
                })
                .catch(() => {
                    setTypeBuckets(prev => ({
                        ...prev,
                        [key]: {
                            items: prev[key]?.items || [],
                            totalCount: prev[key]?.totalCount || 0,
                            page: prev[key]?.page || 1,
                            loading: false
                        }
                    }));
                });
        },
        [bucketKeyFor]
    );

    // Refresh any currently expanded types when baseTdlIndex or onlyOverridden changes
    useEffect(() => {
        if (expandedTypes.size > 0) {
            for (const defType of expandedTypes) {
                const key = bucketKeyFor(defType, onlyOverridden);
                if (!typeBuckets[key]) {
                    loadTypePage(defType, 1, false, onlyOverridden);
                }
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onlyOverridden, baseTdlIndex]);

    // Search Base TDL across all categories when query is entered
    useEffect(() => {
        const q = query.trim();
        if (!q) {
            setSearchHits(null);
            setOverriddenSearchBuckets({});
            setSearching(false);
            setSearchCollapsedTypes(new Set());
            return;
        }

        setSearching(true);
        setSearchCollapsedTypes(new Set());

        const timer = setTimeout(() => {
            if (onlyOverridden) {
                const overriddenCategories = (baseTdlIndex?.definitionTypes || []).filter(t => t.overriddenCount > 0);
                if (overriddenCategories.length === 0) {
                    setOverriddenSearchBuckets({});
                    setSearching(false);
                    return;
                }
                Promise.all(
                    overriddenCategories.map(t =>
                        sendWebviewRequest<PaginatedListDTO<SlimSymbolDTO>>('getGlobalList', 'globalListResult', {
                            category: 'basetdl',
                            subCategory: t.defType,
                            page: 1,
                            limit: 50,
                            query: q,
                            onlyOverridden: true
                        }).then(res => ({ defType: t.defType, res }))
                    )
                )
                    .then(results => {
                        const next: Record<string, BaseTypeBucketState> = {};
                        for (const { defType, res } of results) {
                            const items = (res.items || []).filter(i => Boolean(i.hasProjectOverride));
                            if (items.length > 0) {
                                next[defType] = {
                                    items,
                                    totalCount: res.totalCount,
                                    page: 1,
                                    loading: false
                                };
                            }
                        }
                        setOverriddenSearchBuckets(next);
                        setSearching(false);
                    })
                    .catch(() => setSearching(false));
            } else {
                sendWebviewRequest<ExplorerSearchResultDTO>('searchExplorer', 'searchExplorerResult', {
                    query: q,
                    categories: ['basetdl'],
                    limitPerCategory: 200
                })
                    .then(res => {
                        const group = res.groups.find(g => g.category === 'basetdl');
                        setSearchHits(group?.items || []);
                        setSearching(false);
                    })
                    .catch(() => setSearching(false));
            }
        }, 140);

        return () => clearTimeout(timer);
    }, [query, onlyOverridden, baseTdlIndex]);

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

    const visibleCategories = useMemo(() => {
        const all = baseTdlIndex?.definitionTypes || [];
        return onlyOverridden ? all.filter(t => t.overriddenCount > 0) : all;
    }, [baseTdlIndex, onlyOverridden]);

    const canonicalTypeMap = useMemo(() => {
        const map = new Map<string, string>();
        for (const t of baseTdlIndex?.definitionTypes || []) {
            map.set(t.defType.toLowerCase(), t.defType);
        }
        return map;
    }, [baseTdlIndex]);

    const toggleType = (defType: string) => {
        const q = query.trim();
        if (q) {
            const hasSearchResults = onlyOverridden
                ? Boolean(overriddenSearchBuckets[defType]?.items.length)
                : Boolean(
                      searchHits?.some(
                          h =>
                              (canonicalTypeMap.get((h.definitionType || '').toLowerCase()) ||
                                  h.definitionType ||
                                  'Other') === defType
                      )
                  );
            if (hasSearchResults) {
                setSearchCollapsedTypes(prev => {
                    const next = new Set(prev);
                    if (next.has(defType)) next.delete(defType);
                    else next.add(defType);
                    return next;
                });
                return;
            }
        }

        setExpandedTypes(prev => {
            const next = new Set(prev);
            if (next.has(defType)) {
                next.delete(defType);
            } else {
                next.add(defType);
                const key = bucketKeyFor(defType, onlyOverridden);
                if (!typeBuckets[key]) {
                    loadTypePage(defType, 1, false, onlyOverridden);
                }
            }
            return next;
        });
    };

    const expandAndFocusType = (defType: string) => {
        setQuery('');
        setExpandedTypes(prev => {
            const next = new Set(prev);
            next.add(defType);
            return next;
        });
        const key = bucketKeyFor(defType, onlyOverridden);
        if (!typeBuckets[key]) {
            loadTypePage(defType, 1, false, onlyOverridden);
        }
    };

    const treeRows = useMemo<BaseTreeRow[]>(() => {
        const q = query.trim().toLowerCase();

        if (q) {
            const rows: BaseTreeRow[] = [];

            if (onlyOverridden) {
                for (const cat of visibleCategories) {
                    const bucket = overriddenSearchBuckets[cat.defType];
                    const nameMatches = cat.defType.toLowerCase().includes(q);
                    if (!bucket && !nameMatches) continue;

                    const hasMatches = Boolean(bucket && bucket.items.length > 0);
                    const isExpanded = hasMatches
                        ? !searchCollapsedTypes.has(cat.defType)
                        : expandedTypes.has(cat.defType);

                    rows.push({
                        rowType: 'category',
                        key: `cat:${cat.defType}`,
                        defType: cat.defType,
                        count: hasMatches ? bucket!.totalCount : cat.overriddenCount,
                        overriddenCount: cat.overriddenCount,
                        isExpanded
                    });

                    if (isExpanded) {
                        const activeBucket = hasMatches ? bucket : typeBuckets[bucketKeyFor(cat.defType, true)];
                        if (!activeBucket || (activeBucket.loading && activeBucket.items.length === 0)) {
                            rows.push({ rowType: 'loading', key: `loading:${cat.defType}`, defType: cat.defType });
                        } else {
                            for (const item of activeBucket.items) {
                                rows.push({
                                    rowType: 'item',
                                    key: `item:${cat.defType}:${item.id}`,
                                    id: item.id,
                                    name: item.name,
                                    defType: cat.defType,
                                    hasProjectOverride: item.hasProjectOverride
                                });
                            }
                        }
                    }
                }
                return rows;
            }

            const grouped = new Map<string, ExplorerSearchHitDTO[]>();
            for (const hit of searchHits || []) {
                const rawType = hit.definitionType || 'Other';
                const canon = canonicalTypeMap.get(rawType.toLowerCase()) || rawType;
                const arr = grouped.get(canon) || [];
                arr.push(hit);
                grouped.set(canon, arr);
            }

            const seen = new Set<string>();
            for (const cat of visibleCategories) {
                const hits = grouped.get(cat.defType) || [];
                const nameMatches = cat.defType.toLowerCase().includes(q);
                if (hits.length === 0 && !nameMatches) continue;
                seen.add(cat.defType);

                const isSearchExpanded = hits.length > 0 && !searchCollapsedTypes.has(cat.defType);
                const isManualExpanded = hits.length === 0 && expandedTypes.has(cat.defType);
                const isExpanded = isSearchExpanded || isManualExpanded;

                rows.push({
                    rowType: 'category',
                    key: `cat:${cat.defType}`,
                    defType: cat.defType,
                    count: hits.length > 0 ? hits.length : cat.count,
                    overriddenCount: cat.overriddenCount,
                    isExpanded
                });

                if (isSearchExpanded) {
                    hits.forEach((hit, idx) => {
                        rows.push({
                            rowType: 'item',
                            key: `hit:${cat.defType}:${hit.id}:${idx}`,
                            id: hit.scopeId || hit.id,
                            name: hit.name,
                            defType: cat.defType
                        });
                    });
                } else if (isManualExpanded) {
                    const key = bucketKeyFor(cat.defType, false);
                    const bucket = typeBuckets[key];
                    if (!bucket || (bucket.loading && bucket.items.length === 0)) {
                        rows.push({ rowType: 'loading', key: `loading:${cat.defType}`, defType: cat.defType });
                    } else {
                        for (const item of bucket.items) {
                            rows.push({
                                rowType: 'item',
                                key: `item:${cat.defType}:${item.id}`,
                                id: item.id,
                                name: item.name,
                                defType: cat.defType,
                                hasProjectOverride: item.hasProjectOverride
                            });
                        }
                        if (bucket.items.length < bucket.totalCount) {
                            rows.push({
                                rowType: 'loadMore',
                                key: `more:${cat.defType}`,
                                defType: cat.defType,
                                loadedCount: bucket.items.length,
                                totalCount: bucket.totalCount,
                                loading: bucket.loading
                            });
                        }
                    }
                }
            }

            for (const [defType, hits] of grouped.entries()) {
                if (seen.has(defType)) continue;
                const isExpanded = !searchCollapsedTypes.has(defType);
                rows.push({
                    rowType: 'category',
                    key: `cat:${defType}`,
                    defType,
                    count: hits.length,
                    overriddenCount: 0,
                    isExpanded
                });
                if (isExpanded) {
                    hits.forEach((hit, idx) => {
                        rows.push({
                            rowType: 'item',
                            key: `hit:${defType}:${hit.id}:${idx}`,
                            id: hit.scopeId || hit.id,
                            name: hit.name,
                            defType
                        });
                    });
                }
            }

            return rows;
        }

        const rows: BaseTreeRow[] = [];
        for (const cat of visibleCategories) {
            const isExpanded = expandedTypes.has(cat.defType);
            rows.push({
                rowType: 'category',
                key: `cat:${cat.defType}`,
                defType: cat.defType,
                count: onlyOverridden ? cat.overriddenCount : cat.count,
                overriddenCount: cat.overriddenCount,
                isExpanded
            });

            if (isExpanded) {
                const key = bucketKeyFor(cat.defType, onlyOverridden);
                const bucket = typeBuckets[key];
                if (!bucket || (bucket.loading && bucket.items.length === 0)) {
                    rows.push({ rowType: 'loading', key: `loading:${cat.defType}`, defType: cat.defType });
                } else {
                    for (const item of bucket.items) {
                        rows.push({
                            rowType: 'item',
                            key: `item:${cat.defType}:${item.id}`,
                            id: item.id,
                            name: item.name,
                            defType: cat.defType,
                            hasProjectOverride: item.hasProjectOverride
                        });
                    }
                    if (bucket.items.length < bucket.totalCount) {
                        rows.push({
                            rowType: 'loadMore',
                            key: `more:${cat.defType}`,
                            defType: cat.defType,
                            loadedCount: bucket.items.length,
                            totalCount: bucket.totalCount,
                            loading: bucket.loading
                        });
                    }
                }
            }
        }
        return rows;
    }, [
        query,
        onlyOverridden,
        visibleCategories,
        overriddenSearchBuckets,
        searchCollapsedTypes,
        expandedTypes,
        typeBuckets,
        bucketKeyFor,
        searchHits,
        canonicalTypeMap
    ]);

    const isSearching = query.trim().length > 0;
    const totalOverriddenCount = useMemo(
        () => (baseTdlIndex?.definitionTypes || []).reduce((sum, t) => sum + t.overriddenCount, 0),
        [baseTdlIndex]
    );

    const leftPane = (
        <>
            <div className="explorer-pane-controls">
                <div className="explorer-search-box">
                    <span className="codicon codicon-search" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder="Search Base TDL definitions or types..."
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                    />
                    {query && (
                        <button
                            type="button"
                            className="omnibox-clear-btn"
                            aria-label="Clear Base TDL search"
                            onClick={() => setQuery('')}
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
                        {isSearching
                            ? searching
                                ? 'Searching…'
                                : onlyOverridden
                                  ? `${Object.values(overriddenSearchBuckets).reduce((s, b) => s + b.items.length, 0)} overridden matches`
                                  : `${(searchHits || []).length} matches`
                            : onlyOverridden
                              ? `${visibleCategories.length} types • ${totalOverriddenCount.toLocaleString()} overridden`
                              : `${visibleCategories.length} types • ${(baseTdlIndex?.totalCount ?? 0).toLocaleString()} defs`}
                    </span>

                    {!isSearching && expandedTypes.size > 0 && (
                        <div className="explorer-count-actions">
                            <button
                                type="button"
                                className="explorer-btn explorer-btn-ghost explorer-btn-sm"
                                onClick={() => setExpandedTypes(new Set())}
                                title="Collapse all Base TDL categories"
                                aria-label="Collapse all Base TDL categories"
                            >
                                <span className="codicon codicon-collapse-all" aria-hidden="true" />
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <div className="explorer-list-body">
                <VirtualList
                    items={treeRows}
                    estimateSize={30}
                    height="100%"
                    getItemKey={row => row.key}
                    emptyState={
                        <div className="explorer-empty">
                            <span className="codicon codicon-library explorer-empty-icon" />
                            <span>
                                {onlyOverridden
                                    ? 'No overridden Base TDL definitions matched.'
                                    : 'No Base TDL definitions matched.'}
                            </span>
                        </div>
                    }
                    renderItem={row => {
                        if (row.rowType === 'category') {
                            return (
                                <button
                                    type="button"
                                    className="explorer-list-row explorer-tree-group"
                                    aria-expanded={row.isExpanded}
                                    onClick={() => toggleType(row.defType)}
                                    title={`${row.defType} (${row.count.toLocaleString()})`}
                                >
                                    <div className="explorer-list-row-left">
                                        <span
                                            className={`codicon explorer-tree-chevron ${
                                                row.isExpanded ? 'codicon-chevron-down' : 'codicon-chevron-right'
                                            }`}
                                            aria-hidden="true"
                                        />
                                        <span className="codicon codicon-library" aria-hidden="true" />
                                        <span className="explorer-row-title">{row.defType}</span>
                                    </div>
                                    <div className="explorer-row-badges">
                                        {row.overriddenCount > 0 && !onlyOverridden && (
                                            <span className="explorer-badge badge-override">
                                                {row.overriddenCount} mod
                                            </span>
                                        )}
                                        <span className="explorer-badge">{row.count.toLocaleString()}</span>
                                    </div>
                                </button>
                            );
                        }

                        if (row.rowType === 'loading') {
                            return (
                                <div className="explorer-tree-status-row" style={{ paddingLeft: 32 }}>
                                    <span>Loading {row.defType}…</span>
                                </div>
                            );
                        }

                        if (row.rowType === 'loadMore') {
                            return (
                                <button
                                    type="button"
                                    className="explorer-list-row explorer-tree-load-more"
                                    style={{ paddingLeft: 32 }}
                                    disabled={row.loading}
                                    onClick={() => {
                                        const key = bucketKeyFor(row.defType, onlyOverridden);
                                        const currentPage = typeBuckets[key]?.page || 1;
                                        loadTypePage(row.defType, currentPage + 1, true, onlyOverridden);
                                    }}
                                >
                                    <div className="explorer-list-row-left">
                                        <span className="codicon codicon-ellipsis" aria-hidden="true" />
                                        <span>
                                            {row.loading
                                                ? 'Loading more…'
                                                : `Show more (${row.loadedCount} of ${row.totalCount.toLocaleString()})…`}
                                        </span>
                                    </div>
                                </button>
                            );
                        }

                        const isSelected = selectedScopeId?.toLowerCase() === row.id.toLowerCase();
                        return (
                            <button
                                type="button"
                                className={`explorer-list-row ${isSelected ? 'selected' : ''}`}
                                style={{ paddingLeft: 28 }}
                                onClick={() => onSelectScopeId(row.id)}
                                title={row.name}
                            >
                                <div className="explorer-list-row-left">
                                    <span className="codicon codicon-symbol-structure" aria-hidden="true" />
                                    <span className="explorer-row-title">{row.name}</span>
                                </div>
                                {row.hasProjectOverride && (
                                    <div className="explorer-row-badges">
                                        <span className="explorer-badge badge-override">Overridden</span>
                                    </div>
                                )}
                            </button>
                        );
                    }}
                />
            </div>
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
                        Expand any Base TDL category on the left to browse built-in Tally definitions, inspect read-only
                        Base TDL source, generate <code>#Modifier</code> stubs, or inspect merged project overrides.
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
                                onClick={() => expandAndFocusType(t.defType)}
                            >
                                <span className="explorer-stat-value">{t.count.toLocaleString()}</span>
                                <span className="explorer-stat-label">{t.defType}</span>
                                {t.overriddenCount > 0 && (
                                    <span
                                        className="explorer-badge badge-override"
                                        style={{ alignSelf: 'flex-start', marginTop: 4 }}
                                    >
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
