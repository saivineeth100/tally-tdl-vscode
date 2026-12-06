import { describe, it, expect } from 'vitest';
import * as v8 from 'v8';
import * as zlib from 'zlib';
import {
    DefinitionSymbol,
    FormulaSymbol,
    FunctionSymbol,
    SymbolInfo,
    SymbolKind,
    UdfSymbol,
    VariableSymbol
} from 'tally-tdl-shared';
import {
    compactBaseTdlCache,
    deserializeCacheBuffer,
    hydrateBaseTdlCache,
    serializeCacheBuffer,
    BaseTdlCacheInput
} from '../../semantics/cacheCodec';
import {
    BlockScope,
    DefinitionScope,
    FunctionScope,
    ModifierContribution,
    Scope,
    ScopeKind
} from '../../semantics/scopeManager/types';
import { ReferenceIndex } from '../../semantics/symbols/referenceIndex';

describe('cacheCodec', () => {
    it('round-trips Brotli, gzip, and uncompressed V8 buffers transparently', () => {
        const sample = {
            values: new Map<string, Set<string>>([['report:r1', new Set(['form:f1'])]]),
            count: 42
        };

        const brBuf = serializeCacheBuffer(sample, true);
        expect(brBuf.subarray(0, 4).toString('ascii')).toBe('TBR1');
        expect(deserializeCacheBuffer(brBuf)).toEqual(sample);

        const rawBuf = serializeCacheBuffer(sample, false);
        expect(deserializeCacheBuffer(rawBuf)).toEqual(sample);

        const gzBuf = zlib.gzipSync(v8.serialize(sample));
        expect(deserializeCacheBuffer(gzBuf)).toEqual(sample);
    });

    it('compacts and hydrates Base TDL cache losslessly without mutating input', () => {
        const reportUri = 'basetdl://base/7.0/default_tdl/src/reports/sample.tdl';
        const formUri = 'basetdl://base/7.0/default_tdl/src/forms/sample.tdl';
        const fnUri = 'basetdl://base/7.0/base_tdl/src/funcs/helper.tdl';

        const localVar: VariableSymbol = {
            name: 'LocalFlag',
            kind: SymbolKind.Variable,
            uri: reportUri,
            start: 30,
            end: 39,
            definitionType: 'Variable',
            dataType: 'Logical'
        };
        const localFormula: FormulaSymbol = {
            name: 'ShowHeader',
            kind: SymbolKind.Formula,
            uri: reportUri,
            start: 50,
            end: 60,
            definitionType: 'Formula',
            expression: 'Yes'
        };
        const reportDef: DefinitionSymbol = {
            name: 'SampleReport',
            kind: SymbolKind.Report,
            uri: reportUri,
            start: 10,
            end: 200,
            definitionType: 'Report',
            isModifier: false,
            isOptional: false
        };
        const reportScope: DefinitionScope = {
            id: 'report:samplereport',
            kind: ScopeKind.Definition,
            parent: undefined,
            childScopes: [],
            variables: new Map([['localflag', localVar]]),
            formulas: new Map([['showheader', localFormula]]),
            structuralChildren: new Map([['form', new Set(['SampleForm'])]]),
            uses: new Set(['report:templatereport']),
            range: { start: 10, end: 200 },
            uri: reportUri,
            definition: reportDef,
            objectScope: 'Ledger',
            collectionScope: 'Ledger',
            fetchedFields: new Set(['Name']),
            computedFields: new Set(['ClosingBalance'])
        };

        const formDef: DefinitionSymbol = {
            name: 'SampleForm',
            kind: SymbolKind.Form,
            uri: formUri,
            start: 5,
            end: 90,
            definitionType: 'Form',
            isModifier: false,
            isOptional: true
        };
        const formScope: DefinitionScope = {
            id: 'form:sampleform',
            kind: ScopeKind.Definition,
            parent: undefined,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            structuralChildren: new Map(),
            uses: new Set(),
            range: { start: 5, end: 90 },
            uri: formUri,
            definition: formDef
        };

        const innerBlockVar: VariableSymbol = {
            name: 'BlockCounter',
            kind: SymbolKind.Variable,
            uri: fnUri,
            start: 60,
            end: 72,
            definitionType: 'Variable',
            dataType: 'Number'
        };
        const blockScope: BlockScope = {
            id: 'block:samplefn:1',
            kind: ScopeKind.Block,
            parent: undefined,
            childScopes: [],
            variables: new Map([['blockcounter', innerBlockVar]]),
            formulas: new Map(),
            range: { start: 55, end: 85 },
            uri: fnUri
        };
        const fnDef: DefinitionSymbol = {
            name: 'SampleFn',
            kind: SymbolKind.Function,
            uri: fnUri,
            start: 1,
            end: 120,
            definitionType: 'Function',
            isModifier: false,
            isOptional: false
        };
        const fnScope: FunctionScope = {
            id: 'function:samplefn',
            kind: ScopeKind.Function,
            parent: undefined,
            childScopes: [blockScope],
            variables: new Map(),
            formulas: new Map(),
            range: { start: 1, end: 120 },
            uri: fnUri,
            definition: fnDef
        };

        const modScope: DefinitionScope = {
            id: 'modifier:report:samplereport:1',
            kind: ScopeKind.Definition,
            parent: undefined,
            childScopes: [],
            variables: new Map(),
            formulas: new Map(),
            structuralChildren: new Map(),
            uses: new Set(),
            range: { start: 210, end: 250 },
            uri: formUri
        };
        const modContribution: ModifierContribution = {
            targetDefinitionId: 'report:samplereport',
            modifierKind: '#',
            uri: formUri,
            range: { start: 210, end: 250 },
            scope: modScope,
            order: 0
        };

        const globalFn: FunctionSymbol = {
            name: 'SampleFn',
            kind: SymbolKind.Function,
            uri: fnUri,
            start: 1,
            end: 120,
            definitionType: 'Function',
            parameters: [],
            returnType: 'Number'
        };
        const globalVar: VariableSymbol = {
            name: 'GlobalVar',
            kind: SymbolKind.Variable,
            uri: reportUri,
            start: 1,
            end: 10,
            definitionType: 'Variable',
            dataType: 'String'
        };
        const globalFormula: FormulaSymbol = {
            name: 'GlobalFormula',
            kind: SymbolKind.Formula,
            uri: reportUri,
            start: 12,
            end: 24,
            definitionType: 'Formula',
            expression: '"Hello"'
        };
        const globalUdf: UdfSymbol = {
            name: 'MyBaseUdf',
            kind: SymbolKind.UDF,
            uri: reportUri,
            start: 26,
            end: 35,
            definitionType: 'UDF',
            dataType: 'String',
            udfId: 1001,
            isAggregate: false
        };
        const sysItem: SymbolInfo = {
            name: 'MyKey',
            kind: SymbolKind.Key,
            uri: formUri,
            start: 100,
            end: 110,
            definitionType: 'Key'
        };

        const unusedRefIndex = new ReferenceIndex();
        unusedRefIndex.identifierToUris.set('samplereport', new Set([reportUri]));

        const input: BaseTdlCacheInput = {
            globalScope: {
                definitions: new Map([['report', new Map([['samplereport', reportDef]])]]),
                variables: new Map([['globalvar', globalVar]]),
                formulas: new Map([['globalformula', globalFormula]]),
                functions: new Map([['samplefn', globalFn]]),
                udfs: new Map([['mybaseudf', globalUdf]]),
                systemItems: new Map([['key', new Map([['mykey', sysItem]])]]),
                referenceIndex: unusedRefIndex
            },
            childDefinitions: new Map([['report:samplereport', new Set(['form:sampleform'])]]),
            parentDefinitions: new Map([
                ['form:sampleform', new Set(['report:samplereport'])],
                ['field:orphan', new Set(['line:asymmetricparent'])]
            ]),
            useInheritance: new Map([['report:samplereport', new Set(['report:templatereport'])]]),
            inUseInheritance: new Map([['report:templatereport', new Set(['report:samplereport'])]]),
            accessNames: new Map([['part:mainpart', new Set(['part:samplepart'])]]),
            explodeOwners: new Map([['part:detailpart', new Set(['line:sampleline'])]]),
            objectExtensions: new Map([
                ['ledger', [{
                    targetObjectName: 'ledger',
                    originalObjectName: 'Ledger',
                    uri: reportUri,
                    isModifier: true,
                    modifierKind: '#',
                    storages: new Map([['customtag', {
                        Name: 'CustomTag',
                        IsComplex: false,
                        IsRepeated: false,
                        DataType: 'String',
                        IsExtension: true,
                        Uri: reportUri,
                        Start: 70,
                        End: 95
                    }]]),
                    collections: new Map(),
                    methods: new Map(),
                    variables: new Map(),
                    uses: new Set(),
                    deletedMembers: new Set()
                }]]
            ]),
            scopeIndex: new Map<string, Map<string, Scope[]>>([
                ['report', new Map([['samplereport', [reportScope]]])],
                ['form', new Map([['sampleform', [formScope]]])],
                ['function', new Map([['samplefn', [fnScope]]])]
            ]),
            modifierContributions: new Map([['report:samplereport', [modContribution]]]),
            extendedModifiers: new Map([
                ['report:samplereport', [{
                    targetDefinitionId: 'report:samplereport',
                    modifierKind: 'Option',
                    uri: reportUri,
                    range: { start: 40, end: 65 },
                    sourceDefinitionId: 'report:samplereport',
                    targetName: 'AltReport',
                    condition: '##Flag'
                }]]
            ])
        };

        const snapshot = compactBaseTdlCache(input);
        expect(snapshot.v).toBe(5);
        expect(snapshot.uris).toEqual([reportUri, formUri, fnUri]);
        // Compact extendedModifiers & objectExtensions strip redundant fields
        const snapExtMod = snapshot.extendedModifiers?.get('report:samplereport')?.[0];
        expect(snapExtMod).toEqual({ k: 'Option', u: 0, s: 40, e: 65, n: 'AltReport', c: '##Flag' });
        const snapObjExt = snapshot.objectExtensions.get('ledger')?.[0];
        expect(snapObjExt?.m).toBe(true);
        expect(snapObjExt?.c).toBeUndefined();
        expect(snapObjExt?.dm).toBeUndefined();
        // Symmetric parent edge omitted, asymmetric extra preserved
        expect(snapshot.extraParentDefinitions?.get('form:sampleform')).toBeUndefined();
        expect(snapshot.extraParentDefinitions?.get('field:orphan')).toEqual(new Set(['line:asymmetricparent']));
        // Input must remain unmutated
        expect(reportScope.uri).toBe(reportUri);
        expect(reportDef.uri).toBe(reportUri);
        expect(reportScope.structuralChildren.get('form')).toEqual(new Set(['SampleForm']));

        const encoded = serializeCacheBuffer(snapshot, true);
        const decoded = deserializeCacheBuffer(encoded);
        const hydrated = hydrateBaseTdlCache(decoded);

        expect(hydrated.referenceIndex).toBeUndefined();
        expect(hydrated.definitions.get('report')?.get('samplereport')).toEqual(reportDef);
        expect(hydrated.definitions.get('form')?.get('sampleform')).toEqual(formDef);
        expect(hydrated.baseParentDefinitions.get('form:sampleform')).toEqual(new Set(['report:samplereport']));
        expect(hydrated.baseParentDefinitions.get('field:orphan')).toEqual(new Set(['line:asymmetricparent']));

        const hydratedReport = hydrated.baseScopeIndex.get('report')?.get('samplereport')?.[0] as DefinitionScope;
        expect(hydratedReport.uri).toBe(reportUri);
        expect(hydratedReport.definition?.uri).toBe(reportUri);
        expect(hydratedReport.range).toEqual({ start: 10, end: 200 });
        expect(hydratedReport.objectScope).toBe('Ledger');
        expect(hydratedReport.collectionScope).toBe('Ledger');
        expect(hydratedReport.fetchedFields).toEqual(new Set(['Name']));
        expect(hydratedReport.computedFields).toEqual(new Set(['ClosingBalance']));
        expect(hydratedReport.uses).toEqual(new Set(['report:templatereport']));
        expect(hydratedReport.variables.get('localflag')).toEqual(localVar);
        expect(hydratedReport.formulas.get('showheader')).toEqual(localFormula);

        const hydratedForm = hydrated.baseScopeIndex.get('form')?.get('sampleform')?.[0] as DefinitionScope;
        expect(hydratedForm.definition?.isOptional).toBe(true);
        expect(hydratedForm.definition?.isModifier).toBe(false);
        expect(hydratedForm.variables.size).toBe(0);
        expect(hydratedForm.formulas.size).toBe(0);
        expect(hydratedForm.uses.size).toBe(0);
        expect(hydratedForm.childScopes).toEqual([]);

        const hydratedFn = hydrated.baseScopeIndex.get('function')?.get('samplefn')?.[0] as FunctionScope;
        expect(hydratedFn.childScopes).toHaveLength(1);
        expect(hydratedFn.childScopes[0].uri).toBe(fnUri);
        expect(hydratedFn.childScopes[0].variables.get('blockcounter')).toEqual(innerBlockVar);

        expect(hydrated.functions.get('samplefn')).toEqual(globalFn);
        expect(hydrated.variables.get('globalvar')).toEqual(globalVar);
        expect(hydrated.formulas.get('globalformula')).toEqual(globalFormula);
        expect(hydrated.udfs.get('mybaseudf')).toEqual(globalUdf);
        expect(hydrated.systemItems.get('key')?.get('mykey')).toEqual(sysItem);
        expect(hydrated.baseModifierContributions.get('report:samplereport')?.[0].uri).toBe(formUri);
        expect(hydrated.baseAccessNames.get('part:mainpart')).toEqual(new Set(['part:samplepart']));
        expect(hydrated.baseExplodeOwners.get('part:detailpart')).toEqual(new Set(['line:sampleline']));
        const hydratedObjExt = hydrated.baseObjectExtensions.get('ledger')?.[0];
        expect(hydratedObjExt?.uri).toBe(reportUri);
        expect(hydratedObjExt?.originalObjectName).toBe('Ledger');
        expect(hydratedObjExt?.storages.get('customtag')?.Uri).toBe(reportUri);
        expect(hydratedObjExt?.collections.size).toBe(0);
        const hydratedExtMod = hydrated.baseExtendedModifiers.get('report:samplereport')?.[0];
        expect(hydratedExtMod?.targetDefinitionId).toBe('report:samplereport');
        expect(hydratedExtMod?.targetName).toBe('AltReport');
        expect(hydratedExtMod?.condition).toBe('##Flag');
    });

    it('rejects unsupported legacy cache payloads (v2, v3, v4)', () => {
        for (const oldVersion of [2, 3, 4]) {
            const legacyPayload = {
                v: oldVersion,
                childDefinitions: new Map(),
                useInheritance: new Map(),
                inUseInheritance: new Map(),
                scopeIndex: new Map(),
                modifierContributions: new Map(),
                globalScope: {}
            };

            expect(() => hydrateBaseTdlCache(legacyPayload)).toThrow(/Unsupported Base TDL cache format version/);
        }
    });
});
