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
  MAX_WINDOW_SUGGESTIONS,
  recordExplicitUserAffinity,
  simulateUrlDecision,
} from '../../src/core/grouping-intelligence';
import { isTabDeferredByRuntime } from '../../src/core/grouping/scoring';
import { compileGroupingRules } from '../../src/core/rules';
import type { GroupingRule, GroupingSettings, TabNode, WindowTreeSnapshot } from '../../src/core/types';
import { create500TabGroupingFixture } from '../fixtures/grouping-500';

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

  it('produces deterministic, bounded suggestions on 500 tabs (400 grouped across 12 groups + 100 ungrouped + 20 rules)', () => {
    const { window: win, compiledRules } = create500TabGroupingFixture();

    const first = evaluateWindowSuggestions({
      window: win,
      settings: DEFAULT_GROUPING,
      compiledRules,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    const second = evaluateWindowSuggestions({
      window: win,
      settings: DEFAULT_GROUPING,
      compiledRules,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });

    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThanOrEqual(MAX_WINDOW_SUGGESTIONS);
    for (const s of first) {
      expect(s.score).toBeGreaterThanOrEqual(DEFAULT_GROUPING.suggestThreshold);
      expect(s.score).toBeLessThanOrEqual(100);
      expect(s.margin).toBeGreaterThanOrEqual(0);
      expect(s.margin).toBeLessThanOrEqual(s.score);
    }
  });

  it('tightens /oauth2/v path deferral, defers differing loading pendingUrl, and scores multi-purpose runner-up lexical groups', () => {
    expect(
      classifyCandidateUrl('https://idp.example.com/oauth2/v2/authorize?client_id=1').status,
    ).toBe('deferred-transit');
    expect(
      classifyCandidateUrl('https://dev.example.com/docs/oauth2/v2-migration').status,
    ).toBe('ready');

    // A tab that loads its first page has no committed address yet, so it can still redirect.
    expect(isTabDeferredByRuntime({ status: 'loading', pendingUrl: 'https://a.test/' })).toBe(true);
    expect(isTabDeferredByRuntime({ status: 'loading' })).toBe(false);
    expect(isTabDeferredByRuntime(undefined)).toBe(false);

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
    if (autoSim.verdict === 'auto-assign') {
      expect(autoSim.targetGroupTitle).toBe('Development');
    }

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

  it('does not double-count consumed URL workspace-path segments or extracted ticket prefixes as lexical points', () => {
    const makeNegAffinity = (
      source: 'workspace' | 'domain',
      pattern: string,
      groupTitle: string,
      color: 'grey' | 'yellow' | 'green',
    ) => ({
      key: `${source}|${pattern}|${groupTitle.toLowerCase()}`,
      source,
      pattern,
      groupTitle,
      color,
      accepted: 0,
      rejected: 20,
      updatedAt: 1,
    });

    // 1. GitHub owner/repo + /issues + opener with -10 negative affinity -> 35+25+15-10 = 65 (suggest)
    const ghWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-exp',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Experiments',
          color: 'grey',
          collapsed: false,
          shared: false,
          children: [makeTab(11, 'Sandbox', 'https://github.com/acme/sandbox')],
        },
      ],
      ungrouped: [makeTab(100, 'Draft', 'https://github.com/acme/sandbox/issues/5')],
    };
    const ghAffinity = [makeNegAffinity('workspace', 'github.com/acme/sandbox/*', 'Experiments', 'grey')];
    const ghSug = evaluateWindowSuggestions({
      window: ghWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: new Map([[100, 11]]),
      affinityRecords: ghAffinity,
    });
    expect(ghSug).toHaveLength(1);
    expect(ghSug[0]!.score).toBe(65);
    expect(ghSug[0]!.band).toBe('suggest');
    expect(ghSug[0]!.signals.some((s) => s.id === 'lexical')).toBe(false);
    const ghSim = simulateUrlDecision({
      url: 'https://github.com/acme/sandbox/issues/5',
      title: 'Draft',
      openerTabId: 11,
      window: ghWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      affinityRecords: ghAffinity,
    });
    expect(ghSim.verdict).toBe('suggest');
    expect(ghSim.score).toBe(65);

    // 2. Linear /<org>/issue/<TICKET> + opener with -10 negative affinity -> 35+25+15-10 = 65 (suggest)
    const linWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-tri',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Triage',
          color: 'yellow',
          collapsed: false,
          shared: false,
          children: [makeTab(11, 'TRI-1 Inbox', 'https://linear.app/acme/issue/TRI-1')],
        },
      ],
      ungrouped: [makeTab(100, 'Followup', 'https://linear.app/acme/issue/TRI-2')],
    };
    const linAffinity = [makeNegAffinity('domain', 'linear.app/*', 'Triage', 'yellow')];
    const linSug = evaluateWindowSuggestions({
      window: linWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: new Map([[100, 11]]),
      affinityRecords: linAffinity,
    });
    expect(linSug).toHaveLength(1);
    expect(linSug[0]!.score).toBe(65);
    expect(linSug[0]!.band).toBe('suggest');
    expect(linSug[0]!.signals.some((s) => s.id === 'lexical')).toBe(false);
    const linSim = simulateUrlDecision({
      url: 'https://linear.app/acme/issue/TRI-2',
      title: 'Followup',
      openerTabId: 11,
      window: linWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      affinityRecords: linAffinity,
    });
    expect(linSim.verdict).toBe('suggest');
    expect(linSim.score).toBe(65);

    // 3. GitHub repo without opener + -10 negative affinity -> 35+15-10 = 40 < 45 (abstain / no-action)
    const legacyWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-old',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Old Repo',
          color: 'grey',
          collapsed: false,
          shared: false,
          children: [makeTab(11, 'Code', 'https://github.com/acme/legacy')],
        },
      ],
      ungrouped: [makeTab(100, 'Issues', 'https://github.com/acme/legacy/issues')],
    };
    const legacyAffinity = [makeNegAffinity('workspace', 'github.com/acme/legacy/*', 'Old Repo', 'grey')];
    expect(
      evaluateWindowSuggestions({
        window: legacyWin,
        settings: DEFAULT_GROUPING,
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
        affinityRecords: legacyAffinity,
      }),
    ).toEqual([]);
    const legacySim = simulateUrlDecision({
      url: 'https://github.com/acme/legacy/issues',
      title: 'Issues',
      window: legacyWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      affinityRecords: legacyAffinity,
    });
    expect(legacySim.verdict).toBe('no-action');
    expect(legacySim.score).toBe(40);

    // 4. Jira /browse/<TICKET> and non-ignored title tickets (PAY-104, BILL-19) do not add lexical points
    const jiraWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-jira',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Sprint',
          color: 'green',
          collapsed: false,
          shared: false,
          children: [makeTab(11, 'PAY-104 Alpha', 'https://acme.atlassian.net/browse/PAY-104')],
        },
      ],
      ungrouped: [makeTab(100, 'PAY-209 Beta', 'https://acme.atlassian.net/browse/PAY-209')],
    };
    const jiraSug = evaluateWindowSuggestions({
      window: jiraWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(jiraSug).toHaveLength(1);
    expect(jiraSug[0]!.score).toBe(50);
    expect(jiraSug[0]!.signals.some((s) => s.id === 'lexical')).toBe(false);

    const titleTicketWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-bill',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Finance',
          color: 'red',
          collapsed: false,
          shared: false,
          children: [makeTab(11, 'BILL-19 Alpha', 'https://tracker.acme.test/item/1')],
        },
      ],
      ungrouped: [makeTab(100, 'BILL-88 Beta', 'https://tracker.acme.test/entry/2')],
    };
    const titleTicketSug = evaluateWindowSuggestions({
      window: titleTicketWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(titleTicketSug).toHaveLength(1);
    expect(titleTicketSug[0]!.score).toBe(50);
    expect(titleTicketSug[0]!.signals.some((s) => s.id === 'lexical')).toBe(false);

    // 5. Genuine subpath tokens (crawler) and ignored acronym tokens (UTF-8) remain intact
    const folderWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-search',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Search',
          color: 'cyan',
          collapsed: false,
          shared: false,
          children: [
            makeTab(13, 'Overview', 'https://github.com/acme/search'),
            {
              nodeId: 'fld-idx',
              kind: 'folder',
              title: 'Indexing',
              collapsed: false,
              children: [
                makeTab(11, 'Schema', 'https://github.com/acme/search/blob/main/crawler/schema.ts'),
              ],
            },
            {
              nodeId: 'fld-ui',
              kind: 'folder',
              title: 'Query UI',
              collapsed: false,
              children: [
                makeTab(12, 'Box', 'https://github.com/acme/search/blob/main/ui/box.tsx'),
              ],
            },
          ],
        },
      ],
      ungrouped: [
        makeTab(100, 'Pipeline', 'https://github.com/acme/search/blob/main/crawler/pipeline.ts'),
      ],
    };
    const folderSug = evaluateWindowSuggestions({
      window: folderWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: new Map([[100, 13]]),
    });
    expect(folderSug).toHaveLength(1);
    expect(folderSug[0]!.targetFolderTitle).toBe('Indexing');

    const utfWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-enc',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Encoding',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [makeTab(1, 'UTF-8 Specification', 'https://docs.acme.test/a')],
        },
      ],
      ungrouped: [makeTab(2, 'UTF-8 Reference', 'https://docs.acme.test/b')],
    };
    const utfSug = evaluateWindowSuggestions({
      window: utfWin,
      settings: { ...DEFAULT_GROUPING, suggestThreshold: 0 },
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
    });
    expect(utfSug).toHaveLength(1);
    expect(utfSug[0]!.signals.some((s) => s.id === 'lexical' && s.points === 5)).toBe(true);

    // 6. GitLab /-/merge_requests/ with -10 negative affinity stays in suggest (65), not would-auto (75)
    const glWin: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [
        {
          nodeId: 'g-infra',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Infra',
          color: 'green',
          collapsed: false,
          shared: false,
          children: [makeTab(11, 'Setup', 'https://gitlab.com/acme/infra/-/merge_requests/1')],
        },
      ],
      ungrouped: [makeTab(100, 'Followup', 'https://gitlab.com/acme/infra/-/merge_requests/2')],
    };
    const glAffinity = [makeNegAffinity('workspace', 'gitlab.com/acme/infra/*', 'Infra', 'green')];
    const glSug = evaluateWindowSuggestions({
      window: glWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      openerByTabId: new Map([[100, 11]]),
      affinityRecords: glAffinity,
    });
    expect(glSug).toHaveLength(1);
    expect(glSug[0]!.score).toBe(65);
    expect(glSug[0]!.band).toBe('suggest');
    expect(glSug[0]!.signals.some((s) => s.id === 'lexical')).toBe(false);
    const glSim = simulateUrlDecision({
      url: 'https://gitlab.com/acme/infra/-/merge_requests/2',
      title: 'Followup',
      openerTabId: 11,
      window: glWin,
      settings: DEFAULT_GROUPING,
      extractDomain: extractRegistrableDomainWithTldts,
      domainExtractorTag: 'tldts',
      affinityRecords: glAffinity,
    });
    expect(glSim.verdict).toBe('suggest');
    expect(glSim.score).toBe(65);

    // 7. Non-Docs / non-Git hosts preserve document, spreadsheets, and src path tokens (+5 lexical)
    for (const [grpUrl, candUrl] of [
      ['https://wiki.acme.test/document/onboarding', 'https://wiki.acme.test/document/checklist'],
      ['https://files.acme.test/spreadsheets/q1', 'https://files.acme.test/spreadsheets/q2'],
      ['https://code.acme.test/src/alpha', 'https://code.acme.test/src/beta'],
    ] as const) {
      const scopedWin: WindowTreeSnapshot = {
        windowId: 1,
        focused: true,
        pinnedTabs: [],
        groups: [
          {
            nodeId: 'g-docs',
            kind: 'group',
            chromeGroupId: 10,
            title: 'Reference',
            color: 'blue',
            collapsed: false,
            shared: false,
            children: [makeTab(1, 'Alpha', grpUrl)],
          },
        ],
        ungrouped: [makeTab(2, 'Beta', candUrl)],
      };
      const scopedSug = evaluateWindowSuggestions({
        window: scopedWin,
        settings: { ...DEFAULT_GROUPING, suggestThreshold: 0 },
        extractDomain: extractRegistrableDomainWithTldts,
        domainExtractorTag: 'tldts',
      });
      expect(scopedSug, `${grpUrl} vs ${candUrl}`).toHaveLength(1);
      expect(
        scopedSug[0]!.signals.some((s) => s.id === 'lexical' && s.points === 5),
        `${grpUrl} vs ${candUrl} should preserve +5 lexical`,
      ).toBe(true);
    }
  });
});
