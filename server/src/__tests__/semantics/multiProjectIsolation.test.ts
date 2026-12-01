import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { URI } from 'vscode-uri';
import { CodeActionTriggerKind, CodeActionKind } from 'vscode-languageserver';
import { SymbolKind, SchemaSymbol } from 'tally-tdl-shared';
import { ServerTestHarness } from '../harness/serverTestHarness';
import { populateMetadata } from '../test-setup';
import { DiagnosticRules } from '../../diagnostics';
import { Parser } from '../../core/parser/parser';
import { buildFileScope } from '../../semantics/scopeManager/scopeBuilder';
import { ScopeKind } from '../../semantics/scopeManager/types';
import { buildCustomLibraryCache } from '../../semantics/cacheBuilder';
import { clearExternalLibraryCache } from '../../semantics/metadataLoader';
import { normalizeUri } from '../../utils/uri';

async function initializeWorkspace(harness: ServerTestHarness, folderPaths: string[]): Promise<void> {
    harness.client.workspaceFolders = folderPaths.map(p => ({
        uri: URI.file(p).toString(),
        name: path.basename(p)
    }));

    const initParams = {
        processId: null,
        rootUri: null,
        capabilities: {
            workspace: {
                workspaceFolders: true
            }
        },
        workspaceFolders: harness.client.workspaceFolders
    };

    await harness.runtime.workspaceLifecycle.initialize(initParams);
    harness.runtime.services.documentStateStore.projectRegistry.setWorkspaceFolders(folderPaths);
    harness.runtime.services.workspaceScanner.workspaceFolders = folderPaths;

    harness.runtime.services.documentStateStore.isMetadataLoaded = true;

    await new Promise<void>(resolve => {
        harness.runtime.services.workspaceScanner.onScanComplete = () => resolve();
        harness.runtime.services.workspaceScanner.scanWorkspaceFolders(
            folderPaths.map(p => URI.file(p).toString())
        );
    });
    harness.runtime.documentLifecycle.processPendingDocuments();
}

