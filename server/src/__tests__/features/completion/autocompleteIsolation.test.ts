import { describe, it, expect } from 'vitest';
import { DocumentStateStore } from '../../../services/documentStateStore';
import { SymbolKind } from 'tally-tdl-shared';
import { ScopeKind } from '../../../semantics/scopeManager/types';

describe('Autocomplete & Scope Isolation', () => {
    it('should resolve definitions strictly from active project + global scope without workspaceIndex fallback', () => {
        const docManager = new DocumentStateStore();
        docManager.projectRegistry.setWorkspaceFolders(['d:/workspace']);
        const projA = docManager.projectRegistry.registerTpjProject(
            'file:///d:/workspace/projA.tpj',
            ['file:///d:/workspace/a.tdl'],
            'd:/workspace'
        );
        const nonIncMgr = docManager.projectRegistry.getNonIncludedScopeManager('file:///d:/workspace');

        // Populate Project A active symbol
        projA.scopeManager.scopeIndex.set('report', new Map([
            ['activereport', [
                {
                    kind: ScopeKind.Definition,
                    definition: { name: 'ActiveReport', kind: SymbolKind.Report, uri: 'file:///d:/workspace/a.tdl', start: 0, end: 10 }
                } as any
            ]]
        ]));

        // Populate non-included symbol in same workspace folder
        nonIncMgr.scopeIndex.set('report', new Map([
            ['looseReport'.toLowerCase(), [
                {
                    kind: ScopeKind.Definition,
                    definition: { name: 'LooseReport', kind: SymbolKind.Report, uri: 'file:///d:/workspace/loose.tdl', start: 0, end: 10 }
                } as any
            ]]
        ]));

        // Active project lookups never include non-included files
        const activeDefs = projA.scopeManager.getGlobalDefinitionsByType('Report', true);
        expect(activeDefs.map(d => d.name)).toContain('ActiveReport');
        expect(activeDefs.map(d => d.name)).not.toContain('LooseReport');

        // Auto-include candidate lookup surfaces LooseReport with relative path
        const candidates = docManager.projectRegistry.getNonIncludedCompletionCandidates('file:///d:/workspace/a.tdl', 'Report');
        expect(candidates.some(c => c.name === 'LooseReport' && c.relativePath === 'loose.tdl')).toBe(true);
    });
});
