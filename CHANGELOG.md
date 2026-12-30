# Changelog

All notable changes to **Nested Tabs** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Chrome Web Store / SemVer versioning.

## [1.3.0] — 2026-12-30

### Added
- **Restore choice:** open the saved windows with all tabs, or only the tabs that are not open now.
- **Automatic snapshots** every 6, 12, 24 or 168 hours. The seven newest are kept, and so is the copy saved at installation.
- **Group new tabs** (off by default): a new tab joins the group used last in its window.
- **Settings in exported files:** exporting and importing settings are separate choices.
- **Welcome page** after installation, and the suggested shortcut `Alt+Shift+N`.
- **Microsoft Edge tests** (`npm run test:e2e:edge`) and tests that restart the whole browser.
- MIT license, privacy, security and contributing documents, project goals and design principles.
- Lint limits for file length and complexity (`eslint-size-limits.mjs`).

### Changed
- The extension no longer runs in Incognito or InPrivate windows, so private tabs cannot end up in a snapshot.
- Long commands such as restore may take up to 120 seconds before the popup reports a missing answer.
- `src/core/tree.ts` and `src/core/grouping-intelligence.ts` are split into smaller modules.
- Development tools: Vitest 5.1, jsdom 31.3. `npm audit` reports no known vulnerabilities. Node 22.22.2 or newer is required.

### Fixed
- Installing no longer moves existing tabs.
- Undo and Redo work after a browser restart and do not change other windows. Undo no longer gives two groups the same identity.
- Restoring a snapshot keeps windows, pinned tabs, groups and folders, skips pages the browser blocks, and unloads background tabs.
- Folders of a closed window return when the window is reopened within 7 days. Other open windows with the same pages stay as they are.
- Folders stay with tabs and groups that changed while the background worker was stopped.
- Closing a branch no longer clears folders in other windows.
- A snapshot that could not be saved or deleted is reported as an error. Failed background saves are listed in Session Diagnostics.
- New groups are created in the window of their tabs, and rules find nested folders.
- Moving tabs between windows updates locks and suggestions. A failed move creates the source group again.

### Known limits
- Snapshots store groups before loose tabs. Restoring does not keep loose tabs between two groups in their exact place.

## [1.2.1] — 2026-12-29

### Added
- **RAM-only Session Diagnostics & Copy Diagnostics** (Phase 3B.2): Closed-schema Valibot diagnostic buffer in `chrome.storage.session` (`nt_diagnostics_v1`, capped at `200` records, coarse second-level timestamps, zero URLs/titles/hostnames) with cold-wakeup-safe SW instrumentation and an Options Studio inspector + clipboard-safe export.
- **Deterministic Chrome Web Store Packaging** (`scripts/package-cws.mjs`, `npm run package`): Zero-dependency ASCII-sorted POSIX ZIP builder with fixed DOS timestamps, normalized UNIX regular-file modes, Deflate-9/Store selection, strict header/CRC/round-trip verification, and companion `.sha256` checksum output under `release/`.
- **Manifest/Package Version Parity Gate** (`verifyManifestPackageVersion` in `scripts/verify-build.mjs`): Validates exact match between `public/manifest.json` and `package.json` plus Chrome MV3 version constraints (`1–4` numeric segments `0..65535`, no leading zeros, non-zero total, no prerelease suffixes).
- **Offline Grouping Eval Suite & Governance Hardening** (Phases 1–3D): 72-session anonymized zero-AI eval suite (`npm run eval`), ESLint 9 flat config with architectural/chrome.\* import boundaries (`npm run lint`), Knip unused-export checks (`npm run knip`), incremental Prettier (`npm run format:check`), React `ErrorBoundary`, dev-only runtime invariants stripped and gated out of prod `dist/background.js`, V8 coverage (`npm run coverage`), golden snapshot/geometry fixtures, stateful `fast-check` model-based tests, injectable SW deps with 5-seed deterministic simulation, weekly Stryker mutation testing (`.github/workflows/mutation.yml`, `91.93%` across `src/core/{lis,dnd,focus,url-policy}.ts`), GitHub Actions CI, `AGENTS.md`, and PR review template.
- **Chrome Web Store Submission Documentation**: Added [docs/CWS_RELEASE_CHECKLIST.md](docs/CWS_RELEASE_CHECKLIST.md) with single-purpose statement, exact 5-permission justification, privacy/data-usage disclosures, and release checklist.

