# Tally Explorer, Reference & Native Sidebar Panels — Detailed Redesign Plan

> **Goal:** Evolve the existing Scope Viewer from an internal `ScopeManager` debugger into a cohesive, developer-first exploration system:
>
> 1. **Lightweight Native VS Code Sidebar Panels** for zero-context-switch coding (Active Definition Hierarchy + Compact Schema Explorer).
>
> 2. **Full-View Editor Webview ("Tally Explorer & Reference")** for deep offline documentation, global search, multi-project inspection, Base TDL browsing, and effective-definition analysis—while preserving the raw `ScopeManager` view as an optional developer debug tab.

## 1. Current State & Bugs to Fix First (Phase 0)

Before reorganizing the UI, five concrete defects in the current Scope Viewer (`scopeViewerService.ts`, `customRequestsService.ts`, `scopeExplorer.ts`, `ScopeDetailsView.tsx`) must be resolved so the underlying data pipeline is rock-solid:

1. **"Go to Source" Array Mismatch:**

   * **Issue:** `tdl/resolveGlobalSymbol` returns a `SymbolInfo[]` array, but `scopeExplorer.ts` checks `resolved.uri` directly on the array, causing navigation from `Use` targets, `structuralParents`, and `linkedCollection` to silently fail.

   * **Fix:** Return a normalized single location (or list of locations for multi-definition quick-pick) and update `scopeExplorer.ts` to handle both single-target jump and multi-target VS Code QuickPick.

2. **Multi-Project Drill-Down Context Loss:**

   * **Issue:** `childrenByType`, `structuralParents`, and `usedDefinitions` in `ScopeDetailsView` emit raw IDs (e.g., `Form:SalesForm`) without the `::proj::<projectId>::` prefix, causing drill-downs in non-active projects to fall back to the active project.

   * **Fix:** Thread the active `projectId` context through all detail DTOs and child navigation callbacks, or carry namespaced node IDs consistently end-to-end.

3. **Schema Search Missing Complex Properties:**

   * **Issue:** `filterSymbols()` in `scopeViewerService.ts` searches `serializedProperties` only and skips `serializedComplexProperties`, hiding nested `.LIST` sub-collections from search results.

   * **Fix:** Index and filter both scalar properties and complex sub-collection properties (including nested paths).

4. **Stale Snapshot on File Edits:**

   * **Issue:** `ScopeExplorer.show()` fetches the tree once when opened and never updates when workspace `.tdl` files are edited, saved, or switched.

   * **Fix:** Push a lightweight debounced server notification (`tdl/scopeDidChange`) whenever `ScopeManager` re-indexes a document or active project changes, allowing open views to refresh cleanly without losing scroll/selection state.

5. **Dead-End Modifiers Badge:**

   * **Issue:** `ScopeDetailsView` displays `{modifiersCount} Modifiers` as a static count with no way to inspect or jump to the modifying definitions.

   * **Fix:** Return structured modifier contributors (`#Modifier`, `*Reinitialize`, `Option`, `Switch`, `Local`) with file URI and line range so clicking the badge opens a clickable list.

## 2. Two-Surface Architecture: Sidebar vs. Full-View

Instead of forcing one tree to serve every use case, split responsibilities by **developer workflow**:

| Surface | Technology | Best For | Key Strength |
| :--- | :--- | :--- | :--- |
| **Sidebar: Active Hierarchy Panel** | Native VS Code `TreeDataProvider` | While typing in a `.tdl` file | Follows cursor automatically; zero memory overhead; built-in `Ctrl+F` fuzzy filter |
| **Sidebar: Compact Schema Panel** | Native VS Code `TreeDataProvider` | Writing `$Method` / `Fetch` / XML | Stays docked beside code; one-click **Insert `$MethodPath`** into active editor |
| **Full-View: Tally Explorer & Reference** | React Webview Editor Tab | Deep browsing, offline docs, Base TDL, debugging | Wide split-pane layout for parameter tables, recursive schemas, effective merged views, and global search |

## 3. Native VS Code Sidebar Panels (Detailed Design)

Register a dedicated **Tally TDL** Activity Bar container (or views under Explorer) containing two native TreeViews:

### 3.1 Active Definition Hierarchy Panel (`tallyTdl.hierarchyView`)

* **Follow-Cursor Mode (Toggleable):** Automatically detects the enclosing definition under the active editor cursor and displays its relationships without leaving the file.

