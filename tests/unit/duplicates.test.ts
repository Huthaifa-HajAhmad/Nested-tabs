import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  canonicalizeDuplicateUrl,
  computeDuplicateBadgeCountByNodeId,
  countWindowExtraDuplicates,
  planSafeDuplicateTabClosures,
} from '../../src/core/duplicates';
import type { TabNode, WindowTreeSnapshot } from '../../src/core/types';

function tab(id: number, title: string, url: string, overrides?: Partial<TabNode>): TabNode {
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

describe('v1.2 canonical duplicate URL detection and safe closure planner', () => {
  it('canonicalizes tracking params, hashes, credentials, default ports, and query param order while skipping protected/transit URLs', () => {
    const a = canonicalizeDuplicateUrl(
      'https://user:pw@example.com:443/docs/guide/?utm_source=mail&b=2&fbclid=xyz&a=1#top',
    );
    const b = canonicalizeDuplicateUrl(
      'https://example.com/docs/guide?a=1&gclid=999&b=2&mc_cid=1&mc_eid=2&msclkid=3#bottom',
    );
    expect(a).toBe('https://example.com/docs/guide?a=1&b=2');
    expect(b).toBe(a);
    expect(canonicalizeDuplicateUrl('http://example.com:80/CasePath/')).toBe(
      'http://example.com/CasePath',
    );
    // Code-unit sorting puts uppercase 'Z' before lowercase 'a' deterministically across locales
    expect(canonicalizeDuplicateUrl('https://example.com/sort?a=1&Z=2')).toBe(
      'https://example.com/sort?Z=2&a=1',
    );

    for (const ignored of [
      'about:blank',
      'chrome://extensions',
      'chrome-extension://abc/popup.html',
      'not a url',
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=1',
    ]) {
      expect(canonicalizeDuplicateUrl(ignored)).toBeNull();
    }
  });

  it('produces identical canonical keys across tracking param permutations and hashes under fast-check (100 runs)', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        (v1, v2, hash) => {
          const u1 = `https://example.com/item?b=${v2}&utm_source=a&a=${v1}&fbclid=${hash}#${hash}`;
          const u2 = `https://example.com/item?a=${v1}&gclid=${v1}&b=${v2}&utm_medium=b#other`;
          expect(canonicalizeDuplicateUrl(u1)).toBe(canonicalizeDuplicateUrl(u2));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('counts duplicates across pinned/grouped/ungrouped and never plans closure of protected tabs', () => {
    const win: WindowTreeSnapshot = {
      windowId: 1,
      focused: true,
      pinnedTabs: [
        {
          nodeId: 'p-1',
          tabId: 1,
          title: 'Pinned Guide',
          url: 'https://example.com/guide?utm_source=pin',
          active: false,
          audible: false,
          muted: false,
          discarded: false,
        },
      ],
      groups: [
        {
          nodeId: 'g-1',
          kind: 'group',
          chromeGroupId: 10,
          title: 'Docs',
          color: 'blue',
          collapsed: false,
          shared: false,
          children: [
            tab(2, 'Grouped Guide', 'https://example.com/guide#sec'),
            tab(3, 'Active Split', 'https://example.com/split?a=1', { active: true }),
            tab(4, 'Audible Dup', 'https://example.com/split?a=1', { audible: true }),
            tab(5, 'Split Dup', 'https://example.com/split?a=1', { splitViewId: 9 }),
            tab(6, 'Safe Split Dup', 'https://example.com/split?a=1'),
          ],
        },
        {
          nodeId: 'g-shared',
          kind: 'group',
          chromeGroupId: 20,
          title: 'Shared Docs',
          color: 'purple',
          collapsed: false,
          shared: true,
          children: [
            tab(7, 'Shared Guide', 'https://example.com/guide?utm_campaign=team'),
          ],
        },
      ],
      ungrouped: [
        tab(8, 'Loose Guide 1', 'https://example.com/guide?utm_medium=chat'),
        tab(9, 'Loose Unique', 'https://example.com/unique'),
      ],
    };

    const counts = computeDuplicateBadgeCountByNodeId(win);
    expect(counts.get('p-1')).toBe(4);
    expect(counts.get('t-2')).toBe(4);
    expect(counts.get('t-7')).toBe(4);
    expect(counts.get('t-8')).toBe(4);
    expect(counts.get('t-3')).toBe(4);
    expect(counts.get('t-9')).toBeUndefined();
    expect(countWindowExtraDuplicates(win)).toBe(6);

    const toClose = planSafeDuplicateTabClosures(win);
    // Keep pinned(1) for guide -> close grouped(2) and ungrouped(8), NEVER shared(7)
    // Keep active(3) for split -> close safe(6), NEVER audible(4) or splitViewId(5)
    expect(toClose.sort((x, y) => x - y)).toEqual([2, 6, 8]);
  });
});
