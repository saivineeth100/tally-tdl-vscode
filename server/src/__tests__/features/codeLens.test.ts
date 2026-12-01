/**
 * Tests for the CodeLens provider (provideCodeLens) and lazy resolution (resolveCodeLens)
 * including usage counts, modifier counts, and implicit local formulas.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CodeLens, Position } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { AttributeSymbol } from 'tally-tdl-shared';
import { URI } from 'vscode-uri';
import { provideCodeLens, resolveCodeLens, clearCodeLensCache } from '../../features/codeLens';
import { Parser } from '../../core/parser/parser';
import { ScopeManager } from '../../semantics/scopeManager';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { createAttributeSymbol } from '../harness/testHelpers';
import { normalizeUri } from '../../utils/uri';

function createCodeLensContext(text: string) {
    const sourceFile = new Parser(text).parse();
    const uri = URI.file('d:/test.txt').toString();
    const doc = TextDocument.create(uri, 'tdl', 1, text);
    const scopeManager = new ScopeManager();

    const fieldAttrs = new Map<string, AttributeSymbol>();
    fieldAttrs.set('setas', createAttributeSymbol('Set As'));
    scopeManager.globalScope.attributes.set('field', fieldAttrs);

    buildFileScope(scopeManager, normalizeUri(uri), sourceFile);

    return { sourceFile, doc, scopeManager, uri };
}

describe('Code Lens Provider', () => {
    it('should provide CodeLens for regular definitions', () => {
        const text = `[Form: My Form]`;
        const { sourceFile, doc, scopeManager } = createCodeLensContext(text);

        const lenses = provideCodeLens(sourceFile, doc, scopeManager);
        expect(lenses).toHaveLength(1);
        expect(lenses[0].data.name).toBe('My Form');
    });

    it('should provide CodeLens for modifier definitions', () => {
        const text = `[#Form: My Form]
        
[Part: SomeReport]
    Form : My Form`;
        const { sourceFile, doc, scopeManager } = createCodeLensContext(text);

        const lenses = provideCodeLens(sourceFile, doc, scopeManager);
        expect(lenses).toHaveLength(2);

        const names = lenses.map(l => l.data.name);
        expect(names).toContain('My Form');
        expect(names).toContain('SomeReport');
    });

    it('should provide CodeLens for implicit local formulas', () => {
        const text = `[Field: Local Formula]
            Set As: @LF1 + @LF2
            LF1: "Hello"
            LF2: "World"`;
        const { sourceFile, doc, scopeManager } = createCodeLensContext(text);

        const lenses = provideCodeLens(sourceFile, doc, scopeManager);
        expect(lenses).toHaveLength(3);

        const names = lenses.map(l => l.data.name);
        expect(names).toContain('Local Formula');
        expect(names).toContain('LF1');
        expect(names).toContain('LF2');
    });

    describe('CodeLens Resolution', () => {
        let harness: ServerTestHarness;

        beforeEach(() => {
            clearCodeLensCache();
            harness = new ServerTestHarness();
        });

        afterEach(() => {
            harness.dispose();
        });

        it('should resolve lens with usages type and cache the result', async () => {
            const text = `[Report: Test]`;
            const uri = URI.file('d:/test.txt').toString();
            const doc = harness.simulateOpen(uri, 'tdl', text);
            harness.runtime.documentLifecycle.processPendingDocuments();

            const lens: CodeLens = {
                range: { start: Position.create(0, 0), end: Position.create(0, 10) },
                data: { uri: doc.uri, name: 'Test', position: Position.create(0, 9), type: 'usages' }
            };

            const resolved = await resolveCodeLens(
                lens,
                harness.runtime.services.contextResolver,
                harness.runtime.services.documentLoader
            );
            expect(resolved.command).toBeDefined();
            expect(resolved.command?.title).toContain('usage');

            // Run again to hit cache
            const resolved2 = await resolveCodeLens(
                lens,
                harness.runtime.services.contextResolver,
                harness.runtime.services.documentLoader
            );
            expect(resolved2.command?.title).toContain('usage');
        });

        it('should resolve lens with modifiers type', async () => {
            const text = `[Report: Test]`;
            const uri = URI.file('d:/test.txt').toString();
            const doc = harness.simulateOpen(uri, 'tdl', text);
            harness.runtime.documentLifecycle.processPendingDocuments();

            const lens: CodeLens = {
                range: { start: Position.create(0, 0), end: Position.create(0, 10) },
                data: { uri: doc.uri, name: 'Test', position: Position.create(0, 9), type: 'modifiers', expectedType: 'report' }
            };

            const resolved = await resolveCodeLens(
                lens,
                harness.runtime.services.contextResolver,
                harness.runtime.services.documentLoader
            );
            expect(resolved.command).toBeDefined();
            expect(resolved.command?.title).toContain('modifier');
        });

        it('skips [@@Include] lenses and returns unresolved lens when document is closed', async () => {
            const text = `[@@Include: common.tdl]\n[Report: ValidRpt]`;
            const { sourceFile, doc, scopeManager } = createCodeLensContext(text);

            const lenses = provideCodeLens(sourceFile, doc, scopeManager);
            expect(lenses).toHaveLength(1);
            expect(lenses[0].data.name).toBe('ValidRpt');

            const closedLens: CodeLens = {
                range: { start: Position.create(0, 0), end: Position.create(0, 8) },
                data: { uri: 'file:///closed_doc.tdl', name: 'ValidRpt', position: Position.create(0, 0), type: 'usages' }
            };
            const unchanged = await resolveCodeLens(
                closedLens,
                harness.runtime.services.contextResolver,
                harness.runtime.services.documentLoader
            );
            expect(unchanged.command).toBeUndefined();
        });
    });
});
