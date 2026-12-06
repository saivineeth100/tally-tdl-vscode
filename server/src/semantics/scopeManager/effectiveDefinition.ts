import {
    EffectiveAttributeDTO,
    EffectiveAttributeHistoryDTO,
    EffectiveDefinitionDTO,
    ScopeDetailChild,
    ScopeDetailFormula,
    ScopeDetailVariable,
    ScopeModifierContributorDTO
} from 'tally-tdl-shared';
import * as path from 'path';
import { SourceFile } from '../../core/ast/ast';
import { offsetToPosition } from '../../utils/positionUtils';
import { normalizeTypeName } from '../../utils/normalizeUtils';
import { resolveModifierChain, getNodeText } from '../../utils/modifierUtils';
import { ScopeManager } from './index';
import { DefinitionScope, ExtendedModifierContributor, Scope, ScopeKind, SnapshotAttributeRecord } from './types';

function shortFileLabel(uri?: string): string {
    if (!uri) return 'unknown';
    if (uri.startsWith('basetdl://')) {
        const parts = uri.split('/');
        return parts[parts.length - 1] || uri;
    }
    if (uri === 'global:metadata') return 'metadata';
    try {
        return path.basename(uri);
    } catch {
        return uri;
    }
}

function getLineNumber(sourceFile: SourceFile | undefined, offset: number | undefined): number | undefined {
    if (!sourceFile || offset === undefined || offset < 0) return undefined;
    try {
        return offsetToPosition(sourceFile.text, offset).line + 1;
    } catch {
        return undefined;
    }
}

export function formatExtendedModifierSummary(c: ExtendedModifierContributor): string {
    if (c.summary) return c.summary;
    if (c.modifierKind === '*') {
        return `Reinitialized [${c.sourceDefinitionId || c.targetDefinitionId}]`;
    }
    if (c.modifierKind === 'Option' || c.modifierKind === 'Switch') {
        const isSelf = c.sourceDefinitionId && c.sourceDefinitionId.toLowerCase() === c.targetDefinitionId.toLowerCase();
        if (isSelf) {
            return `${c.modifierKind}: ${c.targetName || c.targetDefinitionId}${c.condition ? ` (${c.condition})` : ''}`;
        }
        return `Activated via ${c.modifierKind} in ${c.sourceDefinitionId || 'parent'}`;
    }
    if (c.modifierKind === 'Local') {
        const attrPart = c.targetName ? ` (${c.targetName})` : '';
        return `${c.sourceDefinitionId || 'parent'} -> Local${attrPart}`;
    }
    return `${c.modifierKind} modifier`;
}

