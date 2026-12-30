# AGENTS.md — Nested Tabs

Zero-content-script Chrome MV3 extension (`minimum_chrome_version: "137"`).
Popup-first Control Center (`popup.html`, `420×560px`) + Options / Decision Studio (`options.html`).

## Guidance

- [Design principles](docs/design-principles.md): read before a choice between competing goals, such as speed against safety, or a change to saved data, permissions or defaults.
- [Project goals](docs/project-goals.md): read before planning a feature, and to see the limits and how to verify them. Measure before and after when a change could affect a limit listed there.

## Commands

```bash
npm run check           # typecheck -> lint -> knip -> vitest -> eval -> vite build + verify-build.mjs
npm run lint            # ESLint 9 flat config (--max-warnings 0) incl. import & chrome.* boundaries
npm run knip            # unused files, dependencies, and exports check
npm run format:check -- <paths>  # Prettier check (target specific files for incremental checks)
npm run eval            # offline zero-AI grouping eval suite (72 anonymized sessions)
npm run bench           # isolated 500-tab warm scoring benchmark (p95 < 2 ms)
npm run mutation        # Stryker mutation testing baseline (src/core/{lis,dnd,focus,url-policy}.ts)
npm run package         # build + verify-build.mjs + deterministic release/nested-tabs-v<ver>.zip + .sha256
npm run test:e2e        # Playwright unpacked MV3 Chromium persistent-context tests
npm run test:e2e:edge   # data safety tests in the installed Microsoft Edge
npm run generate:icons  # regenerate deterministic public/icons/*.png (use --check to verify)
```

`npm test` runs two Vitest projects: `logic` (`*.test.ts`, Node) and `ui` (`*.test.tsx`, jsdom). `eslint-size-limits.mjs` limits new files to 300 lines and complexity 10; older files have their own limits, which may only go down.

## Architecture Boundaries

- `src/core/` — Pure TypeScript domain logic (tree, LIS, DnD, rules, grouping intelligence, recovery, snapshots, undo, Valibot schemas & protocol). No Chrome globals, no `idb`, no `tldts`, no React.
- `src/background/` — MV3 Service Worker (`idb`, `tldts`, Chrome API adapter, bounded drag-lock retry, SW-owned command execution). Register all listeners synchronously in `index.ts` / `bootstrap.ts` before any `await`.
- `src/ui/`, `src/popup/`, `src/options/` — React 19 UI over revisioned `chrome.runtime.connect()` port + `storage.session` summary. No `idb`, no `tldts`; DnD (`@atlaskit/pragmatic-drag-and-drop`) lives in UI only.

## Workflow & Review Protocol

- **Phased delivery:** Group changes into clean, self-contained phases. Leave the working tree uncommitted after verification and review; commit/push (and tag if requested) only after explicit user approval.
- **Strict TDD:** Write failing tests first (Vitest unit, `fast-check` property, RTL with zero `act(...)` warnings, Playwright MV3 E2E where Chrome APIs are involved), confirm RED, then implement minimal GREEN fixes.
- **Sequential verification gate:** Before review or handoff, run `npm run check`, `npm run bench` (when scoring changes), and `npm run test:e2e` (`0` console/page errors).
- **Living docs & mockups:** Update `README.md` and `docs/ROADMAP_AND_STACK.md` with exact verified counts/benchmarks every phase. Build and verify interactive mockups (dark + light preview, zero console errors) before significant new UI surfaces.
- **Multi-model split:**
  - **Codex (`gpt-6.3-astra`, medium):** Consult *as needed* for architectural, stack, or decomposition trade-offs—not routine edits.
  - **Antigravity Helium (`gemini-helium`, high):** Read-only post-implementation code review only. Turn every finding into failing TDD regression tests first, apply minimal fixes, re-verify sequentially, and re-review until `0 Blocker, 0 Major` (resolve Minor/Nit via TDD too).

## Mechanical Checks vs. Agent Judgment

Do **not** waste review turns re-checking invariants enforced by tools (`tsconfig.json` strict flags, `eslint.config.mjs` boundaries/`chrome.*`/hooks/a11y, `knip.json`, `npm run check`, `scripts/verify-build.mjs`, `tests/unit/index-entrypoint.test.ts`, `tests/unit/eslint-boundaries.test.ts`, `tests/e2e/extension.spec.ts`). Put mechanical rules in types, tests, or scripts—not prose.

Reserve human and agent review strictly for what no tool can decide:

1. **Chrome UX & non-fighting safety:** Changes must respect native Chrome drags, `TabGroup.shared`, Split Views, pinned/active/audible/`autoDiscardable: false` tabs, Undo/Redo, manual-override locks, bounded drag-lock retry (never `chrome.runtime.reload()`), and SW-owned commands that survive immediate popup blur.
2. **Privacy & CWS permission discipline:** Keep zero content scripts, zero `<all_urls>` / `host_permissions` / `scripting` / `sidePanel`, zero telemetry, and exact manifest permissions (`tabs`, `tabGroups`, `storage`, `webNavigation`, `alarms`). Justify any manifest, storage, or URL-handling change against user-facing install warnings.
3. **Zero-AI explainability:** Grouping heuristics stay 100% local, deterministic, bounded, and human-explainable (no LLM/ML). New signals or weight tweaks must state clear user-facing reasons and margin/conflict behavior.
4. **Popup ergonomics (`420×560px`):** Preserve dense scannability, WAI-ARIA 1.2 treeview keyboard flow, `<150 ms` warm first-paint, `<60` mounted DOM rows on 500 tabs, and `prefers-reduced-motion` / `forced-colors` support.
