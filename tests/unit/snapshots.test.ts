import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildExportWorkspaceBundle,
  MAX_IMPORT_DEPTH,
  MAX_IMPORT_JSON_BYTES,
  MAX_IMPORT_NODES,
  parseImportedWorkspaceBundle,
  scrubSnapshotUrls,
  scrubUrlForExport,
} from '../../src/core/snapshots';
import type { PersistedWorkspaceSnapshot } from '../../src/core/recovery';
import type { GroupingRule } from '../../src/core/types';

function makeSnapshot(url = 'https://user:secret@example.com/path/to/page?token=abc&utm=1#frag'): PersistedWorkspaceSnapshot {
  return {
    version: 1,
    savedAt: 1700000000000,
    collapsedNodeIds: ['f-1'],
    windows: [
      {
        pinnedUrls: [url],
        groups: [
          {
            nodeId: 'g-1',
            title: 'Roadmap',
            color: 'blue',
            collapsed: false,
            shared: false,
            children: [
              {
                nodeId: 'f-1',
                kind: 'folder',
                title: 'Q4',
                collapsed: false,
                children: [
                  {
                    nodeId: 't-1',
                    kind: 'tab',
                    title: 'Spec',
                    rawUrl: url,
                    normalizedUrl: url,
                    collapsed: false,
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
        ungrouped: [],
      },
    ],
  };
}

const sampleRules: GroupingRule[] = [
  {
    id: 'r-1',
    pattern: 'example.com/path/*',
    groupTitle: 'Roadmap',
    folderTitle: 'Q4',
    color: 'blue',
    priority: 1,
    enabled: true,
  },
];

describe('v1.0 snapshot scrubbing and portable JSON export/import', () => {
  it('always strips embedded credentials and optionally strips query strings and hash fragments', () => {
    const raw = 'https://user:secret@example.com/a/b?tok=1&utm=2#private';
    expect(scrubUrlForExport(raw, false)).toBe('https://example.com/a/b?tok=1&utm=2#private');
    expect(scrubUrlForExport(raw, true)).toBe('https://example.com/a/b');
    expect(scrubUrlForExport('not a url?secret=1#frag', true)).toBe('not a url');
    expect(scrubUrlForExport('http://alice:pw@localhost:5173/app?k=v#x', true)).toBe('http://localhost:5173/app');
    expect(scrubUrlForExport('http://user:secret@[bad-host/path?tok=1#frag', false)).toBe(
      'http://[bad-host/path?tok=1#frag',
    );
    expect(scrubUrlForExport('http://user:secret@[bad-host/path?tok=1#frag', true)).toBe(
      'http://[bad-host/path',
    );
  });

  it('scrubs credentials, query strings, and fragments at every depth under fast-check (150 runs)', () => {
    fc.assert(
      fc.property(
        fc.webUrl(),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        (baseUrl, user, pass, tok, frag) => {
          const parsed = new URL(baseUrl);
          parsed.username = user;
          parsed.password = pass;
          parsed.search = `token=${tok}`;
          parsed.hash = frag;
          const dirty = parsed.toString();
          const cleaned = scrubSnapshotUrls(makeSnapshot(dirty), true);

          const checkUrl = (u: string) => {
            expect(u.includes('?')).toBe(false);
            expect(u.includes('#')).toBe(false);
            const afterProto = u.replace(/^[a-z]+:\/\//i, '');
            const authority = afterProto.split('/')[0] ?? '';
            expect(authority.includes('@')).toBe(false);
          };

          for (const w of cleaned.windows) {
            for (const p of w.pinnedUrls) checkUrl(p);
            for (const g of w.groups) {
              for (const f of g.children) {
                for (const c of f.children) {
                  if (c.kind === 'tab') {
                    checkUrl(c.rawUrl);
                    checkUrl(c.normalizedUrl);
                  }
                }
              }
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('round-trips ExportedWorkspaceBundle and accepts bare PersistedWorkspaceSnapshot JSON', () => {
    const bundle = buildExportWorkspaceBundle({
      snapshot: makeSnapshot(),
      groupingRules: sampleRules,
      label: 'Q4 Clean',
      scrubQueryParams: true,
      exportedAt: 1700000001000,
    });
    expect(bundle.format).toBe('nested-tabs-snapshot');
    expect(bundle.version).toBe(1);
    expect(bundle.label).toBe('Q4 Clean');
    expect(bundle.scrubbedQueryParams).toBe(true);

    const parsed = parseImportedWorkspaceBundle(JSON.stringify(bundle));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.label).toBe('Q4 Clean');
      expect(parsed.groupingRules).toEqual(sampleRules);
      const tab = parsed.snapshot.windows[0]!.groups[0]!.children[0]!.children[0]!;
      expect(tab.kind === 'tab' ? tab.rawUrl : '').toBe('https://example.com/path/to/page');
    }

    const bare = parseImportedWorkspaceBundle(JSON.stringify(makeSnapshot('https://example.com/bare')));
    expect(bare.ok).toBe(true);
    if (bare.ok) {
      expect(bare.groupingRules).toEqual([]);
    }
  });

  it('rejects oversized, malformed, over-deep, over-node, and unsafe URL imports', () => {
    const huge = ' '.repeat(MAX_IMPORT_JSON_BYTES + 1);
    expect(parseImportedWorkspaceBundle(huge)).toMatchObject({ ok: false, code: 'INVALID_SNAPSHOT_JSON' });
    expect(parseImportedWorkspaceBundle('{not json')).toMatchObject({ ok: false, code: 'INVALID_SNAPSHOT_JSON' });

    const jsUrlSnap = makeSnapshot('javascript:alert(1)');
    expect(parseImportedWorkspaceBundle(JSON.stringify(jsUrlSnap))).toMatchObject({
      ok: false,
      code: 'UNSAFE_SNAPSHOT_URL',
    });

    const vbsSnap = makeSnapshot('vbscript:msgbox(1)');
    expect(parseImportedWorkspaceBundle(JSON.stringify(vbsSnap))).toMatchObject({
      ok: false,
      code: 'UNSAFE_SNAPSHOT_URL',
    });

    // Depth > MAX_IMPORT_DEPTH
    let deepNode: Record<string, unknown> = {
      nodeId: 'leaf',
      kind: 'tab',
      title: 'Leaf',
      rawUrl: 'https://example.com',
      normalizedUrl: 'https://example.com',
      collapsed: false,
      children: [],
    };
    for (let i = 0; i < MAX_IMPORT_DEPTH + 2; i++) {
      deepNode = {
        nodeId: `f-${i}`,
        kind: 'folder',
        title: `F${i}`,
        collapsed: false,
        children: [deepNode],
      };
    }
    const deepSnap = {
      version: 1,
      savedAt: 1,
      collapsedNodeIds: [],
      windows: [{ pinnedUrls: [], groups: [], ungrouped: [deepNode] }],
    };
    expect(parseImportedWorkspaceBundle(JSON.stringify(deepSnap))).toMatchObject({
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
    });

    // Total nodes > MAX_IMPORT_NODES
    const manyNodes = Array.from({ length: MAX_IMPORT_NODES + 1 }, (_, i) => ({
      nodeId: `t-${i}`,
      kind: 'tab',
      title: `T${i}`,
      rawUrl: 'https://example.com',
      normalizedUrl: 'https://example.com',
      collapsed: false,
      children: [],
    }));
    const manySnap = {
      version: 1,
      savedAt: 1,
      collapsedNodeIds: [],
      windows: [{ pinnedUrls: [], groups: [], ungrouped: manyNodes }],
    };
    expect(parseImportedWorkspaceBundle(JSON.stringify(manySnap))).toMatchObject({
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
    });
  });

  it('rejects data: URLs, control-char obfuscated unsafe schemes, ultra-deep JSON without stack overflow, oversized pinned/collapsed arrays, and spoofed scrubbedQueryParams', () => {
    for (const unsafe of [
      'data:text/html,<script>alert(1)</script>',
      'java\tscript:alert(1)',
      'da\rta:text/html,hi',
      'vb\nscript:msgbox(1)',
    ]) {
      expect(parseImportedWorkspaceBundle(JSON.stringify(makeSnapshot(unsafe)))).toMatchObject({
        ok: false,
        code: 'UNSAFE_SNAPSHOT_URL',
      });
    }

    const pinnedUnsafe = makeSnapshot('https://example.com');
    pinnedUnsafe.windows[0]!.pinnedUrls = ['java\nscript:alert(1)'];
    expect(parseImportedWorkspaceBundle(JSON.stringify(pinnedUnsafe))).toMatchObject({
      ok: false,
      code: 'UNSAFE_SNAPSHOT_URL',
    });

    // 2,000-level nested folder JSON (built iteratively, well under 5 MB) must fail cleanly without stack overflow
    const ultraDeepJson =
      '{"version":1,"savedAt":1,"collapsedNodeIds":[],"windows":[{"pinnedUrls":[],"groups":[],"ungrouped":[' +
      '{"nodeId":"f","kind":"folder","title":"F","collapsed":false,"children":['.repeat(2000) +
      '{"nodeId":"leaf","kind":"tab","title":"Leaf","rawUrl":"https://example.com","normalizedUrl":"https://example.com","collapsed":false,"children":[]}' +
      ']}'.repeat(2000) +
      ']}]}';
    expect(parseImportedWorkspaceBundle(ultraDeepJson)).toMatchObject({
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
    });

    // Oversized collapsedNodeIds and pinnedUrls must count against MAX_IMPORT_NODES
    const manyCollapsed = makeSnapshot('https://example.com');
    manyCollapsed.collapsedNodeIds = Array.from({ length: MAX_IMPORT_NODES + 1 }, (_, i) => `c-${i}`);
    expect(parseImportedWorkspaceBundle(JSON.stringify(manyCollapsed))).toMatchObject({
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
    });

    const manyPinned = makeSnapshot('https://example.com');
    manyPinned.windows[0]!.pinnedUrls = Array.from(
      { length: MAX_IMPORT_NODES + 1 },
      () => 'https://example.com',
    );
    expect(parseImportedWorkspaceBundle(JSON.stringify(manyPinned))).toMatchObject({
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
    });

    // Spoofed scrubbedQueryParams: true with dirty URLs must be demoted to false
    const spoofedBundle = {
      ...buildExportWorkspaceBundle({
        snapshot: makeSnapshot('https://example.com/p?token=secret'),
        scrubQueryParams: false,
        exportedAt: 1700000001000,
      }),
      scrubbedQueryParams: true,
    };
    const spoofedRes = parseImportedWorkspaceBundle(JSON.stringify(spoofedBundle), {
      scrubQueryParams: false,
    });
    expect(spoofedRes.ok).toBe(true);
    if (spoofedRes.ok) {
      expect(spoofedRes.scrubbedQueryParams).toBe(false);
    }

    const spoofedHash = {
      ...buildExportWorkspaceBundle({
        snapshot: makeSnapshot('https://example.com/p#frag'),
        scrubQueryParams: false,
        exportedAt: 1700000001000,
      }),
      scrubbedQueryParams: true,
    };
    const spoofedHashRes = parseImportedWorkspaceBundle(JSON.stringify(spoofedHash), {
      scrubQueryParams: false,
    });
    expect(spoofedHashRes.ok).toBe(true);
    if (spoofedHashRes.ok) {
      expect(spoofedHashRes.scrubbedQueryParams).toBe(false);
    }

    // Genuinely clean bundle keeps scrubbedQueryParams: true
    const cleanBundle = buildExportWorkspaceBundle({
      snapshot: makeSnapshot('https://example.com/p'),
      scrubQueryParams: true,
      exportedAt: 1700000001000,
    });
    const cleanRes = parseImportedWorkspaceBundle(JSON.stringify(cleanBundle), {
      scrubQueryParams: false,
    });
    expect(cleanRes.ok).toBe(true);
    if (cleanRes.ok) {
      expect(cleanRes.scrubbedQueryParams).toBe(true);
    }

    // Hybrid bundle + bare payload must not bypass precheckRawSnapshotBounds into bare schema fallback
    const hybridDeepJson =
      '{"format":"nested-tabs-snapshot","version":1,"exportedAt":"bad","snapshot":{"version":1,"savedAt":1,"collapsedNodeIds":[],"windows":[]},"windows":[{"pinnedUrls":[],"groups":[],"ungrouped":[' +
      '{"nodeId":"f","kind":"folder","title":"F","collapsed":false,"children":['.repeat(2000) +
      '{"nodeId":"leaf","kind":"tab","title":"Leaf","rawUrl":"https://example.com","normalizedUrl":"https://example.com","collapsed":false,"children":[]}' +
      ']}'.repeat(2000) +
      ']}]}';
    expect(parseImportedWorkspaceBundle(hybridDeepJson)).toMatchObject({
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
    });
  });
});
