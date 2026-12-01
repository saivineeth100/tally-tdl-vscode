/**
 * Shared, strictly-typed factory and harness helpers for server tests.
 * Eliminates ad-hoc `as any` casts and repetitive mock setup across test files.
 */
import {
    ActionSymbol,
    AttributeSymbol,
    DefinitionSymbol,
    FormulaSymbol,
    FunctionSymbol,
    SymbolKind,
    TDLParameter,
    VariableSymbol
} from 'tally-tdl-shared';
import { ServerTestHarness } from './serverTestHarness';
import { populateMetadata } from '../test-setup';
import { Position } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';

const DEFAULT_PARAMETER: TDLParameter = {
    IsConstant: false,
    IsMandatory: false,
    IsList: false,
    IsVariableArgument: false,
    DimensionExpression: false
};

/**
 * Builds a complete, strictly-typed TDLParameter with sensible defaults.
 */
export function createParameter(overrides: Partial<TDLParameter> = {}): TDLParameter {
    return { ...DEFAULT_PARAMETER, ...overrides };
}

/**
 * Builds a complete, strictly-typed AttributeSymbol.
 */
export function createAttributeSymbol(
    name: string,
    parameters: Partial<TDLParameter>[] = [],
    overrides: Partial<Omit<AttributeSymbol, 'name' | 'parameters'>> = {}
): AttributeSymbol {
    return {
        name,
        kind: SymbolKind.Unknown,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        definitionType: 'Attribute',
        isDiscrete: false,
        ...overrides,
        parameters: parameters.map(p => createParameter(p))
    };
}

/**
 * Builds a complete, strictly-typed DefinitionSymbol.
 */
export function createDefinitionSymbol(
    name: string,
    definitionType: string,
    kind: SymbolKind,
    overrides: Partial<Omit<DefinitionSymbol, 'name' | 'definitionType' | 'kind'>> = {}
): DefinitionSymbol {
    return {
        name,
        definitionType,
        kind,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        ...overrides
    };
}

/**
 * Builds a complete, strictly-typed FunctionSymbol.
 */
export function createFunctionSymbol(
    name: string,
    parameters: Partial<TDLParameter>[] = [],
    overrides: Partial<Omit<FunctionSymbol, 'name' | 'parameters'>> = {}
): FunctionSymbol {
    return {
        name,
        kind: SymbolKind.Function,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        definitionType: 'Function',
        ...overrides,
        parameters: parameters.map(p => createParameter(p))
    };
}

/**
 * Builds a complete, strictly-typed ActionSymbol.
 */
export function createActionSymbol(
    name: string,
    parameters: Partial<TDLParameter>[] = [],
    overrides: Partial<Omit<ActionSymbol, 'name' | 'parameters'>> = {}
): ActionSymbol {
    const typedParams = parameters.map(p => createParameter(p));
    const mandatoryCount = typedParams.filter(p => p.IsMandatory).length;
    return {
        name,
        kind: SymbolKind.Object,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        definitionType: 'Action',
        totalParameters: typedParams.length,
        totalMandatoryParameters: mandatoryCount,
        ...overrides,
        parameters: typedParams
    };
}

/**
 * Builds a complete, strictly-typed VariableSymbol.
 */
export function createVariableSymbol(
    name: string,
    overrides: Partial<Omit<VariableSymbol, 'name'>> = {}
): VariableSymbol {
    return {
        name,
        kind: SymbolKind.Variable,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        definitionType: 'Variable',
        ...overrides
    };
}

/**
 * Builds a complete, strictly-typed FormulaSymbol.
 */
export function createFormulaSymbol(
    name: string,
    overrides: Partial<Omit<FormulaSymbol, 'name'>> = {}
): FormulaSymbol {
    return {
        name,
        kind: SymbolKind.Formula,
        uri: 'global:metadata',
        start: 0,
        end: 0,
        definitionType: 'Formula',
        ...overrides
    };
}

export interface CursorHarnessSetup {
    harness: ServerTestHarness;
    targetUri: string;
    offset: number;
    position: Position;
    document: TextDocument;
}

/**
 * Creates a ServerTestHarness with optional metadata populated and opens all provided files.
 * Exactly one file may contain a `|` cursor marker, which is stripped before opening.
 */
export function setupHarnessWithCursor(
    files: Record<string, string>,
    options: { withMetadata?: boolean; languageId?: string } = {}
): CursorHarnessSetup {
    const harness = new ServerTestHarness();
    if (options.withMetadata !== false) {
        populateMetadata(harness);
    }

    let targetUri = '';
    let offset = -1;
    let targetDoc: TextDocument | undefined;

    for (const [uri, rawContent] of Object.entries(files)) {
        const cursorIdx = rawContent.indexOf('|');
        const cleanContent = cursorIdx !== -1 ? rawContent.replace('|', '') : rawContent;
        const langId =
            options.languageId ??
            (uri.toLowerCase().endsWith('.xml') || uri.toLowerCase().endsWith('.tdlxml') ? 'xml' : 'tdl');

        const fsPath = uri.replace(/^file:\/\/\//, '');
        const canonicalPath = harness.files.canonicalize(fsPath);
        harness.files.files.set(canonicalPath, cleanContent);

        const doc = harness.simulateOpen(uri, langId, cleanContent);
        harness.runtime.documentLifecycle.processPendingDocuments();

        if (cursorIdx !== -1) {
            targetUri = uri;
            offset = cursorIdx;
            targetDoc = doc;
        }
    }

    if (!targetDoc) {
        const firstUri = Object.keys(files)[0];
        targetUri = firstUri;
        offset = 0;
        targetDoc = harness.documents.get(firstUri)!;
    }

    return {
        harness,
        targetUri,
        offset,
        position: targetDoc.positionAt(offset),
        document: targetDoc
    };
}
