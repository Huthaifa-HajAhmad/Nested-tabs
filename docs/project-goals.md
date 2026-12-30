# Project goals

Use this page to decide whether a change belongs in the project and how to show that it worked. For choices between competing priorities, see [Design principles](design-principles.md).

## What users should be able to do

- See and arrange tabs as a tree with folders, inside the browser's own tab groups.
- Trust the tree. Folders, groups and Undo survive a stopped worker, a closed window and a browser restart.
- Get a saved session back without losing the present one.
- Focus on one group, and get grouping suggestions that explain themselves.
- Use the same build in Chrome and Microsoft Edge, version 137 or newer.

## Not part of the project

- AI models or any online service for grouping.
- Syncing between computers, accounts, telemetry or advertising.
- Reading or changing web pages.
- InPrivate and Incognito windows. The manifest excludes them.
- Importing directly from other tab extensions. Browser tab groups are picked up as they are.

## Agreed targets

The starting values were measured on one Windows 11 computer while preparing version 1.3.0. They vary with the computer and its load.

| Target | Limit | Starting value | Check |
| :--- | :--- | :--- | :--- |
| First paint of the popup when the worker is running | under 150 ms | 17.60 ms | `npm run test:e2e` |
| Tree rows in the page with 500 tabs | under 60 | 23 to 32 | `npm run test:e2e` |
| Scoring 500 tabs, 95th percentile (95 of 100 runs are at least this fast) | under 2 ms | 0.497 ms | `npm run bench` |
| Grouping evaluation | 72 of 72 sessions, no false automatic move | 72 of 72, none | `npm run eval` |
| Background file size | 600,000 bytes | 569,034 bytes | `npm run build` |
| Popup and options JavaScript | 500,000 bytes | 451,397 bytes | `npm run build` |
| Size of new source files | 300 lines, complexity 10 | Older files are listed in `eslint-size-limits.mjs` | `npm run lint` |

Measure before and after when a change could affect one of these values. A measurement is not needed for text, styling or a small fix away from these paths.

## Verification

1. Use the Node version in `.nvmrc`, then run `npm ci` and `npx playwright install chromium`.
2. Run `npm run check`.
3. Run `npm run test:e2e`. On Windows with Microsoft Edge installed, also run `npm run test:e2e:edge`.
4. Run `npm run bench` when scoring or tree code changed. Close heavy programs first.

## Proposals, not commitments

- Publish in the Chrome Web Store and Microsoft Edge Add-ons.
- Split the older files listed in `eslint-size-limits.mjs`, starting with `workspace-reconcile.ts`.
- Keep the exact order of loose tabs between groups on restore. Snapshots store groups before loose tabs.
- Raise the mutation testing baseline and make it a required check.
