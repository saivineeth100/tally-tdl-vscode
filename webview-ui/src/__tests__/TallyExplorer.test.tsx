import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { TallyExplorerApp } from '../components/explorer/TallyExplorerApp';
import { ScopeDetailsView } from '../components/ScopeDetailsView';
import { EffectiveViewTab } from '../components/EffectiveViewTab';
import { SchemaTreeNode } from '../components/SchemaTreeNode';
import type {
    BaseTdlIndexDTO,
    DocsIndexDTO,
    EffectiveDefinitionDTO,
    ExplorerSearchResultDTO,
    PaginatedListDTO,
    ProjectIndexDTO,
    SchemaPropertyDetailDTO,
    ScopeDetailsDTO,
    ScopeNode
} from '../types';
import { mockPostMessage } from './setup';

const mockScopeRoot: ScopeNode = {
    id: 'global',
    kind: 'Global',
    name: 'Global Scope',
    hasChildren: true,
    symbolGroups: [],
    children: []
};

const mockProjectIndex: ProjectIndexDTO = {
    projectId: 'proj1',
    projectName: 'SampleProject',
    projects: [
        {
            id: 'proj1',
            name: 'SampleProject',
            kind: 'tpj'
        }
    ],
    definitionTypes: [{ defType: 'Report', count: 5 }],
    activeOverrides: [
        {
            targetId: 'Report:BalanceSheet',
            modifierKind: '#',
            uri: 'file:///d:/proj/mod.tdl',
            start: 10,
            end: 60,
            summary: 'Add: Part: MyCustomPart'
        }
    ],
    files: [],
    summaryCounts: {
        variables: 1,
        formulas: 1,
        functions: 1,
        udfs: 1,
        schemas: 0,
        definitions: 12,
        overrides: 3
    }
};

const mockBaseTdlIndex: BaseTdlIndexDTO = {
    definitionTypes: [{ defType: 'Report', count: 420, overriddenCount: 2 }],
    totalCount: 1500
};

const mockDocsIndex: DocsIndexDTO = {
    functions: { categories: [{ name: 'String', count: 12 }], totalCount: 1459 },
    actions: { categories: [{ name: 'Display', count: 8 }], totalCount: 95 },
    attributes: { defTypes: [{ name: 'Report', count: 22 }], totalCount: 300 }
};

