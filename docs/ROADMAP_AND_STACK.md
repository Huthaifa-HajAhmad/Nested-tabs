# Nested Tabs — Stack Specification & Versioned Roadmap

> **Status:** `v1.2` complete — full **`v0.0–v1.2` roadmap delivered** with Opt-in **Smart Auto Grouping** (new ungrouped background tabs only), manual-override locks, Beta-smoothed affinity & rule promotion prompts, graduated **Live URL Decision Simulator**, opt-in idle `tabs.discard()` (`alarms`), and canonical duplicate URL badges; Antigravity Helium approved (`Approve` — `0 Blocker, 0 Major, 0 Minor`, with all 3 residual Nits fixed via TDD).
> **Consultation baseline:** Synthesized from the Focus Tab Groups / `TidyTabGroups/TidyTabGroups` audit and design consultations with Codex (`gpt-6.3-astra`, medium).

## 1. Architectural Posture

- **Toolbar Action = Fast Control Center Popup (`action.default_popup: "popup.html"`, `420×560px`):** Replaces `chrome.sidePanel` (`sidePanel` permission removed). Paints immediately from a revisioned `chrome.storage.session` summary and stays live via a `chrome.runtime.connect({ name: "nested-tabs-ui" })` port (`subscribe / snapshot / patch / command` with monotonic `revision`).
- **SW-Owned Command Execution:** All mutating commands (`activateTab`, `toggleMuteTab`, `closeTab`, `toggleChromeGroupCollapse`, `toggleNodeCollapse`, `updatePreferences`, and future tree/grouping commands) run strictly inside the Service Worker so closing the popup immediately on blur never aborts an operation.
- **Options / Decision Studio (`options.html`):** Full-tab settings, Rule Builder, Decision Control Inspector, Live Simulator, and Snapshot workspace opened via `chrome.runtime.openOptionsPage()`.
- **Single Authoritative Virtual Tree per Native Chrome Group:**
  - `Window Workspace` → `Pinned` (unmanaged strip) + `Native Chrome Tab Groups` + synthetic `Ungrouped` section → arbitrary-depth `TreeNode` hierarchy (`kind: "folder" | "tab"`, durable UUID `nodeId`, `parentId`, `groupId`, `order`, `collapsed`), projected onto Chrome's physical tab strip in DFS pre-order.
  - Ephemeral Chrome IDs (`tabId`, `windowId`, `chromeGroupId`) map to durable `nodeId`s via `LiveBindingMap` so hierarchy survives `tabs.onReplaced`, window transfers, and conservative restart recovery.
  - No continuous mirroring of virtual subfolders into extra native Chrome groups (no dual-hierarchy sync fighting Chrome).
- **Zero Content Scripts & Minimal Permissions:**
  - No `<all_urls>` host permissions, no `scripting`, no `sidePanel`, no injected DOM overlays, and no `postMessage` bridges.
  - Manifest permissions in `v1.2`: `tabs`, `tabGroups`, `storage`, `webNavigation`, `alarms`. *(Transparency note: `tabs` + `webNavigation` still show Chrome's standard "Read your browsing history" warning while eliminating `<all_urls>`'s "Read and change all your data on all websites" warning; `alarms` drives opt-in periodic idle `tabs.discard()` without keeping the Service Worker awake.)*
- **Minimum Chrome version:** `minimum_chrome_version: "137"` for native `TabGroup.shared` awareness (with runtime feature checks for newer properties such as `splitViewId`).

---

## 2. Approved Stack

