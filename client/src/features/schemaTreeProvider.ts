import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import type {
    ContextSchemaDTO,
    PaginatedListDTO,
    PaginatedSymbolsDTO,
    SchemaPropertyDetailDTO
} from 'tally-tdl-shared';

export type SchemaTreeItemKind = 'pinnedGroup' | 'allGroup' | 'schema' | 'property' | 'loadMore' | 'empty';

export class SchemaTreeItem extends vscode.TreeItem {
    constructor(
        public readonly itemKind: SchemaTreeItemKind,
        label: string,
        collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly schemaName?: string,
        public readonly propData?: SchemaPropertyDetailDTO,
        public readonly methodPathSegments: string[] = [],
        public readonly nextPage?: number,
        public readonly targetSchemaForMore?: string,
        public readonly isPinnedEntry = false
    ) {
        super(label, collapsibleState);

        if (itemKind === 'pinnedGroup') {
            this.contextValue = 'schemaGroup';
            this.iconPath = new vscode.ThemeIcon('pinned');
        } else if (itemKind === 'allGroup') {
            this.contextValue = 'schemaGroup';
            this.iconPath = new vscode.ThemeIcon('database');
        } else if (itemKind === 'schema') {
            this.contextValue = 'schemaRoot';
            this.iconPath = new vscode.ThemeIcon(isPinnedEntry ? 'pinned' : 'symbol-class');
            if (isPinnedEntry) {
                this.description = 'Current Scope Schema';
            }
        } else if (itemKind === 'property' && propData) {
            this.contextValue = propData.isComplex ? 'schemaComplexProp' : 'schemaProp';
            const badges: string[] = [];
            if (propData.dataType) badges.push(propData.dataType);
            if (propData.objectName) badges.push(`-> ${propData.objectName}`);
            if (propData.isComplex) badges.push('Complex');
            if (propData.isRepeated) badges.push('Repeated');
            if (propData.isExtension) badges.push(propData.udfId ? 'UDF' : 'Ext');
            this.description = badges.join(' • ');
            this.tooltip = `${methodPathSegments.join('.')}\n${this.description}`;
            this.iconPath = new vscode.ThemeIcon(
                propData.isComplex
                    ? 'symbol-array'
                    : propData.isExtension
                        ? 'sparkle'
                        : 'symbol-property'
            );
        } else if (itemKind === 'loadMore') {
            this.contextValue = 'schemaLoadMore';
            this.iconPath = new vscode.ThemeIcon('ellipsis');
            this.command = {
                command: 'tally-tdl.schemaLoadMore',
                title: 'Load More',
                arguments: [this]
            };
        } else {
            this.contextValue = 'schemaEmpty';
            this.iconPath = new vscode.ThemeIcon('info');
        }
    }
}

