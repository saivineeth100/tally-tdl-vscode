import {
    SourceFile,
    SyntaxKind,
    IdentifierNode,
    StatementNode,
    BlockStatementNode,
    ForNode,
    IfNode,
    LiteralNode,
    InUseDirectiveNode,
    ComplexMethodReferenceNode,
    MethodReferenceNode
} from '../../core/ast/ast';
import {
    SymbolKind,
    VariableSymbol,
    DefinitionSymbol,
    FormulaSymbol,
    FunctionSymbol,
    UdfSymbol,
    SchemaSymbol,
    TDLParameter,
    TDLSchemaProperty
} from 'tally-tdl-shared';
import { Scope, ScopeKind, ObjectExtensionContribution, LocalContextOverride, ExtendedModifierContributor, definitionTypeToSymbolKind } from './types';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { resolveModifierChain } from '../../utils/modifierUtils';
import { STRUCTURAL_DEFINITION_TYPES } from '../../validation/validationUtils';
import { normalizeUri } from '../../utils/uri';

export interface IScopeManager {
    globalScope: import('./types').GlobalScope;
    projectScope: import('./types').ProjectScope;
    fileMap: Map<string, Scope>;
    parentDefinitions: Map<string, Set<string>>;
    childDefinitions: Map<string, Set<string>>;
    useInheritance: Map<string, Set<string>>;
    inUseInheritance: Map<string, Set<string>>;
    includedFiles: Set<string>;
    nameIndex: Map<string, DefinitionSymbol[]>;
    accessNames?: Map<string, Set<string>>;
    explodeOwners?: Map<string, Set<string>>;

    createFileScope(id: string, parent: import('./types').ProjectScope, range: import('./types').OffsetRange, uri: string): import('./types').FileScope;
    createDefinitionScope(id: string, parent: Scope, range: import('./types').OffsetRange, uri: string): import('./types').DefinitionScope;
    createFunctionScope(id: string, parent: Scope, range: import('./types').OffsetRange, uri: string): import('./types').FunctionScope;
    createBlockScope(id: string, parent: Scope, range: import('./types').OffsetRange, uri: string): import('./types').BlockScope;
    removeFileScope(uri: string, onlyIfTracked?: boolean): void;
    findDefinitionScope(id: string): Scope | undefined;
    registerModifierContribution?(contribution: import('./types').ModifierContribution): void;
    registerExtendedModifierContributor?(contributor: ExtendedModifierContributor): void;
    registerReinitializedDefinition?(defId: string, uri: string): void;
    scopeVersion?: number;
    registerStructuralRemoval?(uri: string, parentDefId: string, childDefId: string): void;
    registerAccessName?(uri: string, defTypeNorm: string, accessName: string, defId: string): void;
    registerExplodeOwner?(uri: string, partName: string, lineDefId: string): void;
    registerProjectVariable?(symbol: VariableSymbol, uri: string): void;
    registerProjectFormula?(symbol: FormulaSymbol, uri: string): void;
    registerProjectFunction?(symbol: FunctionSymbol, uri: string): void;
    registerProjectUdf?(symbol: UdfSymbol, uri: string): void;
    registerProjectSystemItem?(subType: string, symbol: import('tally-tdl-shared').SymbolInfo, uri: string): void;
    registerProjectSchema?(schema: SchemaSymbol, uri: string): void;
    registerObjectExtension?(ext: ObjectExtensionContribution, uri: string): void;
    recordGraphContribution?: (
        uri: string,
        type: 'parentDef' | 'childDef' | 'useInherit' | 'inUseInherit' | 'include' | 'modifier' | 'accessName' | 'explodeOwner',
        key1: string,
        key2?: string
    ) => void;
    indexScope(scope: Scope): void;
    getCanonicalTypeName(normalizedType: string): string;
    getCanonicalAttributeName(normalizedAttributeName: string): string | undefined;
    normalizeScopeId(id: string): string;
}

function getExprText(node: any, sourceText: string): string {
    if (!node) return '';
    if (node.kind === SyntaxKind.Identifier) return (node as IdentifierNode).text || '';
    if (node.kind === SyntaxKind.Literal) {
        const lit = node as LiteralNode;
        return lit.value !== undefined ? String(lit.value) : (lit.token?.Text || '');
    }
    if (typeof node.start === 'number' && typeof node.end === 'number' && sourceText) {
        return sourceText.substring(node.start, node.end).trim();
    }
    return '';
}

function stripQuotes(text: string): string {
    return text.replace(/^["']|["']$/g, '').trim();
}

function splitColonSlots(values: any[], sourceText: string): any[][] {
    if (!values || values.length === 0) return [];
    const slots: any[][] = [[]];
    for (let i = 0; i < values.length; i++) {
        if (i > 0 && sourceText) {
            const prev = values[i - 1];
            const curr = values[i];
            if (prev?.end !== undefined && curr?.start !== undefined) {
                const between = sourceText.substring(prev.end, curr.start);
                if (between.includes(':')) {
                    slots.push([]);
                }
            }
        }
        slots[slots.length - 1].push(values[i]);
    }
    return slots;
}

const MENU_REPORT_ACTIONS = new Set([
    'display', 'alter', 'create', 'execute', 'print', 'export',
    'displayex', 'alterex', 'createex', 'displaycollection',
    'exportreport', 'printreport', 'mailreport'
]);

function extractObjectExPath(node: any, sourceText: string): string | undefined {
    if (!node) return undefined;
    if (node instanceof ComplexMethodReferenceNode) {
        const primary = node.primaryObject?.type?.text?.trim();
        if (!primary) return undefined;
        const steps = (node.pathSpecs || []).map(p => p.collectionName?.text).filter(Boolean);
        if (node.methodName?.text) {
            steps.push(node.methodName.text);
        }
        return steps.length > 0 ? `${primary}.${steps.join('.')}` : primary;
    }
    if (node instanceof MethodReferenceNode) {
        const steps = (node.pathSpecs || []).map(p => p.collectionName?.text).filter(Boolean);
        if (node.methodName?.text) steps.push(node.methodName.text);
        const path = steps.join('.');
        return node.objectName?.text ? `${node.objectName.text}${path ? '.' + path : ''}` : path || undefined;
    }
    const raw = getExprText(node, sourceText);
    const parenMatch = raw.match(/^\(\s*([^,)]+)[^)]*\)(?:\.(.*))?$/);
    if (parenMatch) {
        const primary = stripQuotes(parenMatch[1]);
        const rest = parenMatch[2]?.trim().replace(/\.$/, '');
        return rest ? `${primary}.${rest}` : primary;
    }
    return stripQuotes(raw) || undefined;
}

