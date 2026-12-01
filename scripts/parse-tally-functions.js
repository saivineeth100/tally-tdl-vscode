/**
 * Extracts all built-in C/C++ TDL functions ($$...) from tdlserver.dll
 * (and supplementary TallyPrime runtime-only built-ins) into JSON files under
 * server/data/<version>/Function/.
 *
 * Usage:
 *   node scripts/parse-tally-functions.js [tdlserverDllPath] [version] [tallyExePath]
 *
 * Defaults:
 *   tdlserverDllPath = C:\Program Files\TallyPrimeDeveloper_7\tdlserver.dll
 *   version          = 7.0
 *   tallyExePath     = C:\Program Files\TallyPrime_7\tally.exe
 */

const fs = require('fs');
const path = require('path');

const WORKSPACE_ROOT = path.join(__dirname, '..');
const DEFAULT_DLL_PATH = 'C:\\Program Files\\TallyPrimeDeveloper_7\\tdlserver.dll';
const DEFAULT_TALLY_EXE_PATH = 'C:\\Program Files\\TallyPrime_7\\tally.exe';
const DEFAULT_VERSION = '7.0';

const STRUCT_STRIDE = 1832;
const PARAM_OFFSET = 72;
const PARAM_STRIDE = 88;
const MAX_PARAMS = 20;

const CATEGORY_NAMES = {
    0: 'Generic',
    1: 'String',
    2: 'Maths',
    3: 'Amount',
    4: 'Quantity',
    5: 'Rate',
    6: 'Variable',
    7: 'Layout',
    8: 'Object Collection',
    9: 'Module',
    10: 'DLL',
    11: 'ODBC',
    12: 'Print',
    13: 'GUI',
    14: 'System',
    15: 'Business',
    16: 'Date',
    17: 'Company Property',
    18: 'License',
    19: 'Application Management',
    20: 'Time',
    21: 'DateTime',
    22: 'Duration',
    23: 'Exchange',
};

const EXECUTION_MODES = {
    0: 'Hybrid',
    1: 'Server',
    2: 'Client',
};

const RETURN_TYPES = {
    1: 'Logical',
    6: 'Long',
    8: 'Number',
    9: 'Amount',
    10: 'Rate of Exchange',
    11: 'Quantity',
    12: 'Rate',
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
    21: 'Time',
    22: 'DateTime',
    23: 'Duration',
    24: 'FlagSet',
    25: 'NumSet',
};

const PARAM_TYPES = {
    1: 'Keyword',
    2: 'Identifier',
    3: 'Value',
    4: 'ExpressionEx',
};

const REFERS_TO_OVERRIDES = {
    2: 'Report ',
    6: 'Field ',
    13: 'Collection ',
    15: 'Variable ',
    30: 'COM Interface ',
    32: 'Rule Set ',
    33: 'Name Set ',
    54: 'Notification ',
    55: 'Key Value Map ',
    58: 'System Formulae',
};

/**
 * Supplementary built-ins compiled into tally.exe runtime outside tdlserver.dll's
 * 1,452-entry descriptor table.
 */
const TALLY_EXE_SUPPLEMENTARY = [
    {
        symbol: '$$NumTallyPlugins',
        name: 'NumTallyPlugins',
        category: 'System',
        description: 'This function returns the number of loaded Tally plugins.',
        returnType: 'Long',
        executionMode: 'Client',
        parameters: [],
        isInternal: true,
    },
];

/**
 * Minimal PE64 section & address translator.
 * @param {Buffer} buf
 */
