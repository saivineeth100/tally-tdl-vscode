/**
 * Unit tests for settingsManager: diagnostic toggling, hideWarnings, treatWarningsAsErrors,
 * per-code severity overrides, non-mutation of cached diagnostics, and formatting rule merging.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver';
import {
    updateSettings,
    getSettings,
    getFormattingRules,
    filterDiagnostics,
    isDiagnosticsEnabled,
    shouldTreatWarningsAsErrors,
    shouldHideWarnings,
    getDiagnosticSeverity
} from '../../utils/settingsManager';

function makeDiag(code: string, severity: DiagnosticSeverity, message: string): Diagnostic {
    return {
        code,
        severity,
        message,
        range: Range.create(0, 0, 0, 5)
    };
}

describe('settingsManager', () => {
    beforeEach(() => {
        updateSettings({});
    });

    afterEach(() => {
        updateSettings({});
    });

    it('returns default flags and formatting overrides cleanly', () => {
        expect(getSettings()).toEqual({});
        expect(isDiagnosticsEnabled()).toBe(true);
        expect(shouldTreatWarningsAsErrors()).toBe(false);
        expect(shouldHideWarnings()).toBe(false);

        updateSettings({
            targetVersion: '7.0',
            formatting: { alignColons: false }
        });
        expect(getSettings().targetVersion).toBe('7.0');
        expect(getFormattingRules().alignColons).toBe(false);
    });

    it('returns empty array when diagnostics are disabled', () => {
        updateSettings({ diagnostics: { enable: false } });
        const input = [makeDiag('TDL2000', DiagnosticSeverity.Error, 'err')];
        expect(filterDiagnostics(input)).toEqual([]);
    });

    it('applies per-code severity overrides and none filtering', () => {
        updateSettings({
            diagnostics: {
                severity: {
                    TDL2000: 'none',
                    TDL2001: 'warning',
                    TDL2002: 'information',
                    TDL2003: 'hint',
                    TDL2004: 'error'
                }
            }
        });
        expect(getDiagnosticSeverity('TDL2000')).toBe('none');

        const input = [
            makeDiag('TDL2000', DiagnosticSeverity.Error, 'suppressed'),
            makeDiag('TDL2001', DiagnosticSeverity.Error, 'downgraded'),
            makeDiag('TDL2002', DiagnosticSeverity.Warning, 'info'),
            makeDiag('TDL2003', DiagnosticSeverity.Warning, 'hint'),
            makeDiag('TDL2004', DiagnosticSeverity.Warning, 'err')
        ];
        const filtered = filterDiagnostics(input);
        expect(filtered.map(d => [d.code, d.severity])).toEqual([
            ['TDL2001', DiagnosticSeverity.Warning],
            ['TDL2002', DiagnosticSeverity.Information],
            ['TDL2003', DiagnosticSeverity.Hint],
            ['TDL2004', DiagnosticSeverity.Error]
        ]);
    });

    it('prioritizes treatWarningsAsErrors over hideWarnings and never mutates original diagnostics', () => {
        const storedWarning = makeDiag('TDL2008', DiagnosticSeverity.Warning, 'warn');
        const storedError = makeDiag('TDL1000', DiagnosticSeverity.Error, 'err');
        const input = [storedWarning, storedError];

        updateSettings({
            diagnostics: {
                hideWarnings: true,
                treatWarningsAsErrors: true
            }
        });
        const promoted = filterDiagnostics(input);
        expect(promoted).toHaveLength(2);
        expect(promoted[0].severity).toBe(DiagnosticSeverity.Error);
        // Cached input diagnostic must NOT be mutated
        expect(storedWarning.severity).toBe(DiagnosticSeverity.Warning);

        // Switching to hideWarnings only restores warning suppression properly because input was unmutated
        updateSettings({
            diagnostics: {
                hideWarnings: true,
                treatWarningsAsErrors: false
            }
        });
        const hidden = filterDiagnostics(input);
        expect(hidden).toHaveLength(1);
        expect(hidden[0].code).toBe('TDL1000');
    });
});
