import React, { useEffect, useState } from 'react';
import {
    PaginatedListDTO,
    SchemaPropertyDetailDTO,
    SymbolEntry,
    SymbolsResult
} from '../../types';
import { sendWebviewRequest } from '../../utils/vscodeRequest';
import { VirtualList } from '../common/VirtualList';
import { SplitPane } from '../common/SplitPane';
import { SchemaTreeNode } from '../SchemaTreeNode';
import { vscode } from '../../utils/vscode';

interface SchemasTabProps {
    activeProjectId?: string;
    pinnedSchemaName?: string;
    onSelectSchema?: (schemaName: string) => void;
}

export const SchemasTab: React.FC<SchemasTabProps> = ({
    activeProjectId,
    pinnedSchemaName,
    onSelectSchema
}) => {
    const [schemaQuery, setSchemaQuery] = useState('');
    const [onlyPrimary, setOnlyPrimary] = useState(false);
    const [schemaPage, setSchemaPage] = useState(1);
    const [schemaList, setSchemaList] = useState<SymbolsResult | null>(null);
    const [selectedSchema, setSelectedSchema] = useState<string>(pinnedSchemaName || '');

    const [propViewMode, setPropViewMode] = useState<'table' | 'tree'>('table');
    const [propQuery, setPropQuery] = useState('');
    const [propPage, setPropPage] = useState(1);
    const [propsResult, setPropsResult] = useState<PaginatedListDTO<SchemaPropertyDetailDTO> | null>(null);
    const [isFetchingProps, setIsFetchingProps] = useState(false);

    useEffect(() => {
        if (pinnedSchemaName) {
            setSelectedSchema(pinnedSchemaName);
            setPropPage(1);
        }
    }, [pinnedSchemaName]);

    useEffect(() => {
        const timer = setTimeout(() => {
            sendWebviewRequest<SymbolsResult>('getSymbols', 'symbolsResult', {
                scopeId: 'global',
                kind: onlyPrimary ? 'PrimarySchemas' : 'Schemas',
                page: schemaPage,
                limit: 50,
                query: schemaQuery,
                projectId: activeProjectId
            })
                .then(res => {
                    setSchemaList(res);
                    if (!selectedSchema && res.symbols.length > 0) {
                        setSelectedSchema(res.symbols[0].name);
                    }
                })
                .catch(() => {});
        }, 100);
        return () => clearTimeout(timer);
    }, [schemaPage, schemaQuery, onlyPrimary, activeProjectId]);

    useEffect(() => {
        if (!selectedSchema) {
            setPropsResult(null);
            return;
        }
        setIsFetchingProps(true);
        const timer = setTimeout(() => {
            sendWebviewRequest<PaginatedListDTO<SchemaPropertyDetailDTO>>(
                'getSchemaPropertiesPaginated',
                'schemaPropertiesPaginatedResult',
                {
                    schemaName: selectedSchema,
                    page: propPage,
                    limit: 50,
                    query: propQuery,
                    projectId: activeProjectId
                }
            )
                .then(res => {
                    setPropsResult(res);
                    setIsFetchingProps(false);
                })
                .catch(() => setIsFetchingProps(false));
        }, 80);
        return () => clearTimeout(timer);
    }, [selectedSchema, propPage, propQuery, activeProjectId]);

    const schemas = schemaList?.symbols || [];
    const totalSchemaPages = schemaList ? Math.max(1, Math.ceil(schemaList.totalCount / schemaList.limit)) : 1;
    const properties = propsResult?.items || [];
    const totalPropPages = propsResult ? Math.max(1, Math.ceil(propsResult.totalCount / propsResult.limit)) : 1;

    const handleSelectSchema = (name: string) => {
        setSelectedSchema(name);
        setPropPage(1);
        onSelectSchema?.(name);
    };

    const makeXmlTag = (prop: SchemaPropertyDetailDTO) => {
        const clean = prop.name.trim().toUpperCase().replace(/\s+/g, '');
        return prop.isRepeated && !clean.endsWith('.LIST') ? `<${clean}.LIST>` : `<${clean}>`;
    };

    const leftPane = (
        <>
            <div className="explorer-pane-controls">
                <div className="explorer-search-box">
                    <span className="codicon codicon-search" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder="Filter Object Schemas..."
                        value={schemaQuery}
                        onChange={e => {
                            setSchemaQuery(e.target.value);
                            setSchemaPage(1);
                        }}
                    />
                    {schemaQuery && (
                        <button
                            type="button"
                            className="omnibox-clear-btn"
                            aria-label="Clear schema filter"
                            onClick={() => {
                                setSchemaQuery('');
                                setSchemaPage(1);
                            }}
                        >
                            <span className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    )}
                </div>
                <label className="explorer-checkbox-row">
                    <input
                        type="checkbox"
                        checked={onlyPrimary}
                        onChange={e => {
                            setOnlyPrimary(e.target.checked);
                            setSchemaPage(1);
                        }}
                    />
                    <span>Primary schemas only</span>
                </label>
                <div className="explorer-count-row">
                    <span>{schemaList ? `${schemaList.totalCount} schemas` : 'Loading…'}</span>
                </div>
            </div>

            <div className="explorer-list-body">
                <VirtualList
                    items={schemas}
                    estimateSize={34}
                    height="100%"
                    getItemKey={item => item.name}
                    emptyState={
                        <div className="explorer-empty">
                            <span className="codicon codicon-symbol-class explorer-empty-icon" />
                            <span>No schemas matched.</span>
                        </div>
                    }
                    renderItem={(item: SymbolEntry) => {
                        const isActive = item.name.toLowerCase() === selectedSchema.toLowerCase();
                        const propCount = item.serializedProperties?.length ?? item.serializedComplexProperties?.length;
                        return (
                            <button
                                type="button"
                                className={`explorer-list-row ${isActive ? 'selected' : ''}`}
                                onClick={() => handleSelectSchema(item.name)}
                                title={item.name}
                            >
                                <div className="explorer-list-row-left">
                                    <span className="codicon codicon-symbol-class" aria-hidden="true" />
                                    <span className="explorer-row-title">{item.name}</span>
                                </div>
                                <div className="explorer-row-badges">
                                    {item.isPrimary && <span className="explorer-badge badge-repeated">Primary</span>}
                                    <span className="explorer-row-meta">{propCount !== undefined ? propCount : 'Schema'}</span>
                                </div>
                            </button>
                        );
                    }}
                />
            </div>

            <div className="explorer-pagination">
                <button
                    type="button"
                    className="explorer-btn explorer-btn-sm"
                    disabled={schemaPage <= 1}
                    onClick={() => setSchemaPage(p => Math.max(1, p - 1))}
                >
                    <span className="codicon codicon-chevron-left" aria-hidden="true" />
                    Prev
                </button>
                <span>
                    {schemaPage} / {totalSchemaPages}
                </span>
                <button
                    type="button"
                    className="explorer-btn explorer-btn-sm"
                    disabled={schemaPage >= totalSchemaPages}
                    onClick={() => setSchemaPage(p => Math.min(totalSchemaPages, p + 1))}
                >
                    Next
                    <span className="codicon codicon-chevron-right" aria-hidden="true" />
                </button>
            </div>
        </>
    );

    const rightPane = !selectedSchema ? (
        <div className="explorer-empty">
            <span className="codicon codicon-symbol-class explorer-empty-icon" />
            <span>Select a Schema on the left to inspect properties, nested sub-objects, and XML tags.</span>
        </div>
    ) : (
        <div className="explorer-detail-body">
            <div className="explorer-pane-header">
                <div className="explorer-title-row">
                    <h2>{selectedSchema}</h2>
                    <span className="scope-type-pill">Schema</span>
                    {propsResult && <span className="explorer-badge">{propsResult.totalCount} properties</span>}
                </div>

                <div className="explorer-view-toggle">
                    <button
                        type="button"
                        className={propViewMode === 'table' ? 'active' : ''}
                        onClick={() => setPropViewMode('table')}
                    >
                        <span className="codicon codicon-table" aria-hidden="true" />
                        Flat Table
                    </button>
                    <button
                        type="button"
                        className={propViewMode === 'tree' ? 'active' : ''}
                        onClick={() => setPropViewMode('tree')}
                    >
                        <span className="codicon codicon-list-tree" aria-hidden="true" />
                        Recursive Tree
                    </button>
                </div>
            </div>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <div className="explorer-search-box" style={{ flex: 1 }}>
                    <span className="codicon codicon-filter" aria-hidden="true" />
                    <input
                        type="text"
                        placeholder={`Search ${selectedSchema} properties (including nested .LIST)...`}
                        value={propQuery}
                        onChange={e => {
                            setPropQuery(e.target.value);
                            setPropPage(1);
                        }}
                    />
                    {propQuery && (
                        <button
                            type="button"
                            className="omnibox-clear-btn"
                            aria-label="Clear property filter"
                            onClick={() => {
                                setPropQuery('');
                                setPropPage(1);
                            }}
                        >
                            <span className="codicon codicon-close" aria-hidden="true" />
                        </button>
                    )}
                </div>
                {isFetchingProps && <span className="omnibox-timing">Loading…</span>}
            </div>

            {propViewMode === 'tree' ? (
                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {properties.length === 0 ? (
                        <div className="explorer-empty">No matching properties.</div>
                    ) : (
                        properties.map(prop => (
                            <SchemaTreeNode
                                key={`${selectedSchema}:${prop.name}`}
                                prop={prop}
                                scopeId="global"
                                onOpenSchema={handleSelectSchema}
                            />
                        ))
                    )}
                </div>
            ) : (
                <div className="scope-table-card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                    <VirtualList
                        items={properties}
                        estimateSize={40}
                        height="100%"
                        getItemKey={p => `${selectedSchema}:${p.name}:${p.objectName || ''}`}
                        emptyState={<div className="explorer-empty">No matching properties found.</div>}
                        renderItem={(prop: SchemaPropertyDetailDTO) => (
                            <div className="explorer-prop-row">
                                <div className="explorer-prop-main">
                                    <span className="prop-name-token">${prop.name}</span>
                                    {prop.isComplex && prop.objectName && (
                                        <button
                                            type="button"
                                            className="explorer-link-pill"
                                            onClick={() => handleSelectSchema(prop.objectName!)}
                                            title={`Open ${prop.objectName} schema`}
                                        >
                                            → {prop.objectName}
                                        </button>
                                    )}
                                    {!prop.isComplex && prop.dataType && (
                                        <span className="type-tag">{prop.dataType}</span>
                                    )}
                                    {prop.isRepeated && <span className="explorer-badge badge-repeated">Repeated</span>}
                                    {prop.isExtension && <span className="explorer-badge badge-udf">Extension</span>}
                                    {prop.udfId !== undefined && (
                                        <span className="explorer-badge badge-udf">UDF #{prop.udfId}</span>
                                    )}
                                </div>
                                <div className="explorer-row-badges">
                                    <button
                                        type="button"
                                        className="explorer-btn explorer-btn-sm"
                                        title={`Insert $${prop.name} at cursor`}
                                        onClick={() =>
                                            vscode.postMessage({
                                                command: 'insertAtCursor',
                                                text: `$${prop.name}`
                                            })
                                        }
                                    >
                                        Insert $Path
                                    </button>
                                    <button
                                        type="button"
                                        className="explorer-btn explorer-btn-sm"
                                        title={`Copy ${makeXmlTag(prop)}`}
                                        onClick={() =>
                                            vscode.postMessage({
                                                command: 'copyText',
                                                text: makeXmlTag(prop)
                                            })
                                        }
                                    >
                                        <span className="codicon codicon-copy" aria-hidden="true" />
                                        XML
                                    </button>
                                </div>
                            </div>
                        )}
                    />
                </div>
            )}

            <div className="explorer-pagination" style={{ borderRadius: 6, border: '1px solid var(--border-color)' }}>
                <button
                    type="button"
                    className="explorer-btn explorer-btn-sm"
                    disabled={propPage <= 1}
                    onClick={() => setPropPage(p => Math.max(1, p - 1))}
                >
                    <span className="codicon codicon-chevron-left" aria-hidden="true" />
                    Prev
                </button>
                <span>
                    Page {propPage} / {totalPropPages} ({propsResult?.totalCount ?? 0} total)
                </span>
                <button
                    type="button"
                    className="explorer-btn explorer-btn-sm"
                    disabled={propPage >= totalPropPages}
                    onClick={() => setPropPage(p => Math.min(totalPropPages, p + 1))}
                >
                    Next
                    <span className="codicon codicon-chevron-right" aria-hidden="true" />
                </button>
            </div>
        </div>
    );

    return <SplitPane left={leftPane} right={rightPane} initialLeftWidth={300} />;
};
