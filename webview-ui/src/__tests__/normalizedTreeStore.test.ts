import { describe, expect, it } from 'vitest';
import {
    flattenVisibleTree,
    insertNodeChildren,
    normalizeScopeRoots
} from '../utils/normalizedTreeStore';
import type { ScopeNode } from '../types';

describe('normalizedTreeStore', () => {
    const sampleRoot: ScopeNode = {
        id: 'global',
        kind: 'Global',
        name: 'Global Scope',
        hasChildren: true,
        _childrenLoaded: true,
        symbolGroups: [{ kind: 'Schemas', count: 5 }],
        children: [
            {
                id: 'project',
                kind: 'Project',
                name: 'Project (MyProj)',
                hasChildren: true,
                symbolGroups: [],
                children: []
            }
        ]
    };

    it('normalizes root nodes and inserts lazy children without cloning root arrays', () => {
        const initial = normalizeScopeRoots([sampleRoot]);
        expect(initial.rootIds).toEqual(['global']);
        expect(initial.nodesById['global'].childIds).toEqual(['project']);
        expect(initial.nodesById['global']._childrenLoaded).toBe(true);
        expect(initial.nodesById['project']._childrenLoaded).toBeUndefined();

        const updated = insertNodeChildren(initial, 'project', [
            {
                id: 'Report:MyReport',
                kind: 'Definition',
                name: 'Report:MyReport',
                hasChildren: false,
                symbolGroups: [],
                children: []
            }
        ]);

        expect(updated.nodesById['project']._childrenLoaded).toBe(true);
        expect(updated.nodesById['project'].childIds).toEqual(['Report:MyReport']);
        expect(updated.nodesById['Report:MyReport'].name).toBe('Report:MyReport');
    });

    it('flattens only expanded branches including symbol groups and loading rows', () => {
        const initial = normalizeScopeRoots([sampleRoot]);
        const collapsedRows = flattenVisibleTree(initial, new Set());
        expect(collapsedRows.map(r => r.rowKey)).toEqual(['node:global']);

        const expandedGlobal = flattenVisibleTree(initial, new Set(['global']));
        expect(expandedGlobal.map(r => r.rowKey)).toEqual([
            'node:global',
            'node:project',
            'group:global:Schemas'
        ]);

        const loadingProject = flattenVisibleTree(initial, new Set(['global', 'project']));
        expect(loadingProject.map(r => r.rowKey)).toEqual([
            'node:global',
            'node:project',
            'loading:project',
            'group:global:Schemas'
        ]);
    });
});