function applyContextAttributeToTarget(
    target: import('./types').DefinitionScope | import('./types').FunctionScope | LocalContextOverride,
    attrNameLower: string,
    values: any[],
    sourceText: string,
    ownerTypeLower: string,
    manager: IScopeManager,
    uri: string,
    defScope: Scope,
    ownDefId: string,
    targetParentId: string,
    isLocalOverride: boolean
): boolean {
    if (!values || values.length === 0) return false;
    const defOrOverride = ('kind' in target && target.kind === ScopeKind.Function) ? undefined : target;

    if (attrNameLower === 'accessname') {
        if (ownerTypeLower === 'part' || ownerTypeLower === 'line') {
            const accessVal = stripQuotes(getExprText(values[0], sourceText));
            if (accessVal && !accessVal.startsWith('$') && !accessVal.startsWith('@') && !accessVal.startsWith('#')) {
                if (defOrOverride) defOrOverride.accessName = accessVal;
                if (!isLocalOverride) {
                    manager.registerAccessName?.(uri, ownerTypeLower, accessVal, targetParentId);
                }
            }
        }
        return true;
    }

    if (attrNameLower === 'collection' || attrNameLower === 'collections') {
        if (values[0].kind === SyntaxKind.Identifier) {
            target.collectionScope = (values[0] as IdentifierNode).text;
        }
        return true;
    }

    if (attrNameLower === 'type') {
        if (ownerTypeLower === 'collection') {
            const primaryOrSub = stripQuotes(getExprText(values[0], sourceText));
            if (primaryOrSub) {
                target.objectScope = primaryOrSub;
            }
            if (values.length >= 2) {
                const textBetween = sourceText.substring(values[0].end, values[1].start);
                if (textBetween.includes(':')) {
                    const parentObj = stripQuotes(getExprText(values[1], sourceText));
                    if (parentObj && defOrOverride) {
                        defOrOverride.parentObjectScope = parentObj;
                    }
                }
            }
        }
        return true;
    }

    if (attrNameLower === 'object' || attrNameLower === 'objects') {
        if (values[0] instanceof ComplexMethodReferenceNode || /^\(\s*[^,)]+/.test(getExprText(values[0], sourceText))) {
            const exPath = extractObjectExPath(values[0], sourceText);
            if (exPath && defOrOverride) defOrOverride.objectExScope = exPath;
        } else {
            const objText = stripQuotes(getExprText(values[0], sourceText));
            if (objText) target.objectScope = objText;
        }
        return true;
    }

    if (attrNameLower === 'objectex' || attrNameLower === 'alterobjectex') {
        const exPath = extractObjectExPath(values[0], sourceText);
        if (exPath && defOrOverride) {
            defOrOverride.objectExScope = exPath;
        }
        return true;
    }

    if (attrNameLower === 'targetobject' || attrNameLower === 'targetobjectex') {
        const tgtObj = stripQuotes(getExprText(values[0], sourceText));
        if (tgtObj && defOrOverride) {
            defOrOverride.targetObjectScope = tgtObj;
        }
        return true;
    }

    if (attrNameLower === 'table' || attrNameLower === 'tables') {
        const tblName = stripQuotes(getExprText(values[0], sourceText));
        if (tblName && defOrOverride) {
            defOrOverride.tableCollection = tblName;
        }
        return true;
    }

    if (attrNameLower === 'storage') {
        const storageName = stripQuotes(getExprText(values[0], sourceText));
        if (storageName && defOrOverride) {
            defOrOverride.storageName = storageName;
        }
        return true;
    }

    if (attrNameLower === 'repeat') {
        if (ownerTypeLower === 'part' && values[0].kind === SyntaxKind.Identifier) {
            const lineName = (values[0] as IdentifierNode).text;
            registerStructuralChildEdge(manager, uri, targetParentId, defScope, ownDefId, 'line', lineName);
            if (values.length >= 2 && defOrOverride) {
                const collName = stripQuotes(getExprText(values[1], sourceText));
                if (collName) {
                    if (!defOrOverride.repeatBindings) defOrOverride.repeatBindings = new Map<string, string>();
                    defOrOverride.repeatBindings.set(normalizeTypeName(lineName), collName);
                }
            }
        } else if (ownerTypeLower === 'line' && values[0].kind === SyntaxKind.Identifier) {
            const fieldName = (values[0] as IdentifierNode).text;
            registerStructuralChildEdge(manager, uri, targetParentId, defScope, ownDefId, 'field', fieldName);
            if (values.length >= 2 && defOrOverride) {
                const collName = stripQuotes(getExprText(values[1], sourceText));
                if (collName) {
                    if (!defOrOverride.repeatBindings) defOrOverride.repeatBindings = new Map<string, string>();
                    defOrOverride.repeatBindings.set(normalizeTypeName(fieldName), collName);
                }
            }
        }
        return true;
    }

    if (attrNameLower === 'explode' || attrNameLower === 'explosions') {
        if (ownerTypeLower === 'line' && values[0].kind === SyntaxKind.Identifier) {
            const partName = (values[0] as IdentifierNode).text;
            registerStructuralChildEdge(manager, uri, targetParentId, defScope, ownDefId, 'part', partName);
            if ('kind' in target && target.kind === ScopeKind.Definition) {
                if (!target.explodeTargets) target.explodeTargets = [];
                const normPartId = manager.normalizeScopeId(`part:${partName}`);
                if (!target.explodeTargets.includes(normPartId)) {
                    target.explodeTargets.push(normPartId);
                }
            }
            if (!isLocalOverride) {
                manager.registerExplodeOwner?.(uri, partName, targetParentId);
            }
        }
        return true;
    }

    if (attrNameLower === 'sourcecollection' && 'kind' in target && target.kind === ScopeKind.Definition) {
        if (!target.sourceCollections) target.sourceCollections = [];
        for (const v of values) {
            const srcColl = stripQuotes(getExprText(v, sourceText));
            if (srcColl && !target.sourceCollections.includes(srcColl)) {
                target.sourceCollections.push(srcColl);
            }
        }
        return true;
    }

    if (attrNameLower === 'walk' && 'kind' in target && target.kind === ScopeKind.Definition) {
        if (!target.walkPaths) target.walkPaths = [];
        for (const v of values) {
            const walkPath = stripQuotes(getExprText(v, sourceText));
            if (walkPath && !target.walkPaths.includes(walkPath)) {
                target.walkPaths.push(walkPath);
            }
        }
        return true;
    }

    if (attrNameLower === 'walkex' && 'kind' in target && target.kind === ScopeKind.Definition) {
        if (!target.walkExCollections) target.walkExCollections = [];
        const walkExColl = stripQuotes(getExprText(values[0], sourceText));
        if (walkExColl && !target.walkExCollections.includes(walkExColl)) {
            target.walkExCollections.push(walkExColl);
        }
        return true;
    }

    return false;
}

function registerStructuralChildEdge(
    manager: IScopeManager,
    uri: string,
    parentId: string,
    defScope: Scope,
    ownDefId: string,
    childType: string,
    childName: string
): void {
    const childId = manager.normalizeScopeId(`${childType}:${childName}`);

    let parents = manager.parentDefinitions.get(childId);
    if (!parents) {
        parents = new Set<string>();
        manager.parentDefinitions.set(childId, parents);
    }
    parents.add(parentId);
    manager.recordGraphContribution?.(uri, 'parentDef', childId, parentId);

    let children = manager.childDefinitions.get(parentId);
    if (!children) {
        children = new Set<string>();
        manager.childDefinitions.set(parentId, children);
    }
    children.add(childId);

    if (defScope.kind === ScopeKind.Definition && parentId === ownDefId) {
        let localStructChildren = defScope.structuralChildren.get(childType);
        if (!localStructChildren) {
            localStructChildren = new Set<string>();
            defScope.structuralChildren.set(childType, localStructChildren);
        }
        localStructChildren.add(childName);
    }
    manager.recordGraphContribution?.(uri, 'childDef', parentId, childId);
}