### Changed
- **Modular Architecture Decomposition** (Phases 3C.2–3C.3b): Split `src/background/store.ts` (`5,182` → `200` lines) into 8 acyclic internal modules, `src/options/OptionsApp.tsx` (`2,279` → `171` lines) into persistent hooks + 18 panels, and `src/popup/PopupApp.tsx` (`1,701` → `306` lines) into hooks + 15 components reusing shared `src/ui/` helpers.
- **Bumped extension version** from `1.2.0` to `1.2.1` across `package.json`, `package-lock.json`, and `public/manifest.json`; E2E Test 8 reads the version dynamically from `dist/manifest.json`.

### Fixed
- **Grouping Lexical Double-Counting** (Phase 3B.3): Added host/context-scoped stopword sets (`GIT_PATH_STOPWORDS`, `GITLAB_EXTRA_PATH_STOPWORDS`, `DOCS_GOOGLE_PATH_STOPWORDS`, `TICKET_PATH_STOPWORDS`), `stripExtractedTickets`, and `extractPathTokens` so consumed workspace/ticket path segments no longer neutralize `-10` explicit negative affinity (`72/72` exact, `0` false auto, `63/63` simulator parity).
- **Undo Projection & Vanished Empty Groups** (Phase 3A): `applyUndoCheckpoint` projects `templateWindows` to Chrome before `reconcileFromChromeLocked` (with live Split View guards and anchor-based reordering for front-inserted tabs), and `pruneVanishedChromeGroups` clears phantom empty groups and stale `groupToNodeId` bindings when Chrome removes an emptied group.
- **Missing MV3 Listener Wiring & Strict Type Safety** (Phases 1 & 2B): Wired `webNavigation.onCommitted` and `alarms.onAlarm` in SW `index.ts`, fixed `simulation` forwarding on `sendFallback`, enabled strict `tsconfig.json` flags incl. `exactOptionalPropertyTypes: true`, eliminated broad `as` casts, and unified `src/core/url-policy.ts`.

## [1.2.0]
- Opt-in **Smart Auto Grouping** (new ungrouped background tabs only), anti-oscillation hysteresis & manual-override locks, explicit affinity counters & rule promotion prompts, Live URL Decision Simulator, opt-in idle `tabs.discard()` (`alarms`), and canonical duplicate URL badges (`dup ×N`) with safe closure.

## [1.1.0]
- Zero-AI grouping intelligence & **Assisted Grouping** (`0–100` score & margin gating, structured repo/localhost/ticket extractors, registrable domain via `tldts`, OAuth/SSO redirect deferral & `webNavigation.onCommitted` settlement, explainable Popup cards with Undoable Accept/Dismiss, Decision Control panel).

## [1.0.0]
- 500-tab `<60` mounted `[role="treeitem"]` virtualization benchmark, privacy-scrubbed snapshot JSON export/import/restore templates, and full WAI-ARIA 1.2 treeview accessibility pass (`prefers-reduced-motion`, `forced-colors`).

## [0.4.0]
- Focus Mode (safe with `TabGroup.shared` & Split Views, `Keep Open` pins), Command Palette (`>` incl. *New tab in new group*), compiled Rule Engine (`tldts`), and Decision Studio Rule Builder.

## [0.3.0]
- Subtree DnD (`@atlaskit/pragmatic-drag-and-drop`), LIS minimal tab-strip projection, non-fighting native Chrome drag reconciliation, cross-window transfers, and durable compensating Undo/Redo journal (`DB_VERSION = 2`).

## [0.2.0]
- Virtual folders, nested tabs (`tab` parent→child via `webNavigation` + `openerTabId`), omni-search ancestor context, `idb` durable persistence, and conservative restart recovery snapshots.

## [0.1.0]
- Initial zero-content-script Chrome MV3 scaffold (`minimum_chrome_version: "137"`), Popup Control Center (`popup.html`, `420×560px`), Options shell (`options.html`), Valibot preferences, synchronous SW hydration event buffer, bounded drag-lock retry, and revisioned `chrome.runtime.connect()` port.
