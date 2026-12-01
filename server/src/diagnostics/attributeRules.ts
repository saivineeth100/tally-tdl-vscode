import { DiagnosticSeverity } from "vscode-languageserver-types";

export const AttributeRules = {
    DuplicateDiscreteAttribute: {
        code: 'TDL022',
        defaultSeverity: DiagnosticSeverity.Warning,
        messageFormat: "Discrete attribute '{0}' cannot have repeated value '{1}'",
        description: "Discrete attribute duplicated."
    }
} as const;
