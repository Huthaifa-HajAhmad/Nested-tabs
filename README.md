<img src="assets/icon.svg" width="64" height="64" alt="">

# Nested Tabs

A zero-content-script **Chrome Manifest V3** extension providing **virtual nested tabs and folders** inside native Chrome tab groups, **Focus Mode**, deterministic (**zero-AI**) grouping intelligence, and a fast **Toolbar Popup** Control Center (`popup.html`) paired with an **Options / Decision Studio** (`options.html`).

> **Current Phase:** `v1.2` + **Remediation Phase 1** (`0ef562b`, Helium approved) + **Remediation Phase 2A** (`ce5dbcf`, Helium approved, Linux CI `52485995538` PASS) + **Remediation Phase 2B** (`97d02dc`, Helium approved, Linux CI `52489830549` PASS) + **Remediation Phase 3A** (`6279d49`, Helium approved, Linux CI `52494622054` PASS) + **Remediation Phase 3B.1** (`ee67cb7`, Helium approved, Linux CI `52499989651` PASS) + **Remediation Phase 3B.2** (`2345705`, Helium approved, Linux CI `52512744858` PASS) + **Remediation Phase 3B.3** (`2f898aa`, Helium approved, Linux CI `52514726909` PASS) + **Remediation Phase 3C.1** (`8d93f2b`, Helium approved, Linux CI `52517528915` PASS) + **Remediation Phase 3C.2** (`bf1622e`, Helium approved, Linux CI `52521135873` PASS) + **Remediation Phase 3C.3a** (`90030b8`, Helium approved, Linux CI `52526322314` PASS) + **Remediation Phase 3C.3b** (`c5eadbb`, Helium approved, Linux CI `52528410803` PASS) + **Remediation Phase 3D** *(done)* (Audit `#12`: exact-pinned `@stryker-mutator/core@10.3.0` + `@stryker-mutator/vitest-runner@10.3.0`, Node-only `vitest.mutation.config.ts`, `stryker.config.json` targeting `src/core/{lis,dnd,focus,url-policy}.ts` — `418` lines, `471` mutants, `break: null` — weekly `.github/workflows/mutation.yml`, `.gitignore`/`eslint.config.mjs`/`tsconfig.json`/`AGENTS.md` hygiene, and behavioral TDD survivor-killing tests across `lis-and-dnd.test.ts`, `focus-and-palette.test.ts`, and `invariants.test.ts`). Stryker baseline: Run 1 `84.08%` (`373` killed, `23` timeout, `69` survived, `6` no cov, `97.9 s`) → pre-review Runs 2 & 3 `90.23%` (`401` killed, `24` timeout, `46` survived, `0` no cov, `111.0 s` / `113.9 s`) → post-review Runs A & B **`91.93%`** (`409` killed, `24` timeout, `38` survived, `0` no cov, `0` errors; `104.3 s` / `106.0 s`; `dnd.ts` `94.01%`, `focus.ts` `95.71%`, `lis.ts` `89.22%`, `url-policy.ts` `82.26%`; remaining `38` survivors are equivalent under TS types or redundant defensive guards such as `resolveTreeDrop` / `PROTECTED_SCHEMES`, with zero `Stryker disable` comments). Verified with `tsc --noEmit` (`0` errors), `eslint . --max-warnings 0` (`0` issues), `knip` (`0` issues), `format:check` PASS, `268` unit/property/contract/golden/simulation/graph/DnD tests across `27` suites (`7.21 s`) + `4` eval tests (`530 ms`, **`72/72` exact / `0` false auto / `63/63` simulator parity**), V8 coverage (`90.4%` lines / `89.5%` branches / `85.44%` funcs overall; `src/core/` `94.51%` / `89.26%` / `100%` funcs; `dnd.ts` `100%`/`97.29%`, `focus.ts` `100%`/`100%`, `lis.ts` `100%`/`97.22%`, `url-policy.ts` `100%`/`100%`), `8/8` Playwright unpacked MV3 E2E tests (`36.5 s`, warm popup first-paint `13.50 ms`, 500-tab mounted `[role="treeitem"]`: `top=24, mid=33, bottom=24`), `node scripts/generate-icons.mjs --check` PASS, and `verify-build.mjs` (`background.js 556750 B / 600000 B`, UI JS `445270 B / 500000 B`, zero dev invariants); Antigravity Helium approved (`Approve with fixes` — `0 Blocker, 0 Major, 0 Minor, 1 Nit`; final doc-sync Nit resolved).

