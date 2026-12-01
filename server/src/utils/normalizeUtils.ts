/**
 * Normalize a definition type name for matching
 * Removes spaces and converts to lowercase
 */
export function normalizeTypeName(name: string): string {
    if (!name) return '';
    return name.replace(/\s+/g, '').toLowerCase();
}
/**
 * Normalize a definition type name for matching
 * Removes spaces and converts to lowercase
 */
export function normalizeXMLTypeName(name: string): string {
    if (!name) return '';
    return name.replace(/\s+/g, '').toUpperCase();
}

/**
 * Returns true if the normalized definition type represents an Include/Import file reference.
 */
export function isIncludeDefinitionType(defType: string): boolean {
    const norm = normalizeTypeName(defType);
    return norm === 'include' || norm === 'import' || norm === '@@include';
}

const TDL_PREFIX_RE = /^(?:_+|\$\$|##|@@|[#@$])\$?/;

/**
 * Strips leading TDL sigil prefixes (`$$`, `##`, `@@`, `_$`, `__$`, `#`, `@`, `$`).
 */
export function stripTdlPrefix(text: string): { prefix: string; name: string } {
    if (!text) return { prefix: '', name: '' };
    const trimmed = text.trim();
    const ancestorMatch = trimmed.match(/^(_+\$)(.*)$/);
    if (ancestorMatch) {
        return { prefix: ancestorMatch[1], name: ancestorMatch[2] };
    }
    const stdMatch = trimmed.match(/^(\$\$|##|@@|[#@$])(.*)$/);
    if (stdMatch) {
        return { prefix: stdMatch[1], name: stdMatch[2] };
    }
    return { prefix: '', name: trimmed };
}