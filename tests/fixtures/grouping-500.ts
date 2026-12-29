import { compileGroupingRules } from '../../src/core/rules';
import type { GroupingRule, GroupingSettings, TabNode, WindowTreeSnapshot } from '../../src/core/types';

export const DEFAULT_GROUPING_BENCH_SETTINGS: GroupingSettings = {
  mode: 'assisted',
  autoThreshold: 75,
  minMargin: 20,
  suggestThreshold: 45,
  settleDebounceMs: 750,
  rulePromotionPrompts: true,
};

function makeTab(id: number, title: string, url: string): TabNode {
  return {
    nodeId: `t-${id}`,
    kind: 'tab',
    tabId: id,
    title,
    url,
    active: false,
    audible: false,
    muted: false,
    discarded: false,
    collapsed: false,
    children: [],
  };
}

export function create500TabGroupingFixture() {
  const groups = Array.from({ length: 12 }, (_, g) => ({
    nodeId: `g-${g}`,
    kind: 'group' as const,
    chromeGroupId: g + 1,
    title: `Workspace ${g}`,
    color: 'blue' as const,
    collapsed: false,
    shared: false,
    children: Array.from({ length: g < 4 ? 34 : 33 }, (_, i) => {
      const id = g * 40 + i + 1;
      return makeTab(
        id,
        `Workspace ${g} doc ${i} feature`,
        `https://github.com/org-${g}/repo-${g}/pull/${i + 1}`,
      );
    }),
  }));
  const ungrouped = Array.from({ length: 100 }, (_, u) => {
    const id = 1000 + u;
    const g = u % 12;
    return makeTab(
      id,
      `Issue ${u} Workspace ${g} review`,
      u % 5 === 0
        ? `https://github.com/org-${g}/repo-${g}/issues/${u}`
        : `https://docs-${u % 20}.example.com/page/${u}`,
    );
  });
  const rules: GroupingRule[] = Array.from({ length: 20 }, (_, r) => ({
    id: `r-${r}`,
    pattern: `service-${r}.example.com/*`,
    groupTitle: `Workspace ${r % 12}`,
    color: 'cyan',
    priority: r + 1,
    enabled: true,
  }));
  const compiledRules = compileGroupingRules(rules);
  const window: WindowTreeSnapshot = {
    windowId: 1,
    focused: true,
    pinnedTabs: [],
    groups,
    ungrouped,
  };
  return { window, compiledRules };
}
