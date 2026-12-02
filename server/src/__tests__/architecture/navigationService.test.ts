/**
 * Architecture tests for NavigationService routing: go-to-definition (including Include/File),
 * find-all-references, rename/prepareRename, document highlights, and workspace symbol search.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CancellationToken, Location, LocationLink } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import * as path from 'path';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { populateMetadata } from '../test-setup';
import { normalizeUri } from '../../utils/uri';

describe('NavigationService', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('resolves File navigation on [Include:] and definition/reference/rename across project files', async () => {
        const incFs = path.resolve('/ws_nav/sub.tdl');
        const mainFs = path.resolve('/ws_nav/main.tdl');
        const incUri = normalizeUri(URI.file(incFs).toString());
        const mainUri = normalizeUri(URI.file(mainFs).toString());

        const incContent = `[Part: SharedPart]\n    Line : SharedLine\n[Line: SharedLine]\n    Field : SharedField\n[Field: SharedField]\n    Set as : "OK"`;
        const mainContent = `[Include: sub.tdl]\n[Form: MainForm]\n    Part : SharedPart`;

        harness.files.set(incFs, incContent);
        harness.files.set(mainFs, mainContent);

        const incDoc = harness.simulateOpen(incUri, 'tdl', incContent);
        const mainDoc = harness.simulateOpen(mainUri, 'tdl', mainContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const nav = harness.runtime.navigation;

        // 1. Go to included file from [Include: sub.tdl]
        const fileRefOffset = mainContent.indexOf('sub.tdl') + 2;
        const fileLoc = await nav.definition({
            textDocument: { uri: mainUri },
            position: mainDoc.positionAt(fileRefOffset)
        }) as Location | null;
        expect(fileLoc).not.toBeNull();
        expect(normalizeUri(fileLoc!.uri)).toBe(incUri);

        // 2. Go to definition from Part : SharedPart
        const partUsageOffset = mainContent.indexOf('SharedPart') + 2;
        const partDefs = await nav.definition({
            textDocument: { uri: mainUri },
            position: mainDoc.positionAt(partUsageOffset)
        }) as (Location | LocationLink)[];
        expect(Array.isArray(partDefs)).toBe(true);
        expect(partDefs.some(loc => normalizeUri('targetUri' in loc ? loc.targetUri : loc.uri) === incUri)).toBe(true);

        // 3. Find references & document highlights
        const refs = await nav.references({
            textDocument: { uri: mainUri },
            position: mainDoc.positionAt(partUsageOffset),
            context: { includeDeclaration: true }
        });
        expect(refs).not.toBeNull();
        expect(refs!.some(r => normalizeUri(r.uri) === incUri)).toBe(true);
        expect(refs!.some(r => normalizeUri(r.uri) === mainUri)).toBe(true);

        const highlights = await nav.documentHighlight({
            textDocument: { uri: incUri },
            position: incDoc.positionAt(incContent.indexOf('SharedPart') + 2)
        });
        expect(highlights).toBeDefined();

        // 4. PrepareRename & Rename
        const prep = await nav.prepareRename({
            textDocument: { uri: incUri },
            position: incDoc.positionAt(incContent.indexOf('SharedPart') + 2)
        });
        expect(prep).not.toBeNull();

        const edit = await nav.rename({
            textDocument: { uri: incUri },
            position: incDoc.positionAt(incContent.indexOf('SharedPart') + 2),
            newName: 'RenamedPart'
        });
        expect(edit?.changes?.[incUri]).toBeDefined();
        expect(edit?.changes?.[mainUri]).toBeDefined();
        const updatedMain = TextDocument.applyEdits(mainDoc, edit!.changes![mainUri]);
        expect(updatedMain).toContain('Part : RenamedPart');

        // 5. WorkspaceSymbol lookup
        const syms = await nav.workspaceSymbol({ query: 'MainForm' }, CancellationToken.None);
        expect(syms).not.toBeNull();
        expect(syms!.some(s => s.name === 'MainForm')).toBe(true);
    });
});