function parsePe64(buf) {
    if (buf.readUInt16LE(0) !== 0x5a4d) {
        throw new Error('Invalid MZ header');
    }
    const peOff = buf.readUInt32LE(0x3c);
    if (buf.readUInt32LE(peOff) !== 0x00004550) {
        throw new Error('Invalid PE signature');
    }
    const numSections = buf.readUInt16LE(peOff + 6);
    const optSize = buf.readUInt16LE(peOff + 20);
    const optOff = peOff + 24;
    const magic = buf.readUInt16LE(optOff);
    if (magic !== 0x20b) {
        throw new Error(`Expected PE32+ (0x20b), got 0x${magic.toString(16)}`);
    }
    const imageBase = buf.readBigUInt64LE(optOff + 24);
    const secStart = optOff + optSize;
    const sections = [];

    for (let i = 0; i < numSections; i++) {
        const sOff = secStart + i * 40;
        const name = buf.subarray(sOff, sOff + 8).toString('ascii').replace(/\0+$/, '');
        const virtualSize = buf.readUInt32LE(sOff + 8);
        const virtualAddress = buf.readUInt32LE(sOff + 12);
        const rawSize = buf.readUInt32LE(sOff + 16);
        const rawPtr = buf.readUInt32LE(sOff + 20);
        sections.push({ name, virtualSize, virtualAddress, rawSize, rawPtr });
    }

    function rvaToOffset(rva) {
        for (const s of sections) {
            const span = Math.max(s.virtualSize, s.rawSize);
            if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
                const fo = s.rawPtr + (rva - s.virtualAddress);
                if (fo >= 0 && fo < buf.length) return fo;
            }
        }
        return -1;
    }

    function offsetToRva(off) {
        for (const s of sections) {
            if (off >= s.rawPtr && off < s.rawPtr + s.rawSize) {
                return s.virtualAddress + (off - s.rawPtr);
            }
        }
        return -1;
    }

    function vaToOffset(vaBig) {
        if (vaBig < imageBase) return -1;
        const diff = vaBig - imageBase;
        if (diff > 0x7fffffffn) return -1;
        return rvaToOffset(Number(diff));
    }

    return { imageBase, sections, rvaToOffset, offsetToRva, vaToOffset };
}

/**
 * Reads a null-terminated UTF-16LE string at a PE virtual address.
 * @param {Buffer} buf
 * @param {ReturnType<typeof parsePe64>} pe
 * @param {bigint} vaBig
 */
function readUtf16AtVa(buf, pe, vaBig) {
    const fo = pe.vaToOffset(vaBig);
    if (fo < 0 || fo + 2 > buf.length) return null;
    let end = fo;
    const limit = Math.min(buf.length - 1, fo + 8192);
    while (end < limit) {
        if (buf.readUInt16LE(end) === 0) {
            return buf.subarray(fo, end).toString('utf16le');
        }
        end += 2;
    }
    return null;
}

/**
 * Extracts all KeywordSet definitions initialized via the static RIP-relative
 * initializer sequence in tdlserver.dll's .text section.
 * @param {Buffer} buf
 * @param {ReturnType<typeof parsePe64>} pe
 */