| Layer | Selection | Notes |
| :--- | :--- | :--- |
| **Build & Bundler** | Plain multi-entry **Vite** + **TypeScript (`strict: true`)** + `@types/chrome` | `popup.html` and `options.html` entries via `vite.config.ts`; dedicated SW build (`vite.sw.config.ts`) outputting single-file `dist/background.js` with `inlineDynamicImports: true` and CI check for zero dynamic `import()` chunks. |
| **UI & State** | **React 19** + pure TS reducers + `useSyncExternalStore` | Instant hydration from `chrome.storage.session` summary + live revisioned SW port with automatic gap/disconnect resync. |
| **Styling & Icons** | Native **CSS custom properties + CSS Modules** + **Lucide** icons | Crisp density presets (`26 / 28 / 30 / 32px`), `color-scheme: light dark`, zero runtime CSS-in-JS. |
| **Tree & DnD** | Flattened visible-node list + **`@tanstack/react-virtual`** + **`@atlaskit/pragmatic-drag-and-drop`** (`v0.3`) | Container-monitored DnD immune to unmounted drag rows during scroll; WAI-ARIA Treeview navigation; `<60` mounted `[role="treeitem"]` DOM nodes for 500+ tabs. |
| **Storage / Validation / URLs** | `chrome.storage.session` + `chrome.storage.local` + **`idb`** + **`Valibot`** + **`tldts`** | `idb` and `tldts` live strictly in the Service Worker; preferences deep-merge on upgrade; snapshots/journal stay in IndexedDB outside the `10 MB` storage quota. |
| **Testing** | **Vitest** + **`fast-check`** + **React Testing Library** + **Playwright** | Pure-TS invariants & fuzz tests + real Chromium unpacked MV3 persistent-context E2E tests (including SW disconnect/resync and popup dismissal survival). |

---

## 3. Zero-AI Grouping & Optional Decision Control (v1.1–v1.2)

- **Two-Path Evaluation:**
  - *Causal child links* (`webNavigation.onCreatedNavigationTarget` + `openerTabId`) inherit opener group and nest beneath opener unless overridden by explicit user rule or conflicting workspace identity.
  - *Independent / ungrouped tabs* evaluate: explicit compiled rules (priority → specificity → ID), structured workspace extractors (`owner/repo`, Jira/Linear keys, `localhost:{port}`), registrable domain (`tldts` with private suffixes), OAuth/SSO redirect settlement filter, lexical Jaccard/BM25 similarity, and smoothed frequency affinity `(accepted + 2) / (accepted + rejected + 4)` (requires `≥5` explicit user actions, never counts extension actions).
- **Interpretable `0–100` Score & Margin Gating:** `score ≥ 75 && margin ≥ 20` (Auto, new ungrouped tabs only when opted in), `score ≥ 45` or near-tie (Assisted suggestion card with exact reasons), `< 45` (No Action). Anti-oscillation cooldown, manual-override locks, active/pinned/audible/shared/split-view protections, and durable compensating Undo/Redo journal.

---

## 4. Versioned Roadmap

