import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver';
import { FormattingRules, mergeFormattingRules } from '../features/formatting/formattingRules';

export interface TallyTDLSettings {
    diagnostics?: {
        enable?: boolean;
        treatWarningsAsErrors?: boolean;
        hideWarnings?: boolean;
        severity?: Record<string, string>;
    };
    targetVersion?: string;
    formatting?: Partial<FormattingRules>;
    [key: string]: any;
}

import { logger, LogLevel, isDebug } from '../logger';

let globalSettings: TallyTDLSettings = {};

export function updateSettings(newSettings: TallyTDLSettings) {
    globalSettings = newSettings;
    
    // Update logger level
    if (globalSettings.logLevel) {
        if (isDebug && globalSettings.logLevel.toLowerCase() === 'info') {
            logger.setLevel(LogLevel.Trace);
        } else {
            switch (globalSettings.logLevel.toLowerCase()) {
                case 'error': logger.setLevel(LogLevel.Error); break;
                case 'warn': logger.setLevel(LogLevel.Warn); break;
                case 'info': logger.setLevel(LogLevel.Info); break;
                case 'debug': logger.setLevel(LogLevel.Debug); break;
                case 'trace': logger.setLevel(LogLevel.Trace); break;
            }
        }
    }
}

export function getSettings(): TallyTDLSettings {
    return globalSettings;
}

export function getFormattingRules(): FormattingRules {
    return mergeFormattingRules(globalSettings.formatting ?? {});
}

export function isDiagnosticsEnabled(): boolean {
    return globalSettings?.diagnostics?.enable !== false;
}

export function shouldTreatWarningsAsErrors(): boolean {
    return globalSettings?.diagnostics?.treatWarningsAsErrors === true;
}

export function shouldHideWarnings(): boolean {
    return globalSettings?.diagnostics?.hideWarnings === true;
}

export function getDiagnosticSeverity(code: string): string | undefined {
    return globalSettings?.diagnostics?.severity?.[code];
}

export function filterDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
    if (!isDiagnosticsEnabled()) return [];

    const treatAsError = shouldTreatWarningsAsErrors();
    const hideWarnings = shouldHideWarnings();
    const filtered: Diagnostic[] = [];

    for (const d of diagnostics) {
        const copy: Diagnostic = { ...d };

        if (copy.code !== undefined && typeof copy.code === 'string') {
            const setting = getDiagnosticSeverity(copy.code);
            if (setting === 'none') continue;
            if (setting === 'error') copy.severity = DiagnosticSeverity.Error;
            else if (setting === 'warning') copy.severity = DiagnosticSeverity.Warning;
            else if (setting === 'information') copy.severity = DiagnosticSeverity.Information;
            else if (setting === 'hint') copy.severity = DiagnosticSeverity.Hint;
        }

        if (copy.severity === DiagnosticSeverity.Warning) {
            if (treatAsError) {
                copy.severity = DiagnosticSeverity.Error;
            } else if (hideWarnings) {
                continue;
            }
        }

        filtered.push(copy);
    }

    return filtered;
}
