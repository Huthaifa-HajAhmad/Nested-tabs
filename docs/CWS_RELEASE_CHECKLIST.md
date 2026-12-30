# Chrome Web Store Release Checklist — Nested Tabs (`v1.3.0`)

Use this checklist before uploading a release archive to the Chrome Web Store Developer Dashboard.

## 1. Single Purpose Statement

> Nested Tabs organizes browser tabs into virtual folders and nested parent-child hierarchies inside native Chrome tab groups, with Focus Mode and optional deterministic, 100% local grouping suggestions.

## 2. Manifest Permission Justifications (`minimum_chrome_version: "137"`)

Exact permission allowlist enforced by `scripts/verify-build.mjs`:

| Permission | Why It Is Required | User-Facing Install Warning Note |
| :--- | :--- | :--- |
| `tabs` | Reads tab titles, URLs, window/group membership, pinned/audible/discarded/Split View state, and performs user-requested or opted-in tab moves, activation, mute, close, and idle `tabs.discard()`. | Triggers Chrome's standard "Read your browsing history" warning (URLs/titles stay 100% local). |
| `tabGroups` | Reads native Chrome tab group metadata (title, color, collapsed, `shared`) and applies user-requested/opted-in grouping and collapse actions without modifying shared team groups. | Covered under standard tab group access. |
| `storage` | Stores user preferences, grouping rules, and affinity counts in `chrome.storage.local`, plus ephemeral UI summaries and RAM-only diagnostics in `chrome.storage.session`. | No remote sync or external transmission. |
| `webNavigation` | Observes `onCreatedNavigationTarget` (causal opener-to-child nesting) and `onCommitted` (OAuth/SSO redirect settlement) solely in the Service Worker — no content scripts. | Shares Chrome's "Read your browsing history" warning while avoiding `<all_urls>` host access. |
| `alarms` | Schedules automatic local snapshots and opt-in periodic idle tab discard sweeps without keeping the MV3 Service Worker persistently awake. | No background network polling. |

### Explicitly Absent Capabilities (Verified by `verify-build.mjs`)
- Zero `content_scripts`
- Zero `<all_urls>` or `host_permissions`
- Zero `optional_permissions` or `optional_host_permissions`
- Zero `scripting`, `sidePanel`, `externally_connectable`, remote code, or dynamic `import()` in `dist/background.js`
- Zero telemetry, analytics or ads. The only network requests load website icons for the popup (`src/popup/SafeFavicon.tsx`), without a referrer. See [PRIVACY.md](../PRIVACY.md).

## 3. Privacy Practices & Data Usage Disclosures

- **Data collection:** **None.** Zero browsing history, URLs, tab titles, hostnames, settings, or diagnostics are ever transmitted off-device.
- **Local storage only:** Preferences, rules, affinity counts (`chrome.storage.local`), snapshots, recovery data, and Undo/Redo journal (IndexedDB `nested-tabs-db`) remain strictly on the user's browser profile. Snapshot exports strip URL credentials and optionally scrub query parameters.
- **Session Diagnostics (`nt_diagnostics_v1`):** Stored exclusively in ephemeral RAM (`chrome.storage.session`, cleared on browser restart). Closed Valibot schema records only command names, coarse second-level timestamps, durations, counts, and error codes — **zero URLs, titles, hostnames, or tab contents**. Export happens only when the user clicks **Copy Diagnostics** in Options Studio.
- **Data sale / third-party transfer:** **No.** Zero data is sold, shared, or used for advertising, creditworthiness, or unrelated purposes.
- **Remote code:** **No.** All JS, CSS, and assets are bundled locally in the extension archive (`background.js` single-file, zero dynamic `import()`).
- **Zero-AI guarantee:** Grouping heuristics are 100% local, deterministic, bounded, and explainable — no LLMs or cloud ML models.

## 4. Pre-Upload Verification & Packaging

1. Confirm `package.json`, `package-lock.json`, and `public/manifest.json` share the exact release version (e.g., `1.3.0`; `verify-build.mjs` automatically enforces `dist/manifest.json` ↔ `package.json` parity, while `package-lock.json` root `"version"` fields are verified alongside release bumps).
2. Run the full sequential verification gate locally:
   - `npm run check` (`typecheck` → `lint` → `knip` → `vitest` → `eval` → `build` + `verify-build.mjs`)
   - `npm run bench` (verify 500-tab warm scoring `p95 < 2 ms`)
   - `npm run coverage`
   - `npm run test:e2e` (`12/12` Playwright unpacked MV3 Chromium tests, `0` console/page errors)
   - `npm run test:e2e:edge` (`4/4` data safety tests in Microsoft Edge)
   - `node scripts/generate-icons.mjs --check`
3. Build the deterministic release archive twice and confirm identical SHA-256 checksums:
   - `npm run package` → produces `release/nested-tabs-v<version>.zip` and `release/nested-tabs-v<version>.zip.sha256`.
   - Re-run `npm run package` and confirm the SHA-256 digest matches identically.
4. Inspect the archive with an independent ZIP reader (e.g., `unzip -t`, Python `zipfile`, or .NET `System.IO.Compression.ZipFile::OpenRead`):
   - Confirm POSIX `/` separators, zero `.map` files, zero dotfiles/OS metadata, zero symlinks, and matching `manifest.json` version.
5. Verify GitHub Actions CI passes on the release commit (and `mutation.yml` baseline report is green).
6. Load the unpacked extracted archive in **Chrome 137+** (`chrome://extensions` → Developer mode → Load unpacked) and verify:
   - Popup renders crisply (`420×560px`) in light and dark mode with zero console errors.
   - Options / Decision Studio opens cleanly and **Session Diagnostics** displays the exact release version.
   - Extension icon renders sharply at 16, 32, 48, and 128 px.
7. Upload `release/nested-tabs-v<version>.zip` to the Chrome Web Store Developer Dashboard and verify the displayed permission warnings match Section 2 above.
