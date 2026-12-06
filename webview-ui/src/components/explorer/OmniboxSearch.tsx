import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExplorerCategory, ExplorerSearchHitDTO, ExplorerSearchResultDTO } from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';

interface OmniboxSearchProps {
    activeProjectId?: string;
    onSelectHit: (hit: ExplorerSearchHitDTO) => void;
    externalQuery?: string;
}

const FILTER_CHIPS: { id: ExplorerCategory | 'all'; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'project', label: 'Project' },
    { id: 'basetdl', label: 'Base TDL' },
    { id: 'schemas', label: 'Schemas' },
    { id: 'functions', label: 'Functions' },
    { id: 'actions', label: 'Actions' },
    { id: 'attributes', label: 'Attributes' }
];

function getCategoryIcon(category: ExplorerCategory): string {
    switch (category) {
        case 'project':
            return 'codicon-symbol-structure';
        case 'basetdl':
            return 'codicon-library';
        case 'schemas':
            return 'codicon-symbol-class';
        case 'functions':
            return 'codicon-symbol-method';
        case 'actions':
            return 'codicon-zap';
        case 'attributes':
            return 'codicon-symbol-property';
        default:
            return 'codicon-search';
    }
}

function renderHighlightedName(text: string, query: string): React.ReactNode {
    const clean = query.trim();
    if (!clean) return text;
    const idx = text.toLowerCase().indexOf(clean.toLowerCase());
    if (idx === -1) return text;
    return (
        <>
            {text.slice(0, idx)}
            <mark className="omnibox-hit-mark">{text.slice(idx, idx + clean.length)}</mark>
            {text.slice(idx + clean.length)}
        </>
    );
}