| Version | Scope & Deliverables | Release Gate / Verification |
| :--- | :--- | :--- |
| **`v0.0`** *(done)* | Interactive **Toolbar Popup** & **Decision Studio** mockups + stack specification. | Architecture & popup-first pivot locked in. |
| **`v0.1`** *(done)* | MV3 scaffold (`popup.html`, `options.html`, SW `background.js`, zero content scripts, Chrome 137+), deep-merged Valibot preferences, synchronous SW hydration event buffer, bounded drag-lock retry (never `runtime.reload()`), revisioned `chrome.runtime.connect` stream, instant `storage.session` hydrate, virtualized read-only live tree + search + WAI-ARIA nav, Options shell. | `typecheck`, Vitest + `fast-check` + RTL (`<60` rows on 500-tab fixture), `verify-build.mjs`, and Playwright unpacked MV3 E2E green; Helium approved (`0 Blocker, 0 Major`). |
| **`v0.2`** *(done)* | Virtual folders, nested tabs (`tab` parent→child via `webNavigation` + `openerTabId`), omni-search ancestor context, `idb` durable persistence + conservative restart recovery snapshots. | `typecheck`, `87` Vitest + `fast-check` + RTL tests, `verify-build.mjs`, and 2 Playwright MV3 E2E tests (including real IndexedDB cold SW wakeup) green; Helium approved (`0 Blocker, 0 Major`). |
| **`v0.3`** *(done)* | Subtree DnD (`@atlaskit/pragmatic-drag-and-drop`), LIS minimal strip projection, non-fighting Chrome drag reconciliation, cross-window moves/transfers, durable compensating Undo/Redo journal (`DB_VERSION = 2`). | `typecheck`, `111` Vitest + `fast-check` + RTL tests (including 200-run LIS property tests), `verify-build.mjs`, and 3 Playwright MV3 E2E tests (subtree DnD, non-fighting Chrome drag, cross-window pill drop, cold SW restart IndexedDB Undo/Redo) green; Helium approved (`0 Blocker, 0 Major`). |
| **`v0.4`** *(done)* | Focus Mode (safe with `TabGroup.shared` & Split Views, `Keep Open` pins), command palette (`>` including *New tab in new group*), compiled Rule Engine (`tldts`), Decision Studio Rule Builder. | `typecheck`, `142` Vitest + `fast-check` + RTL tests (zero React `act(...)` warnings), `verify-build.mjs` (`tldts` strictly SW-only), and 4 Playwright MV3 E2E tests green; warm popup first-paint benchmark **`40.40 ms`** (`< 150 ms`); Helium approved (`Approve` — `0 Blocker, 0 Major, 0 Minor`). |
| **`v1.0`** *(done)* | Hardened manual & rule-driven release: 500-tab `<60` mounted DOM row benchmark, snapshot JSON export/import (optional query-param scrubbing & URL credential stripping, separate `MAX_USER_SNAPSHOTS` vs `MAX_RECOVERY_SNAPSHOTS` eviction, reusable manual/imported templates), full WAI-ARIA 1.2 & a11y pass (`*` expand siblings, type-ahead, `role="group"` strips, `prefers-reduced-motion`, `forced-colors`, skip link, `scope="col"`). | `typecheck`, `152` Vitest + `fast-check` + RTL tests across `13` suites (zero `act(...)` warnings), `verify-build.mjs` (zero content scripts), `5` Playwright unpacked MV3 E2E tests (including 500-tab `<60` mounted `[role="treeitem"]` benchmark and privacy-scrubbed snapshot JSON round-trip) green; Helium approved (`Approve with fixes` — `0 Blocker, 0 Major`, with remaining `1 Minor, 2 Nit` items fixed via TDD). |
| **`v1.1`** *(done)* | Zero-AI grouping intelligence + **Assisted Grouping** (`0–100` score & margin gating, structured repo/localhost/ticket extractors, negative conflict penalty, multi-purpose domain guard, OAuth/SSO redirect deferral & `webNavigation.onCommitted` settlement, explainable Popup cards with Undoable Accept/Dismiss, graduated Decision Studio `Decision Control` panel). | `typecheck`, `168` Vitest + `fast-check` + RTL tests across `14` suites (`p95 = 0.49–1.27 ms` warm scoring on 500 tabs `< 2 ms`), `verify-build.mjs`, and `6` Playwright unpacked MV3 E2E tests green; Helium approved (`Approve` — `0 Blocker, 0 Major`, with remaining `1 Minor, 2 Nit` items fixed via TDD). |
| **`v1.2`** *(done)* | Opt-in **Smart Auto Grouping** (new ungrouped background tabs only), anti-oscillation hysteresis & manual locks, explicit affinity counters & rule promotion prompts, graduated **Live URL Decision Simulator**, opt-in idle `tabs.discard()` (`alarms`), canonical duplicate URL badges (`dup ×N`) & safe closure. | `typecheck`, `181` Vitest + `fast-check` + RTL tests across `15` suites (warm 500-tab scoring `p95 < 2 ms`), `verify-build.mjs` (exact `v1.2` allowlist incl. `alarms`), and `7` Playwright unpacked MV3 E2E tests green; Helium approved (`Approve` — `0 Blocker, 0 Major, 0 Minor`, 3 residual Nits fixed via TDD). |
