# Tally TDL VS Code Extension — Pending Features & Roadmap

> **Scope:** A consolidated list of all pending, stubbed, partially implemented, and high-value upcoming features identified across the `tally-tdl-vscode-main` codebase audit and `tdlserver.dll` parity review.

---

## 1. Prerequisite Fixes & Unfinished Capabilities (Finish What's Started)

These items are partially wired in the codebase today and should be completed before building net-new features:

* **`Change` Modifier Parity:** Complete support for `Change` across modifier chain resolution, validation, completion, hover, Go to Definition, Find References, Rename, and semantic tokens.
* **`[@@Include]` Document Links:** Enable Ctrl+click file navigation for `[@@Include: ...]` directives to match `[Include]` and `[Import]`.
* **Structured `<DefName>` & `<DefType>` Enforcement:** Parse `<DefName>` as a first-class directive AST node, fix `<InUse>` span calculation for overlapping substrings, and enforce `<DefType>` file-level definition restrictions.
* **Procedural Parser Completeness:** Add `ELSE IF` / `ELSEIF` block grouping, emit diagnostics for missing colons after sequence labels, and flag orphan `ELSE`, `CASE`, and `DEFAULT` statements.
* **Nested `Local` Modifier Chains:** Support `Local` chained with `Option`, `Switch`, `Use`, and `Change`, plus wildcard `Default` targets (`Local: Field: Default: ...`).
* **Switch & Option Validation Parity:** Fix `Switch` target-slot resolution (inspecting the definition-name slot instead of the group-label slot) and add multi-hop cycle detection for both `Option` and `Switch`.
* **System Modifier Strictness:** Enforce `@`/`@@` const-modifier warnings on disallowed `[System: ...]` subtypes.
* **Document Highlight Read/Write Kinds:** Differentiate `Write` (declarations/assignments) from `Read` (usages) in Document Highlights.
* **Delta Semantic Tokens:** Verify and enable `provideSemanticTokensEdits` in server capabilities for faster incremental highlighting on large files.
* **TextMate Grammar Upgrade:** Expand `syntaxes/tdl.tmLanguage.json` to cover all 29 definition types, `/* */` block comments, single-quoted strings, TDL sigils (`#`, `##`, `$`, `$$`, `@`, `@@`), and directives to eliminate pre-LSP highlighting flicker.
* **Onboarding Walkthrough Asset:** Replace or add the missing `media/image.png` asset referenced in `package.json`.

---

## 2. Core TDL Language Intelligence (High Impact)

* **Full Collection Scope & Data Pipeline Intelligence:**
  * Resolve `Source Collection`, `Walk`, `WalkEx`, `By`, `Compute`, `Aggr Compute`, `Fetch`, and `Filter` schemas.
  * Provide accurate `$Method` completion, hover, and validation inside collections, `Repeat` lines, and `Walk Collection` procedural loops.
* **Extended Definition Type Parity:**
  * Bring `Menu`, `Object`, `Object Map`, `Border`, `Style`, `Color`, `Button`, `Key`, `Import File`, `Import Object`, `COM Interface`, `Name Set`, `Key Value Map`, `Rule Set`, `Notification`, `Progress Bar`, `QueryBox`, and `Resource` up to full parity with `Report`/`Form`/`Part`/`Line`/`Field`/`Collection`/`Function`.
* **Effective Definition / Merged View ("Peek Effective Definition"):**
  * Compute and display the resolved final state of any definition after applying `Use` inheritance, `#` modifiers, `*` reinitializations, `Add`/`Delete`/`Replace`/`Change`, `Local` overrides, and `Option`/`Switch` branches in a read-only virtual document or peek panel.
* **Type & Inheritance Hierarchy (`prepareTypeHierarchy`):**
  * **Structural UI Hierarchy:** Navigate `Report -> Form -> Part -> Line -> Field`, `Explode`, `Sub Form`, and `Menu -> Report`.
  * **Inheritance & Override Hierarchy:** Navigate `Use` chains, `#`/`*` modifiers, and `Option`/`Switch` variants.
* **Call Hierarchy (`prepareCallHierarchy`):**
  * Track incoming and outgoing calls for `[Function]` (`$$MyFunc`, `Action: Call: MyFunc`) as well as UI navigation actions (`Display`, `Alter`, `Create`, `Print`, `Export`).
* **Configurable Inlay Hints:**
  * User-defined `[Function]` parameter names on colon-delimited calls.
  * Inferred types on `[System: Formula]` and `Local Formula`.
  * Effective target scope breadcrumbs on deep `Local` chains.
  * UDF storage index and datatype annotations on `$MyUDF` usages.

---

## 3. Refactoring, Code Actions & Safe Editing

* **Extract to Local / System Formula:** Select an expression in `Set as`, `Filter`, or a procedural statement and extract it into a `Local Formula` or `[System: Formula]` entry.
* **Extract to Reusable Template (`Use`) or Optional Definition (`!`):** Convert inline attributes or `Local` overrides into a standalone template or `[!Type: Name]` + `Option` block.
* **Generate Modifier Stub (`#Override Base Definition`):** Code Action / command on any Base TDL symbol to scaffold `[#Type: BaseName]` or `Local : Part : ... : Add : Line : ...` with valid in-scope children pre-populated.
* **Auto-Renumber Function Sequence Labels:** Command and Code Action to cleanly renumber an entire `[Function]` block (`010, 020, 030...` or custom step) while preserving indentation and comments.
* **Smart Rename Guards & File Rename Sync:**
  * Block unsafe renames on Base TDL built-ins, keywords, built-in functions/actions, and `[Include]` paths, with collision warnings.
  * Automatically update `[Include]` / `[@@Include]` paths when renaming or moving `.tdl` files in VS Code.
