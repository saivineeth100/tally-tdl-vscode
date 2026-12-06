import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import type {
    ActiveContextItemDTO,
    ActiveFileOutlineNodeDTO,
    ActiveHierarchyDTO,
    ActiveHierarchyNodeDTO,
    ScopeModifierContributorDTO
} from 'tally-tdl-shared';

export type HierarchyItemKind = 'section' | 'node' | 'modifier' | 'attribute' | 'statement' | 'context' | 'empty';

export class HierarchyTreeItem extends vscode.TreeItem {
    constructor(
        public readonly itemKind: HierarchyItemKind,
        label: string,
        collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly nodeData?: ActiveHierarchyNodeDTO,
        public readonly modifierData?: ScopeModifierContributorDTO,
        public readonly childrenItems?: HierarchyTreeItem[],
        public readonly outlineData?: ActiveFileOutlineNodeDTO,
        public parentItem?: HierarchyTreeItem,
        public readonly contextData?: ActiveContextItemDTO
    ) {
        super(label, collapsibleState);

        if (itemKind === 'section') {
            this.contextValue = 'hierarchyRoot';
            this.iconPath = new vscode.ThemeIcon(
                label.startsWith('UI') || label.startsWith('Upstream')
                    ? 'layers'
                    : label.startsWith('Data Context')
                      ? 'database'
                      : label.startsWith('Inheritance')
                        ? 'git-merge'
                        : 'edit'
            );
        } else if (itemKind === 'node' && nodeData) {
            this.contextValue = 'hierarchyNode';
            const typeLabel = nodeData.modifierKind
                ? `${nodeData.modifierKind}${nodeData.definitionType}`
                : nodeData.definitionType;
            const contextLabel =
                nodeData.contextSchema && nodeData.targetSchema
                    ? `${nodeData.contextSchema} → ${nodeData.targetSchema}`
                    : nodeData.contextSchema;
            const descParts = [typeLabel];
            if (contextLabel) descParts.push(contextLabel);
            if (nodeData.relation) descParts.push(nodeData.relation);
            if (nodeData.isActive) descParts.push('Current');
            this.description = descParts.join(' • ');
            const tooltipLines = [
                nodeData.uri ? `${typeLabel}: ${nodeData.name}\n${nodeData.uri}` : `${typeLabel}: ${nodeData.name}`
            ];
            if (contextLabel) tooltipLines.push(`Context: ${contextLabel}`);
            this.tooltip = tooltipLines.join('\n');
            this.iconPath = HierarchyTreeProvider.getIconForDefType(nodeData.definitionType);

            if (nodeData.uri) {
                this.command = {
                    command: 'tally-tdl.navigateToTarget',
                    title: 'Go to Definition',
                    arguments: [
                        {
                            uri: nodeData.uri,
                            start: nodeData.start,
                            end: nodeData.end,
                            scopeId: nodeData.id,
                            name: nodeData.name,
                            definitionType: nodeData.definitionType
                        }
                    ]
                };
            }
        } else if ((itemKind === 'attribute' || itemKind === 'statement') && outlineData) {
            this.contextValue = 'hierarchyOutlineMember';
            const contextLabel =
                outlineData.contextSchema && outlineData.targetSchema
                    ? `${outlineData.contextSchema} → ${outlineData.targetSchema}`
                    : outlineData.contextSchema || (outlineData.targetSchema ? `Target: ${outlineData.targetSchema}` : undefined);
            const descParts: string[] = [];
            if (outlineData.detail) descParts.push(outlineData.detail);
            if (contextLabel) descParts.push(contextLabel);
            if (outlineData.isActive) descParts.push('Current');
            this.description = descParts.length > 0 ? descParts.join(' • ') : undefined;
            const tooltipLines = [outlineData.detail ? `${label}: ${outlineData.detail}` : label];
            if (contextLabel) tooltipLines.push(`Context: ${contextLabel}`);
            this.tooltip = tooltipLines.join('\n');
            this.iconPath = new vscode.ThemeIcon(itemKind === 'attribute' ? 'symbol-property' : 'symbol-event');

            if (outlineData.uri) {
                this.command = {
                    command: 'tally-tdl.navigateToTarget',
                    title: 'Go to Member',
                    arguments: [
                        {
                            uri: outlineData.uri,
                            start: outlineData.start,
                            end: outlineData.end,
                            name: outlineData.name
                        }
                    ]
                };
            }
        } else if (itemKind === 'context' && contextData) {
            this.contextValue = 'hierarchyContext';
            this.description = contextData.value;
            this.tooltip = `${contextData.label}: ${contextData.value}`;
            this.iconPath = new vscode.ThemeIcon(contextData.icon || 'symbol-variable');
            if (contextData.schemaName) {
                this.command = {
                    command: 'tally-tdl.openInExplorer',
                    title: 'Open Schema in Tally Explorer',
                    arguments: [{ tab: 'schemas', schemaName: contextData.schemaName }]
                };
            } else if (contextData.uri) {
                this.command = {
                    command: 'tally-tdl.navigateToTarget',
                    title: 'Go to Definition',
                    arguments: [
                        {
                            uri: contextData.uri,
                            start: contextData.start,
                            end: contextData.end,
                            name: contextData.value
                        }
                    ]
                };
            }
        } else if (itemKind === 'modifier' && modifierData) {
            this.contextValue = 'hierarchyModifier';
            this.description = modifierData.summary || modifierData.modifierKind;
            this.tooltip = `${modifierData.modifierKind} in ${modifierData.uri || 'unknown'}`;
            this.iconPath = new vscode.ThemeIcon(
                modifierData.modifierKind === '*' ? 'refresh' : modifierData.modifierKind === 'Local' ? 'pin' : 'edit'
            );
            if (modifierData.uri) {
                this.command = {
                    command: 'tally-tdl.navigateToTarget',
                    title: 'Go to Modifier',
                    arguments: [
                        {
                            uri: modifierData.uri,
                            start: modifierData.start,
                            end: modifierData.end,
                            scopeId: modifierData.targetId
                        }
                    ]
                };
            }
        } else if (itemKind === 'empty') {
            this.contextValue = 'hierarchyEmpty';
            this.iconPath = new vscode.ThemeIcon('info');
        }
    }
}

