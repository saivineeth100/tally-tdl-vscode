import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ExplorerSearchHitDTO,
    ExplorerSearchResultDTO,
    ProjectIndexDTO,
    ScopeDetailsDTO,
    ScopeModifierContributorDTO,
    ScopeNode,
    SymbolEntry,
    SymbolsResult
} from '../../types';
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

type ProjectSectionMode = 'tree' | 'byFile' | 'overrides';

interface CategoryBucketState {
    items: SymbolEntry[];
    totalCount: number;
    page: number;
    loading: boolean;
}

interface TreeCategoryMeta {
    kind: string;
    label: string;
    count: number;
    icon: string;
}

type DefinitionTreeRow =
    | { rowType: 'category'; key: string; kind: string; label: string; count: number; icon: string; isExpanded: boolean }
    | { rowType: 'loading'; key: string; kind: string }
    | { rowType: 'symbol'; key: string; kind: string; name: string; definitionType?: string; modifiersCount?: number; scopeId?: string }
    | { rowType: 'loadMore'; key: string; kind: string; loadedCount: number; totalCount: number; loading: boolean };

type FileTreeNode = Omit<ScopeNode, 'children'> & {
    fileCount?: number;
    children?: FileTreeNode[];
};

interface FlattenedFileRow {
    id: string;
    name: string;
    depth: number;
    isFolder: boolean;
    isExpanded: boolean;
    fileCount: number;
}

const SYMBOL_CATEGORY_ICONS: Record<string, string> = {
    Variables: 'codicon-symbol-variable',
    Formulas: 'codicon-symbol-operator',
    Functions: 'codicon-symbol-method',
    UDFs: 'codicon-symbol-field'
};

function getCategoryIcon(kind: string): string {
    return SYMBOL_CATEGORY_ICONS[kind] || 'codicon-symbol-structure';
}

function mapSearchHitCategory(
    hit: ExplorerSearchHitDTO,
    defTypeMap: Map<string, string>
): string {
    if (hit.definitionType) {
        return defTypeMap.get(hit.definitionType.toLowerCase()) || hit.definitionType;
    }
    const k = (hit.kind || '').toLowerCase();
    if (k === 'variable') return 'Variables';
    if (k === 'formula') return 'Formulas';
    if (k === 'function') return 'Functions';
    if (k === 'udf') return 'UDFs';
    return hit.kind || 'Other';
}

function sortAndCountFolderTree(nodes: FileTreeNode[]): { nodes: FileTreeNode[]; totalFiles: number; folderIds: string[] } {
    const folderIds: string[] = [];
    let totalFiles = 0;

    const sorted = [...nodes].sort((a, b) => {
        const aFolder = a.kind === 'Folder';
        const bFolder = b.kind === 'Folder';
        if (aFolder !== bFolder) return aFolder ? -1 : 1;
        return (a.name || a.id).localeCompare(b.name || b.id, undefined, { sensitivity: 'base' });
    });

    const processed = sorted.map(node => {
        if (node.kind === 'Folder') {
            folderIds.push(node.id);
            const childResult = sortAndCountFolderTree((node.children || []) as FileTreeNode[]);
            folderIds.push(...childResult.folderIds);
            totalFiles += childResult.totalFiles;
            return {
                ...node,
                fileCount: childResult.totalFiles,
                children: childResult.nodes
            };
        }
        totalFiles += 1;
        return node;
    });

    return { nodes: processed, totalFiles, folderIds };
}