function extractKeywordSets(buf, pe) {
    const textSec = pe.sections.find((s) => s.name === '.text');
    if (!textSec) return new Map();

    const start = textSec.rawPtr;
    const end = start + textSec.rawSize - 42;
    const rawSlots = new Map();

    // Pattern:
    //   48 8D 05 <i32>   lea rax, [rip + name]
    //   48 89 05 <i32>   mov qword ptr [rip + slot], rax
    //   48 8D 05 <i32>   lea rax, [rip + arr]
    //   48 89 05 <i32>   mov qword ptr [rip + slot+8], rax
    //   0F BF 05 <i32>   movsx eax, word ptr [rip + cnt]
    //   89 05    <i32>   mov dword ptr [rip + slot+16], eax
    for (let fo = start; fo < end; fo++) {
        if (
            buf[fo] === 0x48 && buf[fo + 1] === 0x8d && buf[fo + 2] === 0x05 &&
            buf[fo + 7] === 0x48 && buf[fo + 8] === 0x89 && buf[fo + 9] === 0x05 &&
            buf[fo + 14] === 0x48 && buf[fo + 15] === 0x8d && buf[fo + 16] === 0x05 &&
            buf[fo + 21] === 0x48 && buf[fo + 22] === 0x89 && buf[fo + 23] === 0x05 &&
            buf[fo + 28] === 0x0f && buf[fo + 29] === 0xbf && buf[fo + 30] === 0x05 &&
            buf[fo + 35] === 0x89 && buf[fo + 36] === 0x05
        ) {
            const baseRva = pe.offsetToRva(fo);
            const nameVa = pe.imageBase + BigInt(baseRva + 7 + buf.readInt32LE(fo + 3));
            const slotVa = pe.imageBase + BigInt(baseRva + 14 + buf.readInt32LE(fo + 10));
            const arrVa = pe.imageBase + BigInt(baseRva + 21 + buf.readInt32LE(fo + 17));
            const cntVa = pe.imageBase + BigInt(baseRva + 35 + buf.readInt32LE(fo + 31));
            const cntOff = pe.vaToOffset(cntVa);
            if (cntOff < 0) continue;

            const name = readUtf16AtVa(buf, pe, nameVa);
            const cnt = buf.readInt16LE(cntOff);
            if (!name || cnt <= 0) continue;

            rawSlots.set(slotVa, { name, arrVa, cnt });
        }
    }

    // Locate 'Desc Type' (ID 2) and 'Import State' (ID 50) to establish the exact slot stride (0x30).
    let descSlot = null;
    let importSlot = null;
    for (const [slotVa, entry] of rawSlots.entries()) {
        if (entry.name === 'Desc Type') descSlot = slotVa;
        if (entry.name === 'Import State') importSlot = slotVa;
    }
    if (descSlot === null || importSlot === null) {
        throw new Error('Could not anchor KeywordSet table (Desc Type / Import State missing)');
    }

    const slotStride = (importSlot - descSlot) / 48n;
    const slot0 = descSlot - 2n * slotStride;

    const keywordSetsById = new Map();
    const descTypeById = new Map();

    for (const [slotVa, entry] of rawSlots.entries()) {
        const idxBig = (slotVa - slot0) / slotStride;
        if (idxBig < 0n || idxBig > 500n) continue;
        const idx = Number(idxBig);

        const afo = pe.vaToOffset(entry.arrVa);
        if (afo < 0) continue;

        // Detect 2-QWORD [id, labelPtr] vs 3-QWORD [id, labelPtr, canonicalPtr] item stride.
        const q2 = buf.readBigUInt64LE(afo + 16);
        const itemQwords = q2 < 0x10000n ? 2 : 3;

        const keywordLabels = [];
        for (let j = 0; j < entry.cnt; j++) {
            const itemOff = afo + j * itemQwords * 8;
            if (itemOff + 16 > buf.length) break;
            const itemId = Number(buf.readBigUInt64LE(itemOff));
            const labelPtr = buf.readBigUInt64LE(itemOff + 8);
            const label = readUtf16AtVa(buf, pe, labelPtr);
            if (label) {
                keywordLabels.push(label);
                if (idx === 2 && !descTypeById.has(itemId)) {
                    descTypeById.set(itemId, label);
                }
            }
        }

        const uniqueSorted = [...new Set(keywordLabels)].sort((a, b) => a.localeCompare(b));
        keywordSetsById.set(idx, {
            name: entry.name,
            keywords: uniqueSorted.join(', '),
        });
    }

    return { keywordSetsById, descTypeById };
}

/**
 * Locates the contiguous 1832-byte built-in function descriptor table in .data.
 * @param {Buffer} buf
 * @param {ReturnType<typeof parsePe64>} pe
 */
function findFunctionTableBounds(buf, pe) {
    const marker = Buffer.from('$$LicenseInfo\0', 'utf16le');
    const strOff = buf.indexOf(marker);
    if (strOff < 0) {
        throw new Error('Could not find $$LicenseInfo UTF-16LE anchor in tdlserver.dll');
    }
    const strVa = pe.imageBase + BigInt(pe.offsetToRva(strOff));
    const vaBuf = Buffer.alloc(8);
    vaBuf.writeBigUInt64LE(strVa, 0);

    const dataSec = pe.sections.find((s) => s.name === '.data');
    if (!dataSec) throw new Error('Missing .data section in tdlserver.dll');

    let anchorOff = -1;
    let searchFrom = dataSec.rawPtr;
    const dataEnd = dataSec.rawPtr + dataSec.rawSize - STRUCT_STRIDE;
    while (searchFrom < dataEnd) {
        const hit = buf.indexOf(vaBuf, searchFrom);
        if (hit < 0 || hit >= dataEnd) break;
        const nextName = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(hit + STRUCT_STRIDE));
        if (nextName && nextName.startsWith('$$')) {
            anchorOff = hit;
            break;
        }
        searchFrom = hit + 8;
    }

    if (anchorOff < 0) {
        throw new Error('Could not locate 1832-byte FunctionDescriptor table in .data');
    }

    let startOff = anchorOff;
    while (startOff - STRUCT_STRIDE >= dataSec.rawPtr) {
        const prevName = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(startOff - STRUCT_STRIDE));
        if (!prevName || !prevName.startsWith('$$')) break;
        startOff -= STRUCT_STRIDE;
    }

    let endOff = anchorOff;
    while (endOff + STRUCT_STRIDE <= dataEnd) {
        const nextName = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(endOff + STRUCT_STRIDE));
        if (!nextName || !nextName.startsWith('$$')) break;
        endOff += STRUCT_STRIDE;
    }

    return { startOff, endOff };
}