export class HierarchyTreeProvider implements vscode.TreeDataProvider<HierarchyTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<HierarchyTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    private direction: 'downstream' | 'upstream' = 'downstream';
    private followCursor = true;
    private latestData: ActiveHierarchyDTO | undefined;
    private lastQueryKey = '';
    private debounceTimer: NodeJS.Timeout | undefined;
    private view: vscode.TreeView<HierarchyTreeItem> | undefined;
    private viewDisposables: vscode.Disposable[] = [];

    private rootItems: HierarchyTreeItem[] = [];
    private activeItem: HierarchyTreeItem | undefined;
    private activeTreeEpoch = 0;
    private lastActiveContextKey = '';
    private lastRevealedEpoch = -1;

    constructor(private readonly getClient: () => LanguageClient | undefined) {}

    public attachView(view: vscode.TreeView<HierarchyTreeItem>): void {
        for (const d of this.viewDisposables) d.dispose();
        this.viewDisposables = [];
        this.view = view;
        this.updateViewDescription();
        if (typeof view.onDidChangeVisibility === 'function') {
            this.viewDisposables.push(
                view.onDidChangeVisibility(e => {
                    if (e.visible) {
                        this.revealActiveIfVisible();
                    }
                })
            );
        }
    }

    public getDirection(): 'downstream' | 'upstream' {
        return this.direction;
    }

    public isFollowCursor(): boolean {
        return this.followCursor;
    }

    public toggleDirection(): void {
        this.direction = this.direction === 'downstream' ? 'upstream' : 'downstream';
        this.lastQueryKey = '';
        void this.refresh(true);
    }

    public toggleFollowCursor(): void {
        this.followCursor = !this.followCursor;
        this.updateViewDescription();
        if (this.followCursor) {
            this.scheduleRefreshFromEditor(vscode.window.activeTextEditor, true);
        }
    }

    public scheduleRefreshFromEditor(editor?: vscode.TextEditor, force = false): void {
        if (!this.followCursor && !force) return;
        const target = editor || vscode.window.activeTextEditor;
        if (!target || target.document.languageId !== 'tdl') {
            return;
        }
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
            void this.fetchForEditor(target, force);
        }, 200);
    }

    public async refresh(force = false): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        if (editor && editor.document.languageId === 'tdl') {
            await this.fetchForEditor(editor, force);
        } else {
            this._onDidChangeTreeData.fire();
        }
    }

    private async fetchForEditor(editor: vscode.TextEditor, force = false): Promise<void> {
        const client = this.getClient();
        if (!client) return;

        const uri = editor.document.uri.toString();
        const pos = editor.selection.active;
        const queryKey = `${uri}::${pos.line}:${pos.character}::${this.direction}`;
        if (!force && queryKey === this.lastQueryKey) return;
        this.lastQueryKey = queryKey;

        try {
            const res = await client.sendRequest<ActiveHierarchyDTO>('tdl/getActiveHierarchy', {
                uri,
                position: { line: pos.line, character: pos.character },
                direction: this.direction
            });
            this.latestData = res;
            this.rebuildTreeItems(uri);
            this.updateViewDescription();
            this._onDidChangeTreeData.fire();
            this.revealActiveIfVisible();
        } catch {
            // Language server may still be initializing
        }
    }

    private revealActiveIfVisible(): void {
        if (
            this.view?.visible &&
            this.activeItem &&
            this.lastRevealedEpoch !== this.activeTreeEpoch &&
            typeof this.view.reveal === 'function'
        ) {
            this.lastRevealedEpoch = this.activeTreeEpoch;
            void Promise.resolve(
                this.view.reveal(this.activeItem, { select: true, focus: false, expand: true })
            ).catch(() => {
                // View may have closed before reveal completed
            });
        }
    }

    private findActiveOutlineKey(nodes: ActiveFileOutlineNodeDTO[] | undefined): string {
        if (!nodes) return '';
        for (const n of nodes) {
            const nested = this.findActiveOutlineKey(n.children);
            if (nested) return nested;
            if (n.isActive) return `${n.kind}:${n.start}:${n.end}`;
        }
        return '';
    }

    private rebuildTreeItems(activeUri: string): void {
        this.activeItem = undefined;
        if (!this.latestData) {
            this.rootItems = [];
            return;
        }

        const enc = this.latestData.enclosingDef;
        const outlineKey = this.findActiveOutlineKey(this.latestData.fileOutline);
        const contextKey = enc
            ? `${enc.uri}::${enc.start}::${enc.id}::${enc.isUiDef ?? true}::${outlineKey}::${this.direction}`
            : `${activeUri}::outside::${this.direction}`;

        if (contextKey !== this.lastActiveContextKey) {
            this.lastActiveContextKey = contextKey;
            this.activeTreeEpoch++;
        }

        const epoch = this.activeTreeEpoch;

        const contextSection = this.buildDataContextSection(epoch);

        // Outside any definition OR inside a non-UI definition -> render Active File Tree (Document Outline)
        if (!enc || enc.isUiDef === false) {
            const outline = this.latestData.fileOutline || [];
            if (outline.length === 0) {
                const empty = new HierarchyTreeItem(
                    'empty',
                    'No definitions in active file',
                    vscode.TreeItemCollapsibleState.None
                );
                empty.id = `h:${epoch}:empty`;
                this.rootItems = contextSection ? [contextSection, empty] : [empty];
                return;
            }
            const outlineItems = outline.map((n, i) => this.buildOutlineTreeItem(n, epoch, `file[${i}]`, undefined));
            this.rootItems = contextSection ? [contextSection, ...outlineItems] : outlineItems;
            return;
        }

        // Inside a UI definition -> render sections with full Report-to-Field structural tree + Data Context
        const sections: HierarchyTreeItem[] = [];

        const structuralTitle =
            this.direction === 'downstream'
                ? `UI / Structural Tree (${this.latestData.structural.length})`
                : `Upstream / Used By (${this.latestData.structural.length})`;

        const structuralSection = new HierarchyTreeItem(
            'section',
            structuralTitle,
            this.latestData.structural.length > 0
                ? vscode.TreeItemCollapsibleState.Expanded
                : vscode.TreeItemCollapsibleState.Collapsed,
            undefined,
            undefined,
            []
        );
        structuralSection.id = `h:${epoch}:sec-structural`;
        for (let i = 0; i < this.latestData.structural.length; i++) {
            structuralSection.childrenItems!.push(
                this.buildHierarchyNodeItem(
                    this.latestData.structural[i],
                    epoch,
                    `sec-structural[${i}]`,
                    structuralSection
                )
            );
        }
        sections.push(structuralSection);

        if (contextSection) {
            sections.push(contextSection);
        }

        const inheritanceSection = new HierarchyTreeItem(
            'section',
            `Inheritance & Variants (${this.latestData.inheritance.length})`,
            this.latestData.inheritance.length > 0
                ? vscode.TreeItemCollapsibleState.Expanded
                : vscode.TreeItemCollapsibleState.Collapsed,
            undefined,
            undefined,
            []
        );
        inheritanceSection.id = `h:${epoch}:sec-inheritance`;
        for (let i = 0; i < this.latestData.inheritance.length; i++) {
            inheritanceSection.childrenItems!.push(
                this.buildHierarchyNodeItem(
                    this.latestData.inheritance[i],
                    epoch,
                    `sec-inheritance[${i}]`,
                    inheritanceSection
                )
            );
        }
        sections.push(inheritanceSection);

        const modifierSection = new HierarchyTreeItem(
            'section',
            `Modifiers & Overrides (${this.latestData.modifiers.length})`,
            this.latestData.modifiers.length > 0
                ? vscode.TreeItemCollapsibleState.Expanded
                : vscode.TreeItemCollapsibleState.Collapsed,
            undefined,
            undefined,
            []
        );
        modifierSection.id = `h:${epoch}:sec-modifiers`;
        for (let i = 0; i < this.latestData.modifiers.length; i++) {
            const m = this.latestData.modifiers[i];
            const modItem = new HierarchyTreeItem(
                'modifier',
                `${m.modifierKind}: ${m.targetId}`,
                vscode.TreeItemCollapsibleState.None,
                undefined,
                m,
                undefined,
                undefined,
                modifierSection
            );
            modItem.id = `h:${epoch}:sec-modifiers[${i}]`;
            modifierSection.childrenItems!.push(modItem);
        }
        sections.push(modifierSection);

        this.rootItems = sections;
    }

    private buildDataContextSection(epoch: number): HierarchyTreeItem | undefined {
        const items = this.latestData?.dataContext?.items;
        if (!items || items.length === 0) return undefined;

        const contextSection = new HierarchyTreeItem(
            'section',
            `Data Context (${items.length})`,
            vscode.TreeItemCollapsibleState.Expanded,
            undefined,
            undefined,
            []
        );
        contextSection.id = `h:${epoch}:sec-context`;
        for (let i = 0; i < items.length; i++) {
            const ctxItem = items[i];
            const child = new HierarchyTreeItem(
                'context',
                ctxItem.label,
                vscode.TreeItemCollapsibleState.None,
                undefined,
                undefined,
                undefined,
                undefined,
                contextSection,
                ctxItem
            );
            child.id = `h:${epoch}:sec-context[${i}]`;
            contextSection.childrenItems!.push(child);
        }
        return contextSection;
    }

    private buildHierarchyNodeItem(
        node: ActiveHierarchyNodeDTO,
        epoch: number,
        pathKey: string,
        parentItem: HierarchyTreeItem | undefined
    ): HierarchyTreeItem {
        const hasChildren = Boolean((node.children && node.children.length > 0) || node.hasChildren);
        const collapsibleState = hasChildren
            ? node.isExpanded
                ? vscode.TreeItemCollapsibleState.Expanded
                : vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None;

        const childItems: HierarchyTreeItem[] = [];
        const item = new HierarchyTreeItem(
            'node',
            node.name,
            collapsibleState,
            node,
            undefined,
            childItems,
            undefined,
            parentItem
        );
        item.id = `h:${epoch}:${pathKey}:${node.id}`;

        if (node.children && node.children.length > 0) {
            for (let i = 0; i < node.children.length; i++) {
                childItems.push(
                    this.buildHierarchyNodeItem(node.children[i], epoch, `${pathKey}/${i}`, item)
                );
            }
        }

        if (node.isActive) {
            this.activeItem = item;
        }
        return item;
    }

    private buildOutlineTreeItem(
        node: ActiveFileOutlineNodeDTO,
        epoch: number,
        pathKey: string,
        parentItem: HierarchyTreeItem | undefined
    ): HierarchyTreeItem {
        const hasChildren = Boolean(node.children && node.children.length > 0);
        const collapsibleState = hasChildren
            ? node.isExpanded
                ? vscode.TreeItemCollapsibleState.Expanded
                : vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None;

        const childItems: HierarchyTreeItem[] = [];
        let item: HierarchyTreeItem;

        if (node.kind === 'definition') {
            const nodeData: ActiveHierarchyNodeDTO = {
                id: node.id,
                name: node.name,
                definitionType: node.definitionType || 'Definition',
                modifierKind: node.modifierKind,
                uri: node.uri,
                start: node.start,
                end: node.end,
                hasChildren,
                isActive: node.isActive,
                isExpanded: node.isExpanded,
                contextSchema: node.contextSchema,
                targetSchema: node.targetSchema
            };
            item = new HierarchyTreeItem(
                'node',
                node.name,
                collapsibleState,
                nodeData,
                undefined,
                childItems,
                node,
                parentItem
            );
        } else {
            item = new HierarchyTreeItem(
                node.kind,
                node.name,
                collapsibleState,
                undefined,
                undefined,
                childItems,
                node,
                parentItem
            );
        }

        item.id = `h:${epoch}:${pathKey}:${node.id}:${node.start}`;

        if (node.children && node.children.length > 0) {
            for (let i = 0; i < node.children.length; i++) {
                childItems.push(
                    this.buildOutlineTreeItem(node.children[i], epoch, `${pathKey}/${i}`, item)
                );
            }
        }

        if (node.isActive) {
            this.activeItem = item;
        }
        return item;
    }

    private updateViewDescription(): void {
        if (!this.view) return;
        const dirLabel = this.direction === 'downstream' ? 'Downstream' : 'Upstream';
        const followLabel = this.followCursor ? '' : ' • Paused';
        const enc = this.latestData?.enclosingDef;
        if (enc && enc.isUiDef === false) {
            this.view.description = `File Outline${followLabel} • ${enc.definitionType}: ${enc.name}`;
        } else if (enc) {
            this.view.description = `${dirLabel}${followLabel} • ${enc.definitionType}: ${enc.name}`;
        } else if (this.latestData) {
            this.view.description = `File Outline${followLabel}`;
        } else {
            this.view.description = `${dirLabel}${followLabel}`;
        }
    }

    public getTreeItem(element: HierarchyTreeItem): vscode.TreeItem {
        return element;
    }

    public getParent(element: HierarchyTreeItem): vscode.ProviderResult<HierarchyTreeItem> {
        return element.parentItem;
    }

    public getChildren(element?: HierarchyTreeItem): vscode.ProviderResult<HierarchyTreeItem[]> {
        if (element) {
            return element.childrenItems ?? [];
        }

        if (!this.latestData) {
            return [
                new HierarchyTreeItem(
                    'empty',
                    'Open a TDL file to inspect hierarchy or outline',
                    vscode.TreeItemCollapsibleState.None
                )
            ];
        }

        return this.rootItems;
    }

    public static getIconForDefType(defType: string): vscode.ThemeIcon {
        const lower = (defType || '').toLowerCase();
        if (lower === 'report') return new vscode.ThemeIcon('symbol-class');
        if (lower === 'form') return new vscode.ThemeIcon('symbol-interface');
        if (lower === 'part') return new vscode.ThemeIcon('symbol-struct');
        if (lower === 'line') return new vscode.ThemeIcon('symbol-constructor');
        if (lower === 'field') return new vscode.ThemeIcon('symbol-field');
        if (lower === 'button') return new vscode.ThemeIcon('symbol-event');
        if (lower === 'key') return new vscode.ThemeIcon('key');
        if (lower === 'collection' || lower === 'table') return new vscode.ThemeIcon('symbol-array');
        if (lower === 'function') return new vscode.ThemeIcon('symbol-method');
        if (lower === 'menu') return new vscode.ThemeIcon('list-tree');
        if (lower === 'option' || lower === 'switch') return new vscode.ThemeIcon('symbol-boolean');
        return new vscode.ThemeIcon('symbol-object');
    }

    public dispose(): void {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        for (const d of this.viewDisposables) d.dispose();
        this.viewDisposables = [];
        this._onDidChangeTreeData.dispose();
    }
}
