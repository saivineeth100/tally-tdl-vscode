/**
 * Manifest regression tests.
 * Validates activationEvents, languages, explorer sidebar views, commands, and settings
 * declared in package.json.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

describe('Extension Manifest (package.json)', () => {
    const pkgJsonPath = path.resolve(__dirname, '../../../../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));

    it('should declare correct activationEvents for TDL and XML', () => {
        expect(pkg.activationEvents).toContain('onLanguage:tdl');
        expect(pkg.activationEvents).toContain('onLanguage:xml');
    });

    it('should contribute tdl and xml languages configuration', () => {
        const languages = pkg.contributes?.languages;
        expect(languages).toBeDefined();

        const tdlLang = languages.find((l: { id: string }) => l.id === 'tdl');
        const xmlLang = languages.find((l: { id: string }) => l.id === 'xml');

        expect(tdlLang).toBeDefined();
        expect(xmlLang).toBeDefined();
    });

    it('should contribute tally-tdl-explorer activity bar container and two sidebar tree views', () => {
        const containers = pkg.contributes?.viewsContainers?.activitybar || [];
        expect(containers.some((c: { id: string }) => c.id === 'tally-tdl-explorer')).toBe(true);

        const explorerViews = pkg.contributes?.views?.['tally-tdl-explorer'] || [];
        const viewIds = explorerViews.map((v: { id: string }) => v.id);
        expect(viewIds).toContain('tally-tdl.hierarchyView');
        expect(viewIds).toContain('tally-tdl.schemaView');
        const schemaView = explorerViews.find((v: { id: string; name: string }) => v.id === 'tally-tdl.schemaView');
        expect(schemaView?.name).toBe('Schema Explorer');
    });

    it('should contribute tallyTDL.explorer.showDebugTab setting and explorer commands', () => {
        const props = pkg.contributes?.configuration?.properties || {};
        expect(props['tallyTDL.explorer.showDebugTab']).toBeDefined();
        expect(props['tallyTDL.explorer.showDebugTab'].default).toBe(false);

        const commandIds = (pkg.contributes?.commands || []).map((c: { command: string }) => c.command);
        expect(commandIds).toContain('tally-tdl.openInExplorer');
        expect(commandIds).toContain('tally-tdl.generateModifierStub');
        expect(commandIds).toContain('tally-tdl.schemaInsertMethodPath');
        expect(commandIds).toContain('tally-tdl.schemaCopyXmlTag');
    });
});