* **Three Collapsible Root Sections:**

  1. **UI / Structural Tree:** `Report -> Form -> Part -> Line -> Field` (plus `Explode`, `Sub Form`, `Repeat`, `Menu -> Report`). Supports both **Downstream (Children)** and **Upstream (Used By / Parents)** modes via a view title toggle.

  2. **Inheritance & Variants:** `Use` templates (multi-level), `Option` / `Switch` optional definitions (`!`), and `Collection` / `Source Collection` links.

  3. **Modifiers & Overrides:** All `#Modifier`, `*Reinitialize`, and `Local` chains affecting the current definition across the active project and Base TDL.

* **Inline Actions on Tree Items:**

  * Click item -> Jump to definition in editor.

  * Context menu -> **Open in Full Tally Explorer**, **Create `#Modifier` Stub**, **Find All References**.

### 3.2 Compact Schema Explorer Panel (`tallyTdl.schemaView`)

* **Purpose:** Fast lookup of Tally's 707 built-in schemas plus project-defined `#Object` / `Object` / `[System: UDF]` extensions while writing expressions or XML.

* **Features:**

  * **Context-Aware Pinning:** When the cursor is inside a `Collection` (with `Type: Voucher`) or a `Line`/`Field` bound to a collection, pin that schema (`Voucher`) to the top of the panel as **"Current Scope Schema"**.

  * **Recursive Tree Expansion:** Expand `Voucher -> AllLedgerEntries (Complex, Repeated) -> BillAllocations -> Name`.

  * **One-Click Inline Actions:**

    * **Insert `$MethodPath` at cursor** (e.g., `$AllLedgerEntries.BillAllocations.Name`).

    * **Copy XML Tag** (e.g., `<ALLLEDGERENTRIES.LIST>`).

    * **Open Full Schema in Tally Explorer**.

## 4. Full-View Webview: "Tally Explorer & Reference" (Detailed Design)

Reorganize the existing React webview around a **Global Omnibox Search** and **5 task-driven top-level tabs**, replacing the raw `Global Scope (Immutable)` / `Project` root split for everyday users.

### 4.1 Global Omnibox Search Bar (Always Visible at Top)

* **Single unified search** across all categories simultaneously with instant grouped results:

  * Project Definitions & UDFs

  * Base TDL Definitions

  * Schemas & Schema Properties (including nested `.LIST` complex properties)

  * Built-in `$$Functions`

  * Built-in Actions

  * Definition Attributes

* **Filter Chips:** Quick toggles (`All`, `Project`, `Base TDL`, `Schemas`, `Functions`, `Actions`, `Attributes`) and keyboard navigation (`Up`/`Down`/`Enter` to open in detail pane).

* **Server Support:** Add a dedicated `tdl/searchExplorer` LSP custom request with debounced prefix/fuzzy scoring and top-N per category so searching 2,000+ symbols stays under 20ms.

### 4.2 Tab 1 — `Project` (Your Workspace Code)

* **Project Switcher Dropdown:** Cleanly switch between `.tpj` projects or standalone folders (with active project selected by default), eliminating the cluttered multi-project root tree.

* **Organized Sections:**

  * **By Definition Type:** Reports, Forms, Parts, Lines, Fields, Collections, Functions, Menus, System (Formulas, Variables, UDFs, Events), Objects, Styles/Borders/Colors.

  * **By File Tree:** Browse definitions grouped by `.tdl` file and `.tpj` include hierarchy.

  * **Active Overrides:** Dedicated list of all `#Modifiers` and `*Reinitializers` in your project so you can see every Base TDL customization at a glance.

* **Detail Pane Upgrades:**

  * **Overview:** Attributes, Variables, Formulas, Structural Parents/Children, `Use` chain, Linked Collection/Schema.

  * **Modifiers Tab:** Clickable list of every `#`/`*`/`Option`/`Switch`/`Local` touching this symbol.

  * **Effective Merged View Tab:** Computed final attribute set after applying Base TDL -> `Use` -> `#` / `*` -> `Add`/`Delete`/`Replace`/`Change` -> `Local` overrides, with source provenance badges (e.g., *"inherited from Base"*, *"overridden in `sales.tdl:42`"*).

### 4.3 Tab 2 — `Base TDL` (Default Tally Definitions)

