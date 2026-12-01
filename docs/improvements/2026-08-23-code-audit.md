# Full Codebase Audit Report

**Date**: 2026-08-23
**Status**: Proposed
**Priority**: High
**Source**: Full-repo audit (client, server core/features/validation, webview UIs, build/CI, tests, docs)
**Scope**: ~44k LOC — client (15 files), server (219 files), webview-ui (25 files), shared, syntaxes/snippets

---

## Summary

An end-to-end audit of the extension covering the client, language server core/features/validation, webview UIs, build/packaging/CI, tests, and documentation. All findings were verified by reading code; headline claims were independently re-verified against sources.

**Overall verdict**: architecturally solid engineering (hexagonal ports/adapters runtime, disciplined test harness, good security posture) with a handful of concentrated correctness and robustness gaps — one crash-class parser bug, two high-severity latent bugs, and a process hole in CI publishing. No RCE-class findings.

---

## Toolchain State (measured)

| Check | Result |
|---|---|
| `npm run typecheck` | ✅ clean |
| `npm run lint` | ❌ **58 errors** in 5 files (`media/sax.js`, `media/webview.js`, `server/src/__tests__/features/completion/basic.test.ts`, `server/src/logger.ts`, `server/src/protocol/customProtocol.ts`) |
| `npm test` (server) | ⚠️ 1169/1170 pass; 1 timeout (`workspaceScannerSamples.test.ts`); worker hang on exit |
| client / webview-ui tests | ✅ 10/10 and 3/3 |

---

## 🔴 Critical

### C1. Unbounded parser recursion can crash the language server

**Location**: `server/src/core/parser/ExpressionsParser.ts:297-303`

Expression parsing is mutually recursive through ~7 frames per nesting level (`ParsePrimaryExpression` → `ParseExpression` → …). There is no depth limiter anywhere.

Input like `Title: ((((((…1500 deep…))))))` (or `NOT NOT NOT…`) raises `RangeError: Maximum call stack size exceeded`. That exception propagates out of `docs.onDidChangeContent` → `updateAstAndScope` (`server/src/services/documentLifecycleService.ts:113-118`), which has **no try/catch**, and there is **no `process.on('uncaughtException')` anywhere in src**. A single pathological paste freezes/kills the LS process. Same exposure applies to `setParentReferences`/`applyOffsetDelta` recursion over deep ASTs (`parser.ts:214-247`).

**Fix direction**: depth counter in expression parsing returning an error node past e.g. 200; wrap `updateAstAndScope`/`validateAndPublish` bodies in try/catch that logs and degrades; centralize handler containment.

---

## 🟠 High

### H1. Diagnostic rule key/code collision — `MissingParameters`

**Location**: `server/src/diagnostics/index.ts:18-25`, `definitionRules.ts:8`, `arityRules.ts:4-9`