* **Expanded Quick Fixes:**
  * Closest-match fix for `UnknownDefinitionType`.
  * Auto-fix for `InvalidLogicalValue` (`Yes`/`No`/`True`/`False`).
  * Declare missing variable (`UndefinedVariable`) in the current `Report`/`Function` or `[System: Variable]`.
  * Prepend `!` for `NonOptionalInOptionOrSwitch` and convert `!` to `#` for `InvalidOptionalModifier`.
  * Remove duplicate entry for `DuplicateDiscreteAttribute`.
  * Insert diagnostic suppression comment ("Disable TDLxxxx").
* **Selection Ranges & Range Formatting:**
  * Smart expand/shrink selection (`Identifier -> MethodPath -> Expression -> Attribute -> Definition`).
  * Format-selection-only (`textDocument/rangeFormatting`).

---

## 4. Diagnostics & Static Analysis (`tdlserver.dll` Parity + Lints)

* **File, Include & Resource Checks:**
  * Missing `[Include]` / `[@@Include]` target files (`error T0001`).
  * Duplicate file includes (`error T0003`).
  * Unquoted, empty, or binary `.tcp` include paths.
  * Missing or absolute-path `[Resource]` `Source` files (`error T0053`).
* **Definition & Modifier Strictness:**
  * Empty definition name (`error T0005`) and invalid name characters (`error T0007`).
  * Previous declaration file and line number in duplicate definition diagnostics (`error T0009` / `warning T0016`).
  * Modifier target existence checks (`warning T0007`) for `Delete`, `Replace`, `Change`, and `Add: Before/After` anchors.
  * Missing replacement value in `Replace`/`Change` (`warning T0014`) and missing definition type in `Local` (`error T0016`).
  * Unknown/misspelled attribute detection (`error T0013`, `T0014`, `T0019`, `T0020`) on definitions that do not support Local Formulas or where a close attribute typo exists.
* **Unused Symbol & Dead-Code Analysis (`DiagnosticTag.Unnecessary`):**
  * Detect unused definitions (`warning T0023` / `error T0049`), unused `Local Formula`s, unused `Variable`s, unused `[System: UDF]` entries, and orphaned files outside `.tpj` graphs.
  * Detect unreachable procedural code after unconditional `RETURN`/`BREAK`/`CONTINUE`, and functions declaring `Returns:` with no `RETURN` statement.
* **Static Remarks & Best-Practice Lints:**
  * Structural recursion hints (`Part -> Line -> Explode -> Part`, `Collection -> Source Collection`).
  * Static-analysis remarks for `$$Evaluate` and dynamic actions (`remark T0005`/`T0006`).
  * Performance lints for expensive collection lookups inside tight UI loops, unindexed `Walk Collection`, and missing `Fetch` attributes on remote/ODBC collections.

---

## 5. Tally Runtime, Execution & Debugging Tooling

* **Live TDL Reload & Tally Log Tailer:** Watch `tally.imp`, `tdlfunc.log`, and Tally error output in a dedicated VS Code Output Channel with clickable `file:line` problem matchers.
* **Live Expression / Function Evaluator (REPL):** Send a selected `$$Function`, `$Method`, or `Collection` expression to a running Tally instance over the ODBC XML port and display the evaluated result inline or in a side panel.
* **Live Tally Schema & Data Inspector:** Query the active Tally company for live Ledgers, Groups, Stock Items, Voucher Types, and UDF values to power live autocomplete in the XML API Playground.
* **`.tpj` Project Manager & Dependency Graph View:** Visual include-tree viewer highlighting cycles, duplicate includes, and orphaned files, plus commands to create a `.tpj` from the workspace or add the active file to `.tpj`.
* **Bidirectional TDL <-> XML Converter:** Add **Convert XML TDL back to `.tdl` syntax** alongside the existing `Convert to XML` command.

---

## 6. XML Mode, API Playground & DX Polish

* **XML LSP Parity:** Add XML Hover, XML CodeLens, XML Document Symbols, XML Semantic Tokens, and stricter XML diagnostics (`ACTION`, `VCHTYPE`, malformed attributes, invalid `TALLYMESSAGE` nesting).
* **API Playground Enhancements:**
  * Save/load named request collections (workspace `.tdlplay.json` files).
  * Environment profiles (Dev / UAT / Prod Tally host, port, and company).
  * Side-by-side diff view between two Tally XML responses.
  * Export parsed response tables to **CSV**, **Excel**, and **JSON**.
* **Multi-Version Tally Support:** Manage and switch metadata caches across TallyPrime versions (e.g., 4.x / 5.x / 6.x / 7.0) with version-compatibility diagnostics (`error T0045`/`T0046`, `warning T0026`–`T0028`).
* **CI & Quality Hardening:** Add automated UI tests for `webview-ui/` and host tests for `client/`, resolve existing ESLint errors, and enforce lint + full test suite + production build checks in CI/publish workflows.