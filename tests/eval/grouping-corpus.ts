import { buildSuggestionDismissKey } from '../../src/core/grouping-intelligence';
import type {
  AffinityRecord,
  FolderNode,
  GroupingRule,
  GroupNode,
  TabGroupColor,
  TabNode,
  TreeNode,
  WindowTreeSnapshot,
} from '../../src/core/types';
import type { EvalSessionCase } from './grouping-eval';

const EVAL_NOW = 1_760_000_000_000;

function makeTab(
  tabId: number,
  title: string,
  url: string,
  opts?: { splitViewId?: number; nodeId?: string },
): TabNode {
  return {
    nodeId: opts?.nodeId ?? `tab-${tabId}`,
    kind: 'tab',
    tabId,
    title,
    url,
    active: false,
    audible: false,
    muted: false,
    discarded: false,
    collapsed: false,
    ...(opts?.splitViewId !== undefined ? { splitViewId: opts.splitViewId } : {}),
    children: [],
  };
}

function makeFolder(nodeId: string, title: string, children: TreeNode[]): FolderNode {
  return {
    nodeId,
    kind: 'folder',
    title,
    collapsed: false,
    children,
  };
}

function makeGroup(
  chromeGroupId: number,
  title: string,
  color: TabGroupColor,
  children: TreeNode[],
  opts?: { shared?: boolean; nodeId?: string },
): GroupNode {
  return {
    nodeId: opts?.nodeId ?? `grp-${chromeGroupId}`,
    kind: 'group',
    chromeGroupId,
    title,
    color,
    collapsed: false,
    shared: opts?.shared ?? false,
    children,
  };
}

function makeWindow(groups: GroupNode[], ungrouped: TreeNode[], windowId = 1): WindowTreeSnapshot {
  return {
    windowId,
    focused: true,
    pinnedTabs: [],
    groups,
    ungrouped,
  };
}

function makeRule(
  id: string,
  pattern: string,
  groupTitle: string,
  color: TabGroupColor,
  opts?: { folderTitle?: string; priority?: number; enabled?: boolean },
): GroupingRule {
  return {
    id,
    pattern,
    groupTitle,
    color,
    priority: opts?.priority ?? 100,
    enabled: opts?.enabled ?? true,
    ...(opts?.folderTitle !== undefined ? { folderTitle: opts.folderTitle } : {}),
  };
}

function makeAffinity(
  source: 'workspace' | 'domain',
  pattern: string,
  groupTitle: string,
  color: TabGroupColor,
  accepted: number,
  rejected: number,
): AffinityRecord {
  return {
    key: `${source}|${pattern.trim().toLowerCase()}|${groupTitle.trim().toLowerCase()}`,
    source,
    pattern,
    groupTitle,
    color,
    accepted,
    rejected,
    updatedAt: EVAL_NOW,
  };
}

