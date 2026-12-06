# Tally TDL VS Code Extension — Missing Test Cases Specification

> **Purpose:** A feature-oriented, code-free test specification covering every missing scenario and edge case identified across the codebase audit and the `tdlserver.dll` diagnostics catalog. Use this document as a checklist when implementing new test suites.

## 1. Core Parsing & Syntax Edge Cases

### 1.1 Definition Headers (`DefType`, `DefName`, Modifiers)

* **Empty definition name:** A definition header containing a valid type and colon but no name should emit a missing definition name diagnostic (`error T0005`).

* **Invalid characters in definition name:** A definition name containing disallowed special characters should emit an invalid character diagnostic (`error T0007`).

* **Combined or duplicate header modifiers:** Headers with invalid modifier combinations (such as hash-star, hash-bang, or double-hash) should be rejected cleanly with a syntax diagnostic and without crashing subsequent definitions.

* **Reserved keywords and punctuation in definition names:** Valid definition names containing spaces, hyphens, numbers, percentages, or keyword words should parse cleanly and normalize whitespace consistently when resolving references.

* **Whitespace normalization:** Two references to the same definition where one uses single spaces and another uses multiple consecutive spaces should resolve to the same symbol.

* **All 29 definition types end-to-end:** Each less-common definition type (`Border`, `Color`, `Style`, `Import File`, `Import Object`, `COM Interface`, `Key Value Map`, `Name Set`, `Object Map`, `Progress Bar`, `QueryBox`, `Resource`, `Rule Set`, `Notification`) should have at least one full parse, scope-registration, and validation test.

* **Directives:**

  * Preprocessor `<DefName>` directive should parse into a structured directive node rather than an unknown directive.

  * Multi-target comma-separated `<InUse>` directives where type names and target names share common substrings should compute exact source spans without offset drift.

  * `<InUse>` placed at file scope should emit a diagnostic rather than being silently ignored.

### 1.2 Attributes & Expressions

* **Empty attribute values and trailing colons:** Attributes with a colon and no value, or modifier chains ending in a trailing colon, should emit the appropriate empty-value or incomplete-chain diagnostic without corrupting the rest of the definition.

* **Colons inside quoted strings:** Single-quoted and double-quoted string literals containing colons inside attribute values should not split the attribute into extra colon-separated segments.

* **Inline and block comments mid-attribute:** Single-line and multi-line block comments appearing between attribute segments or after line-continuation markers should be ignored cleanly during parsing.

* **Attribute aliases:** Equivalent attribute aliases (such as `Set` vs `Set As`, `Field` vs `Fields`, `Fetch` vs `Native Method`) should be treated identically for validation, hover, completion, and navigation.

* **Malformed dotted notation:** Incomplete or invalid dotted object paths (such as trailing dots or empty segments) should emit a dotted-notation parse error (`error T0032`).

* **Procedural statements:**

  * A line inside a function body missing a colon after its sequence label should emit a syntax error rather than being silently dropped.

  * An `ELSE` statement outside an `IF` block, or `CASE`/`DEFAULT` outside a `SWITCH` block, should emit an orphan-clause diagnostic.

  * `ELSE IF` / `ELSEIF` procedural branches should parse and group properly inside `IF` blocks.

## 2. TDL Modifiers & Inheritance (`Use`, `Local`, `Add`, `Delete`, `Replace`, `Change`, `Option`, `Switch`)

### 2.1 `Use` (Template Inheritance)

* **Multi-level chains across files:** A four-level `Use` inheritance chain spanning multiple files should propagate fields, parts, and attributes to the leaf definition.

* **Diamond inheritance:** Two templates inheriting from the same base template and both used by a single child definition should resolve cleanly without false cycle errors.

* **Multiple `Use` attributes:** A definition with multiple `Use` lines should inherit from all referenced templates in declaration order.

* **`Use` + `Local` interaction:** A `Local` modifier inside a definition should be able to target and override children inherited via `Use`.

* **`Use` targeting `#Modified` or `*Reinitialized` definitions:** Inheriting from a base definition that has been modified or reinitialized elsewhere should reflect the effective structure.

* **`Use` across all definition types:** Template inheritance should work and validate on `Style`, `Border`, `Button`, `Collection`, `Function`, and `Menu`, not just `Report`/`Form`/`Part`/`Line`/`Field`.

* **`Use` inside `Local` or `Option`:** Applying `Use` within a `Local` override or an optional definition should resolve and validate properly.