export function buildFileScope(
    manager: IScopeManager,
    uri: string,
    sourceFile: SourceFile,
    doc?: import('vscode-languageserver-textdocument').TextDocument,
    parentScope?: Scope
): Scope {
    uri = normalizeUri(uri);
    manager.removeFileScope(uri, true);

    const actualParent = parentScope || manager.projectScope;
    const fileScope = manager.createFileScope(
        `file:${uri}`,
        actualParent as import('./types').ProjectScope,
        { start: 0, end: Number.MAX_SAFE_INTEGER },
        uri
    );
    manager.fileMap.set(uri, fileScope);

    for (const def of sourceFile.definitions) {
        if (def.type?.text?.toLowerCase() === 'include' && def.name?.text) {
            const includedFile = def.name.text.replace(/^["']|["']$/g, '');
            manager.includedFiles.add(includedFile);
            manager.recordGraphContribution?.(uri, 'include', includedFile);
        }

        const rawDefTypeLower = normalizeTypeName(def.type?.text || '');
        const defTypeLower = manager.getCanonicalTypeName(rawDefTypeLower);
        const defName = def.name ? def.name.text : 'anonymous';
        const defId = `${def.type?.text || 'Def'}:${defName}`;
        const isFunction = defTypeLower === 'function';
        const isObject = defTypeLower === 'object';
        const modifierChar = (def.modifier?.Text ?? (def.modifier as any)?.text) as ('#' | '!' | '*' | undefined);

        let defScope: Scope;
        if (modifierChar === '*') {
            // [*] Reinitialize: replaces base definition within this project only
            manager.registerReinitializedDefinition?.(defId, uri);
            manager.registerExtendedModifierContributor?.({
                targetDefinitionId: defId,
                modifierKind: '*',
                uri,
                range: { start: def.start, end: def.end },
                sourceDefinitionId: defId
            });
            defScope = isFunction
                ? manager.createFunctionScope(defId, fileScope, { start: def.start, end: def.end }, uri)
                : manager.createDefinitionScope(defId, fileScope, { start: def.start, end: def.end }, uri);
        } else if (modifierChar && modifierChar !== '!') {
            // [#] Modifier: extend existing definition from current file, current project, or Global Scope
            const existing =
                fileScope.childScopes.find(c => c.id.toLowerCase() === defId.toLowerCase()) ||
                manager.findDefinitionScope(defId);

            if (existing) {
                defScope = isFunction
                    ? manager.createFunctionScope(`modifier:${defId}:${def.start}`, fileScope, { start: def.start, end: def.end }, uri)
                    : manager.createDefinitionScope(`modifier:${defId}:${def.start}`, fileScope, { start: def.start, end: def.end }, uri);
                manager.registerModifierContribution?.({
                    targetDefinitionId: defId,
                    modifierKind: modifierChar,
                    uri,
                    range: { start: def.start, end: def.end },
                    scope: defScope,
                    order: def.start
                });
            } else {
                defScope = isFunction
                    ? manager.createFunctionScope(defId, fileScope, { start: def.start, end: def.end }, uri)
                    : manager.createDefinitionScope(defId, fileScope, { start: def.start, end: def.end }, uri);
            }
        } else {
            defScope = isFunction
                ? manager.createFunctionScope(defId, fileScope, { start: def.start, end: def.end }, uri)
                : manager.createDefinitionScope(defId, fileScope, { start: def.start, end: def.end }, uri);
        }

        const defSymbol: DefinitionSymbol = {
            name: def.name?.text || '',
            kind: definitionTypeToSymbolKind(def.type?.text || '', manager),
            uri,
            start: def.start,
            end: def.end,
            definitionType: def.type?.text || '',
            isModifier: !!modifierChar && modifierChar !== '!',
            isOptional: modifierChar === '!',
            range: doc ? { start: doc.positionAt(def.start), end: doc.positionAt(def.end) } : undefined,
            selectionRange: doc && def.name ? { start: doc.positionAt(def.name.start), end: doc.positionAt(def.name.end) } : undefined
        };

        if (defScope.kind === ScopeKind.Definition || defScope.kind === ScopeKind.Function) {
            defScope.definition = defSymbol;
            if (defSymbol.name) {
                const nameKey = normalizeTypeName(defSymbol.name);
                let arr = manager.nameIndex.get(nameKey);
                if (!arr) {
                    arr = [];
                    manager.nameIndex.set(nameKey, arr);
                }
                arr.push(defSymbol);
            }
        }

        // Process definition-level directives (<InUse: ...>) once per definition
        for (const dir of def.directives || []) {
            if (dir.kind === SyntaxKind.InUseDirective) {
                const inUseDir = dir as InUseDirectiveNode;
                for (const target of inUseDir.targets) {
                    const inheritType = target.typeName || def.type?.text || 'Def';
                    const inheritName = target.defName;
                    if (inheritName) {
                        const parentDefId = manager.normalizeScopeId(`${inheritType}:${inheritName}`);
                        let uses = manager.inUseInheritance.get(manager.normalizeScopeId(defId));
                        if (!uses) {
                            uses = new Set<string>();
                            manager.inUseInheritance.set(manager.normalizeScopeId(defId), uses);
                        }
                        uses.add(parentDefId);
                        manager.recordGraphContribution?.(uri, 'inUseInherit', manager.normalizeScopeId(defId), parentDefId);
                    }
                }
            }
        }

        // Prepare collectors for [Function: ...] and [Object: ...] / [#Object: ...]
        const fnParams: TDLParameter[] = [];
        let fnReturnType: string | undefined;
        const objectExt: ObjectExtensionContribution | undefined =
            isObject && def.name?.text
                ? {
                      targetObjectName: normalizeTypeName(def.name.text),
                      originalObjectName: def.name.text,
                      uri,
                      isModifier: !!modifierChar && modifierChar !== '!',
                      modifierKind: modifierChar,
                      storages: new Map(),
                      collections: new Map(),
                      methods: new Map(),
                      variables: new Map(),
                      uses: new Set(),
                      deletedMembers: new Set()
                  }
                : undefined;

        const deferredModifierAttributes: any[] = [];

        // PASS 1: Regular attributes
        for (const attr of def.attributes || []) {
            const attrNameLower = attr.name.text.toLowerCase().replace(/\s+/g, '');
            if (['add', 'replace', 'delete', 'change', 'local'].includes(attrNameLower)) {
                deferredModifierAttributes.push(attr);
                continue;
            }

            const targetType = manager.getCanonicalAttributeName(attrNameLower);
            if (targetType) {
                const valueNodes = (attrNameLower === 'subform' || attrNameLower === 'subforms')
                    ? attr.value.slice(0, 1)
                    : attr.value;
                for (const val of valueNodes) {
                    if (val.kind === SyntaxKind.Identifier) {
                        registerStructuralChildEdge(
                            manager,
                            uri,
                            manager.normalizeScopeId(defId),
                            defScope,
                            manager.normalizeScopeId(defId),
                            targetType,
                            (val as IdentifierNode).text
                        );
                    }
                }
            }

            // Track Menu -> Report / Menu -> Menu routing edges via Item / Key Item
            if (defTypeLower === 'menu' && (attrNameLower === 'item' || attrNameLower === 'keyitem')) {
                const slots = splitColonSlots(attr.value, sourceFile.text);
                const actionSlotIdx = attrNameLower === 'keyitem' ? 2 : 1;
                const actionNode = slots[actionSlotIdx]?.[0];
                const targetNode = slots[actionSlotIdx + 1]?.[0];
                if (actionNode && targetNode) {
                    const actionNorm = normalizeTypeName(getExprText(actionNode, sourceFile.text));
                    const targetName = stripQuotes(getExprText(targetNode, sourceFile.text));
                    if (targetName && targetNode.kind === SyntaxKind.Identifier) {
                        if (actionNorm === 'menu') {
                            registerStructuralChildEdge(manager, uri, manager.normalizeScopeId(defId), defScope, manager.normalizeScopeId(defId), 'menu', targetName);
                        } else if (MENU_REPORT_ACTIONS.has(actionNorm)) {
                            registerStructuralChildEdge(manager, uri, manager.normalizeScopeId(defId), defScope, manager.normalizeScopeId(defId), 'report', targetName);
                        }
                    }
                }
            }

            // Track Option / Switch conditional child definitions (same type as enclosing definition)
            if ((attrNameLower === 'option' || attrNameLower === 'switch') && def.type?.text) {
                const targetVal = attrNameLower === 'switch' ? attr.value[1] : attr.value[0];
                if (targetVal?.kind === SyntaxKind.Identifier) {
                    const parentTypeNorm = manager.getCanonicalTypeName?.(normalizeTypeName(def.type.text)) || normalizeTypeName(def.type.text);
                    const normDefId = manager.normalizeScopeId(defId);
                    const childName = (targetVal as IdentifierNode).text;
                    registerStructuralChildEdge(
                        manager,
                        uri,
                        normDefId,
                        defScope,
                        normDefId,
                        parentTypeNorm,
                        childName
                    );
                    const condNode = attrNameLower === 'switch' ? attr.value[2] : attr.value[1];
                    const condText = condNode ? getExprText(condNode, sourceFile.text) : undefined;
                    const variantKind: 'Option' | 'Switch' = attrNameLower === 'switch' ? 'Switch' : 'Option';
                    const childId = manager.normalizeScopeId(`${parentTypeNorm}:${childName}`);
                    manager.registerExtendedModifierContributor?.({
                        targetDefinitionId: normDefId,
                        modifierKind: variantKind,
                        uri,
                        range: { start: attr.start, end: attr.end },
                        condition: condText,
                        sourceDefinitionId: normDefId,
                        targetName: childName
                    });
                    manager.registerExtendedModifierContributor?.({
                        targetDefinitionId: childId,
                        modifierKind: variantKind,
                        uri,
                        range: { start: attr.start, end: attr.end },
                        condition: condText,
                        sourceDefinitionId: defId,
                        targetName: childName
                    });
                }
            }

            // Track 'Use' inheritance
            if (attrNameLower === 'use') {
                if (attr.value.length > 0 && attr.value[0].kind === SyntaxKind.Identifier) {
                    for (const val of attr.value) {
                        if (val.kind === SyntaxKind.Identifier) {
                            const useName = (val as IdentifierNode).text;
                            const parentDefId = manager.normalizeScopeId(`${def.type?.text || 'Def'}:${useName}`);

                            let uses = manager.useInheritance.get(manager.normalizeScopeId(defId));
                            if (!uses) {
                                uses = new Set<string>();
                                manager.useInheritance.set(manager.normalizeScopeId(defId), uses);
                            }
                            uses.add(parentDefId);
                            if (defScope.kind === ScopeKind.Definition) {
                                defScope.uses.add(parentDefId);
                            }
                            if (objectExt) {
                                objectExt.uses.add(normalizeTypeName(useName));
                            }
                            manager.recordGraphContribution?.(uri, 'useInherit', manager.normalizeScopeId(defId), parentDefId);
                        }
                    }
                }
            }

            if (attrNameLower === 'collection' && isObject && objectExt && attr.value.length >= 2) {
                const collName = getExprText(attr.value[0], sourceFile.text).replace(/^["']|["']$/g, '');
                const targetObj = getExprText(attr.value[1], sourceFile.text).replace(/^["']|["']$/g, '');
                if (collName && targetObj) {
                    objectExt.collections.set(normalizeTypeName(collName), {
                        targetObject: targetObj,
                        prop: {
                            Name: collName,
                            IsComplex: true,
                            IsRepeated: true,
                            ObjectName: targetObj,
                            IsExtension: true,
                            Uri: uri,
                            Start: attr.start,
                            End: attr.end
                        }
                    });
                }
            } else if (attrNameLower === 'storage' && isObject && objectExt && attr.value.length >= 1) {
                const storageName = getExprText(attr.value[0], sourceFile.text).replace(/^["']|["']$/g, '');
                const dataType = attr.value.length >= 2 ? getExprText(attr.value[1], sourceFile.text).replace(/^["']|["']$/g, '') : 'String';
                if (storageName) {
                    objectExt.storages.set(normalizeTypeName(storageName), {
                        Name: storageName,
                        IsComplex: normalizeTypeName(dataType) === 'aggregate',
                        IsRepeated: false,
                        DataType: dataType || 'String',
                        IsExtension: true,
                        Uri: uri,
                        Start: attr.start,
                        End: attr.end
                    });
                }
            } else if (
                (defScope.kind === ScopeKind.Definition || defScope.kind === ScopeKind.Function) &&
                applyContextAttributeToTarget(
                    defScope,
                    attrNameLower,
                    attr.value,
                    sourceFile.text,
                    defTypeLower,
                    manager,
                    uri,
                    defScope,
                    manager.normalizeScopeId(defId),
                    manager.normalizeScopeId(defId),
                    false
                )
            ) {
                // Context attribute recorded via applyContextAttributeToTarget
            } else if (attrNameLower === 'fetch') {
                if (attr.value.length > 0 && defScope.kind === ScopeKind.Definition) {
                    if (!defScope.fetchedFields) defScope.fetchedFields = new Set<string>();
                    for (const v of attr.value) {
                        if (v.kind === SyntaxKind.Identifier) {
                            defScope.fetchedFields.add((v as IdentifierNode).text.toLowerCase());
                        } else if (v.kind === SyntaxKind.Literal) {
                            const literalNode = v as LiteralNode;
                            const textVal = literalNode.value !== undefined ? String(literalNode.value) : literalNode.token.Text;
                            defScope.fetchedFields.add(textVal.toLowerCase());
                        }
                    }
                }
            } else if (attrNameLower === 'compute' || attrNameLower === 'aggrcompute') {
                if (attr.value.length > 0 && attr.value[0].kind === SyntaxKind.Identifier) {
                    if (defScope.kind === ScopeKind.Definition) {
                        if (!defScope.computedFields) defScope.computedFields = new Set<string>();
                        defScope.computedFields.add((attr.value[0] as IdentifierNode).text.toLowerCase());
                    }
                }
            } else if (
                ['variable', 'variables', 'listvariable', 'listvariables', 'listvar', 'staticvariable'].includes(attrNameLower) ||
                manager.globalScope.attributes.get(normalizeTypeName(def.type?.text || ''))?.get(attrNameLower)?.type?.toLowerCase() === 'variable list' ||
                (def.type?.text?.toLowerCase() === 'system' &&
                    ['variable', 'variables'].includes(normalizeTypeName(def.name?.text || '')) &&
                    ['variable', 'variables', 'listvariable', 'listvariables', 'listvar', 'staticvariable'].includes(attrNameLower))
            ) {
                if (attr.value.length > 0) {
                    const varNodes: IdentifierNode[] = [];
                    let dataTypeNode: IdentifierNode | undefined;
                    let currentPart = 0;

                    for (let i = 0; i < attr.value.length; i++) {
                        const valNode = attr.value[i];
                        if (i > 0) {
                            const prevNode = attr.value[i - 1];
                            const textBetween = sourceFile.text.substring(prevNode.end, valNode.start);
                            if (textBetween.includes(':')) {
                                currentPart++;
                            }
                        }

                        if (currentPart === 0 && valNode.kind === SyntaxKind.Identifier) {
                            varNodes.push(valNode as IdentifierNode);
                        } else if (currentPart === 1 && valNode.kind === SyntaxKind.Identifier) {
                            dataTypeNode = valNode as IdentifierNode;
                        }
                    }

                    const typeName = dataTypeNode?.text;
                    for (const nameNode of varNodes) {
                        const varName = nameNode.text;
                        const symbol: VariableSymbol = {
                            name: varName,
                            kind: SymbolKind.Variable,
                            uri,
                            start: nameNode.start,
                            end: nameNode.end,
                            definitionType: 'Variable',
                            dataType: typeName
                        };
                        const key = normalizeTypeName(varName);
                        if (def.type?.text?.toLowerCase() === 'system') {
                            if (manager.registerProjectVariable) {
                                manager.registerProjectVariable(symbol, uri);
                            } else {
                                manager.projectScope.variables.set(key, symbol);
                            }
                        } else {
                            defScope.variables.set(key, symbol);
                            if (objectExt) {
                                objectExt.variables.set(key, symbol);
                            }
                        }
                    }
                }
            } else if (def.type?.text?.toLowerCase() === 'system') {
                const systemDefName = normalizeTypeName(def.name?.text || '');
                if (systemDefName === 'variable' || systemDefName === 'variables') {
                    const varName = attr.name.text;
                    let dataType: string | undefined;
                    if (
                        attr.value.length >= 2 &&
                        attr.value[0].kind === SyntaxKind.Identifier &&
                        sourceFile.text.substring(attr.value[0].end, attr.value[1].start).includes(':')
                    ) {
                        dataType = (attr.value[0] as IdentifierNode).text;
                    }
                    const symbol: VariableSymbol = {
                        name: varName,
                        kind: SymbolKind.Variable,
                        uri,
                        start: attr.name.start,
                        end: attr.name.end,
                        definitionType: 'Variable',
                        dataType
                    };
                    if (manager.registerProjectVariable) {
                        manager.registerProjectVariable(symbol, uri);
                    } else {
                        manager.projectScope.variables.set(normalizeTypeName(varName), symbol);
                    }
                } else if (systemDefName === 'formula' || systemDefName === 'formulae' || systemDefName === 'formulas') {
                    const formulaName = attr.name.text;
                    const exprVal = attr.value.length > 0 ? getExprText(attr.value[0], sourceFile.text) : undefined;
                    const symbol: FormulaSymbol = {
                        name: formulaName,
                        kind: SymbolKind.Formula,
                        uri,
                        start: attr.name.start,
                        end: attr.name.end,
                        definitionType: 'Formula',
                        expression: exprVal
                    };
                    if (manager.registerProjectFormula) {
                        manager.registerProjectFormula(symbol, uri);
                    } else {
                        manager.projectScope.formulas.set(normalizeTypeName(formulaName), symbol);
                    }
                } else if (systemDefName === 'udf') {
                    const udfName = attr.name.text;
                    const dataType =
                        attr.value.length > 0 ? getExprText(attr.value[0], sourceFile.text).replace(/^["']|["']$/g, '') || 'String' : 'String';
                    let udfId: number | undefined;
                    if (attr.value.length > 1) {
                        const rawId = getExprText(attr.value[1], sourceFile.text).replace(/^["']|["']$/g, '');
                        const parsed = parseInt(rawId, 10);
                        if (!Number.isNaN(parsed)) udfId = parsed;
                    }
                    const udfSymbol: UdfSymbol = {
                        name: udfName,
                        kind: SymbolKind.UDF,
                        uri,
                        start: attr.name.start,
                        end: attr.name.end,
                        definitionType: 'UDF',
                        dataType,
                        udfId,
                        isAggregate: normalizeTypeName(dataType) === 'aggregate'
                    };
                    if (manager.registerProjectUdf) {
                        manager.registerProjectUdf(udfSymbol, uri);
                    } else if (manager.projectScope.udfs) {
                        manager.projectScope.udfs.set(normalizeTypeName(udfName), udfSymbol);
                    }
                } else {
                    const defTypeLabel = def.name?.text || 'System';
                    const registerItem = (name: string, start: number, end: number) => {
                        if (!name) return;
                        manager.registerProjectSystemItem?.(systemDefName, {
                            name,
                            kind: definitionTypeToSymbolKind(systemDefName, manager),
                            uri,
                            start,
                            end,
                            definitionType: defTypeLabel
                        }, uri);
                    };

                    if ((systemDefName === 'formkeys' || systemDefName === 'menukeys') && (attrNameLower === 'key' || attrNameLower === 'keys')) {
                        const flattenKeyNodes = (nodes: typeof attr.value) => {
                            for (const val of nodes) {
                                if (val.kind === SyntaxKind.List) {
                                    flattenKeyNodes((val as import('../../core/ast/ast').ListNode).values);
                                } else if (val.kind === SyntaxKind.Identifier) {
                                    registerItem((val as IdentifierNode).text, val.start, val.end);
                                }
                            }
                        };
                        flattenKeyNodes(attr.value);
                    } else if (
                        attr.value.length > 0 &&
                        (
                            ((systemDefName === 'tdlname' || systemDefName === 'tdlnames') && ['tdlname', 'tdlnames', 'systemname'].includes(attrNameLower)) ||
                            (systemDefName === 'platform' && attrNameLower === 'platform') ||
                            (systemDefName === 'errornames' && ['errornames', 'errorname'].includes(attrNameLower)) ||
                            (systemDefName === 'aggregatequerymap' && attrNameLower === 'aggregatequerymap')
                        )
                    ) {
                        const idNode = attr.value[0];
                        const idName = idNode.kind === SyntaxKind.Identifier
                            ? (idNode as IdentifierNode).text
                            : idNode.kind === SyntaxKind.Literal
                                ? String((idNode as import('../../core/ast/ast').LiteralNode).value ?? '')
                                : attr.name.text;
                        registerItem(idName, idNode.start, idNode.end);
                    } else {
                        registerItem(attr.name.text, attr.name.start, attr.name.end);
                    }
                }
            } else if (isFunction && (attrNameLower === 'parameter' || attrNameLower === 'parameters')) {
                // Parameter: varName : DataType : DefaultValue
                let partIdx = 0;
                let paramNameNode: IdentifierNode | undefined;
                let paramDataType = 'String';
                let hasDefault = false;

                for (let i = 0; i < attr.value.length; i++) {
                    const v = attr.value[i];
                    if (i > 0 && sourceFile.text) {
                        const prev = attr.value[i - 1];
                        if (sourceFile.text.substring(prev.end, v.start).includes(':')) {
                            partIdx++;
                        }
                    }
                    if (partIdx === 0 && v.kind === SyntaxKind.Identifier) {
                        paramNameNode = v as IdentifierNode;
                    } else if (partIdx === 1) {
                        const dt = getExprText(v, sourceFile.text).replace(/^["']|["']$/g, '');
                        if (dt) paramDataType = dt;
                    } else if (partIdx >= 2) {
                        hasDefault = true;
                    }
                }

                if (paramNameNode) {
                    const varName = paramNameNode.text;
                    const symbol: VariableSymbol = {
                        name: varName,
                        kind: SymbolKind.Variable,
                        uri,
                        start: paramNameNode.start,
                        end: paramNameNode.end,
                        definitionType: 'Variable',
                        dataType: paramDataType
                    };
                    defScope.variables.set(varName.toLowerCase(), symbol);
                    fnParams.push({
                        ParameterType: varName,
                        DataType: paramDataType,
                        IsConstant: false,
                        IsMandatory: !hasDefault,
                        IsList: false,
                        IsVariableArgument: false,
                        DimensionExpression: false
                    });
                }
            } else if (isFunction && (attrNameLower === 'return' || attrNameLower === 'returns')) {
                if (attr.value.length > 0) {
                    const retText = getExprText(attr.value[0], sourceFile.text).replace(/^["']|["']$/g, '');
                    if (retText) fnReturnType = retText;
                }
            } else if (attrNameLower === 'fetchobject') {
                if (attr.value.length > 2) {
                    for (let i = 2; i < attr.value.length; i++) {
                        const methodNode = attr.value[i];
                        if (methodNode.kind === SyntaxKind.Identifier) {
                            const methodName = (methodNode as IdentifierNode).text;
                            const symbol: VariableSymbol = {
                                name: '$' + methodName,
                                kind: SymbolKind.Field,
                                uri,
                                start: methodNode.start,
                                end: methodNode.end,
                                definitionType: 'Method'
                            };
                            defScope.variables.set('$' + methodName.toLowerCase(), symbol);
                        } else if (methodNode.kind === SyntaxKind.List) {
                            for (const subNode of (methodNode as any).values) {
                                if (subNode.kind === SyntaxKind.Identifier) {
                                    const methodName = (subNode as IdentifierNode).text;
                                    const symbol: VariableSymbol = {
                                        name: '$' + methodName,
                                        kind: SymbolKind.Field,
                                        uri,
                                        start: subNode.start,
                                        end: subNode.end,
                                        definitionType: 'Method'
                                    };
                                    defScope.variables.set('$' + methodName.toLowerCase(), symbol);
                                }
                            }
                        }
                    }
                }
            } else if (attrNameLower === 'localformula' || attrNameLower === 'localformulae') {
                if (attr.value.length > 0 && attr.value[0].kind === SyntaxKind.Identifier) {
                    const formulaName = (attr.value[0] as IdentifierNode).text;
                    const exprVal = attr.value.length > 1 ? getExprText(attr.value[1], sourceFile.text) : undefined;
                    const symbol: FormulaSymbol = {
                        name: formulaName,
                        kind: SymbolKind.Formula,
                        uri,
                        start: attr.value[0].start,
                        end: attr.value[0].end,
                        definitionType: 'Formula',
                        expression: exprVal
                    };
                    if (defScope.kind === ScopeKind.Definition) {
                        defScope.formulas.set(formulaName.toLowerCase(), symbol);
                    }
                    if (objectExt) {
                        objectExt.methods.set(normalizeTypeName(formulaName), symbol);
                    }
                }
            } else if (def.type?.text) {
                // Implicit local formula if attribute is unknown on this definition type
                const defTypeMetadata = manager.globalScope.attributes.get(def.type.text.toLowerCase());
                if ((defTypeMetadata && !defTypeMetadata.has(attrNameLower)) || (isObject && (!defTypeMetadata || !defTypeMetadata.has(attrNameLower)))) {
                    const formulaName = attr.name.text;
                    const exprVal = attr.value.length > 0 ? getExprText(attr.value[0], sourceFile.text) : undefined;
                    const symbol: FormulaSymbol = {
                        name: formulaName,
                        kind: SymbolKind.Formula,
                        uri,
                        start: attr.name.start,
                        end: attr.name.end,
                        definitionType: 'Formula',
                        expression: exprVal
                    };
                    if (defScope.kind === ScopeKind.Definition) {
                        defScope.formulas.set(formulaName.toLowerCase(), symbol);
                    }
                    if (objectExt) {
                        objectExt.methods.set(normalizeTypeName(formulaName), symbol);
                    }
                }
            }
        }

        // PASS 2: Modifier attributes (Add, Replace, Delete, Change, Local)
        for (const attr of deferredModifierAttributes) {
            const attrNameLower = attr.name.text.toLowerCase().replace(/\s+/g, '');
            const resolved = resolveModifierChain(attrNameLower, attr.value, def.type?.text || 'Def', def.name?.text || 'anonymous', manager);

            if (!resolved.targetAttribute) continue;

            const targetTypeLower = manager.getCanonicalAttributeName(resolved.targetAttribute.text?.toLowerCase() || '');
            const targetAttrNorm = normalizeTypeName(resolved.targetAttribute.text || '');
            const targetParentId = manager.normalizeScopeId(`${resolved.effectiveDefType}:${resolved.effectiveDefName}`);
            const targetParentScope =
                targetParentId === manager.normalizeScopeId(defId)
                    ? defScope
                    : manager.findDefinitionScope(targetParentId);

            if (attrNameLower === 'local' || targetParentId !== manager.normalizeScopeId(defId)) {
                manager.registerExtendedModifierContributor?.({
                    targetDefinitionId: targetParentId,
                    modifierKind: 'Local',
                    uri,
                    range: { start: attr.start, end: attr.end },
                    sourceDefinitionId: defId,
                    targetName: resolved.targetAttribute.text
                });
            }

            // Handle Object modifier attributes (Add/Replace/Delete on Storage, Collection, Local Formula)
            if (isObject && objectExt) {
                if (targetAttrNorm === 'storage' && resolved.modifierKind !== 'delete' && resolved.values.length >= 1) {
                    const storageName = getExprText(resolved.values[0], sourceFile.text).replace(/^["']|["']$/g, '');
                    const dataType = resolved.values.length >= 2 ? getExprText(resolved.values[1], sourceFile.text).replace(/^["']|["']$/g, '') : 'String';
                    if (storageName) {
                        objectExt.storages.set(normalizeTypeName(storageName), {
                            Name: storageName,
                            IsComplex: normalizeTypeName(dataType) === 'aggregate',
                            IsRepeated: false,
                            DataType: dataType || 'String',
                            IsExtension: true,
                            Uri: uri,
                            Start: attr.start,
                            End: attr.end
                        });
                    }
                } else if (targetAttrNorm === 'collection' && resolved.modifierKind !== 'delete' && resolved.values.length >= 2) {
                    const collName = getExprText(resolved.values[0], sourceFile.text).replace(/^["']|["']$/g, '');
                    const targetObj = getExprText(resolved.values[1], sourceFile.text).replace(/^["']|["']$/g, '');
                    if (collName && targetObj) {
                        objectExt.collections.set(normalizeTypeName(collName), {
                            targetObject: targetObj,
                            prop: {
                                Name: collName,
                                IsComplex: true,
                                IsRepeated: true,
                                ObjectName: targetObj,
                                IsExtension: true,
                                Uri: uri,
                                Start: attr.start,
                                End: attr.end
                            }
                        });
                    }
                } else if ((targetAttrNorm === 'localformula' || targetAttrNorm === 'localformulae') && resolved.modifierKind !== 'delete' && resolved.values.length >= 1) {
                    const formulaName = getExprText(resolved.values[0], sourceFile.text).replace(/^["']|["']$/g, '');
                    if (formulaName) {
                        objectExt.methods.set(normalizeTypeName(formulaName), {
                            name: formulaName,
                            kind: SymbolKind.Formula,
                            uri,
                            start: resolved.values[0].start ?? attr.start,
                            end: resolved.values[0].end ?? attr.end,
                            definitionType: 'Formula'
                        });
                    }
                } else if (resolved.modifierKind === 'delete' && resolved.values.length >= 1) {
                    const delName = getExprText(resolved.values[0], sourceFile.text).replace(/^["']|["']$/g, '');
                    if (delName) objectExt.deletedMembers.add(normalizeTypeName(delName));
                }
            }

            const modifierKind = resolved.modifierKind;
            const normOwnDefId = manager.normalizeScopeId(defId);
            const effectiveDefTypeNorm = manager.getCanonicalTypeName?.(normalizeTypeName(resolved.effectiveDefType)) || normalizeTypeName(resolved.effectiveDefType);

            if (modifierKind === 'add' || modifierKind === 'local') {
                if (targetParentId === normOwnDefId && (defScope.kind === ScopeKind.Definition || defScope.kind === ScopeKind.Function)) {
                    applyContextAttributeToTarget(
                        defScope,
                        targetAttrNorm,
                        resolved.values,
                        sourceFile.text,
                        effectiveDefTypeNorm,
                        manager,
                        uri,
                        defScope,
                        normOwnDefId,
                        targetParentId,
                        false
                    );
                } else if (defScope.kind === ScopeKind.Definition) {
                    if (!defScope.localContextOverrides) {
                        defScope.localContextOverrides = new Map<string, LocalContextOverride>();
                    }
                    let overrideEntry = defScope.localContextOverrides.get(targetParentId);
                    if (!overrideEntry) {
                        overrideEntry = {};
                        defScope.localContextOverrides.set(targetParentId, overrideEntry);
                    }
                    applyContextAttributeToTarget(
                        overrideEntry,
                        targetAttrNorm,
                        resolved.values,
                        sourceFile.text,
                        effectiveDefTypeNorm,
                        manager,
                        uri,
                        defScope,
                        normOwnDefId,
                        targetParentId,
                        true
                    );
                }
            }

            if ((targetAttrNorm === 'option' || targetAttrNorm === 'switch') && (modifierKind === 'add' || modifierKind === 'local')) {
                const targetVal = targetAttrNorm === 'switch' ? resolved.values[1] : resolved.values[0];
                if (targetVal?.kind === SyntaxKind.Identifier) {
                    const effectiveTypeNorm = manager.getCanonicalTypeName?.(normalizeTypeName(resolved.effectiveDefType)) || normalizeTypeName(resolved.effectiveDefType);
                    registerStructuralChildEdge(
                        manager,
                        uri,
                        targetParentId,
                        defScope,
                        manager.normalizeScopeId(defId),
                        effectiveTypeNorm,
                        (targetVal as IdentifierNode).text
                    );
                }
            }

            if (targetAttrNorm === 'fetch' && defScope.kind === ScopeKind.Definition) {
                switch (modifierKind) {
                    case 'add':
                    case 'local': {
                        if (!defScope.fetchedFields) defScope.fetchedFields = new Set<string>();
                        for (const v of resolved.values) {
                            if (v.kind === SyntaxKind.Identifier) {
                                defScope.fetchedFields.add((v as IdentifierNode).text.toLowerCase());
                            } else if (v.kind === SyntaxKind.Literal) {
                                const literalNode = v as LiteralNode;
                                const textVal = literalNode.value !== undefined ? String(literalNode.value) : literalNode.token.Text;
                                defScope.fetchedFields.add(textVal.toLowerCase());
                            }
                        }
                        break;
                    }
                    case 'delete': {
                        if (defScope.fetchedFields) {
                            for (const v of resolved.values) {
                                if (v.kind === SyntaxKind.Identifier) {
                                    defScope.fetchedFields.delete((v as IdentifierNode).text.toLowerCase());
                                } else if (v.kind === SyntaxKind.Literal) {
                                    const literalNode = v as LiteralNode;
                                    const textVal = literalNode.value !== undefined ? String(literalNode.value) : literalNode.token.Text;
                                    defScope.fetchedFields.delete(textVal.toLowerCase());
                                }
                            }
                        }
                        break;
                    }
                    case 'replace':
                    case 'change': {
                        if (resolved.values.length >= 2) {
                            const oldText = stripQuotes(getExprText(resolved.values[0], sourceFile.text)).toLowerCase();
                            const newText = stripQuotes(getExprText(resolved.values[1], sourceFile.text)).toLowerCase();
                            if (defScope.fetchedFields && oldText) {
                                defScope.fetchedFields.delete(oldText);
                            }
                            if (newText) {
                                if (!defScope.fetchedFields) defScope.fetchedFields = new Set<string>();
                                defScope.fetchedFields.add(newText);
                            }
                        }
                        break;
                    }
                }
            } else if ((targetAttrNorm === 'compute' || targetAttrNorm === 'aggrcompute') && defScope.kind === ScopeKind.Definition) {
                if (modifierKind === 'add' || modifierKind === 'local') {
                    if (resolved.values.length > 0 && resolved.values[0].kind === SyntaxKind.Identifier) {
                        if (!defScope.computedFields) defScope.computedFields = new Set<string>();
                        defScope.computedFields.add((resolved.values[0] as IdentifierNode).text.toLowerCase());
                    }
                } else if (modifierKind === 'delete' && defScope.computedFields) {
                    if (resolved.values.length > 0 && resolved.values[0].kind === SyntaxKind.Identifier) {
                        defScope.computedFields.delete((resolved.values[0] as IdentifierNode).text.toLowerCase());
                    }
                }
            } else if (targetAttrNorm === 'repeat' && modifierKind === 'replace' && effectiveDefTypeNorm === 'part') {
                if (resolved.values.length >= 2 && resolved.values[1].kind === SyntaxKind.Identifier) {
                    const newLine = (resolved.values[1] as IdentifierNode).text;
                    registerStructuralChildEdge(manager, uri, targetParentId, defScope, normOwnDefId, 'line', newLine);
                    if (resolved.values.length >= 3 && targetParentId === normOwnDefId && defScope.kind === ScopeKind.Definition) {
                        const collName = stripQuotes(getExprText(resolved.values[2], sourceFile.text));
                        if (collName) {
                            if (!defScope.repeatBindings) defScope.repeatBindings = new Map<string, string>();
                            defScope.repeatBindings.set(normalizeTypeName(newLine), collName);
                        }
                    }
                    if (resolved.values[0].kind === SyntaxKind.Identifier) {
                        const oldLine = (resolved.values[0] as IdentifierNode).text;
                        manager.registerStructuralRemoval?.(uri, targetParentId, manager.normalizeScopeId(`line:${oldLine}`));
                    }
                }
            } else if (targetAttrNorm === 'explode' && modifierKind === 'delete' && effectiveDefTypeNorm === 'line') {
                if (resolved.values.length >= 1 && resolved.values[0].kind === SyntaxKind.Identifier) {
                    const oldPart = (resolved.values[0] as IdentifierNode).text;
                    manager.registerStructuralRemoval?.(uri, targetParentId, manager.normalizeScopeId(`part:${oldPart}`));
                }
            }

            if (!targetTypeLower) continue;

            if (STRUCTURAL_DEFINITION_TYPES.includes(targetTypeLower)) {
                switch (modifierKind) {
                    case 'add':
                    case 'local': {
                        for (const val of resolved.values) {
                            if (val.kind === SyntaxKind.Identifier) {
                                registerStructuralChildEdge(
                                    manager,
                                    uri,
                                    targetParentId,
                                    defScope,
                                    manager.normalizeScopeId(defId),
                                    targetTypeLower,
                                    (val as IdentifierNode).text
                                );
                            }
                        }
                        break;
                    }
                    case 'replace':
                    case 'change': {
                        if (resolved.values.length >= 2 && resolved.values[1].kind === SyntaxKind.Identifier) {
                            const newChildName = (resolved.values[1] as IdentifierNode).text;
                            registerStructuralChildEdge(
                                manager,
                                uri,
                                targetParentId,
                                defScope,
                                manager.normalizeScopeId(defId),
                                targetTypeLower,
                                newChildName
                            );

                            if (resolved.values[0].kind === SyntaxKind.Identifier) {
                                const oldChildName = (resolved.values[0] as IdentifierNode).text;
                                const oldChildId = manager.normalizeScopeId(`${targetTypeLower}:${oldChildName}`);
                                manager.registerStructuralRemoval?.(uri, targetParentId, oldChildId);
                                if (defScope.kind === ScopeKind.Definition && targetParentId === manager.normalizeScopeId(defId)) {
                                    defScope.structuralChildren.get(targetTypeLower)?.delete(oldChildName);
                                }
                            }
                        }
                        break;
                    }
                    case 'delete': {
                        if (resolved.values.length >= 1 && resolved.values[0].kind === SyntaxKind.Identifier) {
                            const oldChildName = (resolved.values[0] as IdentifierNode).text;
                            const oldChildId = manager.normalizeScopeId(`${targetTypeLower}:${oldChildName}`);
                            manager.registerStructuralRemoval?.(uri, targetParentId, oldChildId);

                            if (targetParentScope && targetParentScope.kind === ScopeKind.Definition && targetParentScope.uri === uri) {
                                targetParentScope.structuralChildren.get(targetTypeLower)?.delete(oldChildName);
                            }
                        }
                        break;
                    }
                }
            }
        }

        // Register user-defined [Function: ...] symbol
        if (isFunction && def.name?.text && (!modifierChar || modifierChar === '*')) {
            const funcSymbol: FunctionSymbol = {
                name: def.name.text,
                kind: SymbolKind.Function,
                uri,
                start: def.start,
                end: def.end,
                definitionType: 'Function',
                parameters: fnParams,
                returnType: fnReturnType,
                range: defSymbol.range,
                selectionRange: defSymbol.selectionRange
            };
            if (manager.registerProjectFunction) {
                manager.registerProjectFunction(funcSymbol, uri);
            } else if (manager.projectScope.functions) {
                manager.projectScope.functions.set(normalizeTypeName(def.name.text), funcSymbol);
            }
        }

        // Register [Object: ...] / [#Object: ...] extension & project schema
        if (objectExt) {
            manager.registerObjectExtension?.(objectExt, uri);

            if (!modifierChar || modifierChar === '*') {
                const props = new Map<string, TDLSchemaProperty>(objectExt.storages);
                const complexProps = new Map<string, string>();
                for (const [k, c] of objectExt.collections.entries()) {
                    props.set(c.prop.Name || k, c.prop);
                    complexProps.set(c.prop.Name || k, c.targetObject);
                }
                for (const [k, m] of objectExt.methods.entries()) {
                    props.set(m.name || k, {
                        Name: m.name || k,
                        IsComplex: false,
                        IsRepeated: false,
                        DataType: 'String',
                        IsExtension: true,
                        Uri: uri,
                        Start: m.start,
                        End: m.end
                    });
                }
                const customSchema: SchemaSymbol = {
                    name: objectExt.originalObjectName,
                    kind: SymbolKind.Object,
                    uri,
                    start: def.start,
                    end: def.end,
                    definitionType: 'Schema',
                    properties: props,
                    complexProperties: complexProps,
                    isPrimary: true
                };
                manager.registerProjectSchema?.(customSchema, uri);
            }
        }

        // Build block scopes for statements inside the definition
        if (def.statements && def.statements.length > 0) {
            buildBlockScopes(manager, def.statements, defScope, uri);
        }
    }

    manager.indexScope(fileScope);
    if (typeof manager.scopeVersion === 'number') {
        manager.scopeVersion++;
    }
    return fileScope;
}

export function buildBlockScopes(manager: IScopeManager, statements: StatementNode[], parentScope: Scope, uri: string) {
    for (const stmt of statements) {
        let currentScope = parentScope;
        const actionText = stmt.action?.text?.toLowerCase();

        if ((stmt as any).statements !== undefined) {
            const blockNode = stmt as BlockStatementNode;
            const blockScope = manager.createBlockScope(`block:${blockNode.start}`, parentScope, { start: blockNode.start, end: blockNode.end }, uri);
            currentScope = blockScope;

            if (actionText === 'fortoken' || actionText === 'forcollection' || actionText === 'forrange' || actionText === 'for') {
                const forNode = blockNode as ForNode;
                if (forNode.iteratorVariable) {
                    const varName = forNode.iteratorVariable.text;
                    const symbol: VariableSymbol = {
                        name: varName,
                        kind: SymbolKind.Variable,
                        uri,
                        start: forNode.iteratorVariable.start,
                        end: forNode.iteratorVariable.end,
                        definitionType: 'Variable'
                    };
                    blockScope.variables.set(varName.toLowerCase(), symbol);
                }
            }

            if (blockNode.statements.length > 0) {
                buildBlockScopes(manager, blockNode.statements, currentScope, uri);
            }

            if (actionText === 'if') {
                const ifNode = blockNode as IfNode;
                if (ifNode.elseStatements && ifNode.elseStatements.length > 0) {
                    buildBlockScopes(manager, ifNode.elseStatements, currentScope, uri);
                }
            }
        }
    }
}