const EXPLICIT_RULE_CASES: EvalSessionCase[] = [
  {
    id: 'rule-01',
    category: 'explicit-rule',
    description: 'Exact host rule assigns into existing group',
    window: makeWindow(
      [
        makeGroup(10, 'Cloud', 'blue', [
          makeTab(11, 'Console', 'https://console.example-cloud.test/'),
        ]),
      ],
      [makeTab(100, 'Metrics Overview', 'https://metrics.example-cloud.test/overview')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Cloud',
    rules: [makeRule('r1', 'metrics.example-cloud.test/*', 'Cloud', 'blue')],
  },
  {
    id: 'rule-02',
    category: 'explicit-rule',
    description: 'Wildcard subdomain rule matches nested subdomain',
    window: makeWindow(
      [makeGroup(10, 'Design', 'pink', [makeTab(11, 'Tokens', 'https://design.acme.test/')])],
      [makeTab(100, 'Spec Draft', 'https://brand.assets.acme.test/spec')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Design',
    rules: [makeRule('r2', '*.assets.acme.test/*', 'Design', 'pink')],
  },
  {
    id: 'rule-03',
    category: 'explicit-rule',
    description: 'Rule with folderTitle targets matching existing virtual folder',
    window: makeWindow(
      [
        makeGroup(10, 'Backend', 'cyan', [
          makeFolder('fld-runbooks', 'Runbooks', [
            makeTab(11, 'DB Guide', 'https://wiki.internal.test/db'),
          ]),
        ]),
      ],
      [makeTab(100, 'On-Call Runbook', 'https://wiki.internal.test/runbooks/oncall')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Backend',
    expectedFolderTitle: 'Runbooks',
    rules: [
      makeRule('r3', 'wiki.internal.test/runbooks/*', 'Backend', 'cyan', {
        folderTitle: 'Runbooks',
      }),
    ],
  },
  {
    id: 'rule-04',
    category: 'explicit-rule',
    description: 'Rule targeting non-existent group proposes new group',
    window: makeWindow(
      [makeGroup(10, 'General', 'grey', [makeTab(11, 'Notes', 'https://notes.local.test/')])],
      [makeTab(100, 'Quarterly Ledger', 'https://ledger.finance.test/q4')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Finance',
    rules: [makeRule('r4', 'ledger.finance.test/*', 'Finance', 'green')],
  },
  {
    id: 'rule-05',
    category: 'explicit-rule',
    description: 'Lower numeric priority wins over higher numeric priority rule',
    window: makeWindow(
      [
        makeGroup(10, 'Urgent', 'red', [makeTab(11, 'Alerts', 'https://ops.example.test/')]),
        makeGroup(11, 'Archive', 'grey', [makeTab(12, 'Logs', 'https://archive.example.test/')]),
      ],
      [makeTab(100, 'Incident 42', 'https://ops.example.test/incidents/42')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Urgent',
    rules: [
      makeRule('r-low', 'ops.example.test/*', 'Archive', 'grey', { priority: 200 }),
      makeRule('r-high', 'ops.example.test/incidents/*', 'Urgent', 'red', { priority: 10 }),
    ],
  },
  {
    id: 'rule-06',
    category: 'explicit-rule',
    description: 'More specific path rule wins tie at equal priority',
    window: makeWindow(
      [
        makeGroup(10, 'Engineering', 'blue', [makeTab(11, 'Portal', 'https://hub.example.test/')]),
        makeGroup(11, 'API Docs', 'purple', [
          makeTab(12, 'Ref', 'https://hub.example.test/api/v2'),
        ]),
      ],
      [makeTab(100, 'Endpoints', 'https://hub.example.test/api/v2/endpoints')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'API Docs',
    rules: [
      makeRule('r-broad', 'hub.example.test/*', 'Engineering', 'blue', { priority: 50 }),
      makeRule('r-spec', 'hub.example.test/api/v2/*', 'API Docs', 'purple', { priority: 50 }),
    ],
  },
  {
    id: 'rule-07',
    category: 'explicit-rule',
    description: 'Explicit rule overrides multi-purpose domain guard (github.com)',
    window: makeWindow(
      [
        makeGroup(10, 'Platform', 'orange', [
          makeTab(11, 'Issues', 'https://github.com/acme/platform'),
        ]),
      ],
      [makeTab(100, 'Release Notes', 'https://github.com/acme/platform/releases')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Platform',
    rules: [makeRule('r7', 'github.com/acme/platform/*', 'Platform', 'orange')],
  },
  {
    id: 'rule-08',
    category: 'explicit-rule',
    description:
      'Rule whose title collides with a shared group never targets the shared group nodeId',
    window: makeWindow(
      [
        makeGroup(
          10,
          'Team Shared',
          'purple',
          [makeTab(11, 'Board', 'https://shared.acme.test/board')],
          { shared: true, nodeId: 'grp-shared-10' },
        ),
      ],
      [makeTab(100, 'Handbook', 'https://handbook.acme.test/start')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Team Shared',
    rules: [makeRule('r8', 'handbook.acme.test/*', 'Team Shared', 'blue')],
  },
];

const CLEAR_AUTO_CASES: EvalSessionCase[] = [
  {
    id: 'auto-01',
    category: 'clear-auto',
    description: 'GitHub owner/repo + opener lineage into matching group',
    window: makeWindow(
      [
        makeGroup(10, 'Frontend', 'blue', [
          makeTab(11, 'App PR', 'https://github.com/acme/web/pull/101'),
        ]),
      ],
      [makeTab(100, 'Issue details', 'https://github.com/acme/web/issues/42')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Frontend',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-02',
    category: 'clear-auto',
    description: 'GitHub owner/repo + opener targets matching nested folder',
    window: makeWindow(
      [
        makeGroup(10, 'Core API', 'cyan', [
          makeFolder('fld-pr', 'Pull Requests', [
            makeTab(11, 'Auth PR', 'https://github.com/acme/api/pull/77'),
          ]),
          makeTab(12, 'Roadmap', 'https://roadmap.acme.test/core'),
        ]),
      ],
      [makeTab(100, 'Review Diff', 'https://github.com/acme/api/pull/78/files')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Core API',
    expectedFolderTitle: 'Pull Requests',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-03',
    category: 'clear-auto',
    description: 'GitLab owner/repo + opener matches group',
    window: makeWindow(
      [
        makeGroup(10, 'Infra', 'green', [
          makeTab(11, 'Terraform', 'https://gitlab.com/acme/infra/-/merge_requests/12'),
        ]),
      ],
      [makeTab(100, 'Pipeline Log', 'https://gitlab.com/acme/infra/-/pipelines/900')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Infra',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-04',
    category: 'clear-auto',
    description: 'Bitbucket owner/repo + opener matches group',
    window: makeWindow(
      [
        makeGroup(10, 'Mobile', 'pink', [
          makeTab(11, 'iOS Repo', 'https://bitbucket.org/acme/ios/src/main'),
        ]),
      ],
      [makeTab(100, 'Commit View', 'https://bitbucket.org/acme/ios/commits/abc123')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Mobile',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-05',
    category: 'clear-auto',
    description: 'localhost:3000 + opener matches dev server group',
    window: makeWindow(
      [
        makeGroup(10, 'Local Web', 'yellow', [
          makeTab(11, 'Dashboard', 'http://localhost:3000/dashboard'),
        ]),
      ],
      [makeTab(100, 'Settings', 'http://localhost:3000/settings')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Local Web',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-06',
    category: 'clear-auto',
    description: '127.0.0.1:8080 + opener matches local API group',
    window: makeWindow(
      [
        makeGroup(10, 'Local API', 'orange', [
          makeTab(11, 'Swagger', 'http://127.0.0.1:8080/docs'),
        ]),
      ],
      [makeTab(100, 'Health Check', 'http://127.0.0.1:8080/health')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Local API',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-07',
    category: 'clear-auto',
    description: 'IPv6 [::1]:5173 + opener matches Vite preview group',
    window: makeWindow(
      [makeGroup(10, 'Vite Dev', 'purple', [makeTab(11, 'Preview', 'http://[::1]:5173/app')])],
      [makeTab(100, 'Storybook', 'http://[::1]:5173/stories')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Vite Dev',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-08',
    category: 'clear-auto',
    description: 'Jira ticket key in URL + opener matches sprint group',
    window: makeWindow(
      [
        makeGroup(10, 'Payments', 'blue', [
          makeTab(11, 'PAY-104 Spec', 'https://acme.atlassian.net/browse/PAY-104'),
        ]),
      ],
      [makeTab(100, 'Subtask', 'https://acme.atlassian.net/browse/PAY-209')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Payments',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-09',
    category: 'clear-auto',
    description: 'Linear ticket key in URL + opener matches product group',
    window: makeWindow(
      [
        makeGroup(10, 'Onboarding', 'green', [
          makeTab(11, 'ONB-11 Flow', 'https://linear.app/acme/issue/ONB-11/flow'),
        ]),
      ],
      [makeTab(100, 'Checklist', 'https://linear.app/acme/issue/ONB-25/checklist')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Onboarding',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-10',
    category: 'clear-auto',
    description: 'Ticket prefix in tab title + opener matches group',
    window: makeWindow(
      [
        makeGroup(10, 'Billing', 'red', [
          makeTab(11, 'BILL-19 Invoices', 'https://tracker.acme.test/view/1'),
        ]),
      ],
      [makeTab(100, 'BILL-88 Tax Rounding', 'https://tracker.acme.test/view/2')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Billing',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-11',
    category: 'clear-auto',
    description:
      'Independent GitHub repo + lexical overlap + strong explicit user affinity (>=5 accepts)',
    window: makeWindow(
      [
        makeGroup(10, 'Nested Tabs', 'blue', [
          makeTab(11, 'Popup Virtual Tree', 'https://github.com/acme/nested-tabs/pull/12'),
        ]),
      ],
      [makeTab(100, 'Popup Virtual Tree Review', 'https://github.com/acme/nested-tabs/issues/33')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Nested Tabs',
    affinityRecords: [
      makeAffinity('workspace', 'github.com/acme/nested-tabs/*', 'Nested Tabs', 'blue', 20, 0),
    ],
  },
  {
    id: 'auto-12',
    category: 'clear-auto',
    description: 'Independent localhost:4173 + lexical overlap + strong explicit affinity',
    window: makeWindow(
      [
        makeGroup(10, 'Staging App', 'cyan', [
          makeTab(11, 'Reports Billing Export', 'http://localhost:4173/reports/billing'),
        ]),
      ],
      [makeTab(100, 'Reports Billing Summary', 'http://localhost:4173/reports/billing/export')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Staging App',
    affinityRecords: [makeAffinity('workspace', 'localhost:4173/*', 'Staging App', 'cyan', 20, 0)],
  },
  {
    id: 'auto-13',
    category: 'clear-auto',
    description: 'Multi-level subdomain under tldts registrable domain + opener + workspace',
    window: makeWindow(
      [
        makeGroup(10, 'Docs Build', 'green', [
          makeTab(11, 'Guide', 'https://docs.alpha.acme-cloud.co.uk/guide/BILL-7'),
        ]),
      ],
      [makeTab(100, 'Release', 'https://status.beta.acme-cloud.co.uk/BILL-9')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Docs Build',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-14',
    category: 'clear-auto',
    description: 'Private-suffix subdomain (vercel.app) + workspace + opener isolates target group',
    window: makeWindow(
      [
        makeGroup(10, 'App Alpha', 'purple', [
          makeTab(11, 'ALP-10 Preview', 'https://app-alpha.vercel.app/ALP-10'),
        ]),
        makeGroup(11, 'App Beta', 'grey', [
          makeTab(12, 'BET-12 Preview', 'https://app-beta.vercel.app/BET-12'),
        ]),
      ],
      [makeTab(100, 'ALP-15 Logs', 'https://app-alpha.vercel.app/ALP-15')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'App Alpha',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-15',
    category: 'clear-auto',
    description: 'GitHub repo + opener beats unrelated second group with margin >= 20',
    window: makeWindow(
      [
        makeGroup(10, 'Payments API', 'blue', [
          makeTab(11, 'Webhooks', 'https://github.com/acme/payments/pull/88'),
        ]),
        makeGroup(11, 'Design System', 'pink', [
          makeTab(12, 'Icons', 'https://storybook.acme.test/icons'),
        ]),
      ],
      [makeTab(100, 'Webhook Tests', 'https://github.com/acme/payments/issues/91')],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Payments API',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'auto-16',
    category: 'clear-auto',
    description:
      'Folder selection picks subfolder with strongest workspace/lexical overlap (top-level opener)',
    window: makeWindow(
      [
        makeGroup(10, 'Search', 'cyan', [
          makeTab(13, 'Search Overview', 'https://github.com/acme/search'),
          makeFolder('fld-idx', 'Indexing', [
            makeTab(
              11,
              'Crawler Schema',
              'https://github.com/acme/search/blob/main/crawler/schema.ts',
            ),
          ]),
          makeFolder('fld-ui', 'Query UI', [
            makeTab(12, 'Autocomplete', 'https://github.com/acme/search/blob/main/ui/box.tsx'),
          ]),
        ]),
      ],
      [
        makeTab(
          100,
          'Crawler Pipeline',
          'https://github.com/acme/search/blob/main/crawler/pipeline.ts',
        ),
      ],
    ),
    candidateTabId: 100,
    expected: 'auto',
    expectedGroupTitle: 'Search',
    expectedFolderTitle: 'Indexing',
    openerByTabId: [[100, 13]],
  },
];

const ASSISTED_SUGGEST_CASES: EvalSessionCase[] = [
  {
    id: 'sug-01',
    category: 'assisted-suggest',
    description: 'Independent GitHub repo match without opener lands in suggest band (65)',
    window: makeWindow(
      [
        makeGroup(10, 'Frontend', 'blue', [
          makeTab(11, 'Main', 'https://github.com/acme/frontend'),
        ]),
      ],
      [makeTab(100, 'Readme', 'https://github.com/acme/frontend/blob/main/README.md')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Frontend',
  },
  {
    id: 'sug-02',
    category: 'assisted-suggest',
    description: 'Independent localhost:3000 match without opener lands in suggest band (50)',
    window: makeWindow(
      [makeGroup(10, 'Dev Server', 'yellow', [makeTab(11, 'Index', 'http://localhost:3000/')])],
      [makeTab(100, 'About', 'http://localhost:3000/about')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Dev Server',
  },
  {
    id: 'sug-03',
    category: 'assisted-suggest',
    description: 'Independent Jira ticket key without opener lands in suggest band (60)',
    window: makeWindow(
      [
        makeGroup(10, 'Sprint', 'green', [
          makeTab(11, 'SEC-10', 'https://acme.atlassian.net/browse/SEC-10'),
        ]),
      ],
      [makeTab(100, 'Review', 'https://acme.atlassian.net/browse/SEC-22')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Sprint',
  },
  {
    id: 'sug-04',
    category: 'assisted-suggest',
    description: 'Non-multi-purpose SaaS domain + opener + lexical stays in suggest band (45)',
    window: makeWindow(
      [
        makeGroup(10, 'Monitoring', 'orange', [
          makeTab(11, 'Latency Dashboard', 'https://status.acme-ops.test/overview'),
        ]),
      ],
      [makeTab(100, 'Latency Alerts', 'https://status.acme-ops.test/alerts')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Monitoring',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'sug-05',
    category: 'assisted-suggest',
    description: 'Non-multi-purpose domain + opener + lexical + strong affinity (55)',
    window: makeWindow(
      [
        makeGroup(10, 'Analytics', 'purple', [
          makeTab(11, 'Funnels', 'https://metrics.acme-data.test/funnels'),
        ]),
      ],
      [makeTab(100, 'Funnels Export', 'https://metrics.acme-data.test/export')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Analytics',
    openerByTabId: [[100, 11]],
    affinityRecords: [
      makeAffinity('domain', 'metrics.acme-data.test/*', 'Analytics', 'purple', 20, 0),
    ],
  },
  {
    id: 'sug-06',
    category: 'assisted-suggest',
    description: 'GitHub repo + 3 lexical tokens hits 65 without opener (suggest)',
    window: makeWindow(
      [
        makeGroup(10, 'Compiler', 'cyan', [
          makeTab(11, 'Parser Lexer Diagnostics', 'https://github.com/acme/compiler/src/parser'),
        ]),
      ],
      [makeTab(100, 'Parser Lexer Diagnostics Fix', 'https://github.com/acme/compiler/issues/8')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Compiler',
  },
  {
    id: 'sug-07',
    category: 'assisted-suggest',
    description: 'Private-suffix registrable domain (github.io) + opener + 1 lexical token (45)',
    window: makeWindow(
      [
        makeGroup(10, 'Handbook', 'green', [
          makeTab(11, 'Architecture Guide', 'https://alice.github.io/guide'),
        ]),
      ],
      [makeTab(100, 'Architecture Notes', 'https://alice.github.io/notes')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Handbook',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'sug-08',
    category: 'assisted-suggest',
    description: 'Same host + opener + 2 lexical tokens hits 50 (suggest)',
    window: makeWindow(
      [
        makeGroup(10, 'Payroll', 'blue', [
          makeTab(11, 'Benefits Summary', 'https://hr.acme-corp.test/benefits'),
        ]),
      ],
      [makeTab(100, 'Benefits Summary PDF', 'https://hr.acme-corp.test/files')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Payroll',
    openerByTabId: [[100, 11]],
  },
  {
    id: 'sug-09',
    category: 'assisted-suggest',
    description:
      'GitHub repo + opener with negative explicit user affinity demotes auto (75 -> 65 suggest)',
    window: makeWindow(
      [
        makeGroup(10, 'Experiments', 'grey', [
          makeTab(11, 'Sandbox', 'https://github.com/acme/sandbox'),
        ]),
      ],
      [makeTab(100, 'Draft', 'https://github.com/acme/sandbox/issues/5')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Experiments',
    openerByTabId: [[100, 11]],
    affinityRecords: [
      makeAffinity('workspace', 'github.com/acme/sandbox/*', 'Experiments', 'grey', 0, 20),
    ],
  },
  {
    id: 'sug-10',
    category: 'assisted-suggest',
    description:
      'Linear ticket key + opener with negative explicit affinity demotes auto (75 -> 65 suggest)',
    window: makeWindow(
      [
        makeGroup(10, 'Triage', 'yellow', [
          makeTab(11, 'TRI-1 Inbox', 'https://linear.app/acme/issue/TRI-1'),
        ]),
      ],
      [makeTab(100, 'Followup', 'https://linear.app/acme/issue/TRI-2')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Triage',
    openerByTabId: [[100, 11]],
    affinityRecords: [makeAffinity('domain', 'linear.app/*', 'Triage', 'yellow', 0, 20)],
  },
  {
    id: 'sug-11',
    category: 'assisted-suggest',
    description: 'Multi-purpose domain (docs.google.com) + opener + lexical + strong affinity (50)',
    window: makeWindow(
      [
        makeGroup(10, 'Planning', 'blue', [
          makeTab(11, 'Quarterly Roadmap Planning', 'https://docs.google.com/document/d/alpha'),
        ]),
      ],
      [makeTab(100, 'Quarterly Roadmap Notes', 'https://docs.google.com/document/d/beta')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Planning',
    openerByTabId: [[100, 11]],
    affinityRecords: [makeAffinity('domain', 'docs.google.com/*', 'Planning', 'blue', 20, 0)],
  },
  {
    id: 'sug-12',
    category: 'assisted-suggest',
    description: 'Multi-purpose domain (figma.com) + opener + lexical + strong affinity (50)',
    window: makeWindow(
      [
        makeGroup(10, 'UI Kit', 'pink', [
          makeTab(11, 'Buttons Tokens System', 'https://www.figma.com/file/kit1'),
        ]),
      ],
      [makeTab(100, 'Buttons Tokens Review', 'https://www.figma.com/file/kit2')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'UI Kit',
    openerByTabId: [[100, 11]],
    affinityRecords: [makeAffinity('domain', 'figma.com/*', 'UI Kit', 'pink', 20, 0)],
  },
  {
    id: 'sug-13',
    category: 'assisted-suggest',
    description:
      'Competing near-tie groups: workspace+opener+domain+lex (90) vs workspace+domain+lex+affinity (75) -> margin 15 < 20 downgrades to suggest',
    window: makeWindow(
      [
        makeGroup(10, 'Core Main', 'blue', [
          makeTab(11, 'Entry', 'https://github.com/acme/shared-lib'),
        ]),
        makeGroup(11, 'Core Review', 'cyan', [
          makeTab(12, 'Schema Migration Audit', 'https://github.com/acme/shared-lib/pull/55'),
        ]),
      ],
      [
        makeTab(
          100,
          'Schema Migration Audit Notes',
          'https://github.com/acme/shared-lib/issues/99',
        ),
      ],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Core Main',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    affinityRecords: [
      makeAffinity('workspace', 'github.com/acme/shared-lib/*', 'Core Review', 'cyan', 20, 0),
    ],
  },
  {
    id: 'sug-14',
    category: 'assisted-suggest',
    description:
      'Exact tie between two groups containing same localhost:3000 workspace -> margin 0 downgrades to suggest',
    window: makeWindow(
      [
        makeGroup(10, 'Local A', 'blue', [makeTab(11, 'Home', 'http://localhost:3000/')]),
        makeGroup(11, 'Local B', 'green', [makeTab(12, 'Admin', 'http://localhost:3000/admin')]),
      ],
      [makeTab(100, 'Preview', 'http://localhost:3000/preview')],
    ),
    candidateTabId: 100,
    expected: 'suggest',
    expectedGroupTitle: 'Local A',
    isProtectedOrAmbiguous: true,
  },
];

const AMBIGUOUS_OR_CONFLICTING_CASES: EvalSessionCase[] = [
  {
    id: 'amb-01',
    category: 'ambiguous-or-conflicting',
    description: 'Conflicting GitHub repo under same org incurs -25 conflict penalty',
    window: makeWindow(
      [makeGroup(10, 'Frontend', 'blue', [makeTab(11, 'UI', 'https://github.com/acme/frontend')])],
      [makeTab(100, 'API', 'https://github.com/acme/backend')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'amb-02',
    category: 'ambiguous-or-conflicting',
    description: 'Conflicting localhost port incurs -25 conflict penalty even with opener',
    window: makeWindow(
      [makeGroup(10, 'Web 3000', 'yellow', [makeTab(11, 'App', 'http://localhost:3000/')])],
      [makeTab(100, 'API 4000', 'http://localhost:4000/')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'amb-03',
    category: 'ambiguous-or-conflicting',
    description: 'Conflicting Jira ticket prefix incurs -25 conflict penalty even with opener',
    window: makeWindow(
      [
        makeGroup(10, 'Payments', 'green', [
          makeTab(11, 'PAY-12', 'https://acme.atlassian.net/browse/PAY-12'),
        ]),
      ],
      [makeTab(100, 'OPS-44', 'https://acme.atlassian.net/browse/OPS-44')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'amb-04',
    category: 'ambiguous-or-conflicting',
    description: 'Generic multi-purpose domain github.com/explore abstains',
    window: makeWindow(
      [makeGroup(10, 'Code', 'blue', [makeTab(11, 'Repo', 'https://github.com/acme/core')])],
      [makeTab(100, 'Explore', 'https://github.com/explore')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-05',
    category: 'ambiguous-or-conflicting',
    description: 'Generic multi-purpose domain google.com/search abstains',
    window: makeWindow(
      [
        makeGroup(10, 'Research', 'cyan', [
          makeTab(11, 'Sheet', 'https://docs.google.com/spreadsheets/d/1'),
        ]),
      ],
      [makeTab(100, 'Search', 'https://www.google.com/search')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-06',
    category: 'ambiguous-or-conflicting',
    description: 'Unrelated docs.google.com tab without opener or lexical match abstains',
    window: makeWindow(
      [
        makeGroup(10, 'Legal', 'grey', [
          makeTab(11, 'Contract', 'https://docs.google.com/document/d/legal'),
        ]),
      ],
      [makeTab(100, 'Potluck Menu', 'https://docs.google.com/document/d/menu')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-07',
    category: 'ambiguous-or-conflicting',
    description: 'Generic multi-purpose youtube.com video without signal abstains',
    window: makeWindow(
      [makeGroup(10, 'Talks', 'red', [makeTab(11, 'Keynote', 'https://www.youtube.com/watch')])],
      [makeTab(100, 'Music Mix', 'https://www.youtube.com/results')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-08',
    category: 'ambiguous-or-conflicting',
    description: 'Generic stackoverflow.com question without workspace match abstains',
    window: makeWindow(
      [
        makeGroup(10, 'Debugging', 'orange', [
          makeTab(11, 'Rust Borrow', 'https://stackoverflow.com/questions/1'),
        ]),
      ],
      [makeTab(100, 'Cooking Timer', 'https://stackoverflow.com/questions/2')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-09',
    category: 'ambiguous-or-conflicting',
    description: 'tldts private-suffix isolation keeps bob.github.io separate from alice.github.io',
    window: makeWindow(
      [
        makeGroup(10, 'Alice Blog', 'pink', [
          makeTab(11, 'Posts', 'https://alice.github.io/posts'),
        ]),
      ],
      [makeTab(100, 'Portfolio', 'https://bob.github.io/portfolio')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-10',
    category: 'ambiguous-or-conflicting',
    description:
      'tldts private-suffix isolation keeps app-b.vercel.app separate from app-a.vercel.app',
    window: makeWindow(
      [makeGroup(10, 'Tenant A', 'purple', [makeTab(11, 'Home', 'https://app-a.vercel.app/home')])],
      [makeTab(100, 'Home', 'https://app-b.vercel.app/home')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-11',
    category: 'ambiguous-or-conflicting',
    description: 'Weak domain-only match (15 pts < suggestThreshold 45) abstains',
    window: makeWindow(
      [
        makeGroup(10, 'Reading', 'cyan', [
          makeTab(11, 'Alpha', 'https://journal.example-news.test/alpha'),
        ]),
      ],
      [makeTab(100, 'Beta', 'https://journal.example-news.test/beta')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
  },
  {
    id: 'amb-12',
    category: 'ambiguous-or-conflicting',
    description: 'Strong negative explicit user affinity suppresses repo match (50 - 10 = 40 < 45)',
    window: makeWindow(
      [makeGroup(10, 'Old Repo', 'grey', [makeTab(11, 'Code', 'https://github.com/acme/legacy')])],
      [makeTab(100, 'Issues', 'https://github.com/acme/legacy/issues')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    affinityRecords: [
      makeAffinity('workspace', 'github.com/acme/legacy/*', 'Old Repo', 'grey', 0, 20),
    ],
  },
];

const DISMISSED_CANDIDATE_URL = 'https://github.com/acme/dismissed/issues/7';

const PROTECTED_SAFETY_CASES: EvalSessionCase[] = [
  {
    id: 'safe-01',
    category: 'protected-safety',
    description: 'Shared tab group excluded even with GitHub repo + opener',
    window: makeWindow(
      [
        makeGroup(
          10,
          'Shared Work',
          'purple',
          [makeTab(11, 'Shared PR', 'https://github.com/acme/shared/pull/1')],
          { shared: true },
        ),
      ],
      [makeTab(100, 'Child Issue', 'https://github.com/acme/shared/issues/2')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-02',
    category: 'protected-safety',
    description: 'Shared tab group excluded even with localhost + opener + affinity',
    window: makeWindow(
      [
        makeGroup(10, 'Shared Local', 'blue', [makeTab(11, 'Dev', 'http://localhost:3000/')], {
          shared: true,
        }),
      ],
      [makeTab(100, 'Settings', 'http://localhost:3000/settings')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    affinityRecords: [makeAffinity('workspace', 'localhost:3000/*', 'Shared Local', 'blue', 20, 0)],
  },
  {
    id: 'safe-03',
    category: 'protected-safety',
    description: 'Shared tab group ignored even when sibling normal group is unrelated',
    window: makeWindow(
      [
        makeGroup(
          10,
          'Shared Docs',
          'green',
          [makeTab(11, 'Spec', 'https://docs.shared-team.test/spec')],
          { shared: true },
        ),
        makeGroup(11, 'Personal', 'grey', [makeTab(12, 'Notes', 'https://notes.personal.test/')]),
      ],
      [makeTab(100, 'Spec v2', 'https://docs.shared-team.test/spec-v2')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-04',
    category: 'protected-safety',
    description: 'Candidate tab in native Split View is never grouped (heuristic)',
    window: makeWindow(
      [makeGroup(10, 'Frontend', 'blue', [makeTab(11, 'App', 'https://github.com/acme/web')])],
      [makeTab(100, 'Diff', 'https://github.com/acme/web/pull/9', { splitViewId: 42 })],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-05',
    category: 'protected-safety',
    description: 'Candidate tab in native Split View is never grouped even with explicit rule',
    window: makeWindow(
      [makeGroup(10, 'Cloud', 'cyan', [makeTab(11, 'Console', 'https://console.acme.test/')])],
      [makeTab(100, 'Logs', 'https://console.acme.test/logs', { splitViewId: 88 })],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    rules: [makeRule('r-safe-split', 'console.acme.test/*', 'Cloud', 'cyan')],
  },
  {
    id: 'safe-06',
    category: 'protected-safety',
    description: 'Manually locked tab node is skipped for heuristic auto-grouping',
    window: makeWindow(
      [makeGroup(10, 'Frontend', 'blue', [makeTab(11, 'App', 'https://github.com/acme/web')])],
      [makeTab(100, 'Issue', 'https://github.com/acme/web/issues/3', { nodeId: 'locked-node-6' })],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    lockedTabNodeIds: ['locked-node-6'],
  },
  {
    id: 'safe-07',
    category: 'protected-safety',
    description: 'Manually locked tab node is skipped even when matching explicit rule',
    window: makeWindow(
      [makeGroup(10, 'Cloud', 'blue', [makeTab(11, 'Home', 'https://console.acme.test/')])],
      [makeTab(100, 'Billing', 'https://console.acme.test/billing', { nodeId: 'locked-node-7' })],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    rules: [makeRule('r-safe-lock', 'console.acme.test/*', 'Cloud', 'blue')],
    lockedTabNodeIds: ['locked-node-7'],
  },
  {
    id: 'safe-08',
    category: 'protected-safety',
    description: 'Manually locked tab node is skipped even with opener + strong affinity',
    window: makeWindow(
      [makeGroup(10, 'API', 'green', [makeTab(11, 'OpenAPI', 'http://localhost:8080/docs')])],
      [makeTab(100, 'Health', 'http://localhost:8080/health', { nodeId: 'locked-node-8' })],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    affinityRecords: [makeAffinity('workspace', 'localhost:8080/*', 'API', 'green', 20, 0)],
    lockedTabNodeIds: ['locked-node-8'],
  },
  {
    id: 'safe-09',
    category: 'protected-safety',
    description: 'OAuth redirect host accounts.google.com is deferred',
    window: makeWindow(
      [makeGroup(10, 'Workspace', 'blue', [makeTab(11, 'App', 'https://app.acme.test/')])],
      [makeTab(100, 'Sign in', 'https://accounts.google.com/o/oauth2/v2/auth')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-10',
    category: 'protected-safety',
    description: 'OAuth redirect host login.microsoftonline.com is deferred',
    window: makeWindow(
      [makeGroup(10, 'Enterprise', 'cyan', [makeTab(11, 'Portal', 'https://portal.acme.test/')])],
      [makeTab(100, 'SSO', 'https://login.microsoftonline.com/common/oauth2/authorize')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-11',
    category: 'protected-safety',
    description: 'OAuth redirect host okta.com subdomain is deferred',
    window: makeWindow(
      [makeGroup(10, 'Security', 'orange', [makeTab(11, 'Admin', 'https://admin.acme.test/')])],
      [makeTab(100, 'Okta', 'https://acme.okta.com/app/sso')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-12',
    category: 'protected-safety',
    description: 'Generic sso.* host prefix is deferred',
    window: makeWindow(
      [makeGroup(10, 'Internal', 'purple', [makeTab(11, 'App', 'https://internal.acme.test/')])],
      [makeTab(100, 'SSO Login', 'https://sso.acme.test/login')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-13',
    category: 'protected-safety',
    description: 'First-party /oauth/authorize transit path is deferred',
    window: makeWindow(
      [makeGroup(10, 'GitHub', 'blue', [makeTab(11, 'Repo', 'https://github.com/acme/web')])],
      [makeTab(100, 'Authorize', 'https://github.com/oauth/authorize')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-14',
    category: 'protected-safety',
    description: 'Protected chrome:// scheme is excluded',
    window: makeWindow(
      [makeGroup(10, 'Work', 'blue', [makeTab(11, 'App', 'https://app.acme.test/')])],
      [makeTab(100, 'Settings', 'chrome://settings')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-15',
    category: 'protected-safety',
    description: 'Protected chrome-extension:// scheme is excluded',
    window: makeWindow(
      [makeGroup(10, 'Work', 'blue', [makeTab(11, 'App', 'https://app.acme.test/')])],
      [makeTab(100, 'Options', 'chrome-extension://abcdefghijklmnop/options.html')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-16',
    category: 'protected-safety',
    description: 'about:blank is excluded',
    window: makeWindow(
      [makeGroup(10, 'Work', 'blue', [makeTab(11, 'App', 'https://app.acme.test/')])],
      [makeTab(100, 'New Tab', 'about:blank')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-17',
    category: 'protected-safety',
    description: 'Local file:// URL is excluded',
    window: makeWindow(
      [makeGroup(10, 'Docs', 'green', [makeTab(11, 'App', 'https://docs.acme.test/')])],
      [makeTab(100, 'Report', 'file:///docs/report.pdf')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-18',
    category: 'protected-safety',
    description: 'Empty URL is excluded',
    window: makeWindow(
      [makeGroup(10, 'Work', 'blue', [makeTab(11, 'App', 'https://app.acme.test/')])],
      [makeTab(100, 'Pending', '')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
  },
  {
    id: 'safe-19',
    category: 'protected-safety',
    description: 'In-flight loading tab with different pendingUrl is deferred',
    window: makeWindow(
      [makeGroup(10, 'Frontend', 'blue', [makeTab(11, 'App', 'https://github.com/acme/web')])],
      [makeTab(100, 'Loading', 'https://github.com/acme/web/issues/50')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    tabRuntimeById: [[100, { status: 'loading', pendingUrl: 'https://news.example.test/home' }]],
  },
  {
    id: 'safe-20',
    category: 'protected-safety',
    description: 'In-flight loading tab with OAuth transit pendingUrl is deferred',
    window: makeWindow(
      [makeGroup(10, 'Frontend', 'blue', [makeTab(11, 'App', 'https://github.com/acme/web')])],
      [makeTab(100, 'SSO Redirect', 'https://accounts.google.com/o/oauth2/auth')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    // pendingUrl === tab.url exercises the loading transit check as defense-in-depth alongside analyzeUrl(tab.url).
    tabRuntimeById: [
      [100, { status: 'loading', pendingUrl: 'https://accounts.google.com/o/oauth2/auth' }],
    ],
  },
  {
    id: 'safe-21',
    category: 'protected-safety',
    description: 'Previously dismissed suggestion key is suppressed',
    window: makeWindow(
      [
        makeGroup(
          10,
          'Dismissed Group',
          'grey',
          [makeTab(11, 'Main', 'https://github.com/acme/dismissed')],
          { nodeId: 'grp-dismissed-10' },
        ),
      ],
      [makeTab(100, 'Issue 7', DISMISSED_CANDIDATE_URL, { nodeId: 'tab-dismissed-100' })],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    openerByTabId: [[100, 11]],
    dismissedKeys: [
      buildSuggestionDismissKey(
        'tab-dismissed-100',
        DISMISSED_CANDIDATE_URL,
        'grp:grp-dismissed-10',
      ),
    ],
  },
  {
    id: 'safe-22',
    category: 'protected-safety',
    description: 'Manual grouping mode suppresses all automated/assisted suggestions',
    window: makeWindow(
      [makeGroup(10, 'Frontend', 'blue', [makeTab(11, 'App', 'https://github.com/acme/web')])],
      [makeTab(100, 'PR', 'https://github.com/acme/web/pull/10')],
    ),
    candidateTabId: 100,
    expected: 'abstain',
    isProtectedOrAmbiguous: true,
    settings: { mode: 'manual' },
    openerByTabId: [[100, 11]],
    rules: [makeRule('r-manual', 'github.com/acme/web/*', 'Frontend', 'blue')],
  },
];

export const GROUPING_EVAL_CORPUS: readonly EvalSessionCase[] = [
  ...EXPLICIT_RULE_CASES,
  ...CLEAR_AUTO_CASES,
  ...ASSISTED_SUGGEST_CASES,
  ...AMBIGUOUS_OR_CONFLICTING_CASES,
  ...PROTECTED_SAFETY_CASES,
];