export class SchemaTreeProvider implements vscode.TreeDataProvider<SchemaTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<SchemaTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private contextSchema: ContextSchemaDTO | undefined;
    private loadedSchemas: string[] = [];
    private schemaTotalCount = 0;
    private schemaNextPage = 1;
    private filterQuery = '';
    private propertyPages = new Map<string, { items: SchemaPropertyDetailDTO[]; totalCount: number; nextPage: number; hasMore: boolean }>();
    private debounceTimer: NodeJS.Timeout | undefined;
    private lastContextKey = '';
    private view: vscode.TreeView<SchemaTreeItem> | undefined;

    constructor(private readonly getClient: () => LanguageClient | undefined) {}

    public attachView(view: vscode.TreeView<SchemaTreeItem>): void {
        this.view = view;
        this.updateViewDescription();
    }

    public getFilterQuery(): string {
        return this.filterQuery;
    }

    public async setFilterQuery(query: string): Promise<void> {
        this.filterQuery = query.trim();
        this.loadedSchemas = [];
        this.schemaNextPage = 1;
        this.schemaTotalCount = 0;
        this.updateViewDescription();
        await this.loadMoreSchemas();
        this._onDidChangeTreeData.fire();
    }

    public scheduleContextUpdate(editor?: vscode.TextEditor, force = false): void {
        const target = editor || vscode.window.activeTextEditor;
        if (!target || (target.document.languageId !== 'tdl' && target.document.languageId !== 'xml')) {
            return;
        }
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
            void this.fetchContext(target, force);
        }, 200);
    }

    private async fetchContext(editor: vscode.TextEditor, force = false): Promise<void> {
        const client = this.getClient();
        if (!client) return;
        const uri = editor.document.uri.toString();
        const pos = editor.selection.active;
        const key = `${uri}::${pos.line}:${pos.character}`;
        if (!force && key === this.lastContextKey) return;
        this.lastContextKey = key;

        try {
            const res = await client.sendRequest<ContextSchemaDTO>('tdl/getSchemaForContext', {
                uri,
                position: { line: pos.line, character: pos.character }
            });
            const prevPinned = this.contextSchema?.pinnedSchema;
            this.contextSchema = res;
            if (prevPinned !== res.pinnedSchema) {
                this.updateViewDescription();
                this._onDidChangeTreeData.fire();
            }
        } catch {
            // Ignore transient startup errors
        }
    }

    private updateViewDescription(): void {
        if (!this.view) return;
        const parts: string[] = [];
        if (this.contextSchema?.pinnedSchema) parts.push(`Scope: ${this.contextSchema.pinnedSchema}`);
        if (this.filterQuery) parts.push(`Filter: "${this.filterQuery}"`);
        this.view.description = parts.join(' • ');
    }

    public async refresh(): Promise<void> {
        this.loadedSchemas = [];
        this.schemaNextPage = 1;
        this.schemaTotalCount = 0;
        this.propertyPages.clear();
        this.lastContextKey = '';
        await this.fetchContextIfAvailable();
        await this.loadMoreSchemas();
        this._onDidChangeTreeData.fire();
    }

    private async fetchContextIfAvailable(): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        if (editor && (editor.document.languageId === 'tdl' || editor.document.languageId === 'xml')) {
            await this.fetchContext(editor, true);
        }
    }

    public async loadMoreSchemas(): Promise<void> {
        const client = this.getClient();
        if (!client) return;
        try {
            const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
            const res = await client.sendRequest<PaginatedSymbolsDTO>('tdl/getScopeSymbols', {
                uri: activeUri,
                scopeId: 'global',
                kind: 'PrimarySchemas',
                page: this.schemaNextPage,
                limit: 150,
                query: this.filterQuery || undefined
            });
            if (res && Array.isArray(res.symbols)) {
                const existing = new Set(this.loadedSchemas.map(s => s.toLowerCase()));
                for (const s of res.symbols) {
                    if (s.name && !existing.has(s.name.toLowerCase())) {
                        existing.add(s.name.toLowerCase());
                        this.loadedSchemas.push(s.name);
                    }
                }
                this.schemaTotalCount = res.totalCount;
                this.schemaNextPage++;
                this._onDidChangeTreeData.fire();
            }
        } catch {
            // Ignore when server not ready
        }
    }

    public async loadMoreProperties(schemaName: string, page: number, cacheKey: string): Promise<void> {
        const client = this.getClient();
        if (!client) return;
        try {
            const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
            const res = await client.sendRequest<PaginatedListDTO<SchemaPropertyDetailDTO>>('tdl/getSchemaPropertiesPaginated', {
                uri: activeUri,
                schemaName,
                page,
                limit: 100
            });
            const prev = this.propertyPages.get(cacheKey);
            const combined = prev ? [...prev.items, ...res.items] : [...res.items];
            this.propertyPages.set(cacheKey, {
                items: combined,
                totalCount: res.totalCount,
                nextPage: page + 1,
                hasMore: res.hasMore
            });
            this._onDidChangeTreeData.fire();
        } catch {
            // Ignore
        }
    }

    public getTreeItem(element: SchemaTreeItem): vscode.TreeItem {
        return element;
    }

    public async getChildren(element?: SchemaTreeItem): Promise<SchemaTreeItem[]> {
        if (!element) {
            if (this.loadedSchemas.length === 0) {
                await this.loadMoreSchemas();
            }

            const roots: SchemaTreeItem[] = [];
            if (this.contextSchema?.pinnedSchema) {
                const pinnedItem = new SchemaTreeItem(
                    'schema',
                    this.contextSchema.pinnedSchema,
                    vscode.TreeItemCollapsibleState.Expanded,
                    this.contextSchema.pinnedSchema,
                    undefined,
                    [],
                    undefined,
                    undefined,
                    true
                );
                if (this.contextSchema.sourceReason) {
                    pinnedItem.tooltip = this.contextSchema.sourceReason;
                }
                roots.push(pinnedItem);
            }

            if (this.loadedSchemas.length === 0) {
                roots.push(
                    new SchemaTreeItem(
                        'empty',
                        this.filterQuery ? `No schemas matching "${this.filterQuery}"` : 'Loading schemas...',
                        vscode.TreeItemCollapsibleState.None
                    )
                );
                return roots;
            }

            for (const schemaName of this.loadedSchemas) {
                if (this.contextSchema?.pinnedSchema && schemaName.toLowerCase() === this.contextSchema.pinnedSchema.toLowerCase()) {
                    continue;
                }
                roots.push(
                    new SchemaTreeItem(
                        'schema',
                        schemaName,
                        vscode.TreeItemCollapsibleState.Collapsed,
                        schemaName,
                        undefined,
                        []
                    )
                );
            }

            if (this.loadedSchemas.length < this.schemaTotalCount) {
                roots.push(
                    new SchemaTreeItem(
                        'loadMore',
                        `Load more schemas (${this.loadedSchemas.length} of ${this.schemaTotalCount})...`,
                        vscode.TreeItemCollapsibleState.None,
                        undefined,
                        undefined,
                        [],
                        this.schemaNextPage
                    )
                );
            }

            return roots;
        }

        const targetSchemaName =
            element.itemKind === 'schema'
                ? element.schemaName
                : element.itemKind === 'property' && element.propData?.isComplex
                    ? element.propData.objectName
                    : undefined;

        if (!targetSchemaName) return [];

        const pathKey = `${targetSchemaName.toLowerCase()}::${element.methodPathSegments.join('.')}`;
        if (!this.propertyPages.has(pathKey)) {
            await this.loadMoreProperties(targetSchemaName, 1, pathKey);
        }

        const pageData = this.propertyPages.get(pathKey);
        if (!pageData || pageData.items.length === 0) {
            return [new SchemaTreeItem('empty', 'No properties found', vscode.TreeItemCollapsibleState.None)];
        }

        const items = pageData.items.map(prop => {
            const nextSegments = [...element.methodPathSegments, prop.name];
            const canExpand = prop.isComplex && Boolean(prop.objectName);
            return new SchemaTreeItem(
                'property',
                prop.name,
                canExpand ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                targetSchemaName,
                prop,
                nextSegments
            );
        });

        if (pageData.hasMore) {
            items.push(
                new SchemaTreeItem(
                    'loadMore',
                    `Load more properties (${pageData.items.length} of ${pageData.totalCount})...`,
                    vscode.TreeItemCollapsibleState.None,
                    targetSchemaName,
                    undefined,
                    element.methodPathSegments,
                    pageData.nextPage,
                    pathKey
                )
            );
        }

        return items;
    }

    public dispose(): void {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this._onDidChangeTreeData.dispose();
    }
}