function filterFolderTree(
    nodes: FileTreeNode[],
    queryLower: string,
    autoExpanded: Set<string>
): { nodes: FileTreeNode[]; matchedFiles: number } {
    const result: FileTreeNode[] = [];
    let matchedFiles = 0;

    for (const node of nodes) {
        if (node.kind === 'Folder') {
            const folderNameMatches = (node.name || '').toLowerCase().includes(queryLower);
            const childRes = filterFolderTree(node.children || [], queryLower, autoExpanded);
            if (childRes.nodes.length > 0) {
                autoExpanded.add(node.id);
                matchedFiles += childRes.matchedFiles;
                result.push({
                    ...node,
                    fileCount: childRes.matchedFiles,
                    children: childRes.nodes
                });
            } else if (folderNameMatches && (node.children?.length ?? 0) > 0) {
                autoExpanded.add(node.id);
                const countAll = node.fileCount ?? 0;
                matchedFiles += countAll;
                result.push(node);
            }
        } else {
            let decodedId = node.id;
            try {
                decodedId = decodeURIComponent(node.id);
            } catch {
                // keep raw id
            }
            if (
                (node.name || '').toLowerCase().includes(queryLower) ||
                decodedId.toLowerCase().includes(queryLower)
            ) {
                matchedFiles += 1;
                result.push(node);
            }
        }
    }

    return { nodes: result, matchedFiles };
}