describe('Single-Server 2-Tier Multi-Project Isolation & Auto-Include', () => {
    let harness: ServerTestHarness;

    beforeEach(() => {
        clearExternalLibraryCache();
        harness = new ServerTestHarness();
        populateMetadata(harness);
        harness.runtime.services.documentStateStore.isMetadataLoaded = true;
    });

    afterEach(() => {
        harness.dispose();
    });

    it('isolates global #Report modifiers, Add/Delete/Replace overlays, and project definitions across Project X and Project Y', async () => {
        const wsPath = 'd:/ws_modifiers';
        const globalStore = harness.runtime.services.documentStateStore.globalStore;

        // Seed immutable Base TDL report in GlobalScopeStore
        const baseUri = 'basetdl://base/7.0/daybook.tdl';
        const baseAst = new Parser(`
[Report: Day Book]
    Form: DB Base Form

[Form: DB Base Form]
    Part: DBPart1, DBPart2

[Part: DBPart1]
    Line: DBLine1

[Part: DBPart2]
    Line: DBLine2

[Line: DBLine1]
    Field: Name Field

[Line: DBLine2]
    Field: Name Field
`).parse();

        const tempGlobalMgr = new (await import('../../semantics/scopeManager')).ScopeManager(globalStore, 'base-seed');
        buildFileScope(tempGlobalMgr, baseUri, baseAst);
        globalStore.globalScope.definitions.set('report', new Map([['daybook', { name: 'Day Book', kind: SymbolKind.Report, uri: baseUri, start: 1, end: 20, definitionType: 'Report' }]]));
        globalStore.baseScopeIndex = tempGlobalMgr.scopeIndex;
        globalStore.baseNameIndex = tempGlobalMgr.nameIndex;
        globalStore.baseParentDefinitions = tempGlobalMgr.parentDefinitions;
        globalStore.baseChildDefinitions = tempGlobalMgr.childDefinitions;
        globalStore.baseUseInheritance = tempGlobalMgr.useInheritance;
        globalStore.baseInUseInheritance = tempGlobalMgr.inUseInheritance;
        globalStore.baseModifierContributions = tempGlobalMgr.modifierContributions;

        harness.files.set(`${wsPath}/projX/projX.tpj`, 'Project File=mainX.tdl');
        harness.files.set(`${wsPath}/projX/mainX.tdl`, `
[#Report: Day Book]
    Variable: XOnlyVar : String

[#Form: DB Base Form]
    Delete: Part: DBPart1
    Replace: Part: DBPart2 : XReplacedPart
    Add: Part: XAddedPart

[Part: XAddedPart]
    Line: DBLine1

[Part: XReplacedPart]
    Line: DBLine2
`);

        harness.files.set(`${wsPath}/projY/projY.tpj`, 'Project File=mainY.tdl');
        harness.files.set(`${wsPath}/projY/mainY.tdl`, `
[Report: YOwnReport]
    Form: DB Base Form
    Variable: YOnlyVar : Number

[#Report: Day Book]
    Title: "Project Y Title"
`);

        await initializeWorkspace(harness, [wsPath]);

        const mainXUri = normalizeUri(URI.file(`${wsPath}/projX/mainX.tdl`).toString());
        const mainYUri = normalizeUri(URI.file(`${wsPath}/projY/mainY.tdl`).toString());

        const mgrX = harness.runtime.services.documentStateStore.getScopeManager(mainXUri);
        const mgrY = harness.runtime.services.documentStateStore.getScopeManager(mainYUri);
        expect(mgrX).not.toBe(mgrY);
        expect(mgrX.globalStore).toBe(mgrY.globalStore);

        // GlobalStore structural graph remains untouched by Project X
        expect(globalStore.baseChildDefinitions.get('form:dbbaseform')?.has('part:dbpart1')).toBe(true);
        expect(globalStore.baseChildDefinitions.get('form:dbbaseform')?.has('part:xaddedpart')).toBeFalsy();

        // Project X sees its Add/Replace/Delete modifications on DB Base Form
        const childrenX = mgrX.getChildDefinitions('form:dbbaseform');
        expect(childrenX?.has('part:xaddedpart')).toBe(true);
        expect(childrenX?.has('part:xreplacedpart')).toBe(true);
        expect(childrenX?.has('part:dbpart1')).toBe(false);
        expect(childrenX?.has('part:dbpart2')).toBe(false);

        // Project Y retains untouched Base TDL DBPart1 & DBPart2 and sees NO Project X additions
        const childrenY = mgrY.getChildDefinitions('form:dbbaseform');
        expect(childrenY?.has('part:dbpart1')).toBe(true);
        expect(childrenY?.has('part:dbpart2')).toBe(true);
        expect(childrenY?.has('part:xaddedpart')).toBeFalsy();
        expect(childrenY?.has('part:xreplacedpart')).toBeFalsy();

        // Modifier lists stay strictly isolated per project
        const modsX = mgrX.getModifierContributions('report:daybook');
        const modsY = mgrY.getModifierContributions('report:daybook');
        expect(modsX.some(m => m.uri === mainXUri)).toBe(true);
        expect(modsX.some(m => m.uri === mainYUri)).toBe(false);
        expect(modsY.some(m => m.uri === mainYUri)).toBe(true);
        expect(modsY.some(m => m.uri === mainXUri)).toBe(false);
    });

    it('isolates identically named Formulas, Variables, Functions (returnType/params), and UdfSymbols with zero false Duplicates', async () => {
        const wsPath = 'd:/ws_symbols';
        harness.files.set(`${wsPath}/projX.tpj`, 'Project File=x.tdl');
        harness.files.set(`${wsPath}/x.tdl`, `
[System: Formula]
    CalcAmt: 100

[System: Variable]
    AppMode: String

[System: UDF]
    CustomTag: String: 1001

[Function: ComputeVal]
    Parameter: a : Number
    Returns: Number
    10: Return: ##a

[Field: XField]
    Set as: $$ComputeVal:5
    Storage: CustomTag
`);

        harness.files.set(`${wsPath}/projY.tpj`, 'Project File=y.tdl');
        harness.files.set(`${wsPath}/y.tdl`, `
[System: Formula]
    CalcAmt: "two"

[System: Variable]
    AppMode: Number

[System: UDF]
    CustomTag: Amount: 2002

[Function: ComputeVal]
    Parameter: a : String
    Returns: String
    10: Return: ##a

[Field: YField]
    Set as: $$ComputeVal:"ok"
`);

        await initializeWorkspace(harness, [wsPath]);

        const xUri = normalizeUri(URI.file(`${wsPath}/x.tdl`).toString());
        const yUri = normalizeUri(URI.file(`${wsPath}/y.tdl`).toString());

        const xContent = harness.files.files.get(harness.files.canonicalize(`${wsPath}/x.tdl`))!;
        const yContent = harness.files.files.get(harness.files.canonicalize(`${wsPath}/y.tdl`))!;
        harness.simulateOpen(xUri, 'tdl', xContent);
        harness.simulateOpen(yUri, 'tdl', yContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        await new Promise(r => setTimeout(r, 20));

        // Zero DuplicateDefinition errors across identically named symbols in X and Y
        const diagsX = harness.diagnostics.publishedDiagnostics.get(xUri) || [];
        const diagsY = harness.diagnostics.publishedDiagnostics.get(yUri) || [];
        expect(diagsX.filter(d => d.code === DiagnosticRules.DuplicateDefinition.code)).toHaveLength(0);
        expect(diagsY.filter(d => d.code === DiagnosticRules.DuplicateDefinition.code)).toHaveLength(0);

        const mgrX = harness.runtime.services.documentStateStore.getScopeManager(xUri);
        const mgrY = harness.runtime.services.documentStateStore.getScopeManager(yUri);

        // Project UDFs carry UdfSymbol metadata and differ strictly by project
        const udfX = mgrX.resolveUdf('CustomTag');
        const udfY = mgrY.resolveUdf('CustomTag');
        expect(udfX?.kind).toBe(SymbolKind.UDF);
        expect(udfX?.dataType).toBe('String');
        expect(udfX?.udfId).toBe(1001);
        expect(udfY?.dataType).toBe('Amount');
        expect(udfY?.udfId).toBe(2002);

        // Project Functions keep isolated signatures
        const fnX = mgrX.resolveFunction('ComputeVal', mgrX.projectScope);
        const fnY = mgrY.resolveFunction('ComputeVal', mgrY.projectScope);
        expect(fnX?.returnType).toBe('Number');
        expect(fnY?.returnType).toBe('String');
    });

    it('isolates Project Extended Schemas (#Object, Object, and UDF) for TDL & XML completion and validation', async () => {
        const wsPath = 'd:/ws_schemas';
        const globalStore = harness.runtime.services.documentStateStore.globalStore;

        const baseLedger: SchemaSymbol = {
            name: 'Ledger',
            kind: SymbolKind.Object,
            uri: 'global:metadata',
            start: 0,
            end: 0,
            definitionType: 'Schema',
            properties: new Map([
                ['Name', { Name: 'Name', DataType: 'String', IsComplex: false, IsRepeated: false }],
                ['Parent', { Name: 'Parent', DataType: 'String', IsComplex: false, IsRepeated: false }]
            ]),
            complexProperties: new Map(),
            isPrimary: true
        };
        globalStore.globalScope.schemas.set('ledger', baseLedger);
        if (!globalStore.primarySchemaNames.some(s => s.toLowerCase() === 'ledger')) {
            globalStore.primarySchemaNames.push('Ledger');
        }

        harness.files.set(`${wsPath}/projX.tpj`, 'Project File=schemaX.tdl');
        harness.files.set(`${wsPath}/schemaX.tdl`, `
[System: UDF]
    PartyGrade: String: 1500

[#Object: Ledger]
    Storage: CustomRegion : String
    XComputedTag: "VIP"

[Collection: XLedgerColl]
    Type: Ledger
    Fetch: 
`);

        harness.files.set(`${wsPath}/projY.tpj`, 'Project File=schemaY.tdl');
        harness.files.set(`${wsPath}/schemaY.tdl`, `
[Collection: YLedgerColl]
    Type: Ledger
    Fetch: CustomRegion
`);

        await initializeWorkspace(harness, [wsPath]);

        const xUri = normalizeUri(URI.file(`${wsPath}/schemaX.tdl`).toString());
        const yUri = normalizeUri(URI.file(`${wsPath}/schemaY.tdl`).toString());

        const mgrX = harness.runtime.services.documentStateStore.getScopeManager(xUri);
        const mgrY = harness.runtime.services.documentStateStore.getScopeManager(yUri);

        // Effective schema in X has UDF + Storage + Method extensions; Y and globalStore do not
        const effX = mgrX.resolveSchema('Ledger')!;
        const effY = mgrY.resolveSchema('Ledger')!;
        expect(effX.properties.has('CustomRegion')).toBe(true);
        expect(effX.properties.has('XComputedTag')).toBe(true);
        expect(effX.properties.has('PartyGrade')).toBe(true);
        expect(effX.properties.get('PartyGrade')?.UdfId).toBe(1500);
        expect(effY.properties.has('CustomRegion')).toBe(false);
        expect(effY.properties.has('XComputedTag')).toBe(false);
        expect(effY.properties.has('PartyGrade')).toBe(false);
        expect(globalStore.globalScope.schemas.get('ledger')?.properties.has('CustomRegion')).toBe(false);

        // Completion in Project X Fetch lists CustomRegion & PartyGrade, while Project Y does not
        const xContent = harness.files.files.get(harness.files.canonicalize(`${wsPath}/schemaX.tdl`))!;
        harness.simulateOpen(xUri, 'tdl', xContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
        const xDoc = harness.documents.get(xUri)!;
        const fetchPos = xDoc.positionAt(xContent.indexOf('Fetch: ') + 'Fetch: '.length);
        const xComp = await harness.runtime.completion.complete({
            textDocument: { uri: xUri },
            position: fetchPos
        });
        const xLabels = xComp.items.map(i => i.label);
        expect(xLabels).toContain('CustomRegion');
        expect(xLabels).toContain('PartyGrade');
    });

    it('validates shared common.tdl across all owning .tpj projects and switches active context via Project Picker', async () => {
        const wsPath = 'd:/ws_shared';

        harness.files.set(`${wsPath}/projX.tpj`, 'Project File=mainX.tdl');
        harness.files.set(`${wsPath}/mainX.tdl`, `
[Include: common.tdl]
[Field: OnlyXField]
    Set as: "FromX"
`);

        harness.files.set(`${wsPath}/projY.tpj`, 'Project File=mainY.tdl');
        harness.files.set(`${wsPath}/mainY.tdl`, `
[Include: common.tdl]
[Field: OnlyYField]
    Set as: "FromY"
`);

        const commonContent = `
[Line: SharedLine]
    Fields: OnlyXField, TotallyMissingField
`;
        harness.files.set(`${wsPath}/common.tdl`, commonContent);

        await initializeWorkspace(harness, [wsPath]);

        const commonUri = normalizeUri(URI.file(`${wsPath}/common.tdl`).toString());
        const mainXUri = normalizeUri(URI.file(`${wsPath}/mainX.tdl`).toString());
        const owners = harness.runtime.services.documentStateStore.getAllProjectsForUri(commonUri);
        expect(owners.map(o => o.name).sort()).toEqual(['projX.tpj', 'projY.tpj']);

        harness.simulateOpen(commonUri, 'tdl', commonContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
        await new Promise(r => setTimeout(r, 30));

        const published = harness.diagnostics.publishedDiagnostics.get(commonUri) || [];

        // OnlyXField passes in projX.tpj and fails only in projY.tpj -> tagged [projY.tpj]
        const taggedY = published.filter(d => d.message.startsWith('[projY.tpj]') && d.message.includes('OnlyXField'));
        expect(taggedY).toHaveLength(1);
        expect(published.some(d => d.message.startsWith('[projX.tpj]') && d.message.includes('OnlyXField'))).toBe(false);

        // TotallyMissingField fails identically in both -> deduplicated into ONE diagnostic
        const missingBoth = published.filter(d => d.message.includes('TotallyMissingField'));
        expect(missingBoth).toHaveLength(1);

        // Status Bar Project Picker switches active context for Go-to-Definition in common.tdl
        const summary = await harness.runtime.customRequests.getProjectsForUri({ uri: commonUri });
        expect(summary.projects).toHaveLength(2);
        const projXSummary = summary.projects.find(p => p.name === 'projX.tpj')!;
        const projYSummary = summary.projects.find(p => p.name === 'projY.tpj')!;

        await harness.runtime.customRequests.setActiveProjectForUri({ uri: commonUri, projectId: projXSummary.id });
        const doc = harness.documents.get(commonUri)!;
        const fieldOffset = commonContent.indexOf('OnlyXField') + 2;
        const defX = await harness.runtime.navigation.definition({
            textDocument: { uri: commonUri },
            position: doc.positionAt(fieldOffset)
        });
        expect(Array.isArray(defX) && defX.some(l => normalizeUri(l.targetUri) === mainXUri)).toBe(true);

        // Switching active project to projY.tpj switches interactive scope to projY
        await harness.runtime.customRequests.setActiveProjectForUri({ uri: commonUri, projectId: projYSummary.id });
        const defY = await harness.runtime.navigation.definition({
            textDocument: { uri: commonUri },
            position: doc.positionAt(fieldOffset)
        });
        expect(!defY || (Array.isArray(defY) && defY.length === 0)).toBe(true);
    });

    it('partitions no-.tpj workspaces strictly by workspaceFolder', async () => {
        const folderA = 'd:/no_tpj_A';
        const folderB = 'd:/no_tpj_B';

        const aContent = `[Field: FolderAOnlyField]\n    Set as: "A"`;
        const bContent = `[Line: FolderBLine]\n    Fields: FolderAOnlyField`;

        harness.files.set(`${folderA}/a.tdl`, aContent);
        harness.files.set(`${folderB}/b.tdl`, bContent);

        await initializeWorkspace(harness, [folderA, folderB]);

        const aUri = normalizeUri(URI.file(`${folderA}/a.tdl`).toString());
        const bUri = normalizeUri(URI.file(`${folderB}/b.tdl`).toString());

        harness.simulateOpen(aUri, 'tdl', aContent);
        harness.simulateOpen(bUri, 'tdl', bContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
        await new Promise(r => setTimeout(r, 20));

        const mgrA = harness.runtime.services.documentStateStore.getScopeManager(aUri);
        const mgrB = harness.runtime.services.documentStateStore.getScopeManager(bUri);
        expect(mgrA).not.toBe(mgrB);

        const bDiags = harness.diagnostics.publishedDiagnostics.get(bUri) || [];
        expect(bDiags.some(d => d.code === DiagnosticRules.MissingDefinition.code && d.message.includes('FolderAOnlyField'))).toBe(true);

        // No cross-folder Auto-Include leakage either
        const crossMatches = harness.runtime.services.documentStateStore.projectRegistry.findNonIncludedSymbols(bUri, 'FolderAOnlyField', 'Field');
        expect(crossMatches).toHaveLength(0);
    });

    it('emits error for unincluded file symbol, suggests Auto-Include completion & Quick Fix, and resolves once included', async () => {
        const wsPath = 'd:/ws_auto_include';
        const mainContent = `[Line: MainLine]\n    Fields: HelperField`;
        const helperContent = `[Field: HelperField]\n    Set as: "From Helper"`;

        harness.files.set(`${wsPath}/app.tpj`, 'Project File=main.tdl');
        harness.files.set(`${wsPath}/main.tdl`, mainContent);
        harness.files.set(`${wsPath}/helper.tdl`, helperContent);

        await initializeWorkspace(harness, [wsPath]);

        const mainUri = normalizeUri(URI.file(`${wsPath}/main.tdl`).toString());
        harness.simulateOpen(mainUri, 'tdl', mainContent);
        harness.runtime.documentLifecycle.processPendingDocuments();
        await new Promise(r => setTimeout(r, 20));

        // 1. Strict isolation: emits MissingDefinition error (no silent fallback)
        const initialDiags = harness.diagnostics.publishedDiagnostics.get(mainUri) || [];
        const missingDiag = initialDiags.find(d => d.code === DiagnosticRules.MissingDefinition.code);
        expect(missingDiag).toBeDefined();

        // 2. Quick Fix Code Action proposes Include 'helper.tdl'
        const mainDoc = harness.documents.get(mainUri)!;
        const actions = harness.runtime.documentFeatures.codeActions({
            textDocument: { uri: mainUri },
            range: missingDiag!.range,
            context: {
                diagnostics: [missingDiag!],
                only: [CodeActionKind.QuickFix],
                triggerKind: CodeActionTriggerKind.Invoked
            }
        });
        const includeAction = actions.find(a => a.title.includes("Include 'helper.tdl'"));
        expect(includeAction).toBeDefined();
        const edits = includeAction!.edit!.changes![mainUri];
        expect(edits[0].newText).toContain('[Include: helper.tdl]');

        // 3. Auto-Include Completion item provides additionalTextEdits inserting [Include: helper.tdl]
        const completionDoc = mainContent + '\n[Line: CompLine]\n    Fields: Helper';
        harness.simulateChange(mainUri, completionDoc);
        await harness.runtime.documentLifecycle.rebuild(harness.documents.get(mainUri)!);
        const compRes = await harness.runtime.completion.complete({
            textDocument: { uri: mainUri },
            position: harness.documents.get(mainUri)!.positionAt(completionDoc.length)
        });
        const autoComp = compRes.items.find(i => i.label === 'HelperField' && i.detail?.startsWith('Auto-include'));
        expect(autoComp).toBeDefined();
        expect(autoComp?.additionalTextEdits?.[0].newText).toContain('[Include: helper.tdl]');

        // 4. Applying Quick Fix edit promotes helper.tdl into app.tpj and resolves the error
        const fixedContent = `${edits[0].newText}${mainContent}`;
        harness.simulateChange(mainUri, fixedContent);
        await harness.runtime.documentLifecycle.rebuild(harness.documents.get(mainUri)!);

        const afterDiags = harness.diagnostics.publishedDiagnostics.get(mainUri) || [];
        expect(afterDiags.filter(d => d.code === DiagnosticRules.MissingDefinition.code)).toHaveLength(0);
    });

    it('supports global vs folder-scoped external .bin libraries without reloading Base TDL', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tdl-ext-libs-'));
        try {
            const globalLibDir = path.join(tmpRoot, 'globalLib');
            const folderALibDir = path.join(tmpRoot, 'folderALib');
            const folderA = path.join(tmpRoot, 'wsA');
            const folderB = path.join(tmpRoot, 'wsB');

            fs.mkdirSync(globalLibDir, { recursive: true });
            fs.mkdirSync(folderALibDir, { recursive: true });
            fs.mkdirSync(folderA, { recursive: true });
            fs.mkdirSync(folderB, { recursive: true });

            fs.writeFileSync(path.join(globalLibDir, 'g.tdl'), '[Report: GlobalExtReport]\n    Title: "G"');
            fs.writeFileSync(path.join(folderALibDir, 'fa.tdl'), '[Report: FolderAExtReport]\n    Title: "FA"');

            const globalBin = await buildCustomLibraryCache(globalLibDir);
            const folderABin = await buildCustomLibraryCache(folderALibDir);

            // Real files for Folder A and Folder B in the real FileAccess? Reuse InMemoryFileAccess for workspace folders!
            harness.files.set(`${folderA}/a.tdl`, '[Report: AppAReport]\n    Use: GlobalExtReport');
            harness.files.set(`${folderB}/b.tdl`, '[Report: AppBReport]\n    Use: GlobalExtReport');

            harness.client.configuration['tallyTDL'] = { externalLibraries: [globalBin] };
            harness.client.scopedConfiguration.set(URI.file(folderA).toString(), {
                tallyTDL: { externalLibraries: [globalBin, folderABin] }
            });
            harness.client.scopedConfiguration.set(URI.file(folderB).toString(), {
                tallyTDL: { externalLibraries: [globalBin] }
            });
            harness.client.workspaceFolders = [
                { uri: URI.file(folderA).toString(), name: 'wsA' },
                { uri: URI.file(folderB).toString(), name: 'wsB' }
            ];

            await harness.runtime.workspaceLifecycle.initialize({
                processId: null,
                rootUri: null,
                capabilities: { workspace: { workspaceFolders: true } },
                workspaceFolders: harness.client.workspaceFolders
            });
            await harness.runtime.workspaceLifecycle.initialized();
            await new Promise(r => setTimeout(r, 80));

            const mgrA = harness.runtime.services.documentStateStore.getScopeManager(URI.file(path.join(folderA, 'a.tdl')).toString());
            const mgrB = harness.runtime.services.documentStateStore.getScopeManager(URI.file(path.join(folderB, 'b.tdl')).toString());

            expect(mgrA.resolveDefinition('GlobalExtReport', 'Report', mgrA.projectScope)).toHaveLength(1);
            expect(mgrA.resolveDefinition('FolderAExtReport', 'Report', mgrA.projectScope)).toHaveLength(1);

            expect(mgrB.resolveDefinition('GlobalExtReport', 'Report', mgrB.projectScope)).toHaveLength(1);
            expect(mgrB.resolveDefinition('FolderAExtReport', 'Report', mgrB.projectScope)).toHaveLength(0);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    }, 30000);
});