/**
 * Parses all built-in functions from tdlserver.dll and optional tally.exe checks.
 */
function parseTdlFunctions(dllPath = DEFAULT_DLL_PATH, version = DEFAULT_VERSION, tallyExePath = DEFAULT_TALLY_EXE_PATH) {
    if (!fs.existsSync(dllPath)) {
        throw new Error(`tdlserver.dll not found at: ${dllPath}`);
    }

    const buf = fs.readFileSync(dllPath);
    const pe = parsePe64(buf);
    const { keywordSetsById, descTypeById } = extractKeywordSets(buf, pe);
    const { startOff, endOff } = findFunctionTableBounds(buf, pe);

    /** @type {Map<string, { category: string, entry: object }>} */
    const parsedByKey = new Map();
    let hiddenCount = 0;

    for (let off = startOff; off <= endOff; off += STRUCT_STRIDE) {
        const fullName = readUtf16AtVa(buf, pe, buf.readBigUInt64LE(off));
        if (!fullName || !fullName.startsWith('$$')) continue;

        const cleanName = fullName.slice(2);
        const isInternal = buf.readUInt32LE(off + 24) !== 0;
        if (isInternal) hiddenCount++;

        const totalParams = buf.readUInt32LE(off + 28);
        const returnTypeId = buf.readUInt32LE(off + 32);
        const categoryId = buf.readUInt32LE(off + 36);
        const execModeId = buf.readUInt32LE(off + 40);
        const descVa = buf.readBigUInt64LE(off + 48);
        const description = readUtf16AtVa(buf, pe, descVa) || '';

        const categoryName = CATEGORY_NAMES[categoryId] || 'Generic';
        const parameters = [];
        let mandatoryCount = 0;

        for (let pi = 0; pi < Math.min(totalParams, MAX_PARAMS); pi++) {
            const pOff = off + PARAM_OFFSET + pi * PARAM_STRIDE;
            const isVarArg = buf.readUInt32LE(pOff + 4) === 1;
            const paramTypeId = buf.readUInt32LE(pOff + 8);
            const refersToId = buf.readUInt32LE(pOff + 12);
            const refersToSubId = buf.readUInt32LE(pOff + 16);
            const isMandatory = buf.readUInt32LE(pOff + 44) === 0;
            const datatypeId = buf.readUInt32LE(pOff + 52);
            const keywordSetId = buf.readUInt32LE(pOff + 56);
            const pDescVa = buf.readBigUInt64LE(pOff + 64);
            const pDesc = readUtf16AtVa(buf, pe, pDescVa) || '';

            if (isMandatory) mandatoryCount++;

            const paramObj = {
                Description: pDesc,
                'Parameter Type': PARAM_TYPES[paramTypeId] || 'Value',
            };

            // Tally Developer only emits Datatype for Value parameters.
            if (paramTypeId === 3 && PARAM_DATATYPES[datatypeId]) {
                paramObj.Datatype = PARAM_DATATYPES[datatypeId];
            }

            paramObj['Is Mandatory'] = isMandatory ? 'Yes' : 'No';

            if (refersToId !== 0) {
                let refLabel = REFERS_TO_OVERRIDES[refersToId] || (descTypeById.get(refersToId) ? `${descTypeById.get(refersToId)} ` : '');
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
            'Total Parameters': String(totalParams),
            'Total Mandatory Parameters': String(mandatoryCount),
        };
        if (categoryId !== 0) {
            meta.Category = categoryName;
        }
        meta['Execution Mode'] = EXECUTION_MODES[execModeId] || 'Client';
        if (RETURN_TYPES[returnTypeId]) {
            meta['Return Type'] = RETURN_TYPES[returnTypeId];
        }
        if (isInternal) {
            meta['Is Internal'] = 'Yes';
        }

        parsedByKey.set(cleanName.toLowerCase(), {
            category: categoryName,
            entry: {
                Description: description,
                Parameters: parameters,
                Meta: meta,
                Name: cleanName,
            },
        });
    }

    // Add runtime-only Tally.exe built-ins verified in TallyPrime executable.
    let tallyExeAdded = 0;
    if (tallyExePath && fs.existsSync(tallyExePath)) {
        const exeBuf = fs.readFileSync(tallyExePath);
        for (const extra of TALLY_EXE_SUPPLEMENTARY) {
            if (exeBuf.includes(Buffer.from(extra.symbol, 'utf16le')) && !parsedByKey.has(extra.name.toLowerCase())) {
                const meta = {
                    'Total Parameters': String(extra.parameters.length),
                    'Total Mandatory Parameters': String(extra.parameters.filter((p) => p['Is Mandatory'] === 'Yes').length),
                    Category: extra.category,
                    'Execution Mode': extra.executionMode,
                    'Return Type': extra.returnType,
                };
                if (extra.isInternal) meta['Is Internal'] = 'Yes';
                parsedByKey.set(extra.name.toLowerCase(), {
                    category: extra.category,
                    entry: {
                        Description: extra.description,
                        Parameters: extra.parameters,
                        Meta: meta,
                        Name: extra.name,
                    },
                });
                tallyExeAdded++;
            }
        }
    }

    // Group entries by category name, sorted alphabetically within each category.
    const byCategory = new Map();
    for (const { category, entry } of parsedByKey.values()) {
        if (!byCategory.has(category)) byCategory.set(category, []);
        byCategory.get(category).push(entry);
    }

    const outDir = path.join(WORKSPACE_ROOT, 'server', 'data', version, 'Function');
    fs.mkdirSync(outDir, { recursive: true });
    for (const existingFile of fs.readdirSync(outDir)) {
        if (existingFile.endsWith('.json')) {
            fs.unlinkSync(path.join(outDir, existingFile));
        }
    }

    const categoriesSorted = [...byCategory.keys()].sort((a, b) => a.localeCompare(b));
    const allFunctionsList = [];

    for (const cat of categoriesSorted) {
        const items = byCategory.get(cat).sort((a, b) => a.Name.localeCompare(b.Name));
        const catObj = {};
        for (const item of items) {
            catObj[item.Name] = item;
            allFunctionsList.push(item.Name);
        }
        fs.writeFileSync(path.join(outDir, `${cat}.json`), JSON.stringify(catObj, null, 2) + '\n', 'utf8');
    }

    fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(categoriesSorted, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(outDir, 'AllFunctions.json'), JSON.stringify(allFunctionsList, null, 2) + '\n', 'utf8');

    return {
        outDir,
        totalFunctions: parsedByKey.size,
        hiddenCount,
        publicCount: parsedByKey.size - tallyExeAdded - hiddenCount,
        tallyExeAdded,
        categoriesCount: categoriesSorted.length,
        keywordSetsExtracted: keywordSetsById.size,
    };
}

if (require.main === module) {
    const dllArg = process.argv[2] || DEFAULT_DLL_PATH;
    const versionArg = process.argv[3] || DEFAULT_VERSION;
    const exeArg = process.argv[4] || DEFAULT_TALLY_EXE_PATH;
    const res = parseTdlFunctions(dllArg, versionArg, exeArg);
    console.log(
        `Generated ${res.categoriesCount} category files (${res.totalFunctions} functions: ` +
        `${res.publicCount} public, ${res.hiddenCount} internal, ${res.tallyExeAdded} tally.exe-only) ` +
        `in ${res.outDir} (KeywordSets extracted: ${res.keywordSetsExtracted})`
    );
}

module.exports = {
    parseTdlFunctions,
    parsePe64,
    readUtf16AtVa,
    extractKeywordSets,
    DEFAULT_DLL_PATH,
    DEFAULT_TALLY_EXE_PATH,
    DEFAULT_VERSION,
};
