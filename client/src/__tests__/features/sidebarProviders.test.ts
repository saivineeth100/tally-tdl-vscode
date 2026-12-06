import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LanguageClient } from 'vscode-languageclient/node';

vi.mock('vscode', () => {
    class MockEventEmitter<T> {
        private listeners: ((e: T) => void)[] = [];
        public event = (cb: (e: T) => void) => {
            this.listeners.push(cb);
            return { dispose: vi.fn() };
        };
        public fire(data?: T) {
            for (const l of this.listeners) l(data as T);
        }
    }
    class MockThemeIcon {
        constructor(public id: string) {}
    }
    class MockTreeItem {
        public contextValue?: string;
        public description?: string;
        public tooltip?: string;
        public iconPath?: unknown;
        public command?: unknown;
        constructor(public label: string, public collapsibleState: number) {}
    }

    return {
        EventEmitter: MockEventEmitter,
        ThemeIcon: MockThemeIcon,
        TreeItem: MockTreeItem,
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        window: {
            activeTextEditor: undefined as unknown
        }
    };
});

import * as vscode from 'vscode';
import { HierarchyTreeProvider, HierarchyTreeItem } from '../../features/hierarchyTreeProvider';
import { SchemaTreeProvider, SchemaTreeItem } from '../../features/schemaTreeProvider';

describe('Sidebar Tree Providers', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('HierarchyTreeProvider fetches active hierarchy, expands UI sections, and toggles direction', async () => {
        const sendRequest = vi.fn(async (method: string, params: { direction?: string }) => {
            if (method === 'tdl/getActiveHierarchy') {
                return {
                    enclosingDef: {
                        id: 'Report:BalanceSheet',
                        name: 'BalanceSheet',
                        definitionType: 'Report',
                        uri: 'file:///a.tdl',
                        start: 0,
                        end: 50
                    },
                    direction: params.direction || 'downstream',
                    structural: [
                        {
                            id: 'Form:BalanceSheet',
                            name: 'BalanceSheet',
                            definitionType: 'Form',
                            relation: 'Form',
                            hasChildren: true,
                            children: [
                                {
                                    id: 'Part:BSAssets',
                                    name: 'BSAssets',
                                    definitionType: 'Part',
                                    relation: 'Part'
                                }
                            ]
                        }
                    ],
                    inheritance: [],
                    modifiers: [
                        {
                            targetId: 'Report:BalanceSheet',
                            modifierKind: '#',
                            uri: 'file:///mod.tdl',
                            start: 0,
                            end: 20,
                            summary: 'Add: Title: "My BS"'
                        }
                    ]
                };
            }
            return null;
        });

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'tdl', uri: { toString: () => 'file:///a.tdl' } },
            selection: { active: { line: 1, character: 2 } }
        };

        const provider = new HierarchyTreeProvider(() => ({ sendRequest } as unknown as LanguageClient));
        await provider.refresh(true);

        const roots = (await provider.getChildren()) as HierarchyTreeItem[];
        expect(roots.length).toBeGreaterThanOrEqual(2);
        expect(roots[0].label).toContain('UI / Structural Tree');

        const structuralNodes = (await provider.getChildren(roots[0])) as HierarchyTreeItem[];
        expect(structuralNodes).toHaveLength(1);
        expect(structuralNodes[0].nodeData?.id).toBe('Form:BalanceSheet');

        const nestedParts = (await provider.getChildren(structuralNodes[0])) as HierarchyTreeItem[];
        expect(nestedParts[0].nodeData?.id).toBe('Part:BSAssets');

        provider.toggleDirection();
        expect(provider.getDirection()).toBe('upstream');
    });

    it('SchemaTreeProvider pins context schema, paginates schemas, and builds nested property method paths', async () => {
        const sendRequest = vi.fn(async (method: string, params: Record<string, unknown>) => {
            if (method === 'tdl/getSchemaForContext') {
                return { pinnedSchema: 'Voucher', sourceReason: 'Object: Voucher' };
            }
            if (method === 'tdl/getScopeSymbols') {
                return {
                    symbols: [{ name: 'Ledger' }, { name: 'Voucher' }],
                    totalCount: 2,
                    page: 1,
                    limit: 150,
                    kind: 'Schemas'
                };
            }
            if (method === 'tdl/getSchemaPropertiesPaginated') {
                if (params.schemaName === 'Voucher') {
                    return {
                        items: [
                            { name: 'Date', isComplex: false, isRepeated: false, dataType: 'Date' },
                            {
                                name: 'AllLedgerEntries',
                                isComplex: true,
                                isRepeated: true,
                                objectName: 'LedgerEntry'
                            }
                        ],
                        totalCount: 120,
                        page: 1,
                        limit: 100,
                        hasMore: true
                    };
                }
                return {
                    items: [{ name: 'Amount', isComplex: false, isRepeated: false, dataType: 'Amount' }],
                    totalCount: 1,
                    page: 1,
                    limit: 100,
                    hasMore: false
                };
            }
            return null;
        });

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'tdl', uri: { toString: () => 'file:///vch.tdl' } },
            selection: { active: { line: 2, character: 0 } }
        };

        const provider = new SchemaTreeProvider(() => ({ sendRequest } as unknown as LanguageClient));
        await provider.refresh();

        const roots = (await provider.getChildren()) as SchemaTreeItem[];
        expect(sendRequest).toHaveBeenCalledWith(
            'tdl/getScopeSymbols',
            expect.objectContaining({ kind: 'PrimarySchemas' })
        );
        expect(roots.map(r => r.schemaName)).toEqual(['Voucher', 'Ledger']);
        expect(roots[0].isPinnedEntry).toBe(true);
        expect(roots[1].isPinnedEntry).toBe(false);

        const voucherProps = (await provider.getChildren(roots[0])) as SchemaTreeItem[];
        expect(voucherProps.map(v => v.label)).toEqual(['Date', 'AllLedgerEntries', 'Load more properties (2 of 120)...']);

        const nestedProps = (await provider.getChildren(voucherProps[1])) as SchemaTreeItem[];
        expect(nestedProps[0].methodPathSegments).toEqual(['AllLedgerEntries', 'Amount']);
    });
});