* **Purpose:** Browse and search Tally's built-in definitions cleanly separated from user code.

* **Actionable Toolbar:**

  * **View Read-Only Source:** Open the virtual Base TDL document in VS Code.

  * **Generate `#Modifier` Stub:** Insert `[#Report: BaseName]` (or `Local : Part : ...`) directly into the active `.tdl` file or copy to clipboard.

  * **Show Project Overrides:** Highlight which Base TDL definitions are already modified in the current project.

### 4.4 Tab 3 — `Schemas` (Tally Object Model + User UDFs)

* **Dual View Toggle:**

  * **Recursive Tree View** (upgraded `SchemaTreeNode` with Master Reference links, `Complex`, `Repeated`, and `UDF` badges).

  * **Searchable Flat Property Table:** Filter by property name, data type, or storage type; copy `$Method` path or XML tag with one click.

* **User Extensions Highlighted:** Visually badge `#Object` storages, custom sub-collections, and `[System: UDF]` fields merged into standard Tally objects (like `Voucher` or `Ledger`).

### 4.5 Tab 4 — `Docs / Reference` (Offline TallyPrime 7.0 Manual)

* **Sub-Categories:**

  * **Functions (`$$`):** Categorized by group (String, Maths, Date, Business, Collection, System, etc.) with full parameter tables (mandatory/optional/variadic), return type, description, and **Insert Snippet** action.

  * **Actions:** Categorized by scope (System, Report, Form, Part, Line, Field, Menu, Function) with parameter signatures.

  * **Definition Attributes:** Select any of the 29 definition types to inspect all valid attributes, data types, aliases, discrete vs. list flags, and `RefersTo` targets.

### 4.6 Tab 5 — `Scope Debug` (Optional / Developer-Only)

* **Purpose:** Preserves the exact raw `ScopeManager` tree (`Global Scope (Immutable)`, `ProjectScope`, `FilesCategory`, `::proj::` scopes) behind a setting (`tallyTdl.explorer.showDebugTab`, default `false`) or a subtle toggle icon.

* **Benefit:** Extension developers retain full compiler/scope-graph inspection without exposing internal engine buckets to everyday TDL users.

## 5. Server Contract & Client Messaging Updates

### 5.1 New / Updated LSP Custom Requests

* `tdl/searchExplorer` — Unified cross-category search returning top-N grouped results with project context.

* `tdl/getActiveHierarchy` — Given `{ uri, position, direction }`, returns the structural tree, inheritance chain, and modifiers for the enclosing definition.

* `tdl/getEffectiveDefinition` — Computes the merged attribute list with provenance (`base`, `use`, `modifier`, `local`, `deleted`) for any definition.

* `tdl/getSchemaForContext` — Given `{ uri, position }`, resolves the active Collection/Object schema for pinning in the Compact Schema Sidebar.

* `tdl/resolveGlobalSymbol` *(fix)* — Return `{ locations: Location[] }` consistently so client navigation works for single and multi-definition targets.

* `tdl/scopeDidChange` *(notification)* — Debounced server-to-client push notification when project scopes update.

### 5.2 New Client-to-Editor Actions

* `tallyTdl.insertAtCursor` — Inserts a `$MethodPath`, `$$Function` snippet, or XML tag into the last active text editor.

* `tallyTdl.generateModifierStub` — Scaffolds a `[#Type: Name]` or `Local` override block from any Base TDL or Project symbol.

* `tallyTdl.openInExplorer` — Opens the Full-View Tally Explorer focused directly on a specific symbol, schema, or function (callable from Hover, Sidebar, or Command Palette).

## 6. Performance, Pagination & Virtualization Architecture

Large Tally schemas (600+ properties), Base TDL collections (1,452+ functions, 707 schemas), and large multi-file `.tpj` projects can make naive fetching and DOM rendering expensive.

### 6.1 Why `Map` Alone Does Not Help Pagination

* JavaScript `Map` provides $O(1)$ key lookup for the compiler and validator, but it preserves insertion order rather than alphabetical order and has no random-access indexing.
* Currently, `getSymbolsPaginated()` converts `Array.from(map.values())`, filters, and re-sorts in $O(N \log N)$ time on **every** page turn or search keystroke.
* In addition, `scopeViewerService.ts` currently overrides `limit = totalCount` for `schema_*` and `attribute_*`, and `DetailsPanel.tsx` / `SchemaTreeNode.tsx` request `limit: 5000`, effectively bypassing pagination.

