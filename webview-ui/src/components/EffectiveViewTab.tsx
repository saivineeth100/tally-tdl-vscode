import React, { useEffect, useState } from 'react';
import { EffectiveDefinitionDTO, EffectiveAttributeDTO, EffectiveAttributeHistoryDTO } from '../types';
import { sendWebviewRequest } from '../utils/vscodeRequest';
import { vscode } from '../utils/vscode';

interface EffectiveViewTabProps {
    scopeId: string;
    projectId?: string;
}

const STATUS_META: Record<string, { className: string; label: string }> = {
    base: { className: 'status-pill-base', label: 'Base TDL' },
    use: { className: 'status-pill-use', label: 'Use Template' },
    modifier: { className: 'status-pill-modifier', label: 'Modifier' },
    local: { className: 'status-pill-local', label: 'Local Override' },
    deleted: { className: 'status-pill-deleted', label: 'Deleted' }
};

export const EffectiveViewTab: React.FC<EffectiveViewTabProps> = ({ scopeId, projectId }) => {
    const [data, setData] = useState<EffectiveDefinitionDTO | null>(null);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState('');
    const [expandedAttr, setExpandedAttr] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        sendWebviewRequest<EffectiveDefinitionDTO | null>(
            'getEffectiveDefinition',
            'effectiveDefinitionResult',
            { scopeId, projectId }
        )
            .then(res => {
                if (!cancelled) {
                    setData(res);
                    setLoading(false);
                }
            })
            .catch(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [scopeId, projectId]);

    if (loading) {
        return (
            <div className="loading">
                <div className="spinner" />
                <span>Computing effective merged definition…</span>
            </div>
        );
    }

    if (!data) {
        return (
            <div className="empty-state">
                <span className="codicon codicon-warning explorer-empty-icon" />
                <span>Unable to resolve effective definition for {scopeId}.</span>
            </div>
        );
    }

    const q = filter.trim().toLowerCase();
    const attrs = q
        ? data.attributes.filter(
              a =>
                  a.name.toLowerCase().includes(q) ||
                  a.rawValue.toLowerCase().includes(q) ||
                  a.provenanceLabel.toLowerCase().includes(q)
          )
        : data.attributes;

    return (
        <div className="effective-view-tab" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="cards-grid">
                <div className="card">
                    <span className="card-label">Use / Inheritance Chain</span>
                    <span className="card-value">
                        {data.inheritanceChain.length > 0 ? data.inheritanceChain.join(' → ') : 'None'}
                    </span>
                </div>
                <div className="card">
                    <span className="card-label">Modifiers & Variants Applied</span>
                    <span className="card-value">{data.modifierChain.length}</span>
                </div>
                <div className="card">
                    <span className="card-label">Merged Attributes</span>
                    <span className="card-value">{data.attributes.length}</span>
                </div>
            </div>

            <div className="explorer-search-box">
                <span className="codicon codicon-filter" aria-hidden="true" />
                <input
                    type="text"
                    placeholder="Filter effective attributes or provenance..."
                    value={filter}
                    onChange={e => setFilter(e.target.value)}
                />
                {filter && (
                    <button
                        type="button"
                        className="omnibox-clear-btn"
                        aria-label="Clear attribute filter"
                        onClick={() => setFilter('')}
                    >
                        <span className="codicon codicon-close" aria-hidden="true" />
                    </button>
                )}
            </div>

            {attrs.length === 0 ? (
                <div className="empty-state">
                    <span className="codicon codicon-layers explorer-empty-icon" />
                    <span>
                        No merged attributes found
                        {data.isBaseTdl && !data.baseSourceAvailable ? ' in this Base TDL cache entry' : ''}.
                    </span>
                </div>
            ) : (
                <div className="scope-table-card">
                    <table className="scope-data-table">
                        <thead>
                            <tr>
                                <th>Attribute</th>
                                <th>Effective Value</th>
                                <th>Provenance</th>
                                <th>History</th>
                            </tr>
                        </thead>
                        <tbody>
                            {attrs.map((attr: EffectiveAttributeDTO) => {
                                const meta = STATUS_META[attr.status] || STATUS_META.base;
                                const isExpanded = expandedAttr === attr.name;
                                return (
                                    <React.Fragment key={attr.name}>
                                        <tr>
                                            <td className="table-col-name">
                                                <code
                                                    style={{
                                                        textDecoration: attr.status === 'deleted' ? 'line-through' : 'none',
                                                        opacity: attr.status === 'deleted' ? 0.6 : 1
                                                    }}
                                                >
                                                    {attr.name}
                                                </code>
                                            </td>
                                            <td className="table-col-value">
                                                {attr.status === 'deleted' ? (
                                                    <span className="muted-dash">(deleted)</span>
                                                ) : (
                                                    <code>{attr.rawValue || attr.finalValues.join(' : ')}</code>
                                                )}
                                            </td>
                                            <td>
                                                <span className={`status-pill ${meta.className}`}>{meta.label}</span>
                                                {attr.sourceUri ? (
                                                    <a
                                                        href="#"
                                                        className="link-text"
                                                        onClick={e => {
                                                            e.preventDefault();
                                                            vscode.postMessage({
                                                                command: 'goToDefinition',
                                                                uri: attr.sourceUri,
                                                                start: attr.sourceStart,
                                                                end: attr.sourceEnd
                                                            });
                                                        }}
                                                    >
                                                        {attr.provenanceLabel}
                                                    </a>
                                                ) : (
                                                    <span style={{ fontSize: 12, color: 'var(--muted-text)' }}>
                                                        {attr.provenanceLabel}
                                                    </span>
                                                )}
                                            </td>
                                            <td>
                                                {attr.history.length > 1 ? (
                                                    <button
                                                        type="button"
                                                        className="explorer-btn explorer-btn-sm"
                                                        onClick={() => setExpandedAttr(isExpanded ? null : attr.name)}
                                                    >
                                                        {isExpanded ? 'Hide' : `${attr.history.length} steps`}
                                                    </button>
                                                ) : (
                                                    <span className="muted-dash">1 step</span>
                                                )}
                                            </td>
                                        </tr>
                                        {isExpanded && (
                                            <tr>
                                                <td colSpan={4} className="effective-history-cell">
                                                    <div className="effective-history-list">
                                                        {attr.history.map((h: EffectiveAttributeHistoryDTO, i: number) => (
                                                            <div key={i} className="effective-history-item">
                                                                <span className="explorer-badge">{h.action.toUpperCase()}</span>
                                                                <code className="formula-code">{h.rawValue}</code>
                                                                <span style={{ color: 'var(--muted-text)' }}>
                                                                    ({h.sourceId}
                                                                    {h.line ? `:${h.line}` : ''})
                                                                </span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};