### 2.2 `Local` Modifier (Multi-Scenario)

* **Missing definition type (`error T0016`):** A `Local` modifier that omits the target definition type before the attribute should emit a mandatory-definition-type error.

* **Wildcard `Default` target:** `Local` targeting `Field: Default` (or other default targets) should work across validation, hover, completion, Go to Definition, and Find References without false-positive reachability warnings.

* **Nested modifier chains:** `Local` chained with `Change`, `Option`, `Switch`, `Use`, or `Local Formula` should parse, resolve target scope, and validate accurately.

* **Dynamic scope visibility:**

  * `Local` targeting a child added earlier via `Add` or inherited via `Use` or `Explode` should succeed with no reachability warning.

  * `Local` targeting a child that was previously removed via `Delete` should emit an unreachable-target warning.

* **Navigation and refactoring through deep chains:** Go to Definition, Find References, Hover, and Rename should work on every intermediate segment (`Form`, `Part`, `Line`) as well as the leaf target (`Field`) and the final attribute.

* **Cross-definition targets:** `Local` modifying `Button`, `Key`, `Style`, or `Collection` inside a `#Modified` Base TDL report should resolve accurately.

### 2.3 `Add` Modifier (Multi-Scenario)

* **Position keywords (`At Beginning`, `At End`):** Both multi-word position keywords should be tested across parsing, validation, completion, hover, and semantic tokens.

* **Multiple comma-separated items:** `Add` inserting multiple items at once after or before a position anchor should validate every item and register all of them in scope.

* **Missing or out-of-scope position anchor (`warning T0007`):** `Add` using `Before` or `After` with a reference that does not exist in the target definition should emit a missing-anchor warning.

* **Mismatched position anchor type:** Using an anchor of the wrong definition type should emit a diagnostic.

* **Downstream scope effect:** A `Line` or `Field` inserted via `Add` should become visible to subsequent `Local` modifiers and `#Field` references in the same definition.

* **`Add` on `Object` definitions:** Adding `Storage` or `Collection` members to an `Object` or `#Object` should update schema completions, hover, and validation.

### 2.4 `Delete` Modifier (Multi-Scenario)

* **Delete all vs delete specific:** Deleting an entire attribute (no value) vs deleting one or more specific comma-separated values should both be tested.

* **Missing target value (`warning T0007`):** Attempting to delete a value that does not exist in the base or inherited definition should emit a warning.

* **Empty value inside modifier (`error T0023` / `warning T0009`):** A `Delete` with a trailing colon and empty value should emit an empty-value diagnostic.

* **Non-identifier target:** Using a non-absolute identifier in `Delete` should emit a diagnostic.

* **Downstream scope removal:** A `Part`, `Line`, or `Field` removed via `Delete` should no longer appear in scope for subsequent `Local` overrides or `#Field` lookups.

* **Navigation & Rename:** Go to Definition, Find References, and Rename should resolve the deleted item name accurately.

* **`Delete` on `Option`, `Switch`, `Use`, `Button`, `Key`, and `#Object`:** Each target kind should be verified.

### 2.5 `Replace` & `Change` Modifiers (Multi-Scenario)

* **`Change` full parity:** Every scenario tested for `Replace`—parsing, modifier chain resolution, validation, location-keyword rejection (`error T0037`), completion, hover, Go to Definition, Find References, Rename, and semantic tokens—must also be tested for `Change`.

* **Dual-target validation:** `Replace` should validate both the old value (exists and is in scope, `warning T0007`) and the new value (exists and matches the expected definition type).

* **Missing replacement value (`warning T0014`):** `Replace` with only an old value and no new value should emit a missing mandatory third value diagnostic.

* **Scope graph update:** After `Replace`, the old child should be removed from downstream `Local` scope and the new child should become reachable.

* **Navigation & Rename on both slots:** Go to Definition, Find References, and Rename should work independently on both the old-value slot and the new-value slot.

### 2.6 `Option` & `Switch` Attributes

* **Condition expression validation:** Expressions in the condition slot of `Option` and `Switch` should validate variables, formulas, functions, and methods.

* **`Switch` slot resolution (regression coverage):**

  * Self-recursive and multi-hop cyclic `Switch` chains should emit a recursion warning (`warning T0006`) targeting the definition-name slot, not the group-label slot.

  * Using a non-optional regular definition in `Switch` should emit `warning T0018` targeting the definition-name slot.

  * Missing target definition in `Option` (`error T0039`) and `Switch` (`error T0040`) should emit dedicated diagnostics.

