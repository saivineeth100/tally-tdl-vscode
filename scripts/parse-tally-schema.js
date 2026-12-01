/**
 * Parses TallySchema.tdl into JSON schema files under server/data/<version>/Schema/.
 *
 * Usage:
 *   node scripts/parse-tally-schema.js [inputTdlPath] [version]
 *
 * Defaults:
 *   inputTdlPath = .tmp/workings/extracted_all/schema/bin/TallySchema.tdl
 *   version      = 7.0
 */

const fs = require('fs');
const path = require('path');

const WORKSPACE_ROOT = path.join(__dirname, '..');
const DEFAULT_INPUT_PATH = path.join(
    WORKSPACE_ROOT,
    '.tmp',
    'workings',
    'extracted_all',
    'schema',
    'bin',
    'TallySchema.tdl'
);
const DEFAULT_VERSION = '7.0';

/**
 * Maps TallySchema.tdl ObjectField Type values to Tally display Datatype labels.
 */
const TYPE_TO_DATATYPE = {
    Bool: 'Logical',
    SysId: 'String (Sysname)',
    MstId: 'String (Master Reference)',
    SecmstId: 'String (Secondary Master Reference)',
    LnkmstId: 'String (Link Master Reference)',
    Long: 'Number (Integer)',
    Long64: 'Number (64 bit)',
    Number: 'Number',
    Amount: 'Amount',
    RateX: 'Rate of Exchange',
    Quantity: 'Quantity',
    Rate: 'Rate',
    Date: 'Date',
    DateRange: 'Due Date',
    DateTime: 'DateTime',
    Time: 'Time',
    String: 'String',
    Binary: 'Binary',
};

/**
 * Deterministic disambiguation map for SchemaObjects that share an identical Alias
 * in TallySchema.tdl, preserving the primary/canonical name on the dominant object.
 */
const COLLISION_NAME_OVERRIDES = {
    TDS_CATEGORY_DET: 'Tds Rate CategoryDetails',
    CMP_DEDUCTEE_DET: 'Cmp DeducteeDetails',
    EXCISE_DUTY_HEAD_DET: 'Excise Duty Head Det',
    FETCHED_DATE_INFO: 'Fetched Date Info',
    CMP_LBT_REGN_DET: 'Cmp LBTRegnDetails',
    PAYMT_DET: 'SumTrans Payment Details',
    STR_AGGR_VALUE: 'String Aggregate Value',
    NUM_AGGR_VALUE: 'Number Aggregate Value',
};

function normalizeKey(value) {
    return (value || '').replace(/[\s\u00A0]+/g, '').toLowerCase();
}

function cleanText(value) {
    return (value || '').replace(/[\s\u00A0]+/g, ' ').trim();
}

function humanizeObjectId(objectId) {
    return cleanText(
        objectId
            .split('_')
            .filter(Boolean)
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
            .join(' ')
    );
}

function decodeTdlBuffer(buffer) {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
        return buffer.slice(2).toString('utf16le');
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
        const swapped = Buffer.allocUnsafe(buffer.length - 2);
        for (let i = 2; i + 1 < buffer.length; i += 2) {
            swapped[i - 2] = buffer[i + 1];
            swapped[i - 1] = buffer[i];
        }
        return swapped.toString('utf16le');
    }
    let text = buffer.toString('utf8');
    // TallySchema.tdl has a garbled BOM-like prefix before the first ';;' or '[' on line 1.
    const firstCommentOrSection = text.search(/;;|\[/);
    if (firstCommentOrSection > 0 && firstCommentOrSection < 16) {
        text = text.slice(firstCommentOrSection);
    }
    return text;
}

function splitCommaList(values) {
    const result = [];
    for (const entry of values || []) {
        for (const part of entry.split(',')) {
            const cleaned = cleanText(part);
            if (cleaned) {
                result.push(cleaned);
            }
        }
    }
    return result;
}