export const ProjectTab: React.FC<ProjectTabProps> = ({
    projectIndex,
    selectedProjectId,
    selectedScopeId,
    onSelectProject,
    onSelectScopeId
}) => {
    const [mode, setMode] = useState<ProjectSectionMode>('tree');
    const [listQuery, setListQuery] = useState('');

    // Definitions Tree state (all collapsed by default)
    const [expandedCategories, setExpandedCategories] = useState<Set<string>>(() => new Set());
    const [categoryBuckets, setCategoryBuckets] = useState<Record<string, CategoryBucketState>>({});
    const [searchHits, setSearchHits] = useState<ExplorerSearchHitDTO[] | null>(null);
    const [searchingTree, setSearchingTree] = useState(false);
    const [searchCollapsedCategories, setSearchCollapsedCategories] = useState<Set<string>>(() => new Set());

    // Files Tree state (all folders collapsed by default)
    const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set());

    // Right pane details state
    const [details, setDetails] = useState<ScopeDetailsDTO | null>(null);
    const [loadingDetails, setLoadingDetails] = useState(false);

    const activeProjectId = selectedProjectId || projectIndex?.projectId;
    const prevProjectIdRef = useRef<string | undefined>(activeProjectId);

    // Reset expanded state when switching projects
    useEffect(() => {
        if (prevProjectIdRef.current !== activeProjectId) {
            prevProjectIdRef.current = activeProjectId;
            setExpandedCategories(new Set());
            setCategoryBuckets({});
            setExpandedFolderIds(new Set());
            setSearchHits(null);
            setSearchCollapsedCategories(new Set());
        }
    }, [activeProjectId]);

    const loadCategoryPage = useCallback(
        (kind: string, pageNum: number, append: boolean) => {
            if (!activeProjectId) return;
            const scopedRootId = `::proj::${encodeURIComponent(activeProjectId)}::project`;
            setCategoryBuckets(prev => ({
                ...prev,
                [kind]: {
                    items: append ? prev[kind]?.items || [] : [],
                    totalCount: prev[kind]?.totalCount || 0,
                    page: pageNum,
                    loading: true
                }
            }));

            sendWebviewRequest<SymbolsResult>('getSymbols', 'symbolsResult', {
                scopeId: scopedRootId,
                kind,
                page: pageNum,
                limit: 50,
                query: '',
                projectId: activeProjectId
            })
                .then(res => {
                    setCategoryBuckets(prev => {
                        const existing = append ? prev[kind]?.items || [] : [];
                        return {
                            ...prev,
                            [kind]: {
                                items: [...existing, ...(res.symbols || [])],
                                totalCount: res.totalCount,
                                page: res.page || pageNum,
                                loading: false
                            }
                        };
                    });
                })
                .catch(() => {
                    setCategoryBuckets(prev => ({
                        ...prev,
                        [kind]: {
                            items: prev[kind]?.items || [],
                            totalCount: prev[kind]?.totalCount || 0,
                            page: prev[kind]?.page || 1,
                            loading: false
                        }
                    }));
                });
        },
        [activeProjectId]
    );

    // Refresh cache when projectIndex updates (e.g. file edit) while keeping expanded nodes
    useEffect(() => {
        setCategoryBuckets({});
        if (expandedCategories.size > 0 && activeProjectId) {
            for (const kind of expandedCategories) {
                loadCategoryPage(kind, 1, false);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectIndex]);

    // Search across project definitions when filter query is typed in Definitions Tree
    useEffect(() => {
        const q = listQuery.trim();
        if (mode !== 'tree' || !q || !activeProjectId) {
            setSearchHits(null);
            setSearchingTree(false);
            setSearchCollapsedCategories(new Set());
            return;
        }
        setSearchingTree(true);
        setSearchCollapsedCategories(new Set());
        const timer = setTimeout(() => {
            sendWebviewRequest<ExplorerSearchResultDTO>('searchExplorer', 'searchExplorerResult', {
                query: q,
                categories: ['project'],
                limitPerCategory: 200,
                projectId: activeProjectId
            })
                .then(res => {
                    const projectGroup = res.groups.find(g => g.category === 'project');
                    setSearchHits(projectGroup?.items || []);
                    setSearchingTree(false);
                })
                .catch(() => {
                    setSearchingTree(false);
                });
        }, 140);
        return () => clearTimeout(timer);
    }, [mode, listQuery, activeProjectId]);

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

    const treeCategories = useMemo<TreeCategoryMeta[]>(() => {
        if (!projectIndex) return [];
        const list: TreeCategoryMeta[] = projectIndex.definitionTypes.map(dt => ({
            kind: dt.defType,
            label: dt.defType,
            count: dt.count,
            icon: 'codicon-symbol-structure'
        }));
        const extraCounts: { kind: string; count: number }[] = [
            { kind: 'Variables', count: projectIndex.summaryCounts.variables },
            { kind: 'Formulas', count: projectIndex.summaryCounts.formulas },
            { kind: 'Functions', count: projectIndex.summaryCounts.functions },
            { kind: 'UDFs', count: projectIndex.summaryCounts.udfs }
        ];
        for (const item of extraCounts) {
            if (item.count > 0) {
                list.push({
                    kind: item.kind,
                    label: item.kind,
                    count: item.count,
                    icon: getCategoryIcon(item.kind)
                });
            }
        }
        return list;
    }, [projectIndex]);

    const defTypeCanonicalMap = useMemo(() => {
        const map = new Map<string, string>();
        for (const cat of treeCategories) {
            map.set(cat.kind.toLowerCase(), cat.kind);
        }
        return map;
    }, [treeCategories]);

    const toggleCategory = (kind: string) => {
        const q = listQuery.trim();
        if (q) {
            const hasSearchGroup = searchHits?.some(
                h => mapSearchHitCategory(h, defTypeCanonicalMap).toLowerCase() === kind.toLowerCase()
            );
            if (hasSearchGroup) {
                setSearchCollapsedCategories(prev => {
                    const next = new Set(prev);
                    if (next.has(kind)) next.delete(kind);
                    else next.add(kind);
                    return next;
                });
                return;
            }
        }

        setExpandedCategories(prev => {
            const next = new Set(prev);
            if (next.has(kind)) {
                next.delete(kind);
            } else {
                next.add(kind);
                if (!categoryBuckets[kind]) {
                    loadCategoryPage(kind, 1, false);
                }
            }
            return next;
        });
    };

    const jumpToCategory = (kind: string) => {
        setMode('tree');
        setListQuery('');
        setExpandedCategories(prev => {
            const next = new Set(prev);
            next.add(kind);
            return next;
        });
        if (!categoryBuckets[kind]) {
            loadCategoryPage(kind, 1, false);
        }
    };

    const definitionTreeRows = useMemo<DefinitionTreeRow[]>(() => {
        const q = listQuery.trim().toLowerCase();

        if (q) {
            const rows: DefinitionTreeRow[] = [];
            const grouped = new Map<string, ExplorerSearchHitDTO[]>();
            for (const hit of searchHits || []) {
                const cat = mapSearchHitCategory(hit, defTypeCanonicalMap);
                const arr = grouped.get(cat) || [];
                arr.push(hit);
                grouped.set(cat, arr);
            }

            // Show categories that either have search hits or whose label matches the filter
            const seenCats = new Set<string>();
            for (const cat of treeCategories) {
                const hits = grouped.get(cat.kind) || [];
                const nameMatches = cat.label.toLowerCase().includes(q);
                if (hits.length === 0 && !nameMatches) continue;
                seenCats.add(cat.kind);

                const isSearchExpanded = hits.length > 0 && !searchCollapsedCategories.has(cat.kind);
                const isManualExpanded = hits.length === 0 && expandedCategories.has(cat.kind);
                const isExpanded = isSearchExpanded || isManualExpanded;

                rows.push({
                    rowType: 'category',
                    key: `cat:${cat.kind}`,
                    kind: cat.kind,
                    label: cat.label,
                    count: hits.length > 0 ? hits.length : cat.count,
                    icon: cat.icon,
                    isExpanded
                });

                if (isSearchExpanded) {
                    hits.forEach((hit, idx) => {
                        rows.push({
                            rowType: 'symbol',
                            key: `hit:${cat.kind}:${hit.id}:${idx}`,
                            kind: cat.kind,
                            name: hit.name,
                            definitionType: hit.definitionType || cat.kind,
                            scopeId: hit.scopeId || hit.id
                        });
                    });
                } else if (isManualExpanded) {
                    const bucket = categoryBuckets[cat.kind];
                    if (!bucket || (bucket.loading && bucket.items.length === 0)) {
                        rows.push({ rowType: 'loading', key: `loading:${cat.kind}`, kind: cat.kind });
                    } else {
                        bucket.items.forEach((s, idx) => {
                            rows.push({
                                rowType: 'symbol',
                                key: `sym:${cat.kind}:${s.name}:${idx}`,
                                kind: cat.kind,
                                name: s.name,
                                definitionType: s.definitionType || cat.kind,
                                modifiersCount: s.modifiersCount
                            });
                        });
                        if (bucket.items.length < bucket.totalCount) {
                            rows.push({
                                rowType: 'loadMore',
                                key: `more:${cat.kind}`,
                                kind: cat.kind,
                                loadedCount: bucket.items.length,
                                totalCount: bucket.totalCount,
                                loading: bucket.loading
                            });
                        }
                    }
                }
            }

            // Include any extra search groups not in treeCategories
            for (const [catName, hits] of grouped.entries()) {
                if (seenCats.has(catName)) continue;
                const isExpanded = !searchCollapsedCategories.has(catName);
                rows.push({
                    rowType: 'category',
                    key: `cat:${catName}`,
                    kind: catName,
                    label: catName,
                    count: hits.length,
                    icon: getCategoryIcon(catName),
                    isExpanded
                });
                if (isExpanded) {
                    hits.forEach((hit, idx) => {
                        rows.push({
                            rowType: 'symbol',
                            key: `hit:${catName}:${hit.id}:${idx}`,
                            kind: catName,
                            name: hit.name,
                            definitionType: hit.definitionType || catName,
                            scopeId: hit.scopeId || hit.id
                        });
                    });
                }
            }

            return rows;
        }

        const rows: DefinitionTreeRow[] = [];
        for (const cat of treeCategories) {
            const isExpanded = expandedCategories.has(cat.kind);
            rows.push({
                rowType: 'category',
                key: `cat:${cat.kind}`,
                kind: cat.kind,
                label: cat.label,
                count: cat.count,
                icon: cat.icon,
                isExpanded
            });

            if (isExpanded) {
                const bucket = categoryBuckets[cat.kind];
                if (!bucket || (bucket.loading && bucket.items.length === 0)) {
                    rows.push({ rowType: 'loading', key: `loading:${cat.kind}`, kind: cat.kind });
                } else {
                    bucket.items.forEach((s, idx) => {
                        rows.push({
                            rowType: 'symbol',
                            key: `sym:${cat.kind}:${s.name}:${idx}`,
                            kind: cat.kind,
                            name: s.name,
                            definitionType: s.definitionType || cat.kind,
                            modifiersCount: s.modifiersCount
                        });
                    });
                    if (bucket.items.length < bucket.totalCount) {
                        rows.push({
                            rowType: 'loadMore',
                            key: `more:${cat.kind}`,
                            kind: cat.kind,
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
        listQuery,
        searchHits,
        defTypeCanonicalMap,
        treeCategories,
        searchCollapsedCategories,
        expandedCategories,
        categoryBuckets
    ]);

    const { sortedTree, allFolderIds, totalFilesCount } = useMemo(() => {
        if (!projectIndex?.files) {
            return { sortedTree: [] as FileTreeNode[], allFolderIds: [] as string[], totalFilesCount: 0 };
        }
        const cloned = projectIndex.files.map(f => ({ ...f }));
        const rawTree = buildFolderTree(cloned) as FileTreeNode[];
        const res = sortAndCountFolderTree(rawTree);
        return { sortedTree: res.nodes, allFolderIds: res.folderIds, totalFilesCount: res.totalFiles };
    }, [projectIndex]);

    const { fileRows, matchedFileCount } = useMemo(() => {
        const q = listQuery.trim().toLowerCase();
        const autoExpanded = new Set<string>();
        let activeNodes = sortedTree;
        let count = totalFilesCount;

        if (q) {
            const filtered = filterFolderTree(sortedTree, q, autoExpanded);
            activeNodes = filtered.nodes;
            count = filtered.matchedFiles;
        }

        const effectiveExpanded = q ? autoExpanded : expandedFolderIds;
        const flat: FlattenedFileRow[] = [];
        const walk = (nodes: FileTreeNode[], depth: number) => {
            for (const n of nodes) {
                const isFolder = n.kind === 'Folder';
                const isExpanded = isFolder && effectiveExpanded.has(n.id);
                flat.push({
                    id: n.id,
                    name: n.name || n.id,
                    depth,
                    isFolder,
                    isExpanded,
                    fileCount: n.fileCount ?? 0
                });
                if (isFolder && isExpanded && n.children?.length) {
                    walk(n.children, depth + 1);
                }
            }
        };
        walk(activeNodes, 0);
        return { fileRows: flat, matchedFileCount: count };
    }, [sortedTree, totalFilesCount, listQuery, expandedFolderIds]);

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

    const toggleFolder = (folderId: string) => {
        setExpandedFolderIds(prev => {
            const next = new Set(prev);
            if (next.has(folderId)) next.delete(folderId);
            else next.add(folderId);
            return next;
        });
    };

    const isSearching = listQuery.trim().length > 0;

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
                        aria-selected={mode === 'tree'}
                        className={mode === 'tree' ? 'active' : ''}
                        onClick={() => setMode('tree')}
                        title="Definitions & Symbols Tree"
                    >
                        Definitions
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'byFile'}
                        className={mode === 'byFile' ? 'active' : ''}
                        onClick={() => setMode('byFile')}
                        title="Project Files Tree"
                    >
                        Files ({projectIndex?.files.length ?? 0})
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'overrides'}
                        className={mode === 'overrides' ? 'active' : ''}
                        onClick={() => setMode('overrides')}
                        title="Active Modifiers & Overrides"
                    >
                        Overrides ({projectIndex?.activeOverrides.length ?? 0})
                    </button>
                </div>

                <div className="explorer-search-box">
                    <span className="codicon codicon-filter" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder={
                            mode === 'tree'
                                ? 'Filter definitions or types...'
                                : mode === 'byFile'
                                  ? 'Filter files or folders...'
                                  : 'Filter overrides...'
                        }
                        value={listQuery}
                        onChange={e => setListQuery(e.target.value)}
                    />
                    {listQuery && (
                        <button
                            type="button"
                            className="omnibox-clear-btn"
                            aria-label="Clear list filter"
                            onClick={() => setListQuery('')}
                        >
                            <span className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    )}
                </div>

                <div className="explorer-count-row">
                    <span>
                        {mode === 'tree'
                            ? isSearching
                                ? searchingTree
                                    ? 'Searching…'
                                    : `${(searchHits || []).length} matches`
                                : `${treeCategories.length} types • ${projectIndex?.summaryCounts.definitions.toLocaleString() ?? 0} defs`
                            : mode === 'byFile'
                              ? isSearching
                                  ? `${matchedFileCount} matching files`
                                  : `${totalFilesCount} files`
                              : `${filteredOverrides.length} overrides`}
                    </span>

                    {mode === 'tree' && !isSearching && expandedCategories.size > 0 && (
                        <div className="explorer-count-actions">
                            <button
                                type="button"
                                className="explorer-btn explorer-btn-ghost explorer-btn-sm"
                                onClick={() => setExpandedCategories(new Set())}
                                title="Collapse all definition types"
                                aria-label="Collapse all definition types"
                            >
                                <span className="codicon codicon-collapse-all" aria-hidden="true" />
                            </button>
                        </div>
                    )}

                    {mode === 'byFile' && !isSearching && allFolderIds.length > 0 && (
                        <div className="explorer-count-actions">
                            <button
                                type="button"
                                className="explorer-btn explorer-btn-ghost explorer-btn-sm"
                                onClick={() => setExpandedFolderIds(new Set(allFolderIds))}
                                disabled={expandedFolderIds.size >= allFolderIds.length}
                                title="Expand all folders"
                                aria-label="Expand all folders"
                            >
                                <span className="codicon codicon-expand-all" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className="explorer-btn explorer-btn-ghost explorer-btn-sm"
                                onClick={() => setExpandedFolderIds(new Set())}
                                disabled={expandedFolderIds.size === 0}
                                title="Collapse all folders"
                                aria-label="Collapse all folders"
                            >
                                <span className="codicon codicon-collapse-all" aria-hidden="true" />
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <div className="explorer-list-body">
                {mode === 'tree' && (
                    <VirtualList
                        items={definitionTreeRows}
                        estimateSize={30}
                        height="100%"
                        getItemKey={row => row.key}
                        emptyState={
                            <div className="explorer-empty">
                                <span className="codicon codicon-symbol-misc explorer-empty-icon" />
                                <span>
                                    {isSearching
                                        ? 'No definitions matched your filter.'
                                        : 'No definitions indexed in this project.'}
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
                                        onClick={() => toggleCategory(row.kind)}
                                        title={`${row.label} (${row.count})`}
                                    >
                                        <div className="explorer-list-row-left">
                                            <span
                                                className={`codicon explorer-tree-chevron ${
                                                    row.isExpanded ? 'codicon-chevron-down' : 'codicon-chevron-right'
                                                }`}
                                                aria-hidden="true"
                                            />
                                            <span className={`codicon ${row.icon}`} aria-hidden="true" />
                                            <span className="explorer-row-title">{row.label}</span>
                                        </div>
                                        <div className="explorer-row-badges">
                                            <span className="explorer-badge">{row.count.toLocaleString()}</span>
                                        </div>
                                    </button>
                                );
                            }

                            if (row.rowType === 'loading') {
                                return (
                                    <div className="explorer-tree-status-row" style={{ paddingLeft: 32 }}>
                                        <span>Loading {row.kind}…</span>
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
                                            const currentPage = categoryBuckets[row.kind]?.page || 1;
                                            loadCategoryPage(row.kind, currentPage + 1, true);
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

                            const expectedSuffix = `:${row.name.toLowerCase()}`;
                            const isSelected = row.scopeId
                                ? selectedScopeId?.toLowerCase() === row.scopeId.toLowerCase()
                                : selectedScopeId?.toLowerCase().endsWith(expectedSuffix);

                            return (
                                <button
                                    type="button"
                                    className={`explorer-list-row ${isSelected ? 'selected' : ''}`}
                                    style={{ paddingLeft: 28 }}
                                    onClick={() => {
                                        if (row.scopeId) {
                                            onSelectScopeId(row.scopeId);
                                        } else {
                                            openDefinition(row.definitionType || row.kind, row.name);
                                        }
                                    }}
                                    title={row.name}
                                >
                                    <div className="explorer-list-row-left">
                                        <span className={`codicon ${getCategoryIcon(row.kind)}`} aria-hidden="true" />
                                        <span className="explorer-row-title">{row.name}</span>
                                    </div>
                                    {row.modifiersCount && row.modifiersCount > 0 ? (
                                        <div className="explorer-row-badges">
                                            <span className="explorer-badge badge-override">
                                                {row.modifiersCount} mod
                                            </span>
                                        </div>
                                    ) : null}
                                </button>
                            );
                        }}
                    />
                )}

                {mode === 'byFile' && (
                    <VirtualList
                        items={fileRows}
                        estimateSize={28}
                        height="100%"
                        getItemKey={f => f.id}
                        emptyState={
                            <div className="explorer-empty">
                                <span className="codicon codicon-files explorer-empty-icon" />
                                <span>No project files matched.</span>
                            </div>
                        }
                        renderItem={f => {
                            const isSelected = !f.isFolder && selectedScopeId === f.id;
                            return (
                                <button
                                    type="button"
                                    className={`explorer-list-row ${f.isFolder ? 'explorer-tree-group' : ''} ${
                                        isSelected ? 'selected' : ''
                                    }`}
                                    aria-expanded={f.isFolder ? f.isExpanded : undefined}
                                    style={{ paddingLeft: `${8 + f.depth * 14}px` }}
                                    onClick={() => {
                                        if (f.isFolder) toggleFolder(f.id);
                                        else onSelectScopeId(f.id);
                                    }}
                                    title={f.name}
                                >
                                    <div className="explorer-list-row-left">
                                        {f.isFolder ? (
                                            <span
                                                className={`codicon explorer-tree-chevron ${
                                                    f.isExpanded ? 'codicon-chevron-down' : 'codicon-chevron-right'
                                                }`}
                                                aria-hidden="true"
                                            />
                                        ) : (
                                            <span className="explorer-tree-spacer" aria-hidden="true" />
                                        )}
                                        <span
                                            className={`codicon ${
                                                f.isFolder
                                                    ? f.isExpanded
                                                        ? 'codicon-folder-opened'
                                                        : 'codicon-folder'
                                                    : 'codicon-file-code'
                                            }`}
                                            aria-hidden="true"
                                        />
                                        <span className="explorer-row-title">{f.name}</span>
                                    </div>
                                    {f.isFolder && (
                                        <div className="explorer-row-badges">
                                            <span className="explorer-badge">{f.fileCount}</span>
                                        </div>
                                    )}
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
                        Expand any definition type, file folder, or override on the left to inspect its structural
                        hierarchy, modifier contributors, and effective merged attributes.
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
                    onClick={() => jumpToCategory('Variables')}
                >
                    <span className="explorer-stat-value">{projectIndex.summaryCounts.variables}</span>
                    <span className="explorer-stat-label">Variables</span>
                </button>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => jumpToCategory('Formulas')}
                >
                    <span className="explorer-stat-value">{projectIndex.summaryCounts.formulas}</span>
                    <span className="explorer-stat-label">Formulas</span>
                </button>
                <button
                    type="button"
                    className="explorer-stat-card interactive"
                    onClick={() => jumpToCategory('Functions')}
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
                                onClick={() => jumpToCategory(dt.defType)}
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