* **Multi-hop `Option` cycles:** A two-hop or three-hop `Option` cycle (`A -> B -> A`) should emit `warning T0002`.

* **Multi-branch `Switch`:** Multiple `Switch` attributes sharing the same group label should each resolve their respective optional definition and condition.

* **LSP features on `!Optional` definitions:** Find References, Rename, and CodeLens usage counts should accurately include usages inside `Option` and `Switch` attributes.

### 2.7 Definition Header Modifiers (`#`, `!`, `!!`, `*`, `@`, `@@`)

* **Multiple `#Modifier` blocks across files:** Multiple files modifying the same base definition should merge scope contributions, report accurate CodeLens modifier counts, and all appear in Find References.

* **`*Reinitialize` scope reset:** Reinitializing a base definition should clear its inherited children so that subsequent `Local` references to old base children warn as unreachable.

* **`@` and `@@` on `[System: ...]` (`warning T0015`):** Using const modifiers on disallowed System subtypes should emit the ignored-modifier warning (regression test for the `@`/`@@` exemption bug).

* **`!!` placeholder references:** A `!!` placeholder definition referenced by `#Modifier` or `Use` should resolve cleanly without missing-target errors.

* **Renaming modified definitions:** Renaming a base definition should simultaneously rename all `#` and `*` modifier headers across both open and closed files.

## 3. LSP Navigation, Intelligence & Editing Features

### 3.1 Go to Definition

* **Variables (`##Var`):** Jump to declaration for System variables, Report/Form variables, Function local variables, and `For` loop iterators.

* **Fields (`#Field`):** Jump to the target field definition from `#Field` references in expressions.

* **UDFs & Native Methods (`$UDF`, `$Method`):** Jump to `[System: UDF]` for UDFs and resolve dotted schema paths for native methods.

* **Modifier chains:** Jump to intermediate targets (`Form`, `Part`, `Line`), leaf targets (`Field`), and `Before`/`After` anchor references inside `Local`/`Add`/`Delete`/`Replace`/`Change`.

* **Directives:** Jump to target definitions from `<InUse>` and `<DefType>`.

* **Actions & Menus:** Jump to target Report or Function from Menu `Item`/`Key Item` actions, `On:` event actions, and `Action: Call` attributes.

* **Structural attributes:** Jump from `Explode`, `Repeat`, `Collection`, `Button`, `Key`, `Style`, `Border`, `Color`, `Table`, `Sub Form`, and `Trigger`.

* **Include paths:** Jump to target files from `[Include]` and `[@@Include]` with relative, nested, and single-quoted paths.

### 3.2 Find All References

* **Procedural branches:** References inside `ELSE`, `SWITCH`, `CASE`, and `DEFAULT` blocks must be found.

* **Modifier chains:** References inside `Add`, `Delete`, `Replace`, `Change` (including `Before`/`After` anchors), `Option`, `Switch`, and `<InUse>` directives must be found.

* **All symbol kinds:** References to `$UDF`, `#Field`, `@LocalFormula`, `$$UserFunction`, `Action: Call`, and Menu `Item` actions must be found.

* **Complex expressions:** Triggering Find References from a symbol nested inside a multi-argument function call should resolve the exact symbol under the cursor.

* **Complex project graphs:** References across diamond and deeply nested `.tpj` include graphs should be deduplicated and complete.

### 3.3 CodeLens

* **System entries:** CodeLens usage counts should appear for `[System: Formula]`, `[System: Formulae]`, `[System: Variable]`, and `[System: UDF]` entries.

* **Optional and reinitialized definitions:** CodeLens should display accurate usage counts on `!Optional` and `*Reinitialized` definitions.

* **Cache invalidation:** Editing another file to add or remove a reference should invalidate the CodeLens cache and update the count.

* **Offset-zero edge case:** A definition starting at line 0, character 0 should still receive a CodeLens.

* **Mixed usages and modifiers:** A base definition with both regular usages and `#Modifier` blocks should display accurate separate counts and command payloads.

### 3.4 Rename & `prepareRename`

* **Prefix preservation:** Renaming `$UDF`, `$$UserFunc`, and `@LocalFormula` must preserve their `$`, `$$`, and `@` prefixes across all edits.