function parseTallySchemaTdl(content) {
    const rawLines = content.split(/\r?\n/);

    // Join '+' line continuations after stripping inline ';;' comments.
    const logicalLines = [];
    let pendingLine = '';
    for (const rawLine of rawLines) {
        const withoutComment = rawLine.replace(/;;.*$/, '');
        const trimmed = cleanText(withoutComment);
        if (!trimmed) {
            if (pendingLine) {
                logicalLines.push(pendingLine);
                pendingLine = '';
            }
            continue;
        }

        if (pendingLine) {
            if (trimmed.endsWith('+')) {
                pendingLine += ' ' + cleanText(trimmed.slice(0, -1));
            } else {
                logicalLines.push(pendingLine + ' ' + trimmed);
                pendingLine = '';
            }
        } else if (trimmed.endsWith('+')) {
            pendingLine = cleanText(trimmed.slice(0, -1));
        } else {
            logicalLines.push(trimmed);
        }
    }
    if (pendingLine) {
        logicalLines.push(pendingLine);
    }

    const stores = new Map();
    const schemaObjects = new Map();
    const objectFields = new Map();

    let currentKind = null;
    let currentName = null;
    let currentAttrs = null;

    const flush = () => {
        if (!currentKind || !currentName || !currentAttrs) return;
        if (currentKind === 'Store') {
            stores.set(currentName, currentAttrs);
        } else if (currentKind === 'SchemaObject' || currentKind === '!SchemaObject') {
            schemaObjects.set(currentName, {
                id: currentName,
                isAbstract: currentKind === '!SchemaObject',
                attrs: currentAttrs,
            });
        } else if (currentKind === 'ObjectField') {
            objectFields.set(currentName, currentAttrs);
        }
    };

    for (const line of logicalLines) {
        const headerMatch = line.match(/^\[([^\]:]+)\s*:\s*(.+?)\]$/);
        if (headerMatch) {
            flush();
            currentKind = cleanText(headerMatch[1]);
            currentName = cleanText(headerMatch[2]);
            currentAttrs = {};
            continue;
        }

        if (!currentKind) continue;

        const colonIdx = line.indexOf(':');
        if (colonIdx !== -1) {
            const key = cleanText(line.slice(0, colonIdx));
            const val = cleanText(line.slice(colonIdx + 1));
            if (!currentAttrs[key]) {
                currentAttrs[key] = [];
            }
            currentAttrs[key].push(val);
        }
    }
    flush();

    return { stores, schemaObjects, objectFields };
}

function resolveObjectField(fieldName, objectFields, cache, visiting = new Set()) {
    if (cache.has(fieldName)) {
        return cache.get(fieldName);
    }
    if (visiting.has(fieldName)) {
        return {};
    }

    const raw = objectFields.get(fieldName);
    if (!raw) {
        return {};
    }

    visiting.add(fieldName);
    let resolved = {};

    const useTargets = raw.Use || [];
    if (useTargets.length > 0) {
        const baseResolved = resolveObjectField(useTargets[0], objectFields, cache, visiting);
        resolved = { ...baseResolved };
    }

    for (const [key, values] of Object.entries(raw)) {
        if (key === 'Use') continue;
        resolved[key] = values;
    }

    visiting.delete(fieldName);
    cache.set(fieldName, resolved);
    return resolved;
}

function collectResolvedFields(schemaObj, objectFields, resolvedCache) {
    const collected = [];
    const seenFields = new Set();

    function walkField(fieldName) {
        if (seenFields.has(fieldName)) return;
        seenFields.add(fieldName);

        const resolved = resolveObjectField(fieldName, objectFields, resolvedCache);
        const tdlNames = resolved['TDL Names']?.[0];
        const refObject = resolved['Ref Object']?.[0];
        const subFields = splitCommaList(resolved.Fields);

        if (tdlNames) {
            collected.push({ fieldName, tdlName: cleanText(tdlNames), resolved });
        }

        // Inline transparent Aggregate groupings declare sub-fields via Fields without Ref Object.
        if (subFields.length > 0 && !refObject) {
            for (const subField of subFields) {
                walkField(subField);
            }
        }
    }

    for (const fieldName of splitCommaList(schemaObj.attrs.Fields)) {
        walkField(fieldName);
    }

    return collected;
}

