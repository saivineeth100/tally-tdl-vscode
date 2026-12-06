import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import type { ActiveHierarchyDTO, ActiveHierarchyNodeDTO, ScopeModifierContributorDTO } from 'tally-tdl-shared';

export type HierarchyItemKind = 'section' | 'node' | 'modifier' | 'empty';

export class HierarchyTreeItem extends vscode.TreeItem {
    constructor(
        public readonly itemKind: HierarchyItemKind,
        label: string,
        collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly nodeData?: ActiveHierarchyNodeDTO,
        public readonly modifierData?: ScopeModifierContributorDTO,
        public readonly childrenItems?: HierarchyTreeItem[]
    ) {
        super(label, collapsibleState);

        if (itemKind === 'section') {
            this.contextValue = 'hierarchyRoot';
            this.iconPath = new vscode.ThemeIcon(
                label.startsWith('UI') ? 'layers' : label.startsWith('Inheritance') ? 'git-merge' : 'edit'
            );
        } else if (itemKind === 'node' && nodeData) {
            this.contextValue = 'hierarchyNode';
            this.description = nodeData.relation
                ? `${nodeData.definitionType} • ${nodeData.relation}`
                : nodeData.definitionType;
            this.tooltip = nodeData.uri
                ? `${nodeData.definitionType}: ${nodeData.name}\n${nodeData.uri}`
                : `${nodeData.definitionType}: ${nodeData.name}`;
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

    constructor(private readonly getClient: () => LanguageClient | undefined) {}

    public attachView(view: vscode.TreeView<HierarchyTreeItem>): void {
        this.view = view;
        this.updateViewDescription();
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
            this.updateViewDescription();
            this._onDidChangeTreeData.fire();
        } catch {
            // Language server may still be initializing
        }
    }

    private updateViewDescription(): void {
        if (!this.view) return;
        const dirLabel = this.direction === 'downstream' ? 'Downstream' : 'Upstream';
        const followLabel = this.followCursor ? '' : ' • Paused';
        if (this.latestData?.enclosingDef) {
            this.view.description = `${dirLabel}${followLabel} • ${this.latestData.enclosingDef.definitionType}: ${this.latestData.enclosingDef.name}`;
        } else {
            this.view.description = `${dirLabel}${followLabel}`;
        }
    }

    public getTreeItem(element: HierarchyTreeItem): vscode.TreeItem {
        return element;
    }

    public getChildren(element?: HierarchyTreeItem): vscode.ProviderResult<HierarchyTreeItem[]> {
        if (element) {
            if (element.childrenItems) return element.childrenItems;
            if (element.nodeData?.children && element.nodeData.children.length > 0) {
                return element.nodeData.children.map(
                    c =>
                        new HierarchyTreeItem(
                            'node',
                            c.name,
                            c.children && c.children.length > 0
                                ? vscode.TreeItemCollapsibleState.Collapsed
                                : vscode.TreeItemCollapsibleState.None,
                            c
                        )
                );
            }
            return [];
        }

        if (!this.latestData || !this.latestData.enclosingDef) {
            return [
                new HierarchyTreeItem(
                    'empty',
                    'Place cursor inside a TDL definition to inspect hierarchy',
                    vscode.TreeItemCollapsibleState.None
                )
            ];
        }

        const sections: HierarchyTreeItem[] = [];

        const structuralTitle =
            this.direction === 'downstream'
                ? `UI / Structural Tree (${this.latestData.structural.length})`
                : `Upstream / Used By (${this.latestData.structural.length})`;

        const structuralChildren = this.latestData.structural.map(
            n =>
                new HierarchyTreeItem(
                    'node',
                    n.name,
                    n.children && n.children.length > 0
                        ? vscode.TreeItemCollapsibleState.Collapsed
                        : vscode.TreeItemCollapsibleState.None,
                    n
                )
        );
        sections.push(
            new HierarchyTreeItem(
                'section',
                structuralTitle,
                structuralChildren.length > 0
                    ? vscode.TreeItemCollapsibleState.Expanded
                    : vscode.TreeItemCollapsibleState.Collapsed,
                undefined,
                undefined,
                structuralChildren
            )
        );

        const inheritanceChildren = this.latestData.inheritance.map(
            n =>
                new HierarchyTreeItem(
                    'node',
                    n.name,
                    n.children && n.children.length > 0
                        ? vscode.TreeItemCollapsibleState.Collapsed
                        : vscode.TreeItemCollapsibleState.None,
                    n
                )
        );
        sections.push(
            new HierarchyTreeItem(
                'section',
                `Inheritance & Variants (${inheritanceChildren.length})`,
                inheritanceChildren.length > 0
                    ? vscode.TreeItemCollapsibleState.Expanded
                    : vscode.TreeItemCollapsibleState.Collapsed,
                undefined,
                undefined,
                inheritanceChildren
            )
        );

        const modifierChildren = this.latestData.modifiers.map(
            m =>
                new HierarchyTreeItem(
                    'modifier',
                    `${m.modifierKind}: ${m.targetId}`,
                    vscode.TreeItemCollapsibleState.None,
                    undefined,
                    m
                )
        );
        sections.push(
            new HierarchyTreeItem(
                'section',
                `Modifiers & Overrides (${modifierChildren.length})`,
                modifierChildren.length > 0
                    ? vscode.TreeItemCollapsibleState.Expanded
                    : vscode.TreeItemCollapsibleState.Collapsed,
                undefined,
                undefined,
                modifierChildren
            )
        );

        return sections;
    }

    public static getIconForDefType(defType: string): vscode.ThemeIcon {
        const lower = (defType || '').toLowerCase();
        if (lower === 'report') return new vscode.ThemeIcon('symbol-class');
        if (lower === 'form') return new vscode.ThemeIcon('symbol-interface');
        if (lower === 'part') return new vscode.ThemeIcon('symbol-struct');
        if (lower === 'line') return new vscode.ThemeIcon('symbol-constructor');
        if (lower === 'field') return new vscode.ThemeIcon('symbol-field');
        if (lower === 'collection' || lower === 'table') return new vscode.ThemeIcon('symbol-array');
        if (lower === 'function') return new vscode.ThemeIcon('symbol-method');
        if (lower === 'menu') return new vscode.ThemeIcon('list-tree');
        if (lower === 'option' || lower === 'switch') return new vscode.ThemeIcon('symbol-boolean');
        return new vscode.ThemeIcon('symbol-object');
    }

    public dispose(): void {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this._onDidChangeTreeData.dispose();
    }
}
