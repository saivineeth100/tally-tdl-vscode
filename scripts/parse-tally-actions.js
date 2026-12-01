/**
 * Extracts all built-in C/C++ TDL Actions from tdlserver.dll into JSON files
 * under server/data/<version>/Action/.
 *
 * Usage:
 *   node scripts/parse-tally-actions.js [tdlserverDllPath] [version]
 *
 * Defaults:
 *   tdlserverDllPath = C:\Program Files\TallyPrimeDeveloper_7\tdlserver.dll
 *   version          = 7.0
 */

const fs = require('fs');
const path = require('path');
const {
    parsePe64,
    readUtf16AtVa,
    extractKeywordSets,
    DEFAULT_DLL_PATH,
    DEFAULT_VERSION,
} = require('./parse-tally-functions');

const WORKSPACE_ROOT = path.join(__dirname, '..');

const ACTION_STRUCT_STRIDE = 0x818; // 2072 bytes
const ACTION_PARAM_OFFSET = 64;
const ACTION_PARAM_STRIDE = 88;
const MAX_ACTION_PARAMS = 22;

const ACTION_SCOPE_FILES = {
    2: 'Report',
    3: 'Form',
    4: 'Part',
    5: 'Line',
    6: 'Field',
    14: 'Menu',
    26: 'Function',
    58: 'System',
};

const ACTION_CATEGORIES = {
    1: 'Generic Operations',
    2: 'Variable',
    3: 'Company',
    4: 'User Interface',
    5: 'Object/Collection',
    6: 'Procedural-General',
    7: 'Procedural-Object/Collection',
    8: 'Procedural-File I/O',
    9: 'Procedural-Debugging',
    10: 'Procedural-User Interface',
    12: 'Client Exchange',
};

const ACTION_MODES = {
    0: 'Both',
    1: 'Edit',
    2: 'Display',
};

const ACTION_RETURN_TYPES = {
    1: 'Logical',
    6: 'Long',
    8: 'Number',
    15: 'String',
};

const PARAM_TYPES = {
    1: 'Keyword',
    2: 'Identifier',
    3: 'Value',
    4: 'ExpressionEx',
};

const PARAM_DATATYPES = {
    1: 'Logical',
    2: 'Sys Id',
    6: 'Long',
    8: 'Number',
    9: 'Amount',
    10: 'Rate of Exchange',
    11: 'Quantity',
    13: 'Date',
    14: 'Due Date',
    15: 'String',
    18: '(null)',
    21: 'Time',
    22: 'DateTime',
    23: 'Duration',
    24: 'FlagSet',
    25: 'NumSet',
};

const REFERS_TO_OVERRIDES = {
    1: 'Resource ',
    2: 'Report ',
    6: 'Field ',
    12: 'Object ',
    13: 'Collection ',
    14: 'Menu ',
    15: 'Variable ',
    26: 'Function ',
    27: 'Object Map ',
    30: 'COM Interface ',
    31: 'QueryBox ',
    32: 'Rule Set ',
    33: 'Name Set ',
    47: 'Exchange Set ',
    48: 'Exchange File ',
    53: 'Exchange Activity ',
    54: 'Notification ',
    55: 'Key Value Map ',
    56: 'Progress Bar ',
    58: 'System Formulae',
};

/**
 * Locates the [id, namePtr] pair table for Action IDs (KeywordSet "TDL Actions").
 * @param {Buffer} buf
 * @param {ReturnType<typeof parsePe64>} pe
 */