* **Modifier chain propagation:** Renaming a definition must update all occurrences inside `Local`, `Add`, `Delete`, `Replace`, `Change`, `Option`, and `Switch`.

* **Spaced names:** Renaming between single-word and multi-word spaced names should produce valid syntax everywhere.

* **Safety guards on `prepareRename`:** Rename must be rejected on TDL keywords, Base TDL built-in definitions, built-in `$$Functions`, built-in actions, literals, comments, and `[Include]` paths.

* **Local formula isolation:** Renaming an `@LocalFormula` must only affect references inside its owning definition, never colliding with a same-named local formula in another definition.

### 3.5 Hover

* **Modifier chains:** Hovering on `Local`/`Add`/`Delete`/`Replace`/`Change` segments should show the resolved target definition and attribute documentation; hovering on `Before`/`After`/`At Beginning`/`At End` should explain the position keyword.

* **Dotted schema methods:** Hovering on `$NativeMethod` or `$Voucher.LedgerEntries.Amount` should display the Tally schema property type and description.

* **Directives, Options, and Menus:** Hovering on `<InUse>`/`<DefType>`, `Option`/`Switch` targets, and Menu `Item` actions should display relevant docs.

* **XML tags:** Hovering on XML TDL tags and Tally schema object tags should display definition/schema documentation.

### 3.6 Auto-Completion

* **`Replace` and `Change`:** Old-value slot should suggest only existing in-scope items; new-value slot should suggest valid definitions of the matching type.

* **`Add` position modifiers:** Suggest `Before`, `After`, `At Beginning`, `At End`, and only existing in-scope items for the anchor reference slot.

* **Nested `Local` chains:** Completion for `Local: Field: Default:`, `Local -> Delete`, `Local -> Replace`, `Local -> Option`, and `Local -> Switch`.

* **Collection pipeline attributes:** Context-aware schema/method completions inside `Compute`, `Fetch`, `By`, `Walk`, `Filter`, and `Aggr Compute`.

* **Menu & Event slots:** Completion for 2nd, 3rd, and 4th colon slots in Menu `Item`, and valid actions after `On:` events.

* **Object extensions:** `Storage` and `Collection` completions inside `Object` and `#Object`.

* **Lazy resolution:** `completionItem/resolve` should populate full documentation and detail fields on demand.

### 3.7 Signature Help

* **Nested function calls:** Active signature and parameter index should switch cleanly between outer and inner calls in nested expressions.

* **User-defined functions:** Signature help for `[Function]` should show declared `Parameter` names, optional defaults, and return type.

* **Parenthesized syntax:** Calls using parenthesized arguments should compute the active parameter index accurately.

* **Variadic functions:** When the colon index exceeds declared parameters on a variadic function, the variadic parameter should remain highlighted.

* **Inline actions:** Signature help should trigger inside `Do If` actions and `Action: Call` invocations.

### 3.8 Code Actions (Quick Fixes)

* **Diagnostic suppression:** "Disable diagnostic" quick fix should insert the proper suppression comment.

* **Definition & attribute fixes:** Quick fixes for `UnknownDefinitionType` (closest match), `InvalidKeyword`, `InvalidLogicalValue`, `UndefinedVariable` (insert declaration), `ModifierMissingTarget`, `DuplicateDiscreteAttribute` (remove duplicate), `NonOptionalInOptionOrSwitch` (prepend `!`), and `InvalidOptionalModifier` (convert `!` to `#`).

### 3.9 Document Highlight, Links, Symbols, Folding, Formatting & Semantic Tokens

* **Document Highlight:** Highlighting for `##Var`, `#Field`, `@Formula`, `@@Formula`, `$UDF`, `$$UserFunc`, modifier targets, XML tags, and distinguishing `Read` vs `Write` highlight kinds.

* **Document Links:** Clickable links for `[@@Include]` (regression test), single-quoted and double-quoted paths, `../` relative paths, workspace-root fallbacks, and `.tpj` project includes.

* **Document & Workspace Symbols:** Outline entries for `[Function]` blocks, `[System]` entries, `ComplexObject` children, `Local Formula`s, and multi-project `.tpj` workspace filtering.

* **Folding:** Folding ranges for `+` multi-line continued attributes, `ELSE` branches, and `CASE`/`DEFAULT` branches.

