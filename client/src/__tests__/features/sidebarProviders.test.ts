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
        public id?: string;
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

    it('HierarchyTreeProvider renders active file outline when outside definition and expands active non-UI definition', async () => {
        let mode: 'outside' | 'function' = 'outside';
        const sendRequest = vi.fn(async (method: string) => {
            if (method !== 'tdl/getActiveHierarchy') return null;
            if (mode === 'outside') {
                return {
                    direction: 'downstream',
                    structural: [],
                    inheritance: [],
                    modifiers: [],
                    fileOutline: [
                        {
                            id: 'collection:ledgers',
                            kind: 'definition',
                            name: 'Ledgers',
                            definitionType: 'Collection',
                            uri: 'file:///a.tdl',
                            start: 0,
                            end: 30,
                            children: [
                                {
                                    id: 'attr:10:25',
                                    kind: 'attribute',
                                    name: 'Type',
                                    detail: 'Ledger',
                                    uri: 'file:///a.tdl',
                                    start: 10,
                                    end: 25
                                }
                            ]
                        },
                        {
                            id: 'function:calc',
                            kind: 'definition',
                            name: 'Calc',
                            definitionType: 'Function',
                            uri: 'file:///a.tdl',
                            start: 35,
                            end: 80,
                            children: [
                                {
                                    id: 'stmt:50:75',
                                    kind: 'statement',
                                    name: '010 : RETURN',
                                    detail: '1',
                                    uri: 'file:///a.tdl',
                                    start: 50,
                                    end: 75
                                }
                            ]
                        }
                    ]
                };
            }
            return {
                enclosingDef: {
                    id: 'function:calc',
                    name: 'Calc',
                    definitionType: 'Function',
                    uri: 'file:///a.tdl',
                    start: 35,
                    end: 80,
                    isUiDef: false
                },
                direction: 'downstream',
                structural: [],
                inheritance: [],
                modifiers: [],
                fileOutline: [
                    {
                        id: 'collection:ledgers',
                        kind: 'definition',
                        name: 'Ledgers',
                        definitionType: 'Collection',
                        uri: 'file:///a.tdl',
                        start: 0,
                        end: 30,
                        children: [
                            {
                                id: 'attr:10:25',
                                kind: 'attribute',
                                name: 'Type',
                                detail: 'Ledger',
                                uri: 'file:///a.tdl',
                                start: 10,
                                end: 25
                            }
                        ]
                    },
                    {
                        id: 'function:calc',
                        kind: 'definition',
                        name: 'Calc',
                        definitionType: 'Function',
                        uri: 'file:///a.tdl',
                        start: 35,
                        end: 80,
                        isActive: true,
                        isExpanded: true,
                        children: [
                            {
                                id: 'stmt:50:75',
                                kind: 'statement',
                                name: '010 : RETURN',
                                detail: '1',
                                uri: 'file:///a.tdl',
                                start: 50,
                                end: 75,
                                isActive: true
                            }
                        ]
                    }
                ]
            };
        });

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'tdl', uri: { toString: () => 'file:///a.tdl' } },
            selection: { active: { line: 0, character: 0 } }
        };

        const provider = new HierarchyTreeProvider(() => ({ sendRequest } as unknown as LanguageClient));
        await provider.refresh(true);

        const outsideRoots = (await provider.getChildren()) as HierarchyTreeItem[];
        expect(outsideRoots).toHaveLength(2);
        expect(outsideRoots[0].label).toBe('Ledgers');
        expect(outsideRoots[0].collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
        expect(outsideRoots[1].label).toBe('Calc');
        expect(outsideRoots[1].collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);

        const collChildren = (await provider.getChildren(outsideRoots[0])) as HierarchyTreeItem[];
        expect(collChildren[0].itemKind).toBe('attribute');
        expect(collChildren[0].label).toBe('Type');
        expect(provider.getParent(collChildren[0])).toBe(outsideRoots[0]);

        mode = 'function';
        await provider.refresh(true);
        const insideRoots = (await provider.getChildren()) as HierarchyTreeItem[];
        expect(insideRoots[0].collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
        expect(insideRoots[1].collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
        expect(insideRoots[1].description).toContain('Current');
    });

    it('HierarchyTreeProvider expands active UI branch, tracks getParent, and reveals only when visible', async () => {
        const sendRequest = vi.fn(async () => ({
            enclosingDef: {
                id: 'line:myline',
                name: 'MyLine',
                definitionType: 'Line',
                uri: 'file:///ui.tdl',
                start: 60,
                end: 90,
                isUiDef: true
            },
            direction: 'downstream',
            structural: [
                {
                    id: 'report:myrep',
                    name: 'MyRep',
                    definitionType: 'Report',
                    hasChildren: true,
                    isExpanded: true,
                    children: [
                        {
                            id: 'form:myform',
                            name: 'MyForm',
                            definitionType: 'Form',
                            hasChildren: true,
                            isExpanded: true,
                            children: [
                                {
                                    id: 'part:mypart',
                                    name: 'MyPart',
                                    definitionType: 'Part',
                                    hasChildren: true,
                                    isExpanded: true,
                                    children: [
                                        {
                                            id: 'line:myline',
                                            name: 'MyLine',
                                            definitionType: 'Line',
                                            hasChildren: true,
                                            isActive: true,
                                            isExpanded: true,
                                            children: [
                                                {
                                                    id: 'field:myfield',
                                                    name: 'MyField',
                                                    definitionType: 'Field',
                                                    hasChildren: false
                                                }
                                            ]
                                        },
                                        {
                                            id: 'line:otherline',
                                            name: 'OtherLine',
                                            definitionType: 'Line',
                                            hasChildren: true,
                                            children: [
                                                {
                                                    id: 'field:otherfield',
                                                    name: 'OtherField',
                                                    definitionType: 'Field',
                                                    hasChildren: false
                                                }
                                            ]
                                        }
                                    ]
                                }
                            ]
                        }
                    ]
                }
            ],
            inheritance: [],
            modifiers: []
        }));

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'tdl', uri: { toString: () => 'file:///ui.tdl' } },
            selection: { active: { line: 10, character: 2 } }
        };

        const provider = new HierarchyTreeProvider(() => ({ sendRequest } as unknown as LanguageClient));
        const revealHidden = vi.fn();
        const mockView = {
            visible: false,
            description: '',
            reveal: revealHidden,
            onDidChangeVisibility: vi.fn(() => ({ dispose: vi.fn() }))
        } as unknown as vscode.TreeView<HierarchyTreeItem>;
        provider.attachView(mockView);

        await provider.refresh(true);
        expect(revealHidden).not.toHaveBeenCalled();

        const roots = (await provider.getChildren()) as HierarchyTreeItem[];
        const repItem = (await provider.getChildren(roots[0]))![0];
        const formItem = (await provider.getChildren(repItem))![0];
        const partItem = (await provider.getChildren(formItem))![0];
        const partChildren = (await provider.getChildren(partItem)) as HierarchyTreeItem[];
        const activeLineItem = partChildren[0];
        const siblingLineItem = partChildren[1];

        expect(repItem.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
        expect(formItem.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
        expect(partItem.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
        expect(activeLineItem.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
        expect(activeLineItem.description).toContain('Current');
        expect(siblingLineItem.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
        expect(provider.getParent(activeLineItem)).toBe(partItem);

        // Now attach visible view and refresh with different cursor position -> should reveal
        (mockView as unknown as { visible: boolean }).visible = true;
        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'tdl', uri: { toString: () => 'file:///ui.tdl' } },
            selection: { active: { line: 11, character: 2 } }
        };
        await provider.refresh(true);
        expect(revealHidden).toHaveBeenCalledTimes(1);
    });

    it('HierarchyTreeProvider renders Data Context section and inline schema badges for UI and non-UI trees', async () => {
        let mode: 'ui' | 'fn' = 'ui';
        const sendRequest = vi.fn(async () => {
            if (mode === 'ui') {
                return {
                    enclosingDef: {
                        id: 'line:vchline',
                        name: 'VchLine',
                        definitionType: 'Line',
                        uri: 'file:///ctx.tdl',
                        start: 40,
                        end: 70,
                        isUiDef: true
                    },
                    direction: 'downstream',
                    structural: [
                        {
                            id: 'report:vchrep',
                            name: 'VchRep',
                            definitionType: 'Report',
                            contextSchema: 'Voucher',
                            hasChildren: true,
                            isExpanded: true,
                            children: [
                                {
                                    id: 'line:vchline',
                                    name: 'VchLine',
                                    definitionType: 'Line',
                                    contextSchema: 'LedgerEntry',
                                    isActive: true
                                }
                            ]
                        }
                    ],
                    inheritance: [],
                    modifiers: [],
                    dataContext: {
                        sourceSchemaStack: ['LedgerEntry', 'Voucher'],
                        items: [
                            { label: 'Current Object', value: 'LedgerEntry', schemaName: 'LedgerEntry', icon: 'symbol-class' },
                            { label: 'Owner Chain', value: 'LedgerEntry → Voucher', icon: 'layers' }
                        ]
                    }
                };
            }
            return {
                enclosingDef: {
                    id: 'function:walkvch',
                    name: 'WalkVch',
                    definitionType: 'Function',
                    uri: 'file:///ctx.tdl',
                    start: 80,
                    end: 150,
                    isUiDef: false
                },
                direction: 'downstream',
                structural: [],
                inheritance: [],
                modifiers: [],
                dataContext: {
                    sourceSchemaStack: ['LedgerEntry', 'Voucher'],
                    items: [{ label: 'Current Object', value: 'LedgerEntry', schemaName: 'LedgerEntry', icon: 'symbol-class' }]
                },
                fileOutline: [
                    {
                        id: 'function:walkvch',
                        kind: 'definition',
                        name: 'WalkVch',
                        definitionType: 'Function',
                        contextSchema: 'Voucher',
                        uri: 'file:///ctx.tdl',
                        start: 80,
                        end: 150,
                        isActive: true,
                        isExpanded: true,
                        children: [
                            {
                                id: 'stmt:95:140',
                                kind: 'statement',
                                name: '010 : WALK COLLECTION',
                                detail: 'AllLedgerEntries',
                                contextSchema: 'LedgerEntry',
                                uri: 'file:///ctx.tdl',
                                start: 95,
                                end: 140,
                                isActive: true
                            }
                        ]
                    }
                ]
            };
        });

        (vscode.window as unknown as { activeTextEditor: unknown }).activeTextEditor = {
            document: { languageId: 'tdl', uri: { toString: () => 'file:///ctx.tdl' } },
            selection: { active: { line: 4, character: 2 } }
        };

        const provider = new HierarchyTreeProvider(() => ({ sendRequest } as unknown as LanguageClient));
        await provider.refresh(true);

        const uiRoots = (await provider.getChildren()) as HierarchyTreeItem[];
        expect(uiRoots.map(r => r.label)).toEqual([
            'UI / Structural Tree (1)',
            'Data Context (2)',
            'Inheritance & Variants (0)',
            'Modifiers & Overrides (0)'
        ]);

        const repItem = (await provider.getChildren(uiRoots[0]))![0];
        expect(repItem.description).toBe('Report • Voucher');
        const lineItem = (await provider.getChildren(repItem))![0];
        expect(lineItem.description).toBe('Line • LedgerEntry • Current');

        const ctxItems = (await provider.getChildren(uiRoots[1])) as HierarchyTreeItem[];
        expect(ctxItems[0].itemKind).toBe('context');
        expect(ctxItems[0].label).toBe('Current Object');
        expect(ctxItems[0].description).toBe('LedgerEntry');
        expect((ctxItems[0].command as { command: string }).command).toBe('tally-tdl.openInExplorer');

        mode = 'fn';
        await provider.refresh(true);
        const fnRoots = (await provider.getChildren()) as HierarchyTreeItem[];
        expect(fnRoots[0].label).toBe('Data Context (1)');
        expect(fnRoots[1].label).toBe('WalkVch');
        expect(fnRoots[1].description).toBe('Function • Voucher • Current');

        const walkStmt = (await provider.getChildren(fnRoots[1]))![0];
        expect(walkStmt.description).toBe('AllLedgerEntries • LedgerEntry • Current');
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