export function synthesizeAttributesFromScope(
    scope: Scope | undefined,
    manager: ScopeManager
): SnapshotAttributeRecord[] {
    if (!scope || (scope.kind !== ScopeKind.Definition && scope.kind !== ScopeKind.Function)) return [];
    const records: SnapshotAttributeRecord[] = [];
    const start = scope.range?.start;
    const end = scope.range?.end;
    const pushAttr = (name: string, values: string[], rawValue?: string) => {
        if (values.length === 0 && !rawValue) return;
        records.push({
            name,
            rawValue: rawValue ?? values.join(', '),
            values,
            start,
            end
        });
    };

    const defScope = scope as DefinitionScope;
    if (defScope.uses && defScope.uses.size > 0) {
        const useNames = Array.from(defScope.uses).map(u => {
            const idx = u.indexOf(':');
            return idx !== -1 ? u.slice(idx + 1) : u;
        });
        pushAttr('Use', useNames);
    }
    if (defScope.accessName) pushAttr('Access Name', [defScope.accessName]);
    if (defScope.objectExScope) pushAttr('Object Ex', [defScope.objectExScope]);
    else if (defScope.objectScope) {
        const vals = defScope.parentObjectScope
            ? [defScope.objectScope, defScope.parentObjectScope]
            : [defScope.objectScope];
        pushAttr(defScope.kind === ScopeKind.Definition && normalizeTypeName(scope.id.split(':')[0] || '') === 'collection' ? 'Type' : 'Object', vals, vals.join(' : '));
    }
    if (defScope.targetObjectScope) pushAttr('Target Object', [defScope.targetObjectScope]);
    if (defScope.collectionScope) pushAttr('Collection', [defScope.collectionScope]);
    if (defScope.sourceCollections && defScope.sourceCollections.length > 0) {
        pushAttr('Source Collection', defScope.sourceCollections);
    }
    if (defScope.walkPaths && defScope.walkPaths.length > 0) pushAttr('Walk', defScope.walkPaths);
    if (defScope.walkExCollections && defScope.walkExCollections.length > 0) pushAttr('WalkEx', defScope.walkExCollections);
    if (defScope.tableCollection) pushAttr('Table', [defScope.tableCollection]);
    if (defScope.storageName) pushAttr('Storage', [defScope.storageName]);
    if (defScope.repeatBindings && defScope.repeatBindings.size > 0) {
        for (const [lineOrFld, coll] of defScope.repeatBindings.entries()) {
            pushAttr('Repeat', [lineOrFld, coll], `${lineOrFld} : ${coll}`);
        }
    }
    if (defScope.explodeTargets && defScope.explodeTargets.length > 0) {
        pushAttr('Explode', defScope.explodeTargets);
    }
    if (defScope.fetchedFields && defScope.fetchedFields.size > 0) {
        pushAttr('Fetch', Array.from(defScope.fetchedFields));
    }
    if (defScope.computedFields && defScope.computedFields.size > 0) {
        for (const comp of defScope.computedFields) {
            pushAttr('Compute', [comp]);
        }
    }

    const normId = manager.normalizeScopeId(scope.id);
    const childIds = manager.getChildDefinitions(normId);
    if (childIds && childIds.size > 0) {
        const grouped = new Map<string, string[]>();
        for (const cid of childIds) {
            const colon = cid.indexOf(':');
            const cTypeNorm = colon !== -1 ? cid.slice(0, colon) : 'Child';
            const rawChildName = colon !== -1 ? cid.slice(colon + 1) : cid;
            const childScope = manager.getScopeById(cid);
            const displayName = (childScope as DefinitionScope | undefined)?.definition?.name || rawChildName;
            const canonType = manager.definitionTypeLabels.get(cTypeNorm) || (cTypeNorm.charAt(0).toUpperCase() + cTypeNorm.slice(1));
            let list = grouped.get(canonType);
            if (!list) {
                list = [];
                grouped.set(canonType, list);
            }
            if (!list.includes(displayName)) list.push(displayName);
        }
        for (const [typeLabel, vals] of grouped.entries()) {
            pushAttr(typeLabel, vals);
        }
    }

    return records;
}

export function readAttributesFromAstOrScope(
    scope: Scope | undefined,
    manager: ScopeManager,
    getAst?: (uri: string) => SourceFile | undefined
): { records: SnapshotAttributeRecord[]; fromAst: boolean } {
    if (!scope) return { records: [], fromAst: false };
    const sf = (scope.uri && scope.uri !== 'global:metadata' && getAst)
        ? getAst(scope.uri)
        : undefined;
    if (!sf || !scope.range) {
        return { records: synthesizeAttributesFromScope(scope, manager), fromAst: false };
    }
    const matchingDef = sf.definitions.find(d => d.start === scope.range!.start && d.end === scope.range!.end);
    if (!matchingDef) {
        return { records: synthesizeAttributesFromScope(scope, manager), fromAst: false };
    }

    const records: SnapshotAttributeRecord[] = [];
    for (const attr of matchingDef.attributes || []) {
        const attrNameLower = attr.name.text.toLowerCase().replace(/\s+/g, '');
        if (['add', 'replace', 'delete', 'change', 'local'].includes(attrNameLower)) {
            const resolved = resolveModifierChain(
                attrNameLower,
                attr.value,
                matchingDef.type?.text || 'Def',
                matchingDef.name?.text || 'anonymous',
                manager
            );
            if (!resolved.targetAttribute) continue;
            const rawVal = attr.colon
                ? sf.text.substring(attr.colon.Start + (attr.colon.Length || 1), attr.end).trim()
                : attr.value.map((v: any) => getNodeText(v)).join(' : ');
            records.push({
                name: resolved.targetAttribute.text,
                rawValue: rawVal,
                modifierKind: resolved.modifierKind || (attrNameLower as any),
                targetType: resolved.effectiveDefType,
                targetName: resolved.effectiveDefName,
                positionModifier: resolved.positionModifier ? getNodeText(resolved.positionModifier) : undefined,
                positionReference: resolved.positionReference ? getNodeText(resolved.positionReference) : undefined,
                values: (resolved.values || []).map((v: any) => getNodeText(v)).filter(Boolean),
                start: attr.start,
                end: attr.end
            });
        } else {
            const rawVal = attr.colon
                ? sf.text.substring(attr.colon.Start + (attr.colon.Length || 1), attr.end).trim()
                : attr.value.map((v: any) => getNodeText(v)).join(' : ');
            records.push({
                name: attr.name.text,
                rawValue: rawVal,
                values: (attr.value || []).map((v: any) => getNodeText(v)).filter(Boolean),
                start: attr.start,
                end: attr.end
            });
        }
    }
    return { records, fromAst: true };
}