describe('TallyExplorerApp & Detail Components', () => {
    beforeEach(() => {
        mockPostMessage.mockClear();
    });

    it('renders 4 primary tabs by default and reveals Scope Debug when toggled or enabled via config', () => {
        render(
            <TallyExplorerApp
                initialScopeData={[mockScopeRoot]}
                initialProjectIndex={mockProjectIndex}
                initialBaseTdlIndex={mockBaseTdlIndex}
                initialDocsIndex={mockDocsIndex}
                initialShowDebugTab={false}
            />
        );

        const nav = screen.getByRole('navigation', { name: 'Tally Explorer Tabs' });
        expect(within(nav).getByText(/Project/)).toBeInTheDocument();
        expect(within(nav).getByText(/Base TDL/)).toBeInTheDocument();
        expect(within(nav).getByText('Schemas')).toBeInTheDocument();
        expect(within(nav).getByText('Docs / Reference')).toBeInTheDocument();
        expect(within(nav).queryByText('Scope Debug')).not.toBeInTheDocument();

        fireEvent.click(screen.getByText('Debug'));
        expect(within(nav).getByText('Scope Debug')).toBeInTheDocument();

        fireEvent.click(within(nav).getByText('Scope Debug'));
        expect(screen.getByText(/Global Scope/)).toBeInTheDocument();
    });

    it('queries omnibox search and navigates to matched category on selection', async () => {
        vi.useFakeTimers();
        render(
            <TallyExplorerApp
                initialScopeData={[mockScopeRoot]}
                initialProjectIndex={mockProjectIndex}
                initialBaseTdlIndex={mockBaseTdlIndex}
                initialDocsIndex={mockDocsIndex}
            />
        );

        const searchInput = screen.getByLabelText('Global Explorer Search');
        fireEvent.change(searchInput, { target: { value: 'Ledger' } });

        await act(async () => {
            vi.advanceTimersByTime(200);
        });

        const searchCall = mockPostMessage.mock.calls.find(
            c => c[0] && c[0].command === 'searchExplorer'
        );
        expect(searchCall).toBeDefined();
        const reqId = searchCall![0].reqId;

        const searchResult: ExplorerSearchResultDTO = {
            query: 'Ledger',
            elapsedMs: 4,
            groups: [
                {
                    category: 'schemas',
                    label: 'Schemas & Properties',
                    totalCount: 1,
                    items: [
                        {
                            id: 'Schema_Ledger',
                            name: 'Ledger',
                            category: 'schemas',
                            kind: 'Schema',
                            detail: '50 props',
                            score: 100
                        }
                    ]
                }
            ]
        };

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent('searchExplorerResult', {
                    detail: { reqId, data: searchResult }
                })
            );
        });

        fireEvent.click(screen.getByText('Ledger'));

        expect(screen.getByPlaceholderText(/Search Ledger properties/i)).toBeInTheDocument();
        vi.useRealTimers();
    });

    it('renders clickable Modifiers list and switches to Effective tab inside ScopeDetailsView', () => {
        const details: ScopeDetailsDTO = {
            id: 'Report:BalanceSheet',
            name: 'BalanceSheet',
            kind: 'Definition',
            definitionType: 'Report',
            childrenByType: {},
            variables: [],
            formulas: [],
            fetchedFields: [],
            computedFields: [],
            usedDefinitions: ['BaseTemplate'],
            modifiersCount: 2,
            modifiers: [
                {
                    targetId: 'Report:BalanceSheet',
                    modifierKind: '#',
                    uri: 'file:///d:/proj/mod.tdl',
                    start: 5,
                    end: 40,
                    summary: 'Add: Part: ExtraPart'
                },
                {
                    targetId: 'Report:BalanceSheet',
                    modifierKind: 'Option',
                    uri: 'file:///d:/proj/opt.tdl',
                    start: 10,
                    end: 50,
                    condition: '##ShowExtra',
                    summary: 'Add: Title: "Extended"'
                }
            ]
        };

        render(<ScopeDetailsView details={details} />);

        fireEvent.click(screen.getByText(/2 Modifiers/));
        expect(screen.getByText(/Add: Part: ExtraPart/)).toBeInTheDocument();
        expect(screen.getByText(/##ShowExtra/)).toBeInTheDocument();

        fireEvent.click(screen.getByText(/Effective Merged View/i));

        const reqCall = mockPostMessage.mock.calls.find(
            c => c[0] && c[0].command === 'getEffectiveDefinition'
        );
        expect(reqCall).toBeDefined();
    });

    it('renders EffectiveViewTab attribute provenance chain and expandable history', async () => {
        render(<EffectiveViewTab scopeId="Report:BalanceSheet" projectId="proj1" />);

        const reqCall = mockPostMessage.mock.calls.find(
            c => c[0] && c[0].command === 'getEffectiveDefinition'
        );
        expect(reqCall).toBeDefined();

        const effectiveData: EffectiveDefinitionDTO = {
            id: 'Report:BalanceSheet',
            name: 'BalanceSheet',
            definitionType: 'Report',
            isBaseTdl: true,
            baseSourceAvailable: true,
            inheritanceChain: ['BaseReport'],
            modifierChain: [],
            variables: [],
            formulas: [],
            structuralChildrenByType: {},
            fetchedFields: [],
            computedFields: [],
            attributes: [
                {
                    name: 'Title',
                    finalValues: ['"Custom Balance Sheet"'],
                    rawValue: '"Custom Balance Sheet"',
                    status: 'modifier',
                    provenanceLabel: '#Report:BalanceSheet (mod.tdl:12)',
                    history: [
                        {
                            source: 'base',
                            sourceId: 'Report:BalanceSheet',
                            action: 'set',
                            rawValue: '"Balance Sheet"'
                        },
                        {
                            source: 'modifier',
                            sourceId: '#Report:BalanceSheet',
                            action: 'replace',
                            rawValue: '"Custom Balance Sheet"',
                            line: 12
                        }
                    ]
                }
            ]
        };

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent('effectiveDefinitionResult', {
                    detail: { reqId: reqCall![0].reqId, data: effectiveData }
                })
            );
        });

        expect(screen.getByText('Title')).toBeInTheDocument();
        expect(screen.getByText(/"Custom Balance Sheet"/)).toBeInTheDocument();
        expect(screen.getByText('2 steps')).toBeInTheDocument();

        fireEvent.click(screen.getByText('2 steps'));
        expect(screen.getByText('REPLACE')).toBeInTheDocument();
    });

    it('expands complex SchemaTreeNode lazily using paginated property requests', async () => {
        const rootProp: SchemaPropertyDetailDTO = {
            name: 'AllLedgerEntries',
            isComplex: true,
            isRepeated: true,
            objectName: 'LedgerEntry'
        };

        render(<SchemaTreeNode prop={rootProp} scopeId="global" />);

        fireEvent.click(screen.getByText('AllLedgerEntries'));

        const reqCall = mockPostMessage.mock.calls.find(
            c => c[0] && c[0].command === 'getSchemaPropertiesPaginated'
        );
        expect(reqCall).toBeDefined();
        expect(reqCall![0].schemaName).toBe('LedgerEntry');

        const paginatedRes: PaginatedListDTO<SchemaPropertyDetailDTO> = {
            items: [
                {
                    name: 'Amount',
                    isComplex: false,
                    isRepeated: false,
                    dataType: 'Amount'
                }
            ],
            totalCount: 1,
            page: 1,
            limit: 50,
            hasMore: false
        };

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent('schemaPropertiesPaginatedResult', {
                    detail: { reqId: reqCall![0].reqId, data: paginatedRes }
                })
            );
        });

        expect(screen.getByText('Amount')).toBeInTheDocument();

        fireEvent.click(screen.getAllByText('Insert $Path')[1]);
        expect(mockPostMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                command: 'insertAtCursor',
                text: '$AllLedgerEntries.Amount'
            })
        );
    });

    it('renders Project dashboard overview and opens Omnibox filter chips on focus', () => {
        render(
            <TallyExplorerApp
                initialScopeData={[mockScopeRoot]}
                initialProjectIndex={mockProjectIndex}
                initialBaseTdlIndex={mockBaseTdlIndex}
                initialDocsIndex={mockDocsIndex}
            />
        );

        expect(screen.getByText('Jump to Definition Type')).toBeInTheDocument();
        expect(screen.getByText('Active Overrides')).toBeInTheDocument();

        const searchInput = screen.getByLabelText('Global Explorer Search');
        fireEvent.focus(searchInput);

        expect(screen.getByRole('listbox')).toBeInTheDocument();
        expect(within(screen.getByRole('listbox')).getByText('Base TDL')).toBeInTheDocument();
        expect(within(screen.getByRole('listbox')).getByText('Attributes')).toBeInTheDocument();
    });

    it('renders Base TDL overview categories and Docs Reference segmented tabs', () => {
        render(
            <TallyExplorerApp
                initialScopeData={[mockScopeRoot]}
                initialProjectIndex={mockProjectIndex}
                initialBaseTdlIndex={mockBaseTdlIndex}
                initialDocsIndex={mockDocsIndex}
            />
        );

        const nav = screen.getByRole('navigation', { name: 'Tally Explorer Tabs' });
        fireEvent.click(within(nav).getByText(/Base TDL/));
        expect(screen.getByText('Base TDL Categories')).toBeInTheDocument();
        expect(screen.getByText('2 overridden')).toBeInTheDocument();

        fireEvent.click(within(nav).getByText('Docs / Reference'));
        expect(screen.getByRole('tab', { name: /Functions/ })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /Actions/ })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /Attributes/ })).toBeInTheDocument();
    });

    it('renders Project Definitions and Files trees collapsed by default and lazy-loads on expand', async () => {
        const projectWithFiles: ProjectIndexDTO = {
            ...mockProjectIndex,
            files: [
                {
                    id: '::proj::proj1::file:///d:/proj/src/main.tdl',
                    name: 'file:///d:/proj/src/main.tdl',
                    kind: 'File',
                    hasChildren: false,
                    symbolGroups: [],
                    children: []
                },
                {
                    id: '::proj::proj1::file:///d:/proj/src/components/helper.tdl',
                    name: 'file:///d:/proj/src/components/helper.tdl',
                    kind: 'File',
                    hasChildren: false,
                    symbolGroups: [],
                    children: []
                }
            ]
        };

        render(
            <TallyExplorerApp
                initialScopeData={[mockScopeRoot]}
                initialProjectIndex={projectWithFiles}
                initialBaseTdlIndex={mockBaseTdlIndex}
                initialDocsIndex={mockDocsIndex}
            />
        );

        // Definitions tree: categories start collapsed and no getSymbols is fired initially
        const leftPane = screen.getByRole('complementary');
        const reportTreeBtn = within(leftPane).getByRole('button', { name: /Report\s*5/i });
        expect(reportTreeBtn).toHaveAttribute('aria-expanded', 'false');
        expect(
            mockPostMessage.mock.calls.some(c => c[0] && c[0].command === 'getSymbols')
        ).toBe(false);

        // Expand Report category
        fireEvent.click(reportTreeBtn);
        expect(reportTreeBtn).toHaveAttribute('aria-expanded', 'true');

        const symCall = mockPostMessage.mock.calls.find(
            c => c[0] && c[0].command === 'getSymbols' && c[0].kind === 'Report'
        );
        expect(symCall).toBeDefined();

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent('symbolsResult', {
                    detail: {
                        reqId: symCall![0].reqId,
                        data: {
                            symbols: [{ name: 'BalanceSheet', definitionType: 'Report' }],
                            totalCount: 1,
                            page: 1,
                            limit: 50
                        }
                    }
                })
            );
        });

        expect(screen.getByText('BalanceSheet')).toBeInTheDocument();

        // Collapse all resets expanded state
        fireEvent.click(screen.getByRole('button', { name: 'Collapse all definition types' }));
        expect(reportTreeBtn).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('BalanceSheet')).not.toBeInTheDocument();

        // Switch to Files tab: folders start collapsed by default
        fireEvent.click(screen.getByRole('tab', { name: /Files \(2\)/ }));
        const folderBtn = screen.getByRole('button', { name: /components/i });
        expect(folderBtn).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('helper.tdl')).not.toBeInTheDocument();

        // Expanding folder reveals helper.tdl
        fireEvent.click(folderBtn);
        expect(folderBtn).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('helper.tdl')).toBeInTheDocument();

        // Collapsing all folders hides helper.tdl again
        fireEvent.click(screen.getByRole('button', { name: 'Collapse all folders' }));
        expect(folderBtn).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('helper.tdl')).not.toBeInTheDocument();

        // Filtering files auto-expands matching folders
        const filterInput = screen.getByPlaceholderText('Filter files or folders...');
        fireEvent.change(filterInput, { target: { value: 'helper' } });
        expect(screen.getByText('helper.tdl')).toBeInTheDocument();
    });

    it('renders Base TDL categories collapsed by default and lazy-loads items on expand', async () => {
        const baseIndex: BaseTdlIndexDTO = {
            definitionTypes: [
                { defType: 'Border', count: 96, overriddenCount: 0 },
                { defType: 'Report', count: 420, overriddenCount: 2 }
            ],
            totalCount: 516
        };

        render(
            <TallyExplorerApp
                initialScopeData={[mockScopeRoot]}
                initialProjectIndex={mockProjectIndex}
                initialBaseTdlIndex={baseIndex}
                initialDocsIndex={mockDocsIndex}
            />
        );

        const nav = screen.getByRole('navigation', { name: 'Tally Explorer Tabs' });
        fireEvent.click(within(nav).getByText(/Base TDL/));

        // Both categories start collapsed, no getGlobalList fired yet
        const borderNode = screen.getByRole('button', { name: /Border\s*96/i });
        const reportNode = screen.getByRole('button', { name: /Report.*420/i });
        expect(borderNode).toHaveAttribute('aria-expanded', 'false');
        expect(reportNode).toHaveAttribute('aria-expanded', 'false');
        expect(
            mockPostMessage.mock.calls.some(c => c[0] && c[0].command === 'getGlobalList')
        ).toBe(false);

        // Expand Report
        fireEvent.click(reportNode);
        expect(reportNode).toHaveAttribute('aria-expanded', 'true');

        const listCall = mockPostMessage.mock.calls.find(
            c => c[0] && c[0].command === 'getGlobalList' && c[0].subCategory === 'Report'
        );
        expect(listCall).toBeDefined();

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent('globalListResult', {
                    detail: {
                        reqId: listCall![0].reqId,
                        data: {
                            items: [
                                {
                                    id: 'Report:Accounting Voucher',
                                    name: 'Accounting Voucher',
                                    kind: 'Definition',
                                    definitionType: 'Report',
                                    hasProjectOverride: true
                                }
                            ],
                            totalCount: 420,
                            page: 1,
                            limit: 50,
                            hasMore: true
                        }
                    }
                })
            );
        });

        expect(screen.getByText('Accounting Voucher')).toBeInTheDocument();
        expect(screen.getByText(/Show more \(1 of 420\)/)).toBeInTheDocument();

        // Toggle "Project overrides only" hides non-overridden categories like Border
        fireEvent.click(screen.getByLabelText('Project overrides only'));
        expect(screen.queryByRole('button', { name: /Border\s*96/i })).not.toBeInTheDocument();
    });
});
