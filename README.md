<img src="assets/icon.svg" width="64" height="64" alt="">

# Nested Tabs

A zero-content-script **Chrome Manifest V3** extension providing **virtual nested tabs and folders** inside native Chrome tab groups, **Focus Mode**, deterministic (**zero-AI**) grouping intelligence, and a fast **Toolbar Popup** Control Center (`popup.html`) paired with an **Options / Decision Studio** (`options.html`).

> **Current Phase:** `v1.2` + **Remediation Phase 1** (`0ef562b`, Helium approved) + **Remediation Phase 2A** (`ce5dbcf`, Helium approved, Linux CI `52485995538` PASS) + **Remediation Phase 2B** (`97d02dc`, Helium approved, Linux CI `52489830549` PASS) + **Remediation Phase 3A** (`6279d49`, Helium approved, Linux CI `52494622054` PASS) + **Remediation Phase 3B.1** (`ee67cb7`, Helium approved, Linux CI `52499989651` PASS) + **Remediation Phase 3B.2** (`2345705`, Helium approved, Linux CI `52512744858` PASS) + **Remediation Phase 3B.3** (`2f898aa`, Helium approved, Linux CI `52514726909` PASS) + **Remediation Phase 3C.1** (`8d93f2b`, Helium approved, Linux CI `52517528915` PASS) + **Remediation Phase 3C.2** (`bf1622e`, Helium approved, Linux CI `52521135873` PASS) + **Remediation Phase 3C.3a** (`90030b8`, Helium approved, Linux CI `52526322314` PASS) + **Remediation Phase 3C.3b** (`c5eadbb`, Helium approved, Linux CI `52528410803` PASS) + **Remediation Phase 3D** (`a07b33d`, Helium approved, Linux CI `52532828858` PASS, `mutation.yml` smoke test `52533675297` PASS / `stryker-mutation-report` `134655 B`) + **`v1.2.1` Release Prep** *(done)* (version parity `1.2.1` across `package.json`/`package-lock.json`/`public/manifest.json` + `verifyManifestPackageVersion` gate, zero-dep deterministic CWS packager `scripts/package-cws.mjs` / `npm run package` with strict header/CRC/round-trip verification + `.sha256`, dynamic E2E Test 8 version check, `release/` ignores, `CHANGELOG.md`, and `docs/CWS_RELEASE_CHECKLIST.md`). Verified with `tsc --noEmit` (`0`), `eslint . --max-warnings 0` (`0`), `knip` (`0`), `format:check` PASS (`7` files), `273/273` unit tests (`27` suites, `7.88 s`) + `4/4` eval tests (`538 ms`, **`72/72` exact / `0` false auto / `63/63` parity**), `bench` (`p50=0.353ms, p95=0.422ms`), V8 coverage (`90.46%` lines / `89.5%` branches / `85.44%` funcs; `src/core/` `94.51%` / `89.25%` / `100%` funcs), `8/8` Playwright E2E (`39.6 s`, warm paint `16.00 ms`, 500-tab `top=24, mid=33, bottom=24`), `node scripts/generate-icons.mjs --check` PASS, `verify-build.mjs` (`background.js 556750 B / 600000 B`, UI JS `445270 B / 500000 B`, zero dev invariants), and back-to-back `npm run package` identical `release/nested-tabs-v1.2.1.zip` (`14` files, `271901 B`, `sha256=ebacdb8791996e5bfffa92a5335ddc2b330c55c90b0a29b4208419ddaab5155d`, .NET `ZipFile` interop OK). *(Antigravity Helium approved: `Approve` — `0 Blocker, 0 Major, 0 Minor, 0 Nit`.)*

## Documents, Governance & Mockups

- **Agent Guidelines & Review Rubric:** [AGENTS.md](AGENTS.md) & [.github/pull_request_template.md](.github/pull_request_template.md)
- **Stack & Phased Roadmap:** [docs/ROADMAP_AND_STACK.md](docs/ROADMAP_AND_STACK.md)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Chrome Web Store Release Checklist:** [docs/CWS_RELEASE_CHECKLIST.md](docs/CWS_RELEASE_CHECKLIST.md)
- **Toolbar Popup Playground (interactive):** [mockups/popup-playground.html](mockups/popup-playground.html)
- **Options / Decision Studio Mockup (interactive):** [mockups/decision-studio.html](mockups/decision-studio.html)
- **Session Diagnostics Panel Mockup (interactive):** [mockups/diagnostics-panel.html](mockups/diagnostics-panel.html)

## Architecture Highlights

- **Single authoritative virtual tree per native Chrome group:** `Window Workspace` → `Pinned` + `Native Chrome Tab Groups` + synthetic `Ungrouped` section → arbitrary-depth `TreeNode` hierarchy (`folder` / `tab`, durable UUID `nodeId`, `parentId`, `groupId`, `order`, `collapsed`), projected onto Chrome's physical tab strip in DFS pre-order.
- **Toolbar Popup Control Center (`popup.html`, `420×560px`):** Instant paint from a lightweight `chrome.storage.session` summary, live updates via a revisioned `chrome.runtime.connect({ name: 'nested-tabs-ui' })` port, and Service Worker–owned command execution so closing the popup immediately on blur never aborts an action.
- **Privacy & Performance:** Zero `<all_urls>` host permissions, zero `scripting`, zero `sidePanel`, zero content scripts (`minimum_chrome_version: "137"`). Permissions in `v1.2.x`: `tabs`, `tabGroups`, `storage`, `webNavigation`, `alarms`.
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
npm run package         # build + verify-build.mjs + deterministic release/nested-tabs-v<ver>.zip + .sha256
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
