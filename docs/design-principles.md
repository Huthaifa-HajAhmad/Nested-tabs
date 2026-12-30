# Design principles

Use this page when two good things compete, for example speed against safety. It records which one wins in this project. [Project goals](project-goals.md) says what the product should achieve, and [AGENTS.md](../AGENTS.md) says how to work in the repository.

## What wins when priorities compete

1. **The user's tabs.** Never lose, close or rearrange tabs, groups or folders unless the user asked for it or turned on a setting that does it.
2. **Privacy.** Data stays on the computer. A feature that needs page content, a server or another permission is not worth it by default.
3. **Being predictable.** The user can see why something happened and can reverse it. A missed suggestion is better than a wrong automatic move.
4. **Speed.** Stay inside the limits in [Project goals](project-goals.md). Do not trade the three points above for speed beyond them.
5. **New features.**

## Rules that must hold

| Rule | An example of breaking it | How it is checked |
| :--- | :--- | :--- |
| Installing or updating moves nothing. | The first start projects an empty saved tree onto the tab strip and reorders existing tabs. | `tests/e2e/data-safety.spec.ts` |
| Browser IDs are temporary. Window, tab and group numbers change after a browser restart. Saved data uses `nodeId`. | Undo stores a window number, and after a restart it changes a different window. | `tests/e2e/data-safety.spec.ts`, `tests/unit/undo-after-restart.test.ts` |
| A failed save is reported: to the user after a command that saves, and in Session Diagnostics for background saves. | "Snapshot saved" appears although the database write failed. | Unit tests with a failing storage driver |
| Restore only adds windows. | Restoring closes or fills the windows the user is working in. | `tests/e2e/data-safety.spec.ts` |
| One user action changes only what it names. | Closing a branch in one window clears folders in another window. | Unit tests with two windows |
| Shared groups, Split Views, pinned tabs and tabs the user just moved by hand are left alone. | Smart Auto moves a tab back that the user dragged out of a group. | Unit tests, eval suite and review |
| No content scripts, host access or extra permissions, and no network requests except loading website icons. | A feature adds `<all_urls>` to read page titles. | `scripts/manifest-policy.mjs`, `scripts/verify-build.mjs` |
| The service worker (the background part of the extension) owns every change. The browser may close the popup or stop the worker at any time. | A move stops halfway because the popup lost focus. | Playwright tests that close the popup |

## Decisions that need the project owner

- A new permission, a new kind of stored data, or anything that leaves the computer.
- Turning on by default a setting that moves, groups, unloads or closes tabs.
- A change to the saved data format that older versions cannot read.
- Raising a limit for size, speed or complexity.
- The license of the source code.
