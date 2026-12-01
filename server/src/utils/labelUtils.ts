/**
 * Multi-format TDL statement label parser, stepper, comparator, and step-inference engine.
 * Supports:
 * - Pure numeric with optional zero padding (`001`, `10`, `00`)
 * - Pure alphabetic (`a`, `aa`, `Z`, `AZ`)
 * - Alpha prefix + numeric suffix (`A01`, `Step05`, `abc99`)
 * - Numeric prefix + alpha suffix (`18A`, `10a`)
 */

export type ParsedLabel =
    | { kind: 'numeric'; raw: string; value: number; hasLeadingZero: boolean }
    | { kind: 'alpha'; raw: string }
    | { kind: 'alphaNumeric'; raw: string; prefix: string; numRaw: string; value: number; hasLeadingZero: boolean }
    | { kind: 'numericAlpha'; raw: string; numRaw: string; numValue: number; suffix: string };

const NUMERIC_RE = /^\d+$/;
const ALPHA_RE = /^[a-zA-Z]+$/;
const ALPHA_NUM_RE = /^([^0-9]+)(\d+)$/;
const NUM_ALPHA_RE = /^(\d+)([a-zA-Z]+)$/;

export function parseLabel(label: string): ParsedLabel | null {
    if (!label) return null;

    if (NUMERIC_RE.test(label)) {
        return {
            kind: 'numeric',
            raw: label,
            value: parseInt(label, 10),
            hasLeadingZero: label.startsWith('0'),
        };
    }

    const alphaNumMatch = label.match(ALPHA_NUM_RE);
    if (alphaNumMatch) {
        const [, prefix, numRaw] = alphaNumMatch;
        return {
            kind: 'alphaNumeric',
            raw: label,
            prefix,
            numRaw,
            value: parseInt(numRaw, 10),
            hasLeadingZero: numRaw.startsWith('0'),
        };
    }

    const numAlphaMatch = label.match(NUM_ALPHA_RE);
    if (numAlphaMatch) {
        const [, numRaw, suffix] = numAlphaMatch;
        return {
            kind: 'numericAlpha',
            raw: label,
            numRaw,
            numValue: parseInt(numRaw, 10),
            suffix,
        };
    }

    if (ALPHA_RE.test(label)) {
        return { kind: 'alpha', raw: label };
    }

    return null;
}

function formatNumericPart(value: number, width: number, hasLeadingZero: boolean): string {
    const strNum = value.toString();
    if (hasLeadingZero && strNum.length < width) {
        return strNum.padStart(width, '0');
    }
    return strNum;
}

function stepAlphabeticOnce(label: string, direction: 1 | -1): string | null {
    const chars = label.split('');
    let carryOrBorrow = true;

    for (let i = chars.length - 1; i >= 0; i--) {
        if (!carryOrBorrow) break;

        const charCode = chars[i].charCodeAt(0);
        const isLower = charCode >= 97 && charCode <= 122;
        const isUpper = charCode >= 65 && charCode <= 90;

        if (direction === 1) {
            if (isLower) {
                chars[i] = charCode === 122 ? 'a' : String.fromCharCode(charCode + 1);
                carryOrBorrow = charCode === 122;
            } else if (isUpper) {
                chars[i] = charCode === 90 ? 'A' : String.fromCharCode(charCode + 1);
                carryOrBorrow = charCode === 90;
            }
        } else {
            if (isLower) {
                chars[i] = charCode === 97 ? 'z' : String.fromCharCode(charCode - 1);
                carryOrBorrow = charCode === 97;
            } else if (isUpper) {
                chars[i] = charCode === 65 ? 'Z' : String.fromCharCode(charCode - 1);
                carryOrBorrow = charCode === 65;
            }
        }
    }

    if (carryOrBorrow) {
        if (direction === 1) {
            const firstChar = chars[0];
            const isLower = firstChar >= 'a' && firstChar <= 'z';
            chars.unshift(isLower ? 'a' : 'A');
        } else {
            if (chars.length > 1) {
                chars.shift();
            } else {
                return null;
            }
        }
    }

    return chars.join('');
}

function stepAlphabetic(label: string, steps: number, direction: 1 | -1): string | null {
    let current: string | null = label;
    for (let i = 0; i < steps && current !== null; i++) {
        current = stepAlphabeticOnce(current, direction);
    }
    return current;
}

function alphaToOrdinal(alpha: string): number {
    let value = 0;
    const upper = alpha.toUpperCase();
    for (let i = 0; i < upper.length; i++) {
        value = value * 26 + (upper.charCodeAt(i) - 64);
    }
    return value;
}