## Documents, Governance & Mockups

- **Agent Guidelines & Review Rubric:** [AGENTS.md](AGENTS.md) & [.github/pull_request_template.md](.github/pull_request_template.md)
- **Stack & Phased Roadmap:** [docs/ROADMAP_AND_STACK.md](docs/ROADMAP_AND_STACK.md)
- **Toolbar Popup Playground (interactive):** [mockups/popup-playground.html](mockups/popup-playground.html)
- **Options / Decision Studio Mockup (interactive):** [mockups/decision-studio.html](mockups/decision-studio.html)
- **Session Diagnostics Panel Mockup (interactive):** [mockups/diagnostics-panel.html](mockups/diagnostics-panel.html)

## Architecture Highlights

- **Single authoritative virtual tree per native Chrome group:** `Window Workspace` → `Pinned` + `Native Chrome Tab Groups` + synthetic `Ungrouped` section → arbitrary-depth `TreeNode` hierarchy (`folder` / `tab`, durable UUID `nodeId`, `parentId`, `groupId`, `order`, `collapsed`), projected onto Chrome's physical tab strip in DFS pre-order.
- **Toolbar Popup Control Center (`popup.html`, `420×560px`):** Instant paint from a lightweight `chrome.storage.session` summary, live updates via a revisioned `chrome.runtime.connect({ name: 'nested-tabs-ui' })` port, and Service Worker–owned command execution so closing the popup immediately on blur never aborts an action.
- **Privacy & Performance:** Zero `<all_urls>` host permissions, zero `scripting`, zero `sidePanel`, zero content scripts (`minimum_chrome_version: "137"`). Permissions in `v1.2`: `tabs`, `tabGroups`, `storage`, `webNavigation`, `alarms`.
- **Stack:** Plain multi-entry Vite + TypeScript (strict) + dedicated SW build (`inlineDynamicImports: true`) + React 19 + CSS custom properties / CSS Modules + Lucide + `@tanstack/react-virtual` + `@atlaskit/pragmatic-drag-and-drop` (`v0.3`) + `idb` + Valibot + `tldts`.
- **Verification:** Vitest + `fast-check` + React Testing Library + Playwright unpacked MV3 Chromium integration tests.

## Commands

```bash
npm install
npm run check           # typecheck -> lint -> knip -> vitest -> eval -> vite build + verify-build.mjs
npm run lint            # ESLint 9 flat config (--max-warnings 0) incl. import & chrome.* boundaries
npm run knip            # unused files, dependencies, and exports check
npm run format:check -- <paths>  # Prettier check on target files (incremental)
npm run test            # Vitest unit/property/contract/golden tests
npm run coverage        # Vitest V8 coverage report (text, html, json-summary, lcov)
npm run eval            # offline zero-AI grouping eval suite (72 anonymized sessions)
npm run bench           # isolated 500-tab warm scoring benchmark (p95 < 2 ms)
npm run mutation        # Stryker mutation testing baseline (src/core/{lis,dnd,focus,url-policy}.ts)
npm run test:e2e        # Playwright unpacked MV3 Chromium E2E tests
npm run generate:icons  # regenerate deterministic public/icons/*.png (pass --check to verify)
```

Load the unpacked extension from `dist/` at `chrome://extensions` with **Developer mode** enabled.

## Release Phases

| Version | Focus |
| :--- | :--- |
| **`v0.0`** | Interactive Toolbar Popup & Decision Studio mockups + stack specification |
| **`v0.1`** | MV3 scaffold, Toolbar Popup (`popup.html`), SW hydration buffer, revisioned live tree, Options shell |
| **`v0.2`** | Virtual folders, nested tabs, WAI-ARIA keyboard nav, omni-search, `idb` persistence & restart recovery |
| **`v0.3`** | Subtree DnD, LIS strip projection, non-fighting Chrome drag reconciliation, cross-window moves, Undo/Redo journal |
| **`v0.4`** | Focus Mode (safe with `TabGroup.shared` & Split Views), command palette, compiled Rule Engine, Studio Rule Builder |
| **`v1.0`** | Hardened manual & rule-driven release (500-tab `<60` mounted DOM row benchmark, snapshots, a11y pass) |
| **`v1.1`** | Zero-AI grouping intelligence + Assisted Grouping (`0–100` score & margin gating, explainable popup cards) |
| **`v1.2`** | Opt-in Smart Auto Grouping (new ungrouped tabs only), hysteresis, affinity counters, idle `tabs.discard()`, duplicate detector |
