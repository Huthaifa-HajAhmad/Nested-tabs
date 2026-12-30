<img src="assets/icon.svg" width="64" height="64" alt="">

# Nested Tabs

A zero-content-script **Chrome Manifest V3** extension providing **virtual nested tabs and folders** inside native Chrome tab groups, **Focus Mode**, deterministic (**zero-AI**) grouping intelligence, and a fast **Toolbar Popup** Control Center (`popup.html`) paired with an **Options / Decision Studio** (`options.html`).

**Status:** version `1.3.0`, tested in Chromium and Microsoft Edge. The history of every phase is in [the roadmap](docs/ROADMAP_AND_STACK.md) and [the changelog](CHANGELOG.md).

## New in 1.3

- **Restart and restore safety:** folders, groups and Undo survive closing the browser. Restoring a snapshot opens the saved windows as new windows, with all tabs or only the missing ones.
- **Automatic snapshots:** the seven newest are kept. The copy saved at installation is kept as well.
- **Group new tabs (off by default):** a new tab joins the group you used last in that window.
- **Welcome page** after installation, and the shortcut `Alt+Shift+N` to open the popup.
- **Private windows are excluded.** The extension cannot be turned on for InPrivate or Incognito windows.

## Install in Chrome or Edge

1. Run `npm ci` and `npm run build`.
2. Turn off other extensions that manage tab groups. Two of them would work against each other.
3. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and select the `dist` folder. Keep the folder in the same place: the browser ties the saved data to its path.

## Documents, Governance & Mockups

- **Project goals and design principles:** [docs/project-goals.md](docs/project-goals.md) & [docs/design-principles.md](docs/design-principles.md)
- **Privacy, security, contributing:** [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md)

- **Agent Guidelines & Review Rubric:** [AGENTS.md](AGENTS.md) & [.github/pull_request_template.md](.github/pull_request_template.md)
- **Stack & Phased Roadmap:** [docs/ROADMAP_AND_STACK.md](docs/ROADMAP_AND_STACK.md)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Chrome Web Store Release Checklist:** [docs/CWS_RELEASE_CHECKLIST.md](docs/CWS_RELEASE_CHECKLIST.md)
- **Toolbar Popup Playground (interactive):** [mockups/popup-playground.html](mockups/popup-playground.html)
- **Options / Decision Studio Mockup (interactive):** [mockups/decision-studio.html](mockups/decision-studio.html)
- **Restore Choice & Welcome Mockup (interactive):** [mockups/restore-and-welcome.html](mockups/restore-and-welcome.html)
- **Session Diagnostics Panel Mockup (interactive):** [mockups/diagnostics-panel.html](mockups/diagnostics-panel.html)

## Architecture Highlights

- **Single authoritative virtual tree per native Chrome group:** `Window Workspace` → `Pinned` + `Native Chrome Tab Groups` + synthetic `Ungrouped` section → arbitrary-depth `TreeNode` hierarchy (`folder` / `tab`, durable UUID `nodeId`, `parentId`, `groupId`, `order`, `collapsed`), projected onto Chrome's physical tab strip in DFS pre-order.
- **Toolbar Popup Control Center (`popup.html`, `420×560px`):** Instant paint from a lightweight `chrome.storage.session` summary, live updates via a revisioned `chrome.runtime.connect({ name: 'nested-tabs-ui' })` port, and Service Worker–owned command execution so closing the popup immediately on blur never aborts an action.
- **Privacy & Performance:** Zero `<all_urls>` host permissions, zero `scripting`, zero `sidePanel`, zero content scripts (`minimum_chrome_version: "137"`). Permissions: `tabs`, `tabGroups`, `storage`, `webNavigation`, `alarms`.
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
npm run test:e2e:edge   # data safety tests in the installed Microsoft Edge
npm run generate:icons  # regenerate deterministic public/icons/*.png (pass --check to verify)
```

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
| **`v1.3`** | Restart, restore and Undo safety, automatic snapshots, optional group for new tabs, welcome page, Microsoft Edge tests |

## License

[MIT](LICENSE)