* **Formatting & On-Type Formatting:**

  * Idempotency check (formatting twice produces identical output) across all sample files.

  * Error resilience (formatting a file with syntax errors must never drop or corrupt user text).

  * Formatting of directives, mid-definition block comments, and `Object`/`Collection`/`System` blocks.

  * On-type formatting for `SWITCH`/`CASE`/`DEFAULT`, `DO IF`, `FOR TOKEN`, `WALK COLLECTION`, `START ZIP`/`UNZIP`, and typing `:`.

* **Semantic Tokens:** Token classification for `!!`/`*`/`@`/`@@` header modifiers, `Change`, position keywords, `Delete`/`Replace` targets, procedural block keywords, inline `IF..THEN..ELSE` keywords, literals in expressions, and delta token edits once enabled.

## 4. `tdlserver.dll` Diagnostics Parity — Complete Missing & Partial Test Matrix

Every **Missing** and **Partial** diagnostic from `diagnostics-catalog.md` is tracked below so none are overlooked.

### 4.1 Errors (`severity = 1`) — Missing & Partial Rules

| Code | Status | Required Test Scenarios | 
| ----- | ----- | ----- | 
| `error T0001` | **Missing** | `[Include]` and `[@@Include]` pointing to a non-existent relative or absolute file emits a missing-file error; existing file emits no error. | 
| `error T0003` | **Missing** | Including the same file twice in a single file or across a `.tpj` include graph emits a duplicate-file-loaded diagnostic. | 
| `error T0005` | **Missing** | Definition header with valid type and colon but empty name (e.g., `[Report: ]`) emits an empty-definition-name error. | 
| `error T0007` | **Missing** | Definition name containing disallowed special characters emits an invalid-character error while valid punctuation/spaces pass. | 
| `error T0009` | **Partial** | Duplicate definition across same file and across two files reports the previous declaration's file name and line number in the diagnostic message or related information. | 
| `error T0010` | **Missing** | Attempting to `#Modify` an internal definition emits a cannot-modify-internal-definition error. | 
| `error T0012` | **Partial** | Attribute line starting with a colon and empty attribute name inside normal definitions and modifier blocks emits an empty-attribute-name error and recovers cleanly. | 
| `error T0013` | **Missing** | Using an invalid/unknown attribute name inside `Add`, `Delete`, `Replace`, or `Change` emits an incorrect-attribute-for-modifier error. | 
| `error T0014` | **Missing** | Using an unknown/misspelled attribute on definitions that do not support Local Formulas (e.g., `Border`, `Color`, `Style`, `Button`, `Key`, `Menu`) emits `UnknownAttribute` (`TDL2003`). | 
| `error T0016` | **Missing** | `Local` modifier omitting the target definition type (jumping straight to an attribute) emits a mandatory-definition-type error. | 
| `error T0017` | **Partial** | `Local` modifier with a valid target definition type and name but missing or invalid attribute (not just empty value) emits an error. | 
| `error T0019` | **Missing** | `Local` modifier specifying an attribute that is not valid for the resolved target definition type emits an invalid-attribute-in-Local error. | 
| `error T0020` | **Missing** | Partial or misspelled attribute name on a definition that supports Local Formulas (e.g., close typo of a known attribute) emits a partial-attribute-spec error rather than silently creating a Local Formula. | 
| `error T0023` | **Partial** | Empty attribute value inside `Add`, `Delete`, `Replace`, and `Change` (not just `Local`) emits an empty-value-within-modifier error. | 
| `error T0032` | **Partial** | Malformed dotted object/method notation (trailing dot, double dot without parent context, empty bracket index, invalid segment) emits an invalid-dotted-notation error. | 
| `error T0034` | **Missing** | Using an attribute that is structurally disallowed inside a specific modifier (`Add`/`Delete`/`Replace`/`Local`) emits an error. | 
| `error T0037` | **Partial** | Location keywords (`Before`, `After`, `At Beginning`, `At End`) used with `Change` (in addition to `Delete` and `Replace`) emit an unsupported-location-keyword error. | 
| `error T0039` | **Partial** | `Option` referencing a non-existent definition emits a dedicated missing-Option-definition error (verified at error severity, not just generic warning). | 
| `error T0040` | **Partial** | `Switch` referencing a non-existent definition in its definition-name slot (not the group-label slot) emits a dedicated missing-Switch-definition error. | 
| `error T0041` | **Partial** | Malformed TDL expressions (unbalanced parentheses, dangling binary operators, incomplete inline `IF..THEN`, invalid tokens) emit expression syntax errors rather than silently recovering. | 
| `error T0045` | **Missing** | Using a definition unavailable in the configured `targetVersion` emits a target-version unavailability error. | 
| `error T0046` | **Missing** | Using a `[System]` definition unavailable in the configured `targetVersion` emits a target-version unavailability error. | 
| `error T0049` | **Missing** | A definition instantiated in user TDL that is never referenced anywhere in the project is flagged. | 
| `error T0051` | **Missing** | Malformed TDL compiler flag directive syntax emits an invalid-flag-syntax error. | 
| `error T0052` | **Missing** | TDL compiler flag containing invalid characters emits an invalid-flag-characters error. | 
| `error T0053` | **Missing** | `[Resource]` `Source` attribute pointing to a file that does not exist on disk emits a missing-resource-file error. | 
| `error T0058` | **Missing** | Specifying a non-Exchange collection against an Exchange-only Report attribute emits an unsupported-collection error. | 