export function incrementLabel(label: string, step: number = 1): string {
    if (!label || step === 0) return label;
    if (step < 0) return decrementLabel(label, -step) ?? label;

    const parsed = parseLabel(label);
    if (!parsed) return label;

    switch (parsed.kind) {
        case 'numeric':
            return formatNumericPart(parsed.value + step, parsed.raw.length, parsed.hasLeadingZero);
        case 'alphaNumeric':
            return parsed.prefix + formatNumericPart(parsed.value + step, parsed.numRaw.length, parsed.hasLeadingZero);
        case 'numericAlpha': {
            const nextSuffix = stepAlphabetic(parsed.suffix, step, 1);
            return nextSuffix !== null ? `${parsed.numRaw}${nextSuffix}` : label;
        }
        case 'alpha':
            return stepAlphabetic(parsed.raw, step, 1) ?? label;
    }
}

export function decrementLabel(label: string, step: number = 1): string | null {
    if (!label) return null;
    if (step === 0) return label;
    if (step < 0) return incrementLabel(label, -step);

    const parsed = parseLabel(label);
    if (!parsed) return null;

    switch (parsed.kind) {
        case 'numeric': {
            const nextVal = parsed.value - step;
            if (nextVal < 0) return null;
            return formatNumericPart(nextVal, parsed.raw.length, parsed.hasLeadingZero);
        }
        case 'alphaNumeric': {
            const nextVal = parsed.value - step;
            if (nextVal < 0) return null;
            return parsed.prefix + formatNumericPart(nextVal, parsed.numRaw.length, parsed.hasLeadingZero);
        }
        case 'numericAlpha': {
            const prevSuffix = stepAlphabetic(parsed.suffix, step, -1);
            return prevSuffix !== null ? `${parsed.numRaw}${prevSuffix}` : null;
        }
        case 'alpha':
            return stepAlphabetic(parsed.raw, step, -1);
    }
}

export function matchesSequencePattern(label: string, previousLabel: string): boolean {
    const curr = parseLabel(label);
    const prev = parseLabel(previousLabel);
    if (!curr || !prev) return false;

    if (curr.kind !== prev.kind) return false;
    if (curr.kind === 'alphaNumeric' && prev.kind === 'alphaNumeric') {
        return curr.prefix === prev.prefix;
    }
    if (curr.kind === 'numericAlpha' && prev.kind === 'numericAlpha') {
        return curr.numRaw === prev.numRaw;
    }
    return true;
}

/**
 * Compares two compatible labels (numeric, alphaNumeric with same prefix, alpha,
 * or mixed numeric / numericAlpha insertion labels like `18` < `18A` < `19`).
 * Returns negative if a < b, 0 if equal, positive if a > b, or null if incompatible.
 */
export function compareLabels(a: string, b: string): number | null {
    const left = parseLabel(a);
    const right = parseLabel(b);
    if (!left || !right) return null;

    if (left.kind === 'numeric' && right.kind === 'numeric') {
        return left.value - right.value;
    }
    if (left.kind === 'alphaNumeric' && right.kind === 'alphaNumeric') {
        return left.prefix === right.prefix ? left.value - right.value : null;
    }
    if (left.kind === 'alpha' && right.kind === 'alpha') {
        return alphaToOrdinal(left.raw) - alphaToOrdinal(right.raw);
    }
    if (
        (left.kind === 'numeric' || left.kind === 'numericAlpha') &&
        (right.kind === 'numeric' || right.kind === 'numericAlpha')
    ) {
        const leftNum = left.kind === 'numeric' ? left.value : left.numValue;
        const rightNum = right.kind === 'numeric' ? right.value : right.numValue;
        if (leftNum !== rightNum) {
            return leftNum - rightNum;
        }
        const leftSuffix = left.kind === 'numericAlpha' ? alphaToOrdinal(left.suffix) : 0;
        const rightSuffix = right.kind === 'numericAlpha' ? alphaToOrdinal(right.suffix) : 0;
        return leftSuffix - rightSuffix;
    }

    return null;
}

/**
 * Infers the numeric step size between two consecutive compatible numeric or alphaNumeric labels
 * when `curr > prev`. Returns null for non-increasing or non-numeric labels.
 */
export function inferNumericStep(prev: string, curr: string): number | null {
    const left = parseLabel(prev);
    const right = parseLabel(curr);
    if (!left || !right) return null;

    if (left.kind === 'numeric' && right.kind === 'numeric' && right.value > left.value) {
        return right.value - left.value;
    }
    if (
        left.kind === 'alphaNumeric' &&
        right.kind === 'alphaNumeric' &&
        left.prefix === right.prefix &&
        right.value > left.value
    ) {
        return right.value - left.value;
    }
    return null;
}