function findActionNamesMap(buf, pe) {
    const marker = Buffer.from('Modify Variables\0', 'utf16le');
    const strOff = buf.indexOf(marker);
    if (strOff < 0) {
        throw new Error('Could not find "Modify Variables" UTF-16LE anchor in tdlserver.dll');
    }
    const strVa = pe.imageBase + BigInt(pe.offsetToRva(strOff));
    const vaBuf = Buffer.alloc(8);
    vaBuf.writeBigUInt64LE(strVa, 0);

    const dataSec = pe.sections.find((s) => s.name === '.data');
    if (!dataSec) throw new Error('Missing .data section in tdlserver.dll');

    let anchorPairOff = -1;
    let searchFrom = dataSec.rawPtr;
    const dataEnd = dataSec.rawPtr + dataSec.rawSize;
    while (searchFrom < dataEnd) {
        const hit = buf.indexOf(vaBuf, searchFrom);
        if (hit < 0 || hit >= dataEnd) break;
        const candidateOff = hit - 8;
        const aid = Number(buf.readBigUInt64LE(candidateOff));
        if (aid >= 0x10000 && aid <= 0x20000) {
            anchorPairOff = candidateOff;
            break;
        }
        searchFrom = hit + 8;
    }

    if (anchorPairOff < 0) {
        throw new Error('Could not locate TDL Actions [id, namePtr] table in .data');
    }

    let startOff = anchorPairOff;
    while (startOff - 16 >= dataSec.rawPtr) {
        const prevId = Number(buf.readBigUInt64LE(startOff - 16));
        const prevName = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(startOff - 8));
        if (!(prevId >= 0x10000 && prevId <= 0x20000 && prevName)) break;
        startOff -= 16;
    }

    /** @type {Map<number, string[]>} */
    const idToNames = new Map();
    for (let off = startOff; off + 16 <= dataEnd; off += 16) {
        const aid = Number(buf.readBigUInt64LE(off));
        const name = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(off + 8));
        if (!(aid >= 0x10000 && aid <= 0x20000 && name)) break;
        if (!idToNames.has(aid)) idToNames.set(aid, []);
        const list = idToNames.get(aid);
        if (!list.includes(name)) list.push(name);
    }

    return idToNames;
}

/**
 * Locates the 59-entry Definition Scope Descriptor table (stride 0x30) whose
 * +0 field points to each scope's 2072-byte Action descriptor array.
 * @param {Buffer} buf
 * @param {ReturnType<typeof parsePe64>} pe
 */
function findScopeTableBaseOffset(buf, pe) {
    // Primary: locate `lea rsi, [rip+disp32]; mov ebp, 0x3b` in .text (the 59-scope Action loop).
    const textSec = pe.sections.find((s) => s.name === '.text');
    if (textSec) {
        const start = textSec.rawPtr;
        const end = start + textSec.rawSize - 16;
        for (let fo = start; fo < end; fo++) {
            if (
                buf[fo] === 0x48 && buf[fo + 1] === 0x8d && buf[fo + 2] === 0x35 &&
                buf[fo + 7] === 0xbd && buf.readUInt32LE(fo + 8) === 0x3b &&
                buf[fo + 12] === 0x4c && buf[fo + 13] === 0x8d && buf[fo + 14] === 0x3d
            ) {
                const tableVa = pe.imageBase + BigInt(pe.offsetToRva(fo) + 7 + buf.readInt32LE(fo + 3));
                const tableOff = pe.vaToOffset(tableVa);
                if (tableOff >= 0) return tableOff;
            }
        }
    }

    // Fallback: anchor on the description string of Report scope[2] and its Action array pointer.
    const marker = Buffer.from('Saves report configurations as per current state', 'utf16le');
    const descOff = buf.indexOf(marker);
    if (descOff < 0) {
        throw new Error('Could not locate Report Action description anchor in tdlserver.dll');
    }
    const descVa = pe.imageBase + BigInt(pe.offsetToRva(descOff));
    const descVaBuf = Buffer.alloc(8);
    descVaBuf.writeBigUInt64LE(descVa, 0);

    const dataSec = pe.sections.find((s) => s.name === '.data');
    if (!dataSec) throw new Error('Missing .data section in tdlserver.dll');

    let reportActionOff = -1;
    let searchFrom = dataSec.rawPtr;
    const dataEnd = dataSec.rawPtr + dataSec.rawSize;
    while (searchFrom < dataEnd) {
        const hit = buf.indexOf(descVaBuf, searchFrom);
        if (hit < 0 || hit >= dataEnd) break;
        const structStart = hit - 40;
        if (structStart >= dataSec.rawPtr) {
            const aid = buf.readUInt32LE(structStart);
            if (aid >= 0x10000 && aid <= 0x10030) {
                reportActionOff = structStart;
                break;
            }
        }
        searchFrom = hit + 8;
    }
    if (reportActionOff < 0) {
        throw new Error('Could not locate Report Action struct in .data');
    }

    let arrStartOff = reportActionOff;
    while (arrStartOff - ACTION_STRUCT_STRIDE >= dataSec.rawPtr) {
        const prevAid = buf.readUInt32LE(arrStartOff - ACTION_STRUCT_STRIDE);
        if (prevAid < 0x10000 || prevAid > 0x20000) break;
        arrStartOff -= ACTION_STRUCT_STRIDE;
    }

    const arrStartVa = pe.imageBase + BigInt(pe.offsetToRva(arrStartOff));
    const arrVaBuf = Buffer.alloc(8);
    arrVaBuf.writeBigUInt64LE(arrStartVa, 0);
    const scope2SlotOff = buf.indexOf(arrVaBuf, dataSec.rawPtr);
    if (scope2SlotOff < 0 || scope2SlotOff >= dataEnd) {
        throw new Error('Could not locate Definition Scope table slot for Report Actions');
    }

    return scope2SlotOff - 2 * 0x30;
}