### 4.2 Warnings (`severity = 2`) — Missing & Partial Rules

| Code | Status | Required Test Scenarios | 
| ----- | ----- | ----- | 
| `warning T0002` | **Partial** | Multi-hop cyclic `Option` chains (`A -> B -> A` and `A -> B -> C -> A`), in addition to direct self-recursion, emit a recursive-Option warning. | 
| `warning T0006` | **Partial** | Both direct self-recursion and multi-hop cycles in `Switch` emit a recursive-Switch warning by inspecting the definition-name slot rather than the group-label slot. | 
| `warning T0007` | **Missing** | `Delete`, `Replace`, `Change` targeting an old value not present in the base/inherited definition, and `Add` with `Before`/`After` referencing a missing anchor, emit a value-not-found-for-modifier warning. | 
| `warning T0009` | **Partial** | Empty attribute value inside `Add`, `Delete`, `Replace`, and `Change` (in addition to `Local`) emits an empty-value-in-modifier warning. | 
| `warning T0010` | **Partial** | Empty attribute value on both optional-parameter and mandatory-parameter attributes emits a clear empty-value warning without being inconsistently shadowed. | 
| `warning T0011` | **Missing** | A modifier overriding an attribute value that already exists in the base definition emits an override warning/hint. | 
| `warning T0013` | **Partial** | Missing mandatory second value across multi-slot attributes and modifiers (e.g., `Add: Field` without value, `Replace: Field` without old value, `Switch: Label` without def name) emits a missing-second-value warning. | 
| `warning T0014` | **Partial** | Missing mandatory third value across 3-slot attributes and modifiers (specifically `Replace: Attr: Old` and `Change: Attr: Old` missing the replacement value, and 3-slot System entries) emits a missing-third-value warning. | 
| `warning T0015` | **Partial** | Using `*` (reinitializer) or `@`/`@@` (const) — not just `#` — on disallowed `[System: ...]` subtypes emits the ignored-modifier warning. | 
| `warning T0016` | **Missing** | Overriding duplicate definition warning includes the file name and line number of the previous declaration. | 
| `warning T0018` | **Partial** | Using a regular (non-`!`) definition in `Switch` (checking the definition-name slot, not the group-label slot) emits a regular-def-in-Switch warning. | 
| `warning T0023` | **Missing** | Unused definitions, unused local formulas, unused variables, and unused UDFs in a project emit an unused-definition warning (with `Unnecessary` tag). | 
| `warning T0026`–`T0028` | **Missing** | Referencing or modifying definitions, default definitions, or system definitions that changed in the configured `targetVersion` emits version-change warnings. | 
| `warning T0029` | **Missing** | Declaring a definition whose type does not match the file's `<DefType>` directive emits a definition-type-not-allowed-in-file warning. | 

### 4.3 Remarks (`severity = 3`) — Missing & Partial Rules

| Code | Status | Required Test Scenarios | 
| ----- | ----- | ----- | 
| `remark T0001` | **Missing** | Overriding an existing non-discrete attribute value emits an attribute-overridden remark/hint. | 
| `remark T0002` | **Partial** | Structural recursion beyond `Use`/`Option` (such as `Part -> Line -> Explode -> Part` or `Collection -> Source Collection` cycles) emits a recursive-reference remark. | 
| `remark T0003` | **Missing** | Dynamic expression-based definition references in structural attributes emit a dynamic-link remark/hint. | 
| `remark T0004` | **Partial** | Duplicate attribute values that are ignored (both discrete and repeated list items) emit a duplicate-ignored diagnostic. | 
| `remark T0005` | **Missing** | Dynamic action invocations that cannot be statically analyzed emit a dynamic-action remark/hint. | 
| `remark T0006` | **Missing** | Calls to `$$Evaluate` emit a static-analysis remark/hint noting explicit dependency requirements. | 
| `remark T0007`–`T0010` | **Missing** | Target-version modification and unavailability remarks for regular and system definitions. | 

