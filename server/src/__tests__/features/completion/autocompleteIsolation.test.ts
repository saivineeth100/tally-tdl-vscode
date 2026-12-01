/**
 * Tests for project vs. non-included workspace completion scope isolation.
 */
import { describe, it, expect } from 'vitest';
import { DocumentStateStore } from '../../../services/documentStateStore';
import { Parser } from '../../../core/parser/parser';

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

        // Populate Project A active symbol via real AST parsing and buildFileScope
        const activeSf = new Parser('[Report: ActiveReport]').parse();
        projA.scopeManager.buildFileScope('file:///d:/workspace/a.tdl', activeSf);

        // Populate non-included symbol in same workspace folder via real AST parsing
        const looseSf = new Parser('[Report: LooseReport]').parse();
        nonIncMgr.buildFileScope('file:///d:/workspace/loose.tdl', looseSf);

        // Active project lookups never include non-included files
        const activeDefs = projA.scopeManager.getGlobalDefinitionsByType('Report', true);
        expect(activeDefs.map(d => d.name)).toContain('ActiveReport');
        expect(activeDefs.map(d => d.name)).not.toContain('LooseReport');

        // Auto-include candidate lookup surfaces LooseReport with relative path
        const candidates = docManager.projectRegistry.getNonIncludedCompletionCandidates(
            'file:///d:/workspace/a.tdl',
            'Report'
        );
        expect(candidates.some(c => c.name === 'LooseReport' && c.relativePath === 'loose.tdl')).toBe(true);
    });
});