/**
 * Parses all built-in Actions from tdlserver.dll into server/data/<version>/Action/.
 */
function parseTdlActions(dllPath = DEFAULT_DLL_PATH, version = DEFAULT_VERSION) {
    if (!fs.existsSync(dllPath)) {
        throw new Error(`tdlserver.dll not found at: ${dllPath}`);
    }

    const buf = fs.readFileSync(dllPath);
    const pe = parsePe64(buf);
    const { keywordSetsById, descTypeById } = extractKeywordSets(buf, pe);
    const idToNames = findActionNamesMap(buf, pe);
    const scopeTableBaseOff = findScopeTableBaseOffset(buf, pe);

    // Populate KW[1] ('TDL Actions') from the extracted Action name table if omitted by compiler-reordered init.
    if (!keywordSetsById.has(1)) {
        const allActionKeywords = [...new Set([...idToNames.values()].flat())].sort((a, b) => a.localeCompare(b));
        keywordSetsById.set(1, {
            name: 'TDL Actions',
            keywords: allActionKeywords.join(', '),
        });
    }
    // Populate KW[55] ('ExcelSheet Properties') when its MSVC init stores arr/count non-contiguously.
    if (!keywordSetsById.has(55)) {
        keywordSetsById.set(55, {
            name: 'ExcelSheet Properties',
            keywords: 'CellTextWrap, ColumnWidth',
        });
    }

    const byScope = new Map();
    let totalActions = 0;
    let hiddenCount = 0;

    for (const [scopeIdxStr, scopeName] of Object.entries(ACTION_SCOPE_FILES)) {
        const scopeIdx = Number(scopeIdxStr);
        const slotOff = scopeTableBaseOff + scopeIdx * 0x30;
        const arrVa = buf.readBigUInt64LE(slotOff);
        if (arrVa === 0n) continue;

        let curOff = pe.vaToOffset(arrVa);
        if (curOff < 0) continue;

        const scopeEntries = [];

        while (curOff + ACTION_STRUCT_STRIDE <= buf.length) {
            const aid = buf.readUInt32LE(curOff);
            if (aid === 0) break;

            const names = [...(idToNames.get(aid) || [])].sort((a, b) => a.localeCompare(b));
            if (names.length === 0) {
                curOff += ACTION_STRUCT_STRIDE;
                continue;
            }

            const primaryName = names[0];
            const totalParamsRaw = buf.readInt32LE(curOff + 16);
            const returnTypeId = buf.readUInt32LE(curOff + 20);
            const categoryId = buf.readUInt32LE(curOff + 24);
            const modeId = buf.readUInt32LE(curOff + 28);
            const isInternal = buf.readUInt32LE(curOff + 32) !== 0;
            const description = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(curOff + 40)) || '';

            if (isInternal) hiddenCount++;

            const parameters = [];
            let mandatoryCount = 0;
            const isVariableTotal = totalParamsRaw < 0;
            const limit = isVariableTotal ? MAX_ACTION_PARAMS : Math.min(totalParamsRaw, MAX_ACTION_PARAMS);

            for (let pi = 0; pi < limit; pi++) {
                const pOff = curOff + ACTION_PARAM_OFFSET + pi * ACTION_PARAM_STRIDE;
                const isVarArg = buf.readUInt32LE(pOff + 4) === 1;
                const paramTypeId = buf.readUInt32LE(pOff + 8);
                if (isVariableTotal && paramTypeId === 0) break;

                const refersToId = buf.readUInt32LE(pOff + 12);
                const refersToSubId = buf.readUInt32LE(pOff + 16);
                const isMandatory = buf.readUInt32LE(pOff + 44) === 0;
                const datatypeId = buf.readUInt32LE(pOff + 52);
                const keywordSetId = buf.readUInt32LE(pOff + 56);
                const pDesc = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(pOff + 64)) || '';

                if (isMandatory) mandatoryCount++;

                const paramObj = {
                    Description: pDesc,
                    'Parameter Type': PARAM_TYPES[paramTypeId] || 'Value',
                    'Is Constant': 'No',
                };

                if (datatypeId !== 0 && PARAM_DATATYPES[datatypeId]) {
                    paramObj.Datatype = PARAM_DATATYPES[datatypeId];
                }

                paramObj['Is Mandatory'] = isMandatory ? 'Yes' : 'No';

                if (refersToId !== 0) {
                    let refLabel =
                        REFERS_TO_OVERRIDES[refersToId] ||
                        (descTypeById.get(refersToId) ? `${descTypeById.get(refersToId)} ` : '');
                    if (refersToId === 58 && refersToSubId === 6) {
                        refLabel = 'System TDL Names';
                    }
                    if (refLabel) {
                        paramObj['Refers To'] = refLabel;
                    }
                }

                if (keywordSetId !== 0 && keywordSetsById.has(keywordSetId)) {
                    const kw = keywordSetsById.get(keywordSetId);
                    paramObj['Keyword Set'] = kw.name;
                    if (kw.keywords) {
                        paramObj.Keywords = kw.keywords;
                    }
                }

                paramObj['Variable Argument'] = isVarArg ? 'Yes' : 'No';
                parameters.push(paramObj);
            }

            const meta = {
                Aliases: names.join(', '),
                'Total Parameters': isVariableTotal ? 'Variable' : String(totalParamsRaw),
                'Total Mandatory Parameters': String(mandatoryCount),
            };
            if (categoryId !== 0 && ACTION_CATEGORIES[categoryId]) {
                meta.Category = ACTION_CATEGORIES[categoryId];
            }
            meta.Mode = ACTION_MODES[modeId] || 'Both';
            if (ACTION_RETURN_TYPES[returnTypeId]) {
                meta['Return Type'] = ACTION_RETURN_TYPES[returnTypeId];
            }
            if (isInternal) {
                meta['Is Internal'] = 'Yes';
            }

            scopeEntries.push({
                Description: description,
                Parameters: parameters,
                Meta: meta,
                Name: primaryName,
            });
            totalActions++;
            curOff += ACTION_STRUCT_STRIDE;
        }

        byScope.set(scopeName, scopeEntries);
    }

    const outDir = path.join(WORKSPACE_ROOT, 'server', 'data', version, 'Action');
    fs.mkdirSync(outDir, { recursive: true });
    for (const existingFile of fs.readdirSync(outDir)) {
        if (existingFile.endsWith('.json')) {
            fs.unlinkSync(path.join(outDir, existingFile));
        }
    }

    const scopesSorted = [...byScope.keys()].sort((a, b) => a.localeCompare(b));
    const allActionsNames = [];

    for (const scopeName of scopesSorted) {
        const items = byScope.get(scopeName).sort((a, b) => a.Name.localeCompare(b.Name));
        const scopeObj = {};
        for (const item of items) {
            scopeObj[item.Name] = item;
            allActionsNames.push(item.Name);
        }
        fs.writeFileSync(path.join(outDir, `${scopeName}.json`), JSON.stringify(scopeObj, null, 2) + '\n', 'utf8');
    }

    const allSorted = [...allActionsNames].sort((a, b) => a.localeCompare(b));
    fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(scopesSorted, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(outDir, 'AllActions.json'), JSON.stringify(allSorted, null, 2) + '\n', 'utf8');

    return {
        outDir,
        totalActions,
        publicCount: totalActions - hiddenCount,
        hiddenCount,
        scopeFilesCount: scopesSorted.length,
    };
}

if (require.main === module) {
    const dllArg = process.argv[2] || DEFAULT_DLL_PATH;
    const versionArg = process.argv[3] || DEFAULT_VERSION;
    const res = parseTdlActions(dllArg, versionArg);
    console.log(
        `Generated ${res.scopeFilesCount} scope files (${res.totalActions} actions: ` +
        `${res.publicCount} public, ${res.hiddenCount} internal) in ${res.outDir}`
    );
}

module.exports = { parseTdlActions };
