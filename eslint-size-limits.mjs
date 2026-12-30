/**
 * Limits for file length and for complexity (the number of independent paths through a function).
 * Blank lines and comments do not count.
 */
const DEFAULTS = { lines: 300, complexity: 10 };

/**
 * Files that were larger when the limits were introduced. Lower a number after a file shrinks and
 * remove the entry once the file meets the defaults. Do not raise numbers or add files.
 */
const OLDER_FILES = {
  'scripts/package-cws.mjs': { lines: 390, complexity: 53 },
  'scripts/strip-js.mjs': { complexity: 22 },
  'scripts/verify-build.mjs': { complexity: 22 },
  'src/background/chrome-adapter.ts': { complexity: 18 },
  'src/background/controller-context.ts': { lines: 445 },
  'src/background/controller-lifecycle.ts': { lines: 567, complexity: 37 },
  'src/background/grouping-commands.ts': { lines: 821, complexity: 54 },
  'src/background/session-parsers.ts': { complexity: 12 },
  'src/background/store.ts': { complexity: 42 },
  'src/background/tab-commands.ts': { lines: 408, complexity: 16 },
  'src/background/tree-commands.ts': { lines: 316, complexity: 17 },
  'src/background/workspace-projection.ts': { lines: 375, complexity: 36 },
  'src/background/workspace-reconcile.ts': { lines: 747, complexity: 109 },
  'src/core/command-palette.ts': { lines: 349, complexity: 36 },
  'src/core/diagnostics.ts': { complexity: 12 },
  'src/core/dnd.ts': { complexity: 15 },
  'src/core/duplicates.ts': { complexity: 18 },
  'src/core/focus.ts': { complexity: 12 },
  'src/core/grouping/signals.ts': { complexity: 12 },
  'src/core/grouping/suggestion-builders.ts': { complexity: 11 },
  'src/core/invariants.ts': { complexity: 19 },
  'src/core/protocol.ts': { lines: 417 },
  'src/core/recovery.ts': { lines: 558, complexity: 18 },
  'src/core/rules.ts': { lines: 367, complexity: 31 },
  'src/core/schemas.ts': { lines: 516 },
  'src/core/snapshots.ts': { lines: 399, complexity: 36 },
  'src/core/tree/flatten.ts': { complexity: 11 },
  'src/core/types.ts': { lines: 354 },
  'src/options/OptionsApp.tsx': { complexity: 27 },
  'src/options/RuleList.tsx': { complexity: 11 },
  'src/options/SessionDiagnostics.tsx': { complexity: 13 },
  'src/options/SimulatorPanel.tsx': { complexity: 11 },
  'src/options/useGroupingRules.ts': { complexity: 11 },
  'src/options/useSessionDiagnostics.ts': { complexity: 11 },
  'src/popup/PopupApp.tsx': { complexity: 29 },
  'src/popup/PopupHeader.tsx': { complexity: 12 },
  'src/popup/RowActions.tsx': { complexity: 17 },
  'src/popup/RowContent.tsx': { complexity: 24 },
  'src/popup/SearchBar.tsx': { complexity: 13 },
  'src/popup/VirtualTreeRow.tsx': { complexity: 19 },
  'src/popup/tree-keyboard.ts': { complexity: 16 },
  'src/popup/usePopupShortcuts.ts': { complexity: 30 },
  'src/popup/usePopupWorkspace.ts': { complexity: 24 },
  'src/ui/client-store.ts': { lines: 403, complexity: 24 },
};

const toRules = ({ lines, complexity }) => ({
  'max-lines': ['error', { max: lines, skipBlankLines: true, skipComments: true }],
  complexity: ['error', complexity],
});

export const sizeLimits = [
  { files: ['src/**/*.{ts,tsx}', 'scripts/**/*.mjs'], rules: toRules(DEFAULTS) },
  ...Object.entries(OLDER_FILES).map(([file, limits]) => ({
    files: [file],
    rules: toRules({ ...DEFAULTS, ...limits }),
  })),
];
