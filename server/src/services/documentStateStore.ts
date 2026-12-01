import { Diagnostic } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { SourceFile } from '../core/ast/ast';
import { GlobalScopeStore, ScopeManager } from '../semantics/scopeManager';
import { normalizeUri } from '../utils/uri';
import { ProjectContext, ProjectRegistry } from './projectRegistry';

export interface DocState {
    sourceFile: SourceFile;
    diagnostics: Diagnostic[];
    document?: TextDocument;
    mtimeMs?: number;
}

/**
 * Single shared document, AST, GlobalScopeStore, and multi-project registry store.
 */
export class DocumentStateStore {
    /**
     * Parsed state (AST, diagnostics) for documents currently OPEN in the editor.
     */
    private docs = new Map<string, DocState>();

    /**
     * Parsed state for CLOSED documents on disk (shared AST cache across multiple projects).
     */
    private indexedDocs = new Map<string, DocState>();

    /** Tier 1: Immutable Global Scope shared across all projects in the server. */
    public readonly globalStore = new GlobalScopeStore();

    /** Tier 2: Project-isolated ScopeManagers & non-included folder indices. */
    public readonly projectRegistry = new ProjectRegistry(this.globalStore);

    public isMetadataLoaded = false;

    /**
     * Returns the project-isolated ScopeManager active for `uri` (or explicit `projectId`).
     */
    public getScopeManager(uri: string, languageId?: string, projectId?: string): ScopeManager {
        if (projectId) {
            const explicit = this.projectRegistry.getProject(projectId);
            if (explicit) return explicit.scopeManager;
        }

        const effectiveLang = this.resolveLanguageId(uri, languageId);
        return this.projectRegistry.getActiveProject(uri, effectiveLang).scopeManager;
    }

    /**
     * Returns all owning ProjectContexts for `uri`.
     * Useful for validating shared files (e.g. `common.tdl` included in Proj X and Proj Y).
     */
    public getAllProjectsForUri(uri: string, languageId?: string): ProjectContext[] {
        const effectiveLang = this.resolveLanguageId(uri, languageId);
        const owners = this.projectRegistry.getOwningProjects(uri, effectiveLang);
        if (owners.length > 0) return owners;
        return [this.projectRegistry.getActiveProject(uri, effectiveLang)];
    }

    public getAllProjectContexts(): ProjectContext[] {
        return this.projectRegistry.getAllProjects();
    }

    public getAllScopeManagers(): ScopeManager[] {
        const result: ScopeManager[] = [];
        for (const p of this.projectRegistry.getAllProjects()) {
            result.push(p.scopeManager);
        }
        for (const nonInc of this.projectRegistry.getAllNonIncludedManagers()) {
            result.push(nonInc);
        }
        return result;
    }

    private resolveLanguageId(uri: string, languageId?: string): string | undefined {
        if (languageId) return languageId;
        const openState = this.getOpen(uri);
        if (openState?.document) {
            return openState.document.languageId;
        }
        return undefined;
    }

    /**
     * Gets the document state from either open or indexed docs.
     */
    public get(uri: string): DocState | undefined {
        const norm = normalizeUri(uri);
        return this.docs.get(norm) || this.indexedDocs.get(norm);
    }

    public getOpen(uri: string): DocState | undefined {
        return this.docs.get(normalizeUri(uri));
    }

    public getIndexed(uri: string): DocState | undefined {
        return this.indexedDocs.get(normalizeUri(uri));
    }

    public setOpen(uri: string, state: DocState): void {
        const norm = normalizeUri(uri);
        this.docs.set(norm, state);
        this.indexedDocs.delete(norm);
    }

    public setIndexed(uri: string, state: DocState): void {
        this.indexedDocs.set(normalizeUri(uri), state);
    }

    public deleteOpen(uri: string): void {
        this.docs.delete(normalizeUri(uri));
    }

    public deleteIndexed(uri: string): void {
        this.indexedDocs.delete(normalizeUri(uri));
    }

    public getAllDocs(): IterableIterator<[string, DocState]> {
        return this.docs.entries();
    }

    public getAllIndexedUris(): IterableIterator<string> {
        return this.indexedDocs.keys();
    }
}
