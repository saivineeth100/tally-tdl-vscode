/**
 * Architecture tests for CustomRequestsService covering scope trees, paginated symbol inspection,
 * global symbol resolution, TDL-to-XML conversion, playground suggestions, schema property inspection,
 * and Tally XML envelope parsing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { populateMetadata } from '../test-setup';
import { normalizeUri } from '../../utils/uri';

describe('CustomRequestsService', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('serves scope trees, children, details, and paginated symbols for open projects', async () => {
        const uri = normalizeUri('file:///d:/custom_req.tdl');
        const tdl = `[Report: SalesDash]
    Use  : Form
    Form : MainDashForm

[Form: MainDashForm]
    Part : MainDashPart`;
        harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const cr = harness.runtime.customRequests;
        const projectsInfo = await cr.getProjectsForUri({ uri });
        expect(projectsInfo.projects.length).toBeGreaterThanOrEqual(1);

        const tree = await cr.getScopeTreeDebug({ uri });
        expect(tree.length).toBeGreaterThanOrEqual(2);
        const projNode = tree[1];
        expect(projNode.projectId).toBeDefined();

        const children = await cr.getScopeChildren({ uri, scopeId: tree[0].id });
        expect(children.length).toBeGreaterThan(0);

        const projFiles = await cr.getScopeChildren({
            uri,
            scopeId: `::proj::${encodeURIComponent(projNode.projectId!)}::project_Files`
        });
        expect(projFiles.length).toBeGreaterThan(0);

        const firstNode = await cr.getScopeNode({ uri, scopeId: projFiles[0].id });
        expect(firstNode).toBeDefined();

        const fileChildren = await cr.getScopeChildren({ uri, scopeId: projFiles[0].id });
        expect(fileChildren.length).toBeGreaterThan(0);

        const details = await cr.getScopeDetails({ uri, scopeId: fileChildren[0].id });
        expect(details?.projectId).toBe(projNode.projectId);

        const paged = await cr.getScopeSymbols({
            uri,
            scopeId: 'global',
            kind: 'Functions',
            page: 1,
            limit: 10,
            query: 'StringLength'
        });
        expect(paged.totalCount).toBeGreaterThanOrEqual(1);
        expect(paged.symbols.some(i => i.name === 'StringLength')).toBe(true);
    });

    it('resolves global symbols, converts open TDL docs to XML, and parses XML envelopes', async () => {
        const uri = normalizeUri('file:///d:/custom_xml.tdl');
        const tdl = `[Report: XmlReport]
    Title : "Summary"`;
        harness.simulateOpen(uri, 'tdl', tdl);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const cr = harness.runtime.customRequests;
        const resolved = await cr.resolveGlobalSymbol({ uri, name: 'XmlReport', expectedType: 'Report' });
        expect(resolved.locations.some(r => r.name === 'XmlReport')).toBe(true);

        const xml = await cr.convertToXml({ uri });
        expect(xml).toContain('<REPORT NAME="XmlReport"');
        expect(xml).toContain('<TITLE>&quot;Summary&quot;</TITLE>');

        const parsedEnvelope = await cr.parseEnvelopeXml({ xml: xml! });
        expect(parsedEnvelope.definitions.some(d => d.name === 'XmlReport')).toBe(true);
    });

    it('returns playground suggestions, definition attributes, and schema properties', async () => {
        const uri = normalizeUri('file:///d:/custom_pg.tdl');
        harness.simulateOpen(uri, 'tdl', '[Report: SampleRpt]');
        harness.runtime.documentLifecycle.processPendingDocuments();

        const cr = harness.runtime.customRequests;
        const defSuggestions = await cr.getPlaygroundSuggestions({ category: 'definitionType', query: 'Rep', uri });
        expect(defSuggestions.items.some(i => i.toLowerCase() === 'report')).toBe(true);

        const schemaSuggestions = await cr.getPlaygroundSuggestions({ category: 'schemaType', query: 'Ledger', uri });
        expect(schemaSuggestions.items.some(i => i.toLowerCase() === 'ledger')).toBe(true);

        const attrs = await cr.getAttributesForDefType({ defType: 'Report', uri });
        expect(attrs.some(a => a.name.toLowerCase() === 'title')).toBe(true);

        const props = await cr.getSchemaProperties({ schemaType: 'Ledger', uri });
        expect(props.length).toBeGreaterThan(0);
    });

    it('supports ::proj:: isolation, explorer indices, uri fallback, and debounced scopeDidChange emission', async () => {
        const uriA = normalizeUri('file:///d:/projA/appA.tdl');
        const tdlA = `[Report: ProjAReport]\n    Form: ProjAForm\n\n[Form: ProjAForm]\n    Part: ProjAPart`;
        harness.simulateOpen(uriA, 'tdl', tdlA);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const cr = harness.runtime.customRequests;
        const idx = await cr.getProjectIndex({});
        expect(idx.summaryCounts.definitions).toBeGreaterThanOrEqual(2);

        const docsIdx = await cr.getDocsIndex();
        expect(docsIdx.functions.totalCount).toBeGreaterThan(0);

        const scopedId = `::proj::${encodeURIComponent(idx.projectId)}::Report:ProjAReport`;
        const details = await cr.getScopeDetails({ scopeId: scopedId });
        expect(details?.name).toBe('ProjAReport');
        expect(details?.projectId).toBe(idx.projectId);

        const effective = await cr.getEffectiveDefinition({ scopeId: scopedId });
        expect(effective?.name).toBe('ProjAReport');

        vi.useFakeTimers();
        try {
            harness.client.notifications.length = 0;
            harness.simulateChange(uriA, `${tdlA}\n    Title: "Updated"`);
            harness.runtime.documentLifecycle.processPendingDocuments();
            vi.advanceTimersByTime(350);

            expect(
                harness.client.notifications.some(n => n.method === 'tdl/scopeDidChange')
            ).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
});
