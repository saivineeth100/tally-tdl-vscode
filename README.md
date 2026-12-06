# Tally TDL

[![Visual Studio Marketplace Version](https://vsmarketplacebadges.dev/version/saivineeth.tally-tdl.svg)](https://marketplace.visualstudio.com/items?itemName=saivineeth.tally-tdl)
[![Visual Studio Marketplace Installs](https://vsmarketplacebadges.dev/installs-short/saivineeth.tally-tdl.svg)](https://marketplace.visualstudio.com/items?itemName=saivineeth.tally-tdl)
[![Visual Studio Marketplace Rating](https://vsmarketplacebadges.dev/rating-short/saivineeth.tally-tdl.svg)](https://marketplace.visualstudio.com/items?itemName=saivineeth.tally-tdl)

A Visual Studio Code extension providing full IDE support for **Tally Definition Language (TDL)** and **Tally XML APIs** — including a custom Language Server, real-time diagnostics and quick fixes, code formatting, visual hierarchy & schema explorers, an interactive Tally XML API Playground, and GitHub Copilot Chat skills. Available on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=saivineeth.tally-tdl).

<p align="center">
  <img src="images/showcase/hero-overview.png" alt="Tally TDL for VS Code Overview" width="900" />
</p>

---

## Features

### TDL IntelliSense & Language Support
- **Context-Aware Auto-Completion**: Suggestions for Definition types (`[Report]`, `[Form]`, `[Part]`, `[Line]`, `[Field]`, `[Collection]`, `[Function]`, `[Menu]`, `[System]`, etc.), definition names, and attributes scoped to the active definition.
- **Modifier & Target-Aware Completions**: `#`, `!`, and `*` modifiers filter to valid definition types and existing definitions; reference attributes (such as `Use`, `Form`, `Parts`, `Lines`, `Fields`, and `Collection`) suggest matching target symbols.
- **Expression, Formula & Path Completions**: Smart suggestions for built-in functions (`$$SysName`), system actions, local fields (`#Field`), local formulas (`@Formula`), global formulas (`@@Formula`), variables (`##Var` / `$$Var`), `$MethodPath` object schema properties, and `Include`/`Import` file paths.
- **Base TDL Integration**: Indexes default Tally TDL definitions (configurable via `tallyTDL.targetVersion`) for completions, modifier targeting, and inheritance lookup.
- **Signature Help & Rich Hover Docs**: Live parameter hints triggered on `:` for built-in functions (`$$Func:...`), plus hover tooltips showing syntax, return types, aliases, schema details, and direct links to open definitions in **Tally Explorer & Reference**.
- **Semantic Syntax Highlighting**: Distinguishes definition declarations vs. modifications, attributes, fields, methods, functions, variables, formulas, directives, and operators.
- **Code Snippets**: Built-in snippets for common TDL definitions and Tally XML envelopes (including `.LIST` wrappers).
- **Supported Extensions**: `.tdl`, `.tdxml`, `.dat`, `.tpj`, `.tcp` (TDL) and `.tdlxml`, `.xml` (Tally XML), with multi-root workspace support.

<p align="center">
  <img src="images/showcase/intellisense-hover.gif" alt="TDL IntelliSense, Signature Help, and Hover Documentation" width="840" />
</p>

### Validation, Diagnostics & Quick Fixes
- **Real-Time Diagnostics**:
  - **Syntax & Lexical Checks (`TDL1000`–`TDL1006`)**: Malformed attributes, unexpected tokens, invalid modifier syntax, and attributes outside definitions.
  - **Definitions & Modifiers (`TDL2000`–`TDL2039`)**: Missing target definitions, duplicate definitions/variables, circular includes, recursive `Use`/`Option`/`Switch`, invalid modifiers, UDF index/repeat checks, and expression/data-type validation (`Yes`/`No`/`True`/`False`/`On`/`Off`).
  - **Schemas & Method Paths (`TDL3000`–`TDL3009`)**: Validates `$MethodPath` references, sub-collection properties, access names, and `SET TARGET : ..` context popping.
  - **Procedural Statements & Arity (`TDL4000`–`TDL4012`, `TDL020`–`TDL022`)**: Control block matching (`IF`/`ENDIF`, `WHILE`/`ENDWHILE`, `WALK`/`ENDWALK`, `SWITCH`/`ENDSWITCH`), function label sequence/duplicate detection, undefined variables, and argument arity checks.
- **Code Actions (Quick Fixes)**:
  - Auto-insert `Include` statements for symbols, modifiers, or variables defined in other workspace files.
  - Create missing definition stubs (`[Type: Name]`).
  - Insert missing block closers (`ENDIF`, `ENDWHILE`, etc.) while preserving statement label sequences.
  - Auto-repair downstream function label sequences.
  - Fuzzy-match typo replacements for unknown definition types, attributes, and schema properties.
  - One-click suppression to disable a specific `TDL*` diagnostic code for the project.
- **Customizable Severities**: Override diagnostic severities per code, treat warnings as errors, or hide warnings via settings.

<p align="center">
  <img src="images/showcase/diagnostics-quickfix.gif" alt="Real-Time TDL Diagnostics and Quick Fixes" width="840" />
</p>

### Navigation, Refactoring & Project Management
- **Go to Definition (`F12`) & Find All References (`Shift+F12`)**: Cross-file symbol navigation across `.tpj` include graphs, read-only Base TDL previews (`basetdl://`), and external `.bin` library caches.
- **Rename Symbol (`F2`)**: Safely renames definitions, formulas, and variables across files while preserving TDL sigils (`$$`, `##`, `@@`, `$`, `#`, `@`).
- **CodeLens**: Inline usage counts, modifier counts, and local formula/`System` item reference counts displayed above definitions.
- **Outline, Workspace Search & Folding**: Hierarchical Document Outline, Workspace Symbol search (`Ctrl+T` with `type:`, `#type`, `@type` filters), same-document occurrence highlighting, code folding (definitions, procedural blocks, XML complex objects, comments), and clickable `Include`/`Import` file links.
- **Multi-Project `.tpj` Context & File Decorations**:
  - Status bar project switcher (`TDL: <ProjectName>`) when a file belongs to multiple `.tpj` projects.
  - Explorer badge (`I`) marking loose `.tdl`, `.tdlxml`, `.dat`, and `.txt` files not included in any active `.tpj` project.
- **Custom TDL Library Cache**: Compile large external TDL folders into fast binary caches (`Tally TDL: Build Custom TDL Library Cache`) and load them via `tallyTDL.externalLibraries`.

<p align="center">
  <img src="images/showcase/navigation-sidebar.gif" alt="CodeLens, Rename Symbol, Go to Definition, and Tally Sidebar Views" width="840" />
</p>

### Code Formatting & Auto-Labeling
- **Document & On-Type Formatting**: Automatically formats on `Enter` and `:` (`editor.formatOnType` enabled by default for `[tdl]`) as well as full-document formatting.
- **Function Auto-Labeling**: Automatically assigns and increments sequential statement labels inside `[Function]` blocks while typing.
- **Configurable Style Rules**: Customize vertical colon alignment (`tabStop`, `longestKey`, or `fixed` column), multi-colon chain alignment, definition/complex-object/block indentation, keyword casing (`preserve`, `uppercase`, `lowercase`, `titlecase`), operator/comma spacing, and blank-line spacing.

<p align="center">
  <img src="images/showcase/formatting-autolabel.gif" alt="TDL Function Auto-Labeling and Document Formatting" width="840" />
</p>

### Tally TDL Sidebar & Tally Explorer
- **Active Definition Hierarchy View**: Activity Bar tree view displaying UI/upstream/downstream hierarchy, data context, inheritance, modifiers, and file outline members — with **Toggle Upstream/Downstream**, **Follow Cursor**, **Generate `#Modifier` Stub**, **Find All References**, and **Open in Tally Explorer**.
- **Schema Explorer View**: Automatically pins the schema for the current cursor scope, filters schemas by name, inserts `$MethodPath` at the cursor, and copies `<XMLTAG>` / `<TAG.LIST>` tags to the clipboard.
- **Tally Explorer & Reference** (`Tally TDL: Open Tally Explorer & Reference`): Interactive multi-tab webview with unified **Omnibox Search**:
  - **Project**: Browse definitions by tree, file, or overrides and inspect effective merged definitions.
  - **Base TDL**: Explore built-in Base TDL definitions and see project overrides.
  - **Schemas**: Inspect all Tally object schemas and nested properties in table or tree view.
  - **Docs Reference**: Searchable built-in documentation for TDL **Functions**, **Actions**, and **Attributes**.

<p align="center">
  <img src="images/showcase/tally-explorer.gif" alt="Tally Explorer and Reference with Omnibox Search, Schemas, and Docs" width="840" />
</p>

### Tally XML Support, API Playground & Execution
- **Enhanced XML Support**: Context-aware suggestions for Tally XML schema tags, smart `.LIST` snippets, deep nested structural validation, and XML data-type checking.
- **Tally XML API Playground & Visual Builder** (`Tally: Open API Playground` / `Tally: Open in API Playground`):
  - Visual designer for **Export** (Collections, Reports, `[System]` Formulae/Variables/Events/UDF) and **Import** (Ledgers, Groups, Stock Items, Units, Vouchers, Godowns, etc. with `Create`/`Alter`/`Delete` actions).
  - Live two-way synchronization between visual cards and formatted XML envelopes, with automatic `<LANGUAGENAME.LIST>` & `<NAME.LIST>` sync and drag/reorder support.
  - Curated **Request Templates Library** across Export, Report, and Import categories.
  - Direct execution against Tally ODBC with live active company detection, request history, and interactive tabular or raw XML response viewing.
- **Send XML Request & Dynamic Variables** (`Tally TDL: Send XML Request`): Execute `.xml` or `.tdlxml` files directly from the editor title bar with auto-detected template variables, typed inputs (`date`, `number`, `string`, live `company` dropdown), and persistent per-file or workspace defaults.
- **View XML as Table** (`Tally: View XML as Table`): Open any Tally XML file or API response in a multi-tab interactive table viewer from the editor toolbar or Explorer context menu.
- **Convert TDL to XML** (`Tally TDL: Convert to XML`): Convert TDL files (recursively resolving `Include`/`Import` files) into Tally XML (`<TDL><TDLMESSAGE>`).
- **Run Current File** (`Tally TDL: Run Current File`): One-click play button in the editor title bar to launch Tally with `/TDL:<file>` and custom CLI arguments.

<p align="center">
  <img src="images/showcase/api-playground.gif" alt="Tally XML API Playground Visual Builder, Two-Way XML Sync, and Templates" width="840" />
</p>

<p align="center">
  <img src="images/showcase/xml-table-viewer.gif" alt="Send XML Request with Dynamic Variables and Interactive Table Viewer" width="840" />
</p>

### Onboarding & GitHub Copilot Chat Integration
- **Interactive Onboarding Walkthrough**: Automatically discovers running and installed Tally applications on Windows and configures `tally.ini` ODBC `Client/Server=Server` and `Port` settings.
- **Copilot Chat Skill**: Contributes a built-in VS Code Chat Skill (`skills/tally-tdl`) containing TDL language rules and v7.0 reference docs (26 definition groups, 22 function categories, 8 action scopes, and 479 object schemas) to give GitHub Copilot Chat deep TDL and schema context.

---

## Requirements

No special requirements. Just open a folder or workspace containing `.tdl`, `.tdlxml`, or `.xml` files. A local TallyPrime / Tally.ERP 9 installation is only required for launching files or executing XML API requests.

---

## Getting Started

1. Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **Welcome: Open Walkthrough...**
2. Select **Tally TDL Development Getting Started**.
3. Follow the steps to automatically detect your Tally executable and configure its ODBC port.
4. Click the **Tally TDL** icon in the Activity Bar to explore the **Active Definition Hierarchy** and **Schema Explorer**, or run **Tally: Open API Playground** to build and test XML requests.

---

## Key Commands

| Command | Description |
| :--- | :--- |
| `Tally TDL: Run Current File` | Launch Tally with the active TDL file (`/TDL:<file>`). |
| `Tally TDL: Send XML Request` | Execute the active `.xml`/`.tdlxml` request against Tally ODBC. |
| `Tally: Open API Playground` | Open the visual Tally XML API Playground & Builder. |
| `Tally: Open in API Playground` | Load the active or selected XML file into the API Playground. |
| `Tally: View XML as Table` | Inspect an XML file or response in an interactive tabular viewer. |
| `Tally TDL: Convert to XML` | Convert the active TDL file (and its includes) to Tally XML. |
| `Tally TDL: Open Tally Explorer & Reference` | Open the unified Project, Base TDL, Schema, and Docs explorer. |
| `Tally TDL: Build Custom TDL Library Cache` | Index a custom TDL folder into a reusable `library.bin` cache. |
| `Tally TDL: Setup Tally Path` | Auto-detect or browse for `tally.exe`. |
| `Tally TDL: Setup ODBC Port` | Configure `tally.ini` and `tallyTDL.tallyPort`. |
| `Tally TDL: Restart Language Server` | Restart the TDL Language Server. |

---

## Extension Settings

Configure these settings at the Global or Workspace level under `tallyTDL`:

### Tally Execution & Environment
- `tallyTDL.tallyExePath`: Path to the Tally executable (default: `C:\Program Files\TallyPrime\tally.exe`).
- `tallyTDL.tallyPort`: Port number configured for Tally XML/JSON requests (default: `9000`).
- `tallyTDL.tallyCommandLineArgs`: Additional CLI arguments passed when launching Tally; supports `${file}` placeholder (default: `[]`).
- `tallyTDL.targetVersion`: Target TDL base version for metadata loading (default: `"7.0"`).
- `tallyTDL.externalLibraries`: Paths to custom `.bin` library caches generated by **Build Custom TDL Library Cache** (default: `[]`).
- `tallyTDL.excludePaths`: Regex patterns or paths to exclude from scanning (default: `[]`).
- `tallyTDL.variableTypes`: Map XML template variable names to UI input types (`string`, `number`, `date`, `company`; defaults `SVFROMDATE` and `SVTODATE` to `date`).

### Diagnostics
- `tallyTDL.diagnostics.enable`: Enable or disable Tally TDL diagnostics (default: `true`).
- `tallyTDL.diagnostics.treatWarningsAsErrors`: Treat all TDL warnings as errors (default: `false`).
- `tallyTDL.diagnostics.hideWarnings`: Hide all TDL warnings (default: `false`).
- `tallyTDL.diagnostics.severity`: Override severity (`error`, `warning`, `information`, `hint`, `none`) per diagnostic code (default: `{}`).

### Formatting
- `tallyTDL.formatting.indentDefinitionBody`: Indent content inside definition blocks (default: `true`).
- `tallyTDL.formatting.indentComplexObjectBody`: Indent content inside complex object blocks (default: `true`).
- `tallyTDL.formatting.indentBlockStatementBody`: Indent procedural block bodies such as `IF`/`WHILE`/`FOR`/`WALK` (default: `true`).
- `tallyTDL.formatting.alignColons`: Align colons vertically within definition blocks (default: `true`).
- `tallyTDL.formatting.alignColonsStrategy`: Alignment strategy: `tabStop`, `longestKey`, or `fixed` (default: `"tabStop"`).
- `tallyTDL.formatting.alignColonsColumn`: Fixed column position when using `fixed` strategy (default: `16`).
- `tallyTDL.formatting.alignMultiColonChains`: Align colons in multi-colon chains like `Local : Field : Default : ...` (default: `false`).
- `tallyTDL.formatting.spaceBeforeColon` / `spaceAfterColon`: Spacing around attribute colons (`space`, `tab`, `none`; defaults: `space` / `space`).
- `tallyTDL.formatting.spaceBeforeDefinitionColon` / `spaceAfterDefinitionColon`: Spacing around colons in `[Type : Name]` headers (defaults: `none` / `space`).
- `tallyTDL.formatting.definitionTypeCasing` / `attributeNameCasing` / `booleanKeywordCasing`: Keyword casing (`preserve`, `uppercase`, `lowercase`, `titlecase`; default: `"preserve"`).
- `tallyTDL.formatting.spaceAroundOperators` / `spaceAfterComma`: Spacing around binary operators and list commas (defaults: `true`).
- `tallyTDL.formatting.blankLinesBetweenDefinitions` / `blankLinesAfterDefinitionHeader` / `blankLinesBetweenAttributes` / `maxConsecutiveBlankLines`: Blank-line layout controls (defaults: `1`, `1`, `-1`, `2`).
- `tallyTDL.formatting.trimTrailingWhitespace` / `insertFinalNewline`: Trailing whitespace and final newline behavior (defaults: `true`).

### Explorer & Server Diagnostics
- `tallyTDL.explorer.showDebugTab`: Show the developer ScopeManager Debug tab in Tally Explorer & Reference (default: `false`).
- `tallyTDL.logLevel`: Language server log level (`error`, `warn`, `info`, `debug`, `trace`; default: `"info"`).
- `tallyTDL.trace.server`: Trace communication between VS Code and the language server (`off`, `messages`, `verbose`; default: `"off"`).

---

## Documentation

- **VS Code Marketplace:** [Visual Studio Marketplace - Tally TDL](https://marketplace.visualstudio.com/items?itemName=saivineeth.tally-tdl)
- **Tally XML API Playground:** [docs/playground.md](docs/playground.md)
- **TDL Features Matrix:** [docs/tdl_feature_matrix.md](docs/tdl_feature_matrix.md)
- **XML Features Matrix:** [docs/xml_feature_matrix.md](docs/xml_feature_matrix.md)

For detailed documentation, guides, and feature requests, please visit our [GitHub Repository](https://github.com/saivineeth100/tally-tdl-vscode) or install directly from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=saivineeth.tally-tdl).

## Known Issues

Please report any issues or feature requests on the [GitHub Issue Tracker](https://github.com/saivineeth100/tally-tdl-vscode/issues).

## Contributing

We welcome contributions! Please visit the [GitHub Repository](https://github.com/saivineeth100/tally-tdl-vscode) to learn more.
