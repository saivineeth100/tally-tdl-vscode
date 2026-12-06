import React, { useEffect, useState } from 'react';
import { DocsIndexDTO, PaginatedListDTO, SlimSymbolDTO } from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';
import { VirtualList } from '../common/VirtualList';
import { SplitPane } from '../common/SplitPane';
import { vscode } from '../../utils/vscode';

export type DocsCategory = 'functions' | 'actions' | 'attributes';

interface DocsReferenceTabProps {
    docsIndex: DocsIndexDTO | null;
    initialCategory?: DocsCategory;
    initialQuery?: string;
    initialSelectedName?: string;
}

export const DocsReferenceTab: React.FC<DocsReferenceTabProps> = ({
    docsIndex,
    initialCategory = 'functions',
    initialQuery = '',
    initialSelectedName
}) => {
    const [category, setCategory] = useState<DocsCategory>(initialCategory);
    const [subCategory, setSubCategory] = useState<string>('');
    const [query, setQuery] = useState<string>(initialQuery);
    const [page, setPage] = useState(1);
    const [listResult, setListResult] = useState<PaginatedListDTO<SlimSymbolDTO> | null>(null);
    const [selectedItem, setSelectedItem] = useState<SlimSymbolDTO | null>(null);

    useEffect(() => {
        setCategory(initialCategory);
        setSubCategory('');
        setPage(1);
    }, [initialCategory]);

    useEffect(() => {
        if (initialQuery !== undefined) {
            setQuery(initialQuery);
            setPage(1);
        }
    }, [initialQuery]);

    useEffect(() => {
        const timer = setTimeout(() => {
            sendWebviewRequest<PaginatedListDTO<SlimSymbolDTO>>('getGlobalList', 'globalListResult', {
                category,
                subCategory: subCategory || undefined,
                page,
                limit: 50,
                query
            })
                .then(res => {
                    setListResult(res);
                    if (initialSelectedName) {
                        const exact = res.items.find(
                            item => item.name.toLowerCase() === initialSelectedName.toLowerCase()
                        );
                        if (exact) {
                            setSelectedItem(exact);
                            return;
                        }
                    }
                    if (res.items.length > 0) {
                        setSelectedItem(prev => {
                            if (prev && res.items.some(item => item.id === prev.id)) return prev;
                            return res.items[0];
                        });
                    } else {
                        setSelectedItem(null);
                    }
                })
                .catch(() => {});
        }, 90);
        return () => clearTimeout(timer);
    }, [category, subCategory, page, query, initialSelectedName]);

    const items = listResult?.items || [];
    const totalPages = listResult ? Math.max(1, Math.ceil(listResult.totalCount / listResult.limit)) : 1;

    const handleInsertSnippet = (item: SlimSymbolDTO) => {
        if (category === 'functions') {
            const params = (item.parameters || [])
                .map((p, idx) => `\${${idx + 1}:${p.ParameterType || p.DataType || `arg${idx + 1}`}}`)
                .join(':');
            const snippet = params ? `\\$\\$${item.name}:${params}` : `\\$\\$${item.name}`;
            vscode.postMessage({ command: 'insertAtCursor', text: snippet, isSnippet: true });
        } else if (category === 'actions') {
            const params = (item.parameters || [])
                .map((p, idx) => `\${${idx + 1}:${p.ParameterType || p.DataType || `arg${idx + 1}`}}`)
                .join(':');
            const snippet = params ? `${item.name} : ${params}` : item.name;
            vscode.postMessage({ command: 'insertAtCursor', text: snippet, isSnippet: true });
        } else {
            vscode.postMessage({ command: 'insertAtCursor', text: `${item.name} : \${1:value}`, isSnippet: true });
        }
    };

    const subCategoryOptions: { value: string; label: string }[] =
        category === 'functions'
            ? (docsIndex?.functions.categories || []).map(c => ({ value: c.name, label: `${c.name} (${c.count})` }))
            : category === 'actions'
              ? (docsIndex?.actions.categories || []).map(c => ({ value: c.name, label: `${c.name} (${c.count})` }))
              : (docsIndex?.attributes.defTypes || []).map(a => ({ value: a.name, label: `${a.name} (${a.count})` }));

    const leftPane = (
        <>
            <div className="explorer-pane-controls">
                <div className="explorer-segmented" role="tablist" aria-label="Docs Category">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={category === 'functions'}
                        className={category === 'functions' ? 'active' : ''}
                        onClick={() => {
                            setCategory('functions');
                            setSubCategory('');
                            setPage(1);
                        }}
                    >
                        Functions ({docsIndex?.functions.totalCount ?? '…'})
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={category === 'actions'}
                        className={category === 'actions' ? 'active' : ''}
                        onClick={() => {
                            setCategory('actions');
                            setSubCategory('');
                            setPage(1);
                        }}
                    >
                        Actions ({docsIndex?.actions.totalCount ?? '…'})
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={category === 'attributes'}
                        className={category === 'attributes' ? 'active' : ''}
                        onClick={() => {
                            setCategory('attributes');
                            setSubCategory('');
                            setPage(1);
                        }}
                    >
                        Attributes ({docsIndex?.attributes.totalCount ?? '…'})
                    </button>
                </div>

                {subCategoryOptions.length > 0 && (
                    <select
                        className="explorer-select"
                        aria-label="Filter sub-category"
                        value={subCategory}
                        onChange={e => {
                            setSubCategory(e.target.value);
                            setPage(1);
                        }}
                    >
                        <option value="">All Categories</option>
                        {subCategoryOptions.map(opt => (
                            <option key={opt.value} value={opt.value}>
                                {opt.label}
                            </option>
                        ))}
                    </select>
                )}

                <div className="explorer-search-box">
                    <span className="codicon codicon-search" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder={`Search ${category} by name or description...`}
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
                            aria-label="Clear docs search"
                            onClick={() => {
                                setQuery('');
                                setPage(1);
                            }}
                        >
                            <span className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    )}
                </div>

                <div className="explorer-count-row">
                    <span>{listResult ? `${listResult.totalCount.toLocaleString()} entries` : 'Loading…'}</span>
                </div>
            </div>

            <div className="explorer-list-body">
                <VirtualList
                    items={items}
                    estimateSize={36}
                    height="100%"
                    getItemKey={item => item.id}
                    emptyState={
                        <div className="explorer-empty">
                            <span className="codicon codicon-book explorer-empty-icon" />
                            <span>No matching documentation entries.</span>
                        </div>
                    }
                    renderItem={(item: SlimSymbolDTO) => {
                        const isActive = selectedItem?.id === item.id;
                        const displayName = category === 'functions' ? `$$${item.name}` : item.name;
                        const meta = item.category || item.definitionType || item.returnType || item.type || '';
                        return (
                            <button
                                type="button"
                                className={`explorer-list-row ${isActive ? 'selected' : ''}`}
                                onClick={() => setSelectedItem(item)}
                                title={displayName}
                            >
                                <div className="explorer-list-row-left">
                                    <span
                                        className={`codicon ${
                                            category === 'functions'
                                                ? 'codicon-symbol-method'
                                                : category === 'actions'
                                                  ? 'codicon-zap'
                                                  : 'codicon-symbol-property'
                                        }`}
                                        aria-hidden="true"
                                    />
                                    <span className="explorer-row-title">{displayName}</span>
                                </div>
                                {meta && <span className="explorer-row-meta">{meta}</span>}
                            </button>
                        );
                    }}
                />
            </div>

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
        </>
    );

    const rightPane = !selectedItem ? (
        <div className="explorer-empty">
            <span className="codicon codicon-book explorer-empty-icon" />
            <span>Select a function, action, or attribute on the left to view its full documentation.</span>
        </div>
    ) : (
        <div className="explorer-detail-body" style={{ height: 'auto' }}>
            <div className="explorer-pane-header">
                <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="explorer-title-row">
                        <h2>{category === 'functions' ? `$$${selectedItem.name}` : selectedItem.name}</h2>
                        <span className="scope-type-pill">{selectedItem.kind}</span>
                        {selectedItem.definitionType && (
                            <span className="explorer-badge">{selectedItem.definitionType}</span>
                        )}
                        {selectedItem.category && (
                            <span className="explorer-badge badge-use">{selectedItem.category}</span>
                        )}
                        {selectedItem.returnType && (
                            <span className="explorer-badge badge-udf">Returns: {selectedItem.returnType}</span>
                        )}
                        {selectedItem.mode && <span className="explorer-badge">Mode: {selectedItem.mode}</span>}
                        {selectedItem.type && <span className="explorer-badge">Type: {selectedItem.type}</span>}
                        {selectedItem.isDiscrete && <span className="explorer-badge">Discrete List</span>}
                    </div>
                    {selectedItem.aliases && (
                        <div style={{ fontSize: 12, color: 'var(--muted-text)', marginTop: 6 }}>
                            Aliases: <code>{selectedItem.aliases}</code>
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    <button
                        type="button"
                        className="explorer-btn explorer-btn-primary"
                        onClick={() => handleInsertSnippet(selectedItem)}
                    >
                        <span className="codicon codicon-insert" aria-hidden="true" />
                        Insert Snippet
                    </button>
                    {selectedItem.uri && (
                        <button
                            type="button"
                            className="explorer-btn"
                            onClick={() =>
                                vscode.postMessage({
                                    command: 'goToDefinition',
                                    uri: selectedItem.uri,
                                    start: selectedItem.start,
                                    end: selectedItem.end,
                                    name: selectedItem.name
                                })
                            }
                        >
                            <span className="codicon codicon-go-to-file" aria-hidden="true" />
                            Open Source
                        </button>
                    )}
                </div>
            </div>

            {selectedItem.description && (
                <div className="explorer-doc-card">
                    <div className="explorer-doc-label">Description</div>
                    <div style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-color)' }}>
                        {selectedItem.description}
                    </div>
                </div>
            )}

            {selectedItem.parameters && selectedItem.parameters.length > 0 && (
                <div className="section">
                    <h3 className="section-title">Parameters ({selectedItem.parameters.length})</h3>
                    <div className="scope-table-card">
                        <table className="scope-data-table">
                            <thead>
                                <tr>
                                    <th>Parameter</th>
                                    <th>Data Type</th>
                                    <th>Mode</th>
                                    <th>Refers To</th>
                                    <th>Description</th>
                                </tr>
                            </thead>
                            <tbody>
                                {selectedItem.parameters.map((param, idx) => (
                                    <tr key={`${param.ParameterType || param.DataType || idx}:${idx}`}>
                                        <td className="table-col-name">
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                <code>{param.ParameterType || `Arg ${idx + 1}`}</code>
                                                {param.IsVariableArgument && (
                                                    <span className="explorer-badge">...VarArg</span>
                                                )}
                                                {param.IsList && <span className="explorer-badge">List</span>}
                                            </div>
                                        </td>
                                        <td className="table-col-type">
                                            <span className="type-tag">
                                                {param.DataType || param.ParameterType || 'Any'}
                                            </span>
                                        </td>
                                        <td>
                                            <span className="explorer-badge">
                                                {param.IsMandatory ? 'Mandatory' : 'Optional'}
                                            </span>
                                        </td>
                                        <td style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)' }}>
                                            {param.RefersTo || <span className="muted-dash">—</span>}
                                        </td>
                                        <td className="table-col-desc">
                                            {param.Description || <span className="muted-dash">—</span>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );

    return <SplitPane left={leftPane} right={rightPane} initialLeftWidth={320} />;
};