export const OmniboxSearch: React.FC<OmniboxSearchProps> = ({
    activeProjectId,
    onSelectHit,
    externalQuery
}) => {
    const [query, setQuery] = useState(externalQuery || '');
    const [activeFilter, setActiveFilter] = useState<ExplorerCategory | 'all'>('all');
    const [result, setResult] = useState<ExplorerSearchResultDTO | null>(null);
    const [isOpen, setIsOpen] = useState(false);
    const [isSearching, setIsSearching] = useState(false);
    const [selectedIdx, setSelectedIdx] = useState(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (externalQuery !== undefined) {
            setQuery(externalQuery);
        }
    }, [externalQuery]);

    useEffect(() => {
        const clean = query.trim();
        if (!clean) {
            setResult(null);
            setIsSearching(false);
            return;
        }
        setIsSearching(true);
        const timer = setTimeout(() => {
            const categories = activeFilter === 'all' ? undefined : [activeFilter];
            sendWebviewRequest<ExplorerSearchResultDTO>('searchExplorer', 'searchExplorerResult', {
                query: clean,
                categories,
                projectId: activeProjectId,
                limitPerCategory: 8
            })
                .then(res => {
                    setResult(res);
                    setSelectedIdx(0);
                    setIsOpen(true);
                    setIsSearching(false);
                })
                .catch(() => {
                    setIsSearching(false);
                });
        }, 120);

        return () => clearTimeout(timer);
    }, [query, activeFilter, activeProjectId]);

    useEffect(() => {
        const onDocClick = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, []);

    const flatHits = useMemo<ExplorerSearchHitDTO[]>(() => {
        if (!result) return [];
        const list: ExplorerSearchHitDTO[] = [];
        for (const g of result.groups) {
            for (const item of g.items) {
                list.push(item);
            }
        }
        return list;
    }, [result]);

    useEffect(() => {
        if (!isOpen || !listRef.current) return;
        const selectedEl = listRef.current.querySelector('.omnibox-hit.selected') as HTMLElement | null;
        if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
            selectedEl.scrollIntoView({ block: 'nearest' });
        }
    }, [selectedIdx, isOpen]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (!isOpen || flatHits.length === 0) {
            if (e.key === 'Escape') setIsOpen(false);
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIdx(prev => (prev + 1) % flatHits.length);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIdx(prev => (prev - 1 + flatHits.length) % flatHits.length);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const chosen = flatHits[selectedIdx];
            if (chosen) {
                onSelectHit(chosen);
                setIsOpen(false);
            }
        } else if (e.key === 'Escape') {
            setIsOpen(false);
        }
    };

    const activeChipLabel = FILTER_CHIPS.find(c => c.id === activeFilter)?.label || 'All';

    return (
        <div ref={containerRef} className="omnibox-wrapper">
            <div className="omnibox-input-row">
                <span className="codicon codicon-search omnibox-search-icon" aria-hidden="true" />
                <input
                    type="text"
                    className="omnibox-input"
                    aria-label="Global Explorer Search"
                    placeholder="Search definitions, Base TDL, schemas, $$Functions, actions, attributes..."
                    value={query}
                    onFocus={() => setIsOpen(true)}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={handleKeyDown}
                />
                {result && (
                    <span className="omnibox-timing">
                        {isSearching ? 'Searching…' : `${flatHits.length} shown · ${result.elapsedMs}ms`}
                    </span>
                )}
                {query && (
                    <button
                        type="button"
                        className="omnibox-clear-btn"
                        aria-label="Clear global search"
                        title="Clear search"
                        onClick={() => {
                            setQuery('');
                            setResult(null);
                            setIsOpen(false);
                        }}
                    >
                        <span className="codicon codicon-close" aria-hidden="true" />
                    </button>
                )}
                <button
                    type="button"
                    className={`omnibox-scope-pill ${activeFilter !== 'all' ? 'filtered' : ''}`}
                    title="Filter search categories"
                    onClick={() => setIsOpen(prev => !prev)}
                >
                    <span>{activeChipLabel}</span>
                    <span className="codicon codicon-chevron-down" style={{ fontSize: 10 }} aria-hidden="true" />
                </button>
            </div>

            {isOpen && (
                <div className="omnibox-dropdown" role="listbox">
                    <div className="omnibox-chips">
                        {FILTER_CHIPS.map(chip => (
                            <button
                                key={chip.id}
                                type="button"
                                className={`omnibox-chip ${activeFilter === chip.id ? 'active' : ''}`}
                                onClick={() => setActiveFilter(chip.id)}
                            >
                                {chip.label}
                            </button>
                        ))}
                    </div>

                    <div ref={listRef} className="omnibox-results">
                        {!query.trim() ? (
                            <div className="omnibox-empty">
                                <span className="codicon codicon-search" style={{ fontSize: 20, opacity: 0.5 }} />
                                <span>
                                    Type to search across Project definitions, Base TDL, Object Schemas,{' '}
                                    <code>$$Functions</code>, Actions, and Attributes.
                                </span>
                            </div>
                        ) : !result && isSearching ? (
                            <div className="omnibox-empty">Searching across workspace and Base TDL…</div>
                        ) : flatHits.length === 0 ? (
                            <div className="omnibox-empty">
                                <span className="codicon codicon-info" style={{ fontSize: 18, opacity: 0.6 }} />
                                <span>No matching items in {activeFilter === 'all' ? 'any category' : activeChipLabel}.</span>
                            </div>
                        ) : (
                            (() => {
                                let runningIndex = 0;
                                return result!.groups
                                    .filter(g => g.items.length > 0)
                                    .map(group => (
                                        <div key={group.category} className="omnibox-group">
                                            <div className="omnibox-group-header">
                                                <span>{group.label}</span>
                                                <span className="explorer-badge">{group.totalCount}</span>
                                            </div>
                                            {group.items.map(hit => {
                                                const idx = runningIndex++;
                                                const isSelected = idx === selectedIdx;
                                                const badgeText = hit.definitionType || hit.kind || hit.category;
                                                const subText =
                                                    hit.detail && hit.detail !== badgeText
                                                        ? hit.detail
                                                        : hit.uri
                                                          ? hit.uri.split('/').pop()
                                                          : undefined;

                                                return (
                                                    <div
                                                        key={`${hit.category}:${hit.id}:${idx}`}
                                                        role="option"
                                                        aria-selected={isSelected}
                                                        className={`omnibox-hit ${isSelected ? 'selected' : ''}`}
                                                        onMouseEnter={() => setSelectedIdx(idx)}
                                                        onClick={() => {
                                                            onSelectHit(hit);
                                                            setIsOpen(false);
                                                        }}
                                                    >
                                                        <div className="omnibox-hit-main">
                                                            <span
                                                                className={`codicon ${getCategoryIcon(hit.category)} omnibox-hit-icon`}
                                                                aria-hidden="true"
                                                            />
                                                            <div className="omnibox-hit-text">
                                                                <span className="omnibox-hit-name">
                                                                    {renderHighlightedName(hit.name, query)}
                                                                </span>
                                                                {subText && (
                                                                    <span className="omnibox-hit-sub">{subText}</span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <span className="omnibox-hit-detail" title={badgeText}>
                                                            {badgeText}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ));
                            })()
                        )}
                    </div>

                    <div className="omnibox-footer">
                        <span>
                            <span className="omnibox-kbd">↑</span> <span className="omnibox-kbd">↓</span> Navigate ·{' '}
                            <span className="omnibox-kbd">Enter</span> Open · <span className="omnibox-kbd">Esc</span> Close
                        </span>
                        {result && <span>{result.groups.reduce((s, g) => s + g.totalCount, 0)} total matches</span>}
                    </div>
                </div>
            )}
        </div>
    );
};