Both `DefinitionRules.MissingParameters` (code `TDL2004`, Warning, attribute-parameter wording) and `ArityRules.MissingParameters` (code `TDL021`, Error) share the property name. The later spread wins, so `DiagnosticRules.MissingParameters` is the arity rule everywhere. Consequence at `validation/attributeValidation.ts:444-448`: attribute parameter-count errors emit code `TDL021`/**Error** with the wrong message instead of the documented `TDL2004`/Warning. Tests partially mask it by OR-ing codes.

Additionally `TDL021` is double-used: `attributeRules.ts:4-9` (`DuplicateDiscreteAttribute`) also uses `TDL021` — its own in-code comment says "should use TDL022". Per-code suppression ("Disable warning TDL021") and severity overrides now hit two unrelated rules.

**Fix**: rename one key (e.g., `MissingAttributeParameters`), assign unique codes, add a uniqueness unit test over `Object.values(DiagnosticRules).map(r => r.code)`.

### H2. Semantic-tokens delta is latently broken

**Location**: `server/src/features/semanticTokens/semanticTokens.ts:159-273`

The library's `SemanticTokensBuilder.resultId` is `Date.now()` captured at construction; `previousResult()` re-stamps `_id = Date.now()` via `initialize()`. In `provideSemanticTokens`, calling `builder.previousResult(res.resultId)` right after `build()` snapshots data then clears/re-stamps within the same millisecond. When a delta request arrives with `previousResultId = t0`, the id matches but `_prevData` points at cleared data → `buildEdits()` returns an insert-only edit → client appends new tokens to old ones → duplicated/garbled highlighting.

Currently dormant because `capabilities.ts:13-16` declares `full: true` only while the delta handler IS registered (`registerLspHandlers.ts:37`). Enabling delta flips this bug on immediately.

**Verified**: library behavior confirmed against `node_modules/vscode-languageserver/lib/common/semanticTokens.js:94-153`.

**Fix**: keep a `{uri → {resultId, data}}` map owned by the extension; diff manually or reuse `SemanticTokensDiff`; return fresh monotonic resultIds. Or remove the handler until delta is actually advertised.

### H3. Incremental parse reuse shifts `Start` but not `FullStart`/trivia offsets

**Location**: `core/parser/parser.ts:214-238` vs `core/xml/xmlAdapter.ts:462-487`

`applyOffsetDelta` adjusts `node.start/end`, `.tokens[].Start` and some named tokens — but not `token.FullStart` nor Leading/Trailing trivia positions. After any edit upstream of a reused definition, comment offsets (used for folding/formatting) go stale. The XML adapter's own offset-shift implementation *does* shift them — the two implementations disagree.

**Fix**: single shared utility that shifts `start/end/FullStart/trivia`.

### H4. `walkAST` misses entire subtrees

**Location**: `core/ast/astQuery.ts:174-248`

Never visits `IfNode.elseStatements`, `SwitchNode.cases[]`/`defaultCase`, `DefinitionNode.complexObjects` (+nested children), `closeType/closeName/directives`. Consumers: `ReferenceIndex.indexFile` (`semantics/symbols/referenceIndex.ts:28-43`) and `references.ts` → Find-All-References/Rename silently miss occurrences in ELSE branches, SWITCH CASE bodies, and complex objects.

**Fix**: visit the missing child kinds recursively, or replace kind-switch reflection with a generic child iterator (`getChildren` reflection in `parser.ts:249-265` already does this).

### H5. Lexer keyword fallback is O(map) linear scan per identifier

**Location**: `core/lexer/lexer.ts:228-241`, `TokenStringMaps.ts:14-24`

On fast-path `Map.get` miss, the lexer iterates every entry of `KEYWORDS` then every entry of `RESERVED_WORDS`, calling `toUpperCase()` per key — for *every identifier token*. Worse, `RESERVED_WORDS` keys are inconsistently cased (`"In"`, `"Null"`, `"And"`…) so most keyword hits go through the slow loop today. Dominates lexing cost on large files.

**Fix**: precompute one upper-cased Map once at module init; delete fallback loops.

### H6. Publish workflow ships untested artifacts

**Location**: `.github/workflows/publish.yml:63-66`

The test step is commented out; pushing a `v*` tag compiles and publishes to the Marketplace with zero tests. `ci.yml` only guards pushes/PRs to `main`. Also: both workflows use `npm install` instead of `npm ci`; no lint job exists despite the script; minification keys off `NODE_ENV === 'production'` which neither workflow sets (published VSIX always unminified).

### H7. Parser AST snapshots are review poison

**Location**: `server/src/__tests__/core/parser/__snapshots__/*.snap`

`proceduralBlocks.test.ts.snap` alone is **608 KB / 25,128 lines** of raw offsets + trivia tokens (~1.5 MB total). `cleanAST()` removes only `parent`. Any whitespace edit invalidates thousands of lines; reviewers cannot meaningfully diff updates — change-detector tests rather than specifications.

**Fix**: strip offsets/trivia in `cleanAST()` (or replace with targeted assertions); re-baseline once.

---

## 🟡 Medium

### Correctness & Robustness

| # | Finding | Location |
|---|---|---|
| M1 | No try/catch around didChange→parse→validate path; only `onHover` handler wrapped; notification throws are fatal | `documentLifecycleService.ts:101-133`, `registerLspHandlers.ts` |
| M2 | UTF-8 BOM unhandled → phantom "Unexpected character" diagnostic at offset 0 on scanned files (UTF-16LE handled) | `adapters/nodeFileAccess.ts:19-28`, `lexer.ts:224-256` |
| M3 | Case-sensitive `"Function"` body routing — lowercase `[function:]` silently parses body as attributes, statements lost from scope/indexing | `DefinitionsParser.ts:136` |
| M4 | Raw vs normalized URI mixing: references return mixed spellings → duplicated Locations; DocumentHighlight empty on Windows when spellings differ | `references.ts:68,87,162`, `documentHighlight.ts:28` |
| M5 | Close-time cleanup uses raw URI while indexing used normalized URI → stale reference-index entries / leaked scopes | `documentLifecycleService.ts:82,92,127-129` |
| M6 | Malformed XML swallowed silently — no sax `onerror`, blanket empty catch, zero diagnostics surfaced | `xmlAdapter.ts:430-434,536-540,695-699` |
| M7 | ASCII-only identifier charset breaks localized/accented TDL names | `LexerState.ts:74-80` |
| M8 | Hover markdown interpolates user identifiers/metadata/URIs unescaped — breaks/injects markup in hover popups | `hover/index.ts:75-108`, `hover/formatters.ts:12,45-49` |

### Performance

| # | Finding | Location |
|---|---|---|
| M9 | Whole-document re-parse on every format-on-type keypress instead of consuming the cached AST | `features/onTypeFormatting.ts:111-112` |
| M10 | Uncapped recursive fs-walk of ALL workspace folders per keystroke for Include/Import path completions; no cache, no item cap | `completion/providers/pathProvider.ts:18-68` |
| M11 | Dependent-document cascade: one keystroke → N validations × (semantic-tokens + code-lens) refreshes; debounce only guards the edited doc | `documentLifecycleService.ts:187-202` |
| M12 | O(text) `offsetToPosition` per symbol in documentSymbol outline — quadratic-ish on large files; fast `positionAt(offset, lineOffsets)` exists unused here | `utils/positionUtils.ts:4-23`, `documentSymbol.ts` |
| M13 | Chunk-reuse text snapshotting allocates whole-file substrings every keystroke even with no old AST; lexing is always 100% full ("incremental" saves only the semantic walk) | `parser.ts:144-153` |
| M14 | Per-tag `new Parser(...)` churn in XML adapter — thousands of tiny parses on large TALLYMESSAGE exports, synchronous on didChange thread | `xmlAdapter.ts:214,310,319,392,409` |
| M15 | Per-character `substring` allocation in lexer hot path (`Peek()`); `characterCodes.ts` exists but barely used | `LexerState.ts:42` |
| M16 | Semantic-tokens builder map grows without eviction on didClose (retains 2 token arrays per opened doc) | `semanticTokens.ts:149,160` |
| M17 | Two full lexes per keystroke (immediate AST refresh + debounced rebuild) | `documentLifecycleService.ts:50-67` |

### Security & Packaging (client/webview)

| # | Finding | Location |
|---|---|---|
| M18 | ResponsePanel webview (`media/webview.js`) has no nonce/CSP and interpolates breadcrumb values unescaped — weakest of the three webviews; it renders the least-trusted data | `media/webview.js`, `responsePanel.ts:244` |
| M19 | Webview-supplied paths (`responsePath`, `filePath`) not confined to the responses temp dir in playground message handling | `client/src/features/apiPlayground.ts` `_handleMessage` |
| M20 | Temp-file lifecycle races: predictable names (no counter/uuid), no age-based sweep on activation, cleanup loop not error-tolerant | client temp file services |
| M21 | Disposable hygiene in `extension.ts`: decoration provider re-created and pushed to context.subscriptions on every server restart → listener/provider accumulation; output channel shared but never disposed | `client/src/extension.ts:116-117` |
| M22 | Walkthrough references `media/image.png` which does not exist → broken imagery in packaged extension | `package.json:51,60` |
| M23 | Envelope snippets contributed to generic `xml` language → pollute every XML file; should target a dedicated `tdlxml` language id | `package.json:221-225`, `snippets/tdlxml.snippets.json` |
| M24 | Activation on any XML file anywhere + eager language-client start for every workspace folder = heavy footprint from the most common file format | `package.json:28-31`, `extension.ts:174-180` |
| M25 | Stuck `isSending` state in API Playground on error paths | `webview-ui` playground code |

### Tests & Docs

| # | Finding | Location |
|---|---|---|
| M26 | Sample suites silently vanish without `TDL_SAMPLES_DIR`; one asserts an exact line number inside an external vendor sample; another demands zero parse errors across every sample | `workspaceScannerSamples.test.ts:167`, `fullSamples.test.ts:70` |
| M27 | Global test setup loads gitignored `server/data/7.0.bin`, swallows failures with just a console log → metadata-less suite fails far away from cause; `createTestScopeManager()` shares mutable state by reference across tests in a worker | `test-setup.ts` |
| M28 | Coverage excludes point at wrong paths (`src/test-setup.ts` vs actual `src/__tests__/test-setup.ts`) so harness counts as product code; no thresholds; CI never runs coverage | `server/vitest.config.ts` |
| M29 | Zero webview component coverage (no jsdom/testing-library infra at all); only `treeUtils.test.ts` exists | `webview-ui/` |
| M30 | Client coverage gaps: `extension.ts` activation, `apiPlayground.ts` (~1200 lines), `responsePanel.ts` table parsing untested | `client/src/` |
| M31 | `server/docs/architecture/overview.md` describes removed classes (`DocManager`, `tdlMetaData`, `services/symbolTable`) and never documents the current ports/adapters/runtime architecture the harness is built around | `server/docs/architecture/overview.md` |
| M32 | `server/docs/diagnostics/configuration.md` example severity keys don't work — settings match literal codes (`"TDL2000"`), doc shows `"missing_definition"` style keys → silent no-ops | `server/docs/diagnostics/configuration.md`, `settingsManager.ts:getDiagnosticSeverity` |
| M33 | `tokens.md` numeric errors vs `tokenKind.ts` (MultiplyToken 302→actual 28; StringLiteralToken 602→actual 604; fictional per-type Definition tokens); diagnostics index missing TDL2011-2015/2020-2022/3003-3005 and mislabels TDL4009/4010 | `server/docs/architecture/tokens.md`, `server/docs/diagnostics/README.md` |
| M34 | `server/data/7.0/**/*.json` generated metadata NOT gitignored (hundreds of files, many >100 KB) | `.gitignore` |

---

## 🟢 Low (notable)

| # | Finding | Location |
|---|---|---|
| L1 | Lint debt: `media/*.js` linted as browser code (~40 `no-undef document`), `logger.ts` unused-expressions, namespaces in `customProtocol.ts` — fixable via eslint config ignores/envs | `eslint.config.mjs`, 5 files |
| L2 | Per-char string allocations + ASCII-only identifiers in lexer (see also M7/M15) | `LexerState.ts` |
| L3 | `sync()` can be a no-op; recovery termination relies on implicit caller guards | `ParserState.ts:206-239` |
| L4 | Dead code: unreachable `TokenKind.LineFeed` top-level branches (lexer folds whitespace into trivia); dead `lineEndOffset` locals; `normalizeUri` dead conditional (`win32 ? fsPath : fsPath`) | `parser.ts:133-141`, `semanticTokens.ts:178-186`, `uri.ts:22` |
| L5 | `GetFullText` misaligned when leading trivia exists (`Length = end - Start`, sliced from `FullStart`) — no production callers found yet | `token.ts:37`, `lexer.ts:258-265` |
| L6 | Synthetic "Starting With" token text wrong (`" WITH"` instead of `"STARTING WITH"`) | `ExpressionsParser.ts:72-81` |
| L7 | Magic constants `-4/-3` in XML offset math are exact but undocumented/brittle; `padEntities` misses numeric/uppercase entities; wrapped-coordinate leak in NAME extraction | `xmlAdapter.ts:105-112,138,165-166,254` |
| L8 | Rename doesn't validate `newName` (a name with `:` or `[` corrupts TDL); fallback path writes edits without prefix stripping | `rename.ts:35-115` |
| L9 | CodeLens dead guard → wrong reference counts for closed docs; ref cache never pruned; `invalidateRefCountCache` never called from production | `codeLens.ts:85,106-108` |
| L10 | Completion modifier TextEdit range malformed on multi-line headers; colon-counting counts colons inside quoted strings; missing `#`/`@` trigger chars | `completionService.ts:69-83`, `contextAnalyzer.ts:75,88,288`, `capabilities.ts:9` |
| L11 | Formatting idempotency untested; casing rules can shift alignment columns for locale-sensitive chars (e.g. `'ß'.toUpperCase()`); tab strategy emits spaces for non-tabStop strategies | `formatting.ts:100-139,245-269` |
| L12 | Circular-include diagnostic emitted once per include statement instead of once per file | `validation/index.ts:82-92` |
| L13 | `filterDiagnostics` mutates stored diagnostics in place; silent precedence when `treatWarningsAsErrors` + `hideWarnings` both set | `settingsManager.ts:63-85` |
| L14 | Custom requests lack runtime payload validation/clamping; no DTO versioning; `GetScopeTreeDebug` is product-facing despite debug name | `customRequestsService.ts`, `customProtocol.ts` |
| L15 | Defensive-style inconsistency: only hover handler wrapped in try/catch at registration; standardize via wrapper | `registerLspHandlers.ts` |
| L16 | Duplicate snippet prefixes (`Report` ×2); literal `\n` inside body arrays → stray blank lines; empty `tdlxml.language-configuration.json`; language-config advertises `/* */` block comments the grammar has no rule for | `snippets/*.json`, `tdl.language-configuration.json`, grammar |
| L17 | TextMate grammar keyword whitelist omits many real TDL types/keywords; numbered statement labels get attribute-name scope; no scope for `$field` refs or `#Include` directives. All patterns are linear-time/backtracking-safe ✅ | `syntaxes/tdl.tmLanguage.json` |
| L18 | Two sax copies ship (npm-bundled + vendored `media/sax.js`) — version drift risk | `package.json:511-513`, `media/sax.js` |
| L19 | CI/publish use `npm install` not `npm ci`; ad-hoc `npm install semver --no-save` in publish; root tsconfig includes nonexistent root `src/` | `.github/workflows/*`, `tsconfig.json` |
| L20 | Real-timer sleeps in a few tests despite existing `DeterministicScheduler`; empty `__tests__/debug/` dir; inconsistent test naming (`1.basic.test.ts`, `bug.test.ts`) | various tests |
| L21 | Coverage gaps server-side: foldingRange, inlayHints, registerLspHandlers, server.ts wiring, cacheBuilder, metadataLoader, customRequestsService, navigationService, settingsManager, scripts/ | `server/src/` |
| L22 | Shared types drift: webview `types.ts` restates shared DTO shapes with loosened types; Scope Explorer bypasses `ScopeNodeDTO` end-to-end | `webview-ui/src/types.ts`, `client/src/features/scopeExplorer.ts` |
| L23 | Server vitest alias resolves shared to compiled `out/index.js` → stale-build test failures on fresh clones (bundler aliases correctly point to `shared/src`) | `server/vitest.config.ts:6-10` |
| L24 | `media/webview.js` is 598 lines of shippable vanilla JS outside TypeScript/lint/tests pipeline | `responsePanel.ts:244` |

---

## 💪 Genuine Strengths

- **Architecture**: clean hexagonal ports/adapters runtime (`createServerRuntime`, `ports/`, `adapters/`); scanner→lexer→ParserState→specialized-parsers layering is single-trunk — the "two competing tokenizers" suspicion was investigated and disproven via import trace.
- **XML adapter offset math**: empirically validated against sax semantics and pinned by exact-offset tests despite scary magic numbers.
- **Test harness**: textbook `ServerTestHarness` (`__tests__/harness/testAdapters.ts`) implementing every port with deterministic scheduler; near-zero ad-hoc mocking across 98 test files; written convention doc (`.agents/skills/writing-tests/SKILL.md`).
- **Security posture**: shell-free `spawn` with array args and static base64 PowerShell script (command injection designed out); correct nonce-based CSP in ApiPlayground and ScopeExplorer; disciplined HTML escaping in table renderer; secrets env-only in download script.
- **Feature engineering**: inverted reference index for O(1) candidate pruning; LocationLink support with virtual `basetdl://` targets; rule-driven formatting engine with validated settings merge; lazy completion resolve via `CompletionItem.data`; shared `BLOCK_OPENERS/BLOCK_ENDERS` single source of truth; `modifierUtils.resolveModifierChain` reused by completion/tokens/references/validation.
- **Lexer discipline**: every scan branch provably advances ≥1 char or returns EOF — no infinite-loop paths found; CRLF handled atomically; escaped-quote doubling preserved verbatim.

---

## Recommended Fix Order

1. **C1 + M1** — recursion depth guard + exception containment around lifecycle/notification paths (small, prevents crashes).
2. **H6** — re-enable tests in publish.yml; add lint job; switch to `npm ci`.
3. **H1** — diagnostic rule rename + code-uniqueness unit test.
4. **H2** — fix or remove semantic-token delta path.
5. **M4/M5** — normalize URIs at entry points (references/highlight/close cleanup).
6. **H7** — snapshot diet: strip offsets/trivia from AST snapshots, re-baseline once.
7. **H3/H4** — unified offset-shift utility; extend `walkAST` child coverage.
8. **M18/M19** — ResponsePanel CSP + nonce; confine webview-supplied paths.
9. **M31-M33** — docs refresh (overview.md, configuration.md severity keys, tokens.md).
10. Perf batch (M9-M17) behind measurements.

---

## Appendix A: Architecture Resolution Notes

- There are NOT two competing tokenizers: `core/scanner` = character-level engine, `core/lexer` = token orchestrator consuming it; both production-live. Inheritance chain: `Parser → DefinitionsParser → StatementsParser → ExpressionsParser → ParserState` (which runs `new Lexer(input).Generate()`). Nothing imports from any compiled `out/parser` path.
- Minor layering violations noted: `core/parser/ParserState.ts:6-7` imports from `diagnostics/utils`; `core/xml/xmlAdapter.ts` imports `semantics/scopeManager` and constructs throwaway parsers to call `GroupStatements` via `(tempParser as any)` casts; magic-number coupling to TokenKind enum values (`kind >= 700`, `400 && < 500`); circular wiring patched post-construction in `runtime/createServerRuntime.ts:49-52`.

## Appendix B: Verification Method

- `tsc -b` clean; ESLint full output captured; vitest run per workspace with results quoted above.
- Headline claims re-verified by direct source reading: diagnostic rule collision (`diagnostics/index.ts` spread order), semantic-tokens builder id lifecycle (library source), parser recursion paths, URI normalization asymmetries, snapshot sizes measured on disk.

