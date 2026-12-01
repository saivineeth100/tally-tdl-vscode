/**
 * Tests for Find References in TDL XML (.tdlxml) documents.
 * Validates real end-to-end reference resolution through ServerTestHarness
 * and findReferences, verifying exact URIs and ranges.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { findReferences } from '../../../features/references';
import { ServerTestHarness } from '../../harness/serverTestHarness';
import { populateMetadata } from '../../test-setup';
import { normalizeUri } from '../../../utils/uri';

describe('XML Reference Tests', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        harness = new ServerTestHarness();
        populateMetadata(harness);
    });

    afterEach(() => {
        harness.dispose();
    });

    it('should find definition and attribute usage references in XML when triggered on usage', async () => {
        const uri = normalizeUri('file:///test.tdlxml');
        const xmlContent = `<TDL>
  <TDLMESSAGE>
    <REPORT NAME="MyReport">
      <USE>MyOtherReport</USE>
    </REPORT>
    <REPORT NAME="MyOtherReport">
    </REPORT>
  </TDLMESSAGE>
</TDL>`;

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const offset = xmlContent.indexOf('MyOtherReport') + 2; // inside <USE>MyOtherReport</USE>
        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            uri,
            offset,
            true
        );

        expect(refs).toHaveLength(2);
        const matchedTexts = refs.map(r => doc.getText(r.range));
        expect(matchedTexts).toEqual(['MyOtherReport', 'MyOtherReport']);
        expect(refs.every(r => normalizeUri(r.uri) === uri)).toBe(true);

        const lines = refs.map(r => r.range.start.line).sort((a, b) => a - b);
        expect(lines).toEqual([3, 5]);
    });

    it('should find references for multi-word XML definition names without false positives', async () => {
        const uri = normalizeUri('file:///spaces.tdlxml');
        const xmlContent = `<TDL>
  <TDLMESSAGE>
    <REPORT NAME="My First Report">
      <USE>My Second Report</USE>
    </REPORT>
    <REPORT NAME="My Second Report">
    </REPORT>
  </TDLMESSAGE>
</TDL>`;

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const defOffset = xmlContent.lastIndexOf('My Second Report') + 2;
        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            uri,
            defOffset,
            true
        );

        expect(refs).toHaveLength(2);
        expect(refs.map(r => doc.getText(r.range))).toEqual(['My Second Report', 'My Second Report']);
        const lines = refs.map(r => r.range.start.line).sort((a, b) => a - b);
        expect(lines).toEqual([3, 5]);
    });

    it('should exclude declaration when includeDeclaration is false', async () => {
        const uri = normalizeUri('file:///nodecl.tdlxml');
        const xmlContent = `<TDL>
  <TDLMESSAGE>
    <REPORT NAME="MyReport">
      <USE>TargetReport</USE>
    </REPORT>
    <REPORT NAME="TargetReport">
    </REPORT>
  </TDLMESSAGE>
</TDL>`;

        const doc = harness.simulateOpen(uri, 'xml', xmlContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        const defOffset = xmlContent.lastIndexOf('TargetReport') + 2;
        const refs = await findReferences(
            harness.runtime.services.documentStateStore,
            harness.documents,
            harness.runtime.services.documentLoader,
            harness.runtime.services.includeGraphManager,
            uri,
            defOffset,
            false
        );

        expect(refs).toHaveLength(1);
        expect(refs[0].range.start.line).toBe(3);
        expect(doc.getText(refs[0].range)).toBe('TargetReport');
    });
});
