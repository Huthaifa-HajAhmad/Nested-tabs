# Contributing

1. Read [Project goals](docs/project-goals.md) to see whether the change fits, and [Design principles](docs/design-principles.md) for the rules it must keep. [AGENTS.md](AGENTS.md) describes the code structure and the commands.
2. Use the Node version in `.nvmrc`. Run `npm ci` and `npx playwright install chromium`.
3. For a bug, write a test that fails first, then fix it.
4. Run `npm run check` and `npm run test:e2e`.
5. Open a pull request against `master` and fill in the template.

Load your build with **Load unpacked** on `chrome://extensions` or `edge://extensions` and choose the `dist` folder. Use a separate browser profile for this, not the one with your real tabs.

Never put real tab titles, addresses or exported snapshots into tests, issues or pull requests.
