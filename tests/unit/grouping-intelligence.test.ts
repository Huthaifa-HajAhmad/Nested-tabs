import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { extractRegistrableDomainWithTldts } from '../../src/background/tldts-parser';
import {
  buildSuggestionDismissKey,
  classifyCandidateUrl,
  computeAffinityPoints,
  computeRulePromotions,
  evaluateWindowSuggestions,
  extractWorkspaceKeys,
  recordExplicitUserAffinity,
  simulateUrlDecision,
} from '../../src/core/grouping-intelligence';
import { compileGroupingRules } from '../../src/core/rules';
import type { GroupingRule, GroupingSettings, TabNode, WindowTreeSnapshot } from '../../src/core/types';

const DEFAULT_GROUPING: GroupingSettings = {
  mode: 'assisted',
  autoThreshold: 75,
  minMargin: 20,
  suggestThreshold: 45,
  settleDebounceMs: 750,
  rulePromotionPrompts: true,
};

function makeTab(id: number, title: string, url: string, overrides?: Partial<TabNode>): TabNode {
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
    ...overrides,
  };
}

describe('v1.1 Zero-AI Grouping Intelligence', () => {
  it('excludes protected schemes and defers OAuth/SSO redirect URLs before settling', () => {
    for (const url of [
      'chrome://settings',
      'chrome-extension://abc/popup.html',
      'about:blank',
      'file:///tmp/a.html',
    ]) {
      expect(classifyCandidateUrl(url).status).toBe('excluded');
    }

    for (const url of [
      'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https://github.com/acme/repo',
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=123',
      'https://tenant.okta.com/app/sso/saml',
      'https://tenant.auth0.com/authorize?client_id=x',
      'https://github.com/login/oauth/authorize?client_id=abc',
      'https://gitlab.example.com/oauth/authorize?response_type=code&redirect_uri=https://app.example.com',
      'https://sso.example.com/saml2/idp?SAMLRequest=xyz',
    ]) {
      expect(classifyCandidateUrl(url).status).toBe('deferred-transit');
    }

    expect(classifyCandidateUrl('https://github.com/acme/nested-tabs/issues/51').status).toBe('ready');
    expect(classifyCandidateUrl('http://localhost:5173/dashboard').status).toBe('ready');
  });

  it('extracts structured workspace keys for repos, localhost ports, and ticket prefixes while ignoring acronyms', () => {
    expect(extractWorkspaceKeys('https://github.com/acme/nested-tabs/pull/42')).toContain(
      'repo:github.com/acme/nested-tabs',
    );
    expect(extractWorkspaceKeys('https://github.com/acme/nested-tabs/issues/51')).toContain(
      'repo:github.com/acme/nested-tabs',
    );
    expect(extractWorkspaceKeys('https://github.com/settings/profile')).toEqual([]);
    expect(extractWorkspaceKeys('https://github.com/notifications')).toEqual([]);
    expect(extractWorkspaceKeys('https://github.com/pulls')).toEqual([]);

    expect(extractWorkspaceKeys('http://localhost:5173/app')).toContain('local:localhost:5173');
    expect(extractWorkspaceKeys('http://localhost:3000/app')).toContain('local:localhost:3000');
    expect(extractWorkspaceKeys('http://localhost:5173/app')).not.toContain('local:localhost:3000');

    expect(extractWorkspaceKeys('https://linear.app/acme/issue/ENG-142/fix-tree')).toContain('ticket:ENG');
    expect(extractWorkspaceKeys('https://example.com/doc', '[ENG-142] Fix virtual tree')).toContain('ticket:ENG');

    for (const acronymTitle of [
      'Encoding UTF-8 guide',
      'Checksums with SHA-256',
      'Migrating to HTTP-2',
      'Dates in ISO-8601 format',
    ]) {
      expect(extractWorkspaceKeys('https://example.com/spec', acronymTitle)).toEqual([]);
    }
  });

  it('scores high-confidence repo + opener match as would-auto targeting matching subfolder', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-dev',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Development',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            {
              nodeId: 'f-nt',
              kind: 'folder',
              title: 'Nested Tabs',
              collapsed: false,
              children: [
                makeTab(1, 'PR #42 nested-tabs', 'https://github.com/acme/nested-tabs/pull/42'),
              ],
            },
          ],
        },
        {
          nodeId: 'g-res',
          kind: 'group',
          chromeGroupId: 20,
          title: 'Research',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            makeTab(2, 'PubMed study', 'https://pubmed.ncbi.nlm.nih.gov/12345'),
          ],
        },
      ],
      ungrouped: [
        makeTab(99, 'Issue #51 nested-tabs virtual tree', 'https://github.com/acme/nested-tabs/issues/51'),
      ],
    };

    const suggestions = evaluateWindowSuggestions({
      window: win,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: new Map([[99, 1]]),
    });

    expect(suggestions).toHaveLength(1);
    const sug = suggestions[0]!;
    expect(sug.band).toBe('would-auto');
    expect(sug.score).toBeGreaterThanOrEqual(75);
    expect(sug.margin).toBeGreaterThanOrEqual(20);
    expect(sug.targetGroupNodeId).toBe('g-dev');
    expect(sug.targetFolderNodeId).toBe('f-nt');
    expect(sug.targetFolderTitle).toBe('Nested Tabs');
    expect(sug.reasons.length).toBeGreaterThan(0);
    expect(sug.signals.length).toBeGreaterThan(0);
  });

  it('penalizes conflicting workspaces and prevents bare multi-purpose domains from falsely matching', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-dev',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Nested Tabs Repo',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            makeTab(1, 'PR #42', 'https://github.com/acme/nested-tabs/pull/42'),
            makeTab(2, 'Roadmap doc', 'https://mail.google.com/mail/u/0/#inbox'),
          ],
        },
      ],
      ungrouped: [
        makeTab(50, 'Completely different repo', 'https://github.com/other/project/issues/1'),
        makeTab(51, 'Weekly grocery list', 'https://docs.google.com/document/d/xyz999/edit'),
      ],
    };

    const suggestions = evaluateWindowSuggestions({
      window: win,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });

    expect(suggestions).toEqual([]);
  });

  it('downgrades near-ties below minMargin from would-auto to suggest', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-a',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Alpha Sprint',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            makeTab(1, 'Alpha design review spec', 'https://github.com/acme/shared/pull/10'),
          ],
        },
        {
          nodeId: 'g-b',
          kind: 'group',
          chromeGroupId: 20,
          title: 'Beta Sprint',
          color: 'green',
          collapsed: false,
          shared: false,
          children: [
            makeTab(2, 'Beta design notes', 'https://github.com/acme/shared/pull/11'),
          ],
        },
      ],
      ungrouped: [
        makeTab(30, 'Alpha design review checklist', 'https://github.com/acme/shared/issues/12'),
      ],
    };

    const suggestions = evaluateWindowSuggestions({
      window: win,
      settings: { mode: 'assisted', autoThreshold: 55, minMargin: 20, suggestThreshold: 20 },
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.score).toBeGreaterThanOrEqual(55);
    expect(suggestions[0]!.margin).toBeLessThan(20);
    expect(suggestions[0]!.band).toBe('suggest');
  });

  it('supports rule-match suggestions for new groups and skips shared groups, split views, and loading OAuth pendingUrl tabs', () => {
    const rules: GroupingRule[] = [
      {
        id: 'r-figma',
        pattern: 'figma.com/file/*',
        groupTitle: 'Design',
        folderTitle: 'Specs',
        color: 'pink',
        priority: 1,
        enabled: true,
      },
    ];
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-shared',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Shared Team',
          color: 'purple',
          collapsed: false,
          shared: true,
          children: [makeTab(1, 'Shared PR', 'https://github.com/acme/shared/pull/1')],
        },
      ],
      ungrouped: [
        makeTab(10, 'Figma Mockup', 'https://figma.com/file/abc/ui'),
        makeTab(11, 'Shared Candidate', 'https://github.com/acme/shared/issues/2'),
        makeTab(12, 'Split Candidate', 'https://figma.com/file/def/split', { splitViewId: 7 }),
        makeTab(13, 'Parent with split child', 'https://figma.com/file/ghi/parent', {
          children: [makeTab(14, 'Split Child', 'https://example.com', { splitViewId: 8 })],
        }),
        makeTab(15, 'In-flight OAuth', 'https://figma.com/file/jkl/old'),
      ],
    };

    const tabRuntimeById = new Map([
      [15, { status: 'loading' as const, pendingUrl: 'https://accounts.google.com/o/oauth2/auth' }],
    ]);
    const suggestions = evaluateWindowSuggestions({
      window: win,
      settings: DEFAULT_GROUPING,
      compiledRules: compileGroupingRules(rules),
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      tabRuntimeById,
    });

    expect(suggestions).toHaveLength(1);
    const sug = suggestions[0]!;
    expect(sug.tabNodeId).toBe('t-10');
    expect(sug.band).toBe('rule-match');
    expect(sug.score).toBeGreaterThanOrEqual(95);
    expect(sug.targetGroupNodeId).toBeUndefined();
    expect(sug.targetGroupTitle).toBe('Design');
    expect(sug.targetGroupColor).toBe('pink');
    expect(sug.targetFolderTitle).toBe('Specs');

    // Dismiss key hides exact suggestion without affecting others
    const dismissed = new Set([
      buildSuggestionDismissKey('t-10', 'https://figma.com/file/abc/ui', 'new:design|specs'),
    ]);
    const filtered = evaluateWindowSuggestions({
      window: win,
      settings: DEFAULT_GROUPING,
      compiledRules: compileGroupingRules(rules),
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      tabRuntimeById,
      dismissedKeys: dismissed,
    });
    expect(filtered).toEqual([]);
  });

  it('produces identical deterministic outputs across 100 fast-check runs', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.stringMatching(/^[a-z]{3,10}$/),
        (num, slug) => {
          const win: WindowTreeSnapshot = {
            windowId: 1,
            focused: true,
            pinnedTabs: [],
            groups: [
              {
                nodeId: 'g-1',
                kind: 'group',
                chromeGroupId: 10,
                title: 'Work',
                color: 'blue',
                collapsed: false,
                shared: false,
                children: [
                  makeTab(1, `PR ${slug}`, `https://github.com/acme/${slug}/pull/${num}`),
                ],
              },
            ],
            ungrouped: [
              makeTab(2, `Issue ${slug}`, `https://github.com/acme/${slug}/issues/${num + 1}`),
            ],
          };
          const a = evaluateWindowSuggestions({
            window: win,
            settings: DEFAULT_GROUPING,
            extractDomain: extractRegistrableDomainWithTldts,
            domainExtractorTag: 'tldts',
          });
          const b = evaluateWindowSuggestions({
            window: win,
            settings: DEFAULT_GROUPING,
            extractDomain: extractRegistrableDomainWithTldts,
            domainExtractorTag: 'tldts',
          });
          expect(a).toEqual(b);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('scores 500 tabs (400 grouped across 12 groups + 100 ungrouped + 20 rules) in < 2 ms p95 warm', () => {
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
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups,
      ungrouped,
    };

    // Warm up JIT + caches
    for (let i = 0; i < 10; i++) {
      evaluateWindowSuggestions({
        window: win,
        settings: DEFAULT_GROUPING,
        compiledRules,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
      });
    }

    const timings: number[] = [];
    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      evaluateWindowSuggestions({
        window: win,
        settings: DEFAULT_GROUPING,
        compiledRules,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
      });
      timings.push(performance.now() - t0);
    }
    timings.sort((a, b) => a - b);
    const p50 = timings[Math.floor(timings.length * 0.5)]!;
    const p95 = timings[Math.floor(timings.length * 0.95)]!;
    console.log(
      `[benchmark] v1.1 500-tab scoring warm p50=${p50.toFixed(3)}ms, p95=${p95.toFixed(3)}ms`,
    );
    expect(p95).toBeLessThan(2.0);
  });

  it('tightens /oauth2/v path deferral, defers differing loading pendingUrl, and scores multi-purpose runner-up lexical groups', () => {
    expect(
      classifyCandidateUrl('https://idp.example.com/oauth2/v2/authorize?client_id=1').status,
    ).toBe('deferred-transit');
    expect(
      classifyCandidateUrl('https://dev.example.com/docs/oauth2/v2-migration').status,
    ).toBe('ready');

    // Mid-navigation loading tab with a differing non-transit pendingUrl must be deferred
    const loadingWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [],
      ungrouped: [makeTab(10, 'Figma', 'https://figma.com/file/abc/ui')],
    };
    const loadingRes = evaluateWindowSuggestions({
      window: loadingWin,
      settings: DEFAULT_GROUPING,
      compiledRules: compileGroupingRules([
        {
          id: 'r-1',
          pattern: 'figma.com/file/*',
          groupTitle: 'Design',
          color: 'pink',
          priority: 1,
          enabled: true,
        },
      ]),
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      tabRuntimeById: new Map([
        [10, { status: 'loading', pendingUrl: 'https://news.example.com/story' }],
      ]),
    });
    expect(loadingRes).toEqual([]);

    // Multi-purpose domain: opener hits Group A (+25), lexical hits Group B (+15) -> runnerUpScore must be 15, margin 10
    const mpWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-a',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Research',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [makeTab(1, 'Notes', 'https://docs.google.com/spreadsheets/d/1')],
        },
        {
          nodeId: 'g-b',
          kind: 'group',
          chromeGroupId: 20,
          title: 'Architecture Roadmap Spec',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            makeTab(2, 'Architecture roadmap spec', 'https://docs.google.com/document/d/2'),
          ],
        },
      ],
      ungrouped: [
        makeTab(30, 'Architecture roadmap spec', 'https://docs.google.com/document/d/3'),
      ],
    };
    const mpRes = evaluateWindowSuggestions({
      window: mpWin,
      settings: { mode: 'assisted', autoThreshold: 55, minMargin: 20, suggestThreshold: 20 },
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: new Map([[30, 1]]),
    });
    expect(mpRes).toHaveLength(1);
    expect(mpRes[0]!.targetGroupNodeId).toBe('g-a');
    expect(mpRes[0]!.runnerUpScore).toBe(15);
    expect(mpRes[0]!.margin).toBe(10);
    expect(mpRes[0]!.band).toBe('suggest');
  });

  it('applies smoothed feedback affinity (>=5 actions), surfaces rule promotions, and powers Live URL Simulator', () => {
    // < 5 actions gives 0 affinity points
    expect(computeAffinityPoints({ key: 'k', source: 'domain', pattern: 'a.example/*', groupTitle: 'Work', color: 'blue', accepted: 4, rejected: 0, updatedAt: 1 })).toBe(0);
    // >= 5 mostly accepted gives positive points; >= 5 mostly rejected gives negative points
    expect(computeAffinityPoints({ key: 'k', source: 'domain', pattern: 'a.example/*', groupTitle: 'Work', color: 'blue', accepted: 6, rejected: 0, updatedAt: 1 })).toBeGreaterThanOrEqual(7);
    expect(computeAffinityPoints({ key: 'k', source: 'domain', pattern: 'a.example/*', groupTitle: 'Work', color: 'blue', accepted: 0, rejected: 6, updatedAt: 1 })).toBeLessThanOrEqual(-5);

    // Record 5 explicit user accepts -> triggers RulePromotionCandidate
    let records: ReturnType<typeof recordExplicitUserAffinity> = [];
    for (let i = 0; i < 5; i++) {
      records = recordExplicitUserAffinity(records, {
        url: `https://figma.com/file/id-${i}/spec`,
        groupTitle: 'Design',
        color: 'pink',
        accepted: true,
        now: 1000 + i,
      });
    }
    const promos = computeRulePromotions(records, [], new Set());
    expect(promos).toHaveLength(1);
    expect(promos[0]!.groupTitle).toBe('Design');
    expect(promos[0]!.accepted).toBe(5);
    expect(promos[0]!.ratio).toBeGreaterThanOrEqual(0.75);

    // Already covered by an existing rule or dismissed -> suppressed
    const existingRule: GroupingRule = {
      id: 'r-d',
      pattern: promos[0]!.pattern,
      groupTitle: 'Design',
      color: 'pink',
      priority: 1,
      enabled: true,
    };
    expect(computeRulePromotions(records, [existingRule], new Set())).toEqual([]);
    expect(computeRulePromotions(records, [], new Set([promos[0]!.id]))).toEqual([]);

    // Live URL Simulator verdicts: deferred-transit, excluded, rule-match, auto-assign, would-auto, suggest, no-action
    const simWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-dev',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Development',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [makeTab(1, 'PR #42 nested-tabs', 'https://github.com/acme/nested-tabs/pull/42')],
        },
      ],
      ungrouped: [],
    };
    const oauthSim = simulateUrlDecision({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1',
      window: simWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(oauthSim.verdict).toBe('deferred-transit');

    const chromeSim = simulateUrlDecision({
      url: 'chrome://settings',
      window: simWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(chromeSim.verdict).toBe('excluded');

    const autoSim = simulateUrlDecision({
      url: 'https://github.com/acme/nested-tabs/issues/77',
      openerTabId: 1,
      window: simWin,
      settings: { mode: 'auto', autoThreshold: 75, minMargin: 20, suggestThreshold: 45 },
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(autoSim.verdict).toBe('auto-assign');
    expect(autoSim.score).toBeGreaterThanOrEqual(75);
    expect(autoSim.targetGroupTitle).toBe('Development');

    const noneSim = simulateUrlDecision({
      url: 'https://unrelated.example.org/weather',
      window: simWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(noneSim.verdict).toBe('no-action');

    // Title-only ticket conflict penalty (-25) mirrors evaluateWindowSuggestions
    const ticketWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-jira',
          kind: 'group',
          chromeGroupId: 20,
          title: 'PROJ-123',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [makeTab(2, 'PROJ-123 Checkout bug', 'https://company.atlassian.net/browse/PROJ-123')],
        },
      ],
      ungrouped: [],
    };
    const conflictSim = simulateUrlDecision({
      url: 'https://company.atlassian.net/wiki/page',
      title: 'Fix OTHER-999 checkout bug',
      openerTabId: 2,
      window: ticketWin,
      settings: { ...DEFAULT_GROUPING, suggestThreshold: 0 },
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(conflictSim.signals.some((s) => s.id === 'conflict' && s.points === -25)).toBe(true);
  });
});