### 4.4 Legacy Parser & Lexer Messages (`0`–`25`) — Missing & Partial Rules

| Legacy ID | Status | Required Test Scenarios | 
| ----- | ----- | ----- | 
| `1` | **Partial** | Malformed expression syntax across all operator precedence levels emits an expression syntax error. | 
| `3` | **Missing** | `Replace` or `Delete` used without an absolute identifier target emits a diagnostic. | 
| `5` | **Partial** | Missing definition identifier (empty name after `:`) emits a diagnostic (in addition to empty definition type). | 
| `6` | **Missing** | Included file that does not exist emits a diagnostic. | 
| `8` | **Missing** | A `[Key]` definition missing its mandatory `Key:` attribute emits a diagnostic. | 
| `13` | **Missing** | Unexpected trailing tokens at the end of a definition header or attribute line emit an expected-end-of-line diagnostic. | 
| `16` | **Missing** | `[Include]` pointing to a binary `.tcp` file emits a binary-file-included diagnostic. | 
| `18` | **Missing** | `[Include]` with an unquoted filename emits a filename-must-be-quoted diagnostic. | 
| `19` | **Missing** | `[Include]` with an empty or whitespace-only filename emits an invalid/empty-filename diagnostic. | 
| `20` | **Missing** | `[Resource]` `Source` specifying an absolute filesystem path emits an absolute-path-not-allowed diagnostic. | 
| `21` | **Partial** | Preprocessor directive disallowed at file scope (specifically `<InUse>` at file scope) emits a diagnostic. | 
| `22` | **Missing** | Definition type violating the file's `<DefType>` restriction emits a diagnostic. | 
| `25` | **Missing** | Invalid TDL flag syntax emits a diagnostic. | 

## 5. XML Mode & XML Generator

* **XML LSP features:** Dedicated tests for XML Hover, XML CodeLens, XML Document Symbols, and XML Semantic Tokens.

* **XML Diagnostics:** Validation for malformed XML attributes, invalid `ACTION` values, invalid `VCHTYPE`, duplicate tags, and invalid `TALLYMESSAGE` nesting.

* **XML Generator (`xmlGenerator`):** Round-trip conversion tests for `Local`/`Add`/`Delete`/`Replace`/`Change` chains, `Option`/`Switch`, `[System: UDF/Events/Keys]`, preprocessor directives, and expressions containing XML-reserved characters (`<`, `>`, `&`).

## 6. Client Extension & Webview UI

### 6.1 VS Code Extension Host (`client/`)

* **API Playground host (`apiPlayground.ts`):** Two-way sync between visual builder and XML editor, template loading, request history persistence, sending HTTP requests to Tally, fetching active company list, and saving linked files.

* **Response Panel (`responsePanel.ts`):** Multi-tab XML-to-table parsing, error/line-error response rendering, empty responses, and large payload handling.

* **Onboarding (`onboarding.ts`):** Auto-discovery of Tally executable paths and safe patching of `tally.ini` ODBC port configuration.

* **Scope Explorer (`scopeExplorer.ts`):** Lazy child node loading, symbol pagination, and click-to-navigate location jumps.

* **File Decorations (`fileDecorations.ts`):** Dimming inactive files outside the active `.tpj` project and clearing decorations when project state changes.

* **Virtual Base TDL Documents:** Opening read-only virtual Base TDL documents via Go to Definition.

### 6.2 React Webview UI (`webview-ui/`)

* **Playground components:** Rendering, state updates, and message passing for `ApiPlayground`, `TdlBuilder`, `DefinitionBlock`, `TallyObjectBuilder`, `TallyObjectBlock`, `TallyPropertyRow`, `XmlPreview`, `HeaderConfig`, `StaticVarsPanel`, `HistoryPanel`, and `TemplatesPanel`.

* **Scope Explorer components:** Tree expansion, search/filter, schema tree rendering, and detail pane selection for `ScopeTree`, `ScopeDetailsView`, `DetailsPanel`, and `SchemaTreeNode`.