interface InternalAttrState {
    displayName: string;
    values: string[];
    rawValue: string;
    status: 'base' | 'use' | 'modifier' | 'local' | 'deleted';
    provenanceLabel: string;
    sourceUri?: string;
    sourceStart?: number;
    sourceEnd?: number;
    sourceLine?: number;
    history: EffectiveAttributeHistoryDTO[];
}

export function computeEffectiveDefinition(
    manager: ScopeManager,
    scopeId: string,
    getAst?: (uri: string) => SourceFile | undefined,
    projectId?: string
): EffectiveDefinitionDTO | undefined {
    const target = manager.getScopeById(scopeId);
    if (!target) return undefined;

    const defSym = (target as DefinitionScope).definition;
    const parts = target.id.split(':');
    const definitionType = defSym?.definitionType || (parts.length > 1 ? parts[0] : target.kind);
    const name = defSym?.name || (parts.length > 1 ? parts.slice(1).join(':') : target.id);
    const normId = manager.normalizeScopeId(target.id);
    const isReinitialized = manager.reinitializedDefinitions.has(normId);
    const isBaseTdl = Boolean(target.uri?.startsWith('basetdl://') || target.uri === 'global:metadata');

    // Locate base scope explicitly (in case project reinitialized or shadowed it)
    const colonIdx = normId.indexOf(':');
    const normType = colonIdx !== -1 ? normId.slice(0, colonIdx) : normId;
    const normName = colonIdx !== -1 ? normId.slice(colonIdx + 1) : normId;
    const baseScopeCandidate = manager.globalStore.baseScopeIndex.get(normType)?.get(normName)?.[0];

    const attrStates = new Map<string, InternalAttrState>();
    const inheritanceChain: string[] = [];
    const visitedUses = new Set<string>();
    let baseSourceAvailable = false;

    const applyAttributeRecord = (
        rec: SnapshotAttributeRecord,
        source: 'base' | 'use' | 'modifier' | 'local',
        sourceId: string,
        uri?: string
    ) => {
        const attrKey = normalizeTypeName(rec.name);
        if (!attrKey) return;

        const sf = uri && getAst ? getAst(uri) : undefined;
        const line = getLineNumber(sf, rec.start);
        const fileShort = shortFileLabel(uri);
        const modKind = rec.modifierKind;
        const action: EffectiveAttributeHistoryDTO['action'] =
            modKind === 'add' ? 'add' :
            modKind === 'delete' ? 'delete' :
            modKind === 'replace' ? 'replace' :
            modKind === 'change' ? 'change' : 'set';

        const historyEntry: EffectiveAttributeHistoryDTO = {
            source,
            sourceId,
            action,
            rawValue: rec.rawValue,
            uri,
            start: rec.start,
            end: rec.end,
            line
        };

        const existing = attrStates.get(attrKey);
        const vals = rec.values && rec.values.length > 0 ? rec.values : (rec.rawValue ? [rec.rawValue] : []);

        const makeProvenance = (verb: string) => {
            if (source === 'base') return `inherited from Base TDL (${fileShort}${line ? `:${line}` : ''})`;
            if (source === 'use') return `inherited from Use ${sourceId}`;
            if (source === 'local') return `${verb} via Local in ${fileShort}${line ? `:${line}` : ''}`;
            return `${verb} in ${fileShort}${line ? `:${line}` : ''}`;
        };

        if (!existing) {
            if (action === 'delete') {
                attrStates.set(attrKey, {
                    displayName: rec.name,
                    values: [],
                    rawValue: '',
                    status: 'deleted',
                    provenanceLabel: makeProvenance('deleted'),
                    sourceUri: uri,
                    sourceStart: rec.start,
                    sourceEnd: rec.end,
                    sourceLine: line,
                    history: [historyEntry]
                });
                return;
            }
            const initialVals = (action === 'replace' || action === 'change') && vals.length >= 2 ? vals.slice(1) : vals;
            attrStates.set(attrKey, {
                displayName: rec.name,
                values: [...initialVals],
                rawValue: initialVals.join(' : ') || rec.rawValue,
                status: source,
                provenanceLabel: makeProvenance(action === 'set' ? 'defined' : action),
                sourceUri: uri,
                sourceStart: rec.start,
                sourceEnd: rec.end,
                sourceLine: line,
                history: [historyEntry]
            });
            return;
        }

        existing.history.push(historyEntry);
        existing.sourceUri = uri;
        existing.sourceStart = rec.start;
        existing.sourceEnd = rec.end;
        existing.sourceLine = line;

        if (action === 'add') {
            for (const v of vals) {
                if (!existing.values.some(ev => ev.toLowerCase() === v.toLowerCase())) {
                    existing.values.push(v);
                }
            }
            existing.rawValue = existing.values.join(', ');
            existing.status = source;
            existing.provenanceLabel = makeProvenance('added');
        } else if (action === 'delete') {
            const toDelete = new Set(vals.map(v => v.toLowerCase()));
            if (toDelete.size === 0) {
                existing.values = [];
            } else {
                existing.values = existing.values.filter(v => !toDelete.has(v.toLowerCase()));
            }
            existing.rawValue = existing.values.join(', ');
            existing.status = existing.values.length === 0 ? 'deleted' : source;
            existing.provenanceLabel = makeProvenance('deleted');
        } else if ((action === 'replace' || action === 'change') && vals.length >= 2) {
            const oldNorm = vals[0].toLowerCase();
            const newVal = vals[1];
            const idx = existing.values.findIndex(v => v.toLowerCase() === oldNorm);
            if (idx !== -1) {
                existing.values[idx] = newVal;
            } else {
                existing.values = [newVal];
            }
            existing.rawValue = existing.values.join(' : ');
            existing.status = source;
            existing.provenanceLabel = makeProvenance(action === 'change' ? 'changed' : 'replaced');
        } else {
            existing.values = [...vals];
            existing.rawValue = rec.rawValue || vals.join(' : ');
            existing.status = source;
            existing.provenanceLabel = makeProvenance('overridden');
        }
    };

    const collectUseChain = (defScopeId: string) => {
        const uses = manager.getUseInheritance(defScopeId);
        if (uses) {
            for (const uId of uses) {
                if (visitedUses.has(uId)) continue;
                visitedUses.add(uId);
                collectUseChain(uId);
                inheritanceChain.push(uId);
            }
        }
        const inUses = manager.getInUseInheritance(defScopeId);
        if (inUses) {
            for (const uId of inUses) {
                if (visitedUses.has(uId)) continue;
                visitedUses.add(uId);
                collectUseChain(uId);
                inheritanceChain.push(uId);
            }
        }
    };

    // 1. Collect Use / InUse templates first (deepest template first)
    collectUseChain(normId);
    for (const templateId of inheritanceChain) {
        const tmplScope = manager.getScopeById(templateId);
        const { records: recs, fromAst } = readAttributesFromAstOrScope(tmplScope, manager, getAst);
        if (fromAst) baseSourceAvailable = true;
        for (const r of recs) {
            if (!r.targetName || manager.normalizeScopeId(`${r.targetType || ''}:${r.targetName}`) === manager.normalizeScopeId(templateId)) {
                applyAttributeRecord(r, 'use', templateId, tmplScope?.uri);
            }
        }
    }

    // 2. Apply Base TDL definition (unless [*] reinitialized in project)
    if (!isReinitialized && baseScopeCandidate) {
        const { records: baseRecs, fromAst } = readAttributesFromAstOrScope(baseScopeCandidate, manager, getAst);
        if (fromAst) baseSourceAvailable = true;
        for (const r of baseRecs) {
            applyAttributeRecord(r, 'base', baseScopeCandidate.id, baseScopeCandidate.uri);
        }
    }

    // 3. Apply primary definition scope (workspace definition or [*] reinitialized definition)
    if (target !== baseScopeCandidate) {
        const { records: targetRecs, fromAst } = readAttributesFromAstOrScope(target, manager, getAst);
        if (fromAst) baseSourceAvailable = true;
        const srcTag: 'base' | 'modifier' = isBaseTdl ? 'base' : 'modifier';
        for (const r of targetRecs) {
            if (!r.targetName || manager.normalizeScopeId(`${r.targetType || ''}:${r.targetName}`) === normId) {
                applyAttributeRecord(r, srcTag, target.id, target.uri);
            }
        }
    }

    // 4. Apply attached # modifiers in source/order sequence
    const mods = manager.getModifierContributions(normId);
    const sortedMods = [...mods].sort((a, b) => a.order - b.order);
    for (const mod of sortedMods) {
        const { records: modRecs, fromAst } = readAttributesFromAstOrScope(mod.scope, manager, getAst);
        if (fromAst) baseSourceAvailable = true;
        const modSource: 'base' | 'modifier' = mod.uri?.startsWith('basetdl://') ? 'base' : 'modifier';
        for (const r of modRecs) {
            if (!r.targetName || manager.normalizeScopeId(`${r.targetType || ''}:${r.targetName}`) === normId) {
                applyAttributeRecord(r, modSource, mod.scope.id, mod.uri);
            }
        }
    }

    // 5. Apply Local overrides targeting this definition from enclosing scopes
    const extContributors = manager.getAllModifierContributors(normId);
    const modifierChain: ScopeModifierContributorDTO[] = extContributors.map(c => ({
        targetId: c.targetDefinitionId,
        modifierKind: c.modifierKind,
        uri: c.uri,
        start: c.range.start,
        end: c.range.end,
        condition: c.condition,
        summary: formatExtendedModifierSummary(c),
        projectId
    }));

    for (const c of extContributors) {
        if (c.modifierKind !== 'Local') continue;
        const ownerFileScope = c.uri ? manager.fileMap.get(c.uri) : undefined;
        if (ownerFileScope) {
            for (const child of ownerFileScope.childScopes) {
                if (child.kind !== ScopeKind.Definition) continue;
                const { records: recs } = readAttributesFromAstOrScope(child, manager, getAst);
                for (const r of recs) {
                    if (
                        r.modifierKind === 'local' ||
                        (r.targetType && r.targetName && manager.normalizeScopeId(`${r.targetType}:${r.targetName}`) === normId)
                    ) {
                        if (r.start === c.range.start) {
                            applyAttributeRecord(r, 'local', child.id, c.uri);
                        }
                    }
                }
            }
        }
    }

    // Merge variables, formulas, structural children, fetched/computed via viewer helpers
    const details = manager.viewer.getScopeDetails(normId, projectId, getAst);
    const variables: ScopeDetailVariable[] = details?.variables || [];
    const formulas: ScopeDetailFormula[] = details?.formulas || [];
    const structuralChildrenByType: Record<string, ScopeDetailChild[]> = details?.childrenByType || {};
    const fetchedFields: string[] = details?.fetchedFields || [];
    const computedFields: string[] = details?.computedFields || [];

    const attributes: EffectiveAttributeDTO[] = Array.from(attrStates.values()).map(s => ({
        name: s.displayName,
        finalValues: s.values,
        rawValue: s.rawValue,
        status: s.status,
        provenanceLabel: s.provenanceLabel,
        sourceUri: s.sourceUri,
        sourceStart: s.sourceStart,
        sourceEnd: s.sourceEnd,
        sourceLine: s.sourceLine,
        history: s.history
    }));

    return {
        id: target.id,
        name,
        definitionType,
        projectId,
        isBaseTdl,
        baseSourceAvailable,
        inheritanceChain,
        modifierChain,
        attributes,
        variables,
        formulas,
        structuralChildrenByType,
        fetchedFields,
        computedFields
    };
}