### 6.2 Server-Side Optimizations (LSP)

* **Cached Sorted Index Arrays:** Keep `Map` for $O(1)$ semantic lookups, and lazily build a cached sorted `SymbolInfo[]` per `(scope, kind)` on first UI request:
  * For `GlobalScope` (immutable metadata and Base TDL), sort **once per session**.
  * For `ProjectScope`, invalidate only the affected project's cache when its files change.
  * Unfiltered pagination becomes a true $O(1)$ slice (`cached.slice(start, end)`), and symbol enrichment runs **only** on the 50 items returned for the active page.
* **Pre-Normalized Search Keys:** Store a lowercase `searchKey` when constructing the sorted index so search filtering avoids repeated `.toLowerCase()` allocations on every keystroke.
* **Slim List DTOs:** Return lightweight list rows (`{ id, name, kind, detail, badgeCounts }`) in paginated responses instead of full `parameters[]`, long descriptions, and `serializedProperties`; fetch full details lazily on click/expand.
* **Paginated Children & Details:** Cap `getScopeChildren` and large `getScopeDetails` arrays (e.g., `Company`/`Voucher` properties or `Project_Files`) to `{ items: first50, totalCount, hasMore }` with offset/cursor pagination so massive payloads are never serialized in one IPC message.

### 6.3 Webview UI Optimizations (React)

* **List & Tree Virtualization:** Virtualize `DetailsPanel`, `ScopeTree`, and `SchemaTreeNode` (using `@tanstack/react-virtual` or a lightweight fixed-row-height window) so only ~25–30 DOM rows are mounted at any time regardless of whether a schema has 800 properties or a project has 2,000 definitions.
* **Flat Normalized Node Store:** Replace `structuredClone(prev)` in `App.tsx` (which currently deep-clones the entire tree on every `childrenResult` message) with a flat dictionary (`nodesById: Record<string, ScopeNode>`) where parents store only `childIds: string[]`. Expanding a node becomes an $O(1)$ shallow state update.
* **Consistent Page Size:** Remove the `limit: 5000` and `limit = totalCount` overrides; standardize on 50–100 items per page with infinite scroll or "Load More" across all categories including `Schemas` and `Attributes`.

## 7. Phased Rollout Plan

1. **Phase 0 — Bug Fixes, Live Sync & Pagination Foundation:**
   * Fix `resolveGlobalSymbol`, multi-project `::proj::` drill-down, `serializedComplexProperties` search, clickable `Modifiers` list, and debounced `tdl/scopeDidChange` refresh.
   * Introduce cached sorted index arrays, slim list DTOs, flat normalized tree state (removing `structuredClone`), and remove `limit: 5000` / `limit = totalCount` overrides.

2. **Phase 1 — Native Sidebar Panels:**
   * Implement `Active Definition Hierarchy` and `Compact Schema Explorer` TreeViews with follow-cursor pinning and click-to-insert `$MethodPath`.

3. **Phase 2 — Full-View Explorer Redesign & Virtualization:**
   * Add the Global Omnibox Search (`tdl/searchExplorer`), reorganize the React webview into the 5 tabs (`Project`, `Base TDL`, `Schemas`, `Docs / Reference`, and gated `Scope Debug`), and add list/tree virtualization to `DetailsPanel`, `ScopeTree`, and `SchemaTreeNode`.

4. **Phase 3 — Actionable Workflows & Effective View:**
   * Add `tdl/getEffectiveDefinition` (Effective Merged View tab), `Generate #Modifier Stub`, and `Open in Explorer` links from Hover/Sidebar.

5. **Phase 4 — Test Coverage:**
   * **Server tests:** `scopeViewerService`, sorted-index cache invalidation, slim DTO pagination, `searchExplorer`, `getActiveHierarchy`, `getEffectiveDefinition`, `resolveGlobalSymbol`, multi-project isolation, and complex schema property search.
   * **Client tests:** Both native TreeDataProviders, `scopeExplorer.ts` navigation/refresh, and `insertAtCursor`/`generateModifierStub` commands.
   * **Webview UI tests:** Omnibox search, tab switching, virtualized list/tree rendering, `SchemaTreeNode` recursive expansion, `ScopeDetailsView` modifier drill-down, and `EffectiveView` rendering.