function sanitizeFileName(name) {
    return cleanText(name).replace(/[<>:"/\\|?*]/g, '_');
}

function buildCanonicalSchemaNames(schemaObjects) {
    const idToName = new Map();
    const usedNormNames = new Map();

    // First pass: assign overridden names and non-overridden primary candidates.
    const orderedIds = Array.from(schemaObjects.keys());
    for (const id of orderedIds) {
        const so = schemaObjects.get(id);
        if (so.isAbstract || id.includes('_RESERVE_')) continue;

        const aliases = splitCommaList(so.attrs.Alias);
        let candidate = COLLISION_NAME_OVERRIDES[id] || aliases[0] || humanizeObjectId(id);
        candidate = sanitizeFileName(candidate);

        const norm = normalizeKey(candidate);
        if (usedNormNames.has(norm)) {
            // Fallback disambiguation if any unexpected alias collision occurs.
            const fallback = sanitizeFileName(`${humanizeObjectId(id)} (${candidate})`);
            idToName.set(id, fallback);
            usedNormNames.set(normalizeKey(fallback), id);
        } else {
            idToName.set(id, candidate);
            usedNormNames.set(norm, id);
        }
    }

    return idToName;
}

function sortObjectKeys(obj) {
    const sorted = {};
    for (const key of Object.keys(obj).sort((a, b) => a.localeCompare(b, 'en'))) {
        sorted[key] = obj[key];
    }
    return sorted;
}

function buildSchemaDataset(inputPath) {
    const buffer = fs.readFileSync(inputPath);
    const content = decodeTdlBuffer(buffer);
    const { stores, schemaObjects, objectFields } = parseTallySchemaTdl(content);

    const resolvedFieldCache = new Map();
    const idToSchemaName = buildCanonicalSchemaNames(schemaObjects);

    // Collect fields for each concrete non-reserve schema object.
    const collectedBySchemaId = new Map();
    const referencedTargetIds = new Set();

    for (const [id, so] of schemaObjects.entries()) {
        if (so.isAbstract || id.includes('_RESERVE_')) continue;
        const fields = collectResolvedFields(so, objectFields, resolvedFieldCache);
        collectedBySchemaId.set(id, fields);

        if (fields.length > 0) {
            for (const { resolved } of fields) {
                const refObj = resolved['Ref Object']?.[0];
                const objName = resolved['Object Name']?.[0];
                if (refObj && schemaObjects.has(refObj)) {
                    referencedTargetIds.add(refObj);
                }
                if (objName && schemaObjects.has(objName)) {
                    referencedTargetIds.add(objName);
                }
            }
        }
    }

    // Emit schemas that have at least one TDL property or are referenced via Object Name / Ref Object.
    const schemas = new Map();
    const allPrimarySchemas = {};
    const stats = {
        totalParsedObjects: schemaObjects.size,
        emittedSchemas: 0,
        primarySchemas: 0,
        totalProperties: 0,
        complexProperties: 0,
        scalarObjectRefProperties: 0,
    };

    for (const [id, so] of schemaObjects.entries()) {
        if (so.isAbstract || id.includes('_RESERVE_')) continue;

        const fields = collectedBySchemaId.get(id) || [];
        if (fields.length === 0 && !referencedTargetIds.has(id)) {
            continue;
        }

        const schemaName = idToSchemaName.get(id);
        const aliases = splitCommaList(so.attrs.Alias);
        const sdfId = so.attrs.SDFID?.[0] ? cleanText(so.attrs.SDFID[0]) : undefined;
        const isPrimary = so.attrs['Is Primary']?.[0] === 'Yes';

        const properties = {};
        const complexProperties = {};
        const seenNormProps = new Set();

        for (const { tdlName, resolved } of fields) {
            const propNorm = normalizeKey(tdlName);
            if (seenNormProps.has(propNorm)) {
                continue;
            }
            seenNormProps.add(propNorm);

            const fieldType = resolved.Type?.[0] ? cleanText(resolved.Type[0]) : 'String';
            const isRepeated = resolved['Is Repeated']?.[0] === 'Yes' ? 'Yes' : 'No';
            const refObjectId = resolved['Ref Object']?.[0] ? cleanText(resolved['Ref Object'][0]) : undefined;
            const objectNameId = resolved['Object Name']?.[0] ? cleanText(resolved['Object Name'][0]) : undefined;

            if (fieldType === 'Aggregate' && refObjectId && idToSchemaName.has(refObjectId)) {
                const targetSchemaName = idToSchemaName.get(refObjectId);
                const meta = {
                    'Object Name': targetSchemaName,
                };
                if (isRepeated === 'Yes') {
                    meta['Is Repeated'] = 'Yes';
                }

                properties[tdlName] = {
                    Name: tdlName,
                    IsComplex: true,
                    Meta: meta,
                };
                complexProperties[tdlName] = targetSchemaName;
                stats.complexProperties++;
            } else {
                const datatype =
                    fieldType === 'Aggregate'
                        ? 'Aggregate'
                        : TYPE_TO_DATATYPE[fieldType] || fieldType;
                const meta = {
                    'Is Repeated': isRepeated,
                    Datatype: datatype,
                };

                if (objectNameId && idToSchemaName.has(objectNameId)) {
                    meta['Object Name'] = idToSchemaName.get(objectNameId);
                    stats.scalarObjectRefProperties++;
                }

                properties[tdlName] = {
                    Name: tdlName,
                    IsComplex: false,
                    Meta: meta,
                };
            }

            stats.totalProperties++;
        }

        const schemaMeta = {};
        const extraAliases = aliases.filter((a) => normalizeKey(a) !== normalizeKey(schemaName));
        if (extraAliases.length > 0) {
            schemaMeta.Aliases = extraAliases.join(', ');
        }
        if (sdfId) {
            schemaMeta['SDF Id'] = sdfId;
        }
        if (isPrimary) {
            schemaMeta['Is Primary'] = 'Yes';
            const allKey = sdfId && !(sdfId in allPrimarySchemas) ? sdfId : schemaName;
            allPrimarySchemas[allKey] = schemaName;
            stats.primarySchemas++;
        }

        schemas.set(schemaName, {
            Properties: sortObjectKeys(properties),
            Meta: schemaMeta,
            ComplexProperties: sortObjectKeys(complexProperties),
            Name: schemaName,
        });
        stats.emittedSchemas++;
    }

    return {
        schemas,
        allPrimarySchemas: sortObjectKeys(allPrimarySchemas),
        storePrimaryCount: splitCommaList(stores.get('MasterVoucherStore')?.SchemaObjects).length,
        stats,
    };
}

function writeSchemaDirectory(outputDir, schemas, allPrimarySchemas) {
    if (fs.existsSync(outputDir)) {
        for (const entry of fs.readdirSync(outputDir)) {
            if (entry.endsWith('.json')) {
                fs.unlinkSync(path.join(outputDir, entry));
            }
        }
    } else {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    const indexNames = Array.from(schemas.keys()).sort((a, b) => a.localeCompare(b, 'en'));

    for (const schemaName of indexNames) {
        const filePath = path.join(outputDir, `${schemaName}.json`);
        fs.writeFileSync(filePath, JSON.stringify(schemas.get(schemaName), null, 2) + '\n', 'utf8');
    }

    fs.writeFileSync(
        path.join(outputDir, 'AllSchemas.json'),
        JSON.stringify(allPrimarySchemas, null, 2) + '\n',
        'utf8'
    );
    fs.writeFileSync(
        path.join(outputDir, 'index.json'),
        JSON.stringify(indexNames, null, 2) + '\n',
        'utf8'
    );

    return indexNames;
}

function main() {
    const inputPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_INPUT_PATH;
    const version = process.argv[3] || DEFAULT_VERSION;

    if (!fs.existsSync(inputPath)) {
        console.error(`Error: TallySchema.tdl not found at ${inputPath}`);
        process.exit(1);
    }

    const outputDir = path.join(WORKSPACE_ROOT, 'server', 'data', version, 'Schema');
    console.log(`Parsing ${inputPath}...`);
    const { schemas, allPrimarySchemas, storePrimaryCount, stats } = buildSchemaDataset(inputPath);
    const indexNames = writeSchemaDirectory(outputDir, schemas, allPrimarySchemas);

    console.log(`Generated ${indexNames.length} schema files in ${outputDir}`);
    console.log(
        `Summary: primary=${stats.primarySchemas} (store list=${storePrimaryCount}), ` +
            `properties=${stats.totalProperties}, complex=${stats.complexProperties}, ` +
            `scalarObjectRefs=${stats.scalarObjectRefProperties}`
    );
}

if (require.main === module) {
    main();
}

module.exports = {
    parseTallySchemaTdl,
    buildSchemaDataset,
    writeSchemaDirectory,
};
