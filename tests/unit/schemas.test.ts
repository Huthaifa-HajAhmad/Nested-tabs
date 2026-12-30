import { describe, expect, it } from 'vitest';
import {
  parseClientMessage,
  parseServerMessage,
  PORT_NAME,
} from '../../src/core/protocol';
import { DEFAULT_PREFERENCES, mergePreferences, parseGroupingRules } from '../../src/core/schemas';

describe('mergePreferences', () => {
  it('returns default preferences for null or non-object input', () => {
    expect(mergePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(mergePreferences(undefined)).toEqual(DEFAULT_PREFERENCES);
    expect(mergePreferences('invalid')).toEqual(DEFAULT_PREFERENCES);
  });

  it('deep-merges missing nested keys across appearance, behavior, and focus', () => {
    const merged = mergePreferences({
      appearance: { density: 'comfortable', theme: 'light' },
      behavior: {},
      focus: { enabled: true },
    });

    expect(merged).toEqual({
      appearance: {
        density: 'comfortable',
        showConnectors: true,
        rowActions: 'hover',
        activeRowStyle: 'pill',
        theme: 'light',
      },
      behavior: {
        closeParentPolicy: 'promote',
        nestUnderOpener: true,
        groupNewTabs: false,
      },
      focus: {
        enabled: true,
        keepOpenGroupIds: [],
      },
      grouping: {
        mode: 'assisted',
        autoThreshold: 75,
        minMargin: 20,
        suggestThreshold: 45,
        settleDebounceMs: 750,
        rulePromotionPrompts: true,
      },
      lifecycle: {
        idleDiscardEnabled: false,
        idleDiscardMinutes: 30,
        showDuplicateBadges: true,
      },
      snapshots: {
        scheduleEnabled: true,
        intervalHours: 24,
      },
    });
  });

  it('falls back to field defaults when enum values or field types are invalid', () => {
    const merged = mergePreferences({
      appearance: {
        density: 'giant',
        showConnectors: 'yes',
        rowActions: 'always',
        activeRowStyle: 'glow',
        theme: 'sepia',
      },
      behavior: {
        closeParentPolicy: 'delete-all',
        nestUnderOpener: 'yes',
      },
      focus: {
        enabled: 'true',
        keepOpenGroupIds: ['g-1', 42, 'g-2'],
      },
      grouping: {
        mode: 'bogus',
        autoThreshold: 200,
        minMargin: 1,
        suggestThreshold: 90,
        settleDebounceMs: 50,
        rulePromotionPrompts: 'yes',
      },
      lifecycle: {
        idleDiscardEnabled: 'yes',
        idleDiscardMinutes: 999,
        showDuplicateBadges: 123,
      },
    });

    expect(merged).toEqual({
      appearance: {
        density: 'compact',
        showConnectors: true,
        rowActions: 'always',
        activeRowStyle: 'pill',
        theme: 'auto',
      },
      behavior: {
        closeParentPolicy: 'promote',
        nestUnderOpener: true,
        groupNewTabs: false,
      },
      focus: {
        enabled: false,
        keepOpenGroupIds: ['g-1', 'g-2'],
      },
      grouping: {
        mode: 'assisted',
        autoThreshold: 75,
        minMargin: 20,
        suggestThreshold: 45,
        settleDebounceMs: 750,
        rulePromotionPrompts: true,
      },
      lifecycle: {
        idleDiscardEnabled: false,
        idleDiscardMinutes: 30,
        showDuplicateBadges: true,
      },
      snapshots: {
        scheduleEnabled: true,
        intervalHours: 24,
      },
    });

    const clamped = mergePreferences({
      grouping: {
        mode: 'auto',
        autoThreshold: 55,
        minMargin: 15,
        suggestThreshold: 70,
        settleDebounceMs: 250,
        rulePromotionPrompts: false,
      },
      lifecycle: {
        idleDiscardEnabled: true,
        idleDiscardMinutes: 15,
        showDuplicateBadges: false,
      },
    });
    expect(clamped.grouping).toEqual({
      mode: 'auto',
      autoThreshold: 55,
      minMargin: 15,
      suggestThreshold: 55,
      settleDebounceMs: 250,
      rulePromotionPrompts: false,
    });
    expect(clamped.lifecycle).toEqual({
      idleDiscardEnabled: true,
      idleDiscardMinutes: 15,
      showDuplicateBadges: false,
    });
  });

  it('does not mutate DEFAULT_PREFERENCES when returning merged objects', () => {
    const merged = mergePreferences({ focus: { keepOpenGroupIds: ['group-1'] } });
    merged.focus.keepOpenGroupIds.push('group-2');
    expect(DEFAULT_PREFERENCES.focus.keepOpenGroupIds).toEqual([]);
  });
});

describe('protocol parsing', () => {
  it('exports the expected port name', () => {
    expect(PORT_NAME).toBe('nested-tabs-ui');
  });

  it('parses valid client subscribe and command messages', () => {
    expect(parseClientMessage({ type: 'subscribe', lastKnownRevision: 4 })).toEqual({
      type: 'subscribe',
      lastKnownRevision: 4,
    });

    const commands = [
      { type: 'activateTab', tabId: 10, windowId: 1 },
      { type: 'toggleMuteTab', tabId: 10 },
      { type: 'closeTab', tabId: 10 },
      { type: 'toggleChromeGroupCollapse', groupId: 7, collapsed: true },
      { type: 'toggleNodeCollapse', nodeId: 'node-1', collapsed: false },
      { type: 'updatePreferences', patch: { appearance: { density: 'ultra' } } },
      { type: 'resync' },
      { type: 'createFolder', windowId: 1, parentId: 'g-res', title: 'Reading' },
      { type: 'renameFolder', nodeId: 'f-1', title: 'Renamed' },
      { type: 'deleteFolder', nodeId: 'f-1' },
      { type: 'indentNode', nodeId: 't-2' },
      { type: 'outdentNode', nodeId: 't-2' },
      { type: 'moveNodeToParent', nodeId: 't-2', targetParentId: 'f-1', targetIndex: 0 },
      { type: 'moveNodeToParent', nodeId: 't-2', targetParentId: null },
      { type: 'closeSubtree', nodeId: 'f-1' },
      { type: 'restoreRecoverySnapshot', snapshotId: 'snap-1' },
      { type: 'dismissRecoverySnapshot', snapshotId: 'snap-1' },
      { type: 'toggleGroupKeepOpen', groupNodeId: 'g-1', keepOpen: true },
      { type: 'applyFocusMode', windowId: 1 },
      { type: 'setWindowGroupsCollapsed', windowId: 1, collapsed: true },
      { type: 'createTabInNewGroup', windowId: 1, title: 'Sprint 14', color: 'purple', active: true },
      {
        type: 'addGroupingRule',
        pattern: 'github.com/acme/*',
        groupTitle: 'Dev',
        folderTitle: 'PRs',
        color: 'blue',
        priority: 1,
        enabled: true,
      },
      {
        type: 'updateGroupingRule',
        ruleId: 'r-1',
        patch: { enabled: false, folderTitle: null },
      },
      { type: 'deleteGroupingRule', ruleId: 'r-1' },
      { type: 'reorderGroupingRules', orderedRuleIds: ['r-2', 'r-1'] },
      { type: 'applyGroupingRules', windowId: 1, scope: 'ungrouped' },
    ];

    commands.forEach((payload, i) => {
      const parsed = parseClientMessage({
        type: 'command',
        commandId: `cmd-${i}`,
        payload,
      });
      expect(parsed).toEqual({
        type: 'command',
        commandId: `cmd-${i}`,
        payload,
      });
    });
  });

  it('rejects malformed client messages safely', () => {
    expect(parseClientMessage(null)).toBeNull();
    expect(parseClientMessage({ type: 'unknown' })).toBeNull();
    expect(parseClientMessage({ type: 'subscribe', lastKnownRevision: '4' })).toBeNull();
    expect(
      parseClientMessage({
        type: 'command',
        commandId: 'c1',
        payload: { type: 'activateTab', tabId: 'not-a-number', windowId: 1 },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: 'command',
        commandId: 'c2',
        payload: { type: 'updatePreferences', patch: { appearance: { density: 'huge' } } },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: 'command',
        commandId: 'c3',
        payload: { type: 'createFolder', windowId: '1' },
      }),
    ).toBeNull();
    expect(
      parseClientMessage({
        type: 'command',
        commandId: 'c4',
        payload: { type: 'moveNodeToParent', nodeId: 't-1', targetParentId: 42 },
      }),
    ).toBeNull();
  });

  it('parses valid server snapshot, patch, and ack messages', () => {
    const sampleWindow = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [],
      ungrouped: [],
    };
    const state = {
      revision: 3,
      windows: [sampleWindow],
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 1700000000000,
      recoverySnapshots: [
        {
          id: 'snap-1',
          createdAt: 1700000000000,
          reason: 'ambiguous_restart' as const,
          windowCount: 1,
          tabCount: 4,
          folderCount: 2,
        },
      ],
    };

    expect(parseServerMessage({ type: 'snapshot', state })).toEqual({
      type: 'snapshot',
      state,
    });
    expect(
      parseServerMessage({
        type: 'patch',
        baseRevision: 2,
        revision: 3,
        windows: [sampleWindow],
        preferences: DEFAULT_PREFERENCES,
        lastUpdatedAt: 1700000000000,
      }),
    ).toEqual({
      type: 'patch',
      baseRevision: 2,
      revision: 3,
      windows: [sampleWindow],
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 1700000000000,
    });
    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'cmd-1',
        ok: false,
        revision: 3,
        error: { code: 'SHARED_GROUP', message: 'Cannot modify shared group' },
      }),
    ).toEqual({
      type: 'ack',
      commandId: 'cmd-1',
      ok: false,
      revision: 3,
      error: { code: 'SHARED_GROUP', message: 'Cannot modify shared group' },
    });
  });

  it('rejects malformed server messages safely', () => {
    expect(parseServerMessage({ type: 'snapshot' })).toBeNull();
    expect(parseServerMessage({ type: 'patch', baseRevision: 1 })).toBeNull();
    expect(parseServerMessage({ type: 'ack', commandId: 123, ok: true, revision: 1 })).toBeNull();
  });

  it('parses groupingRules on snapshot/patch, affectedCount on ack, and filters invalid stored rules', () => {
    const validRule = {
      id: 'rule-1',
      pattern: 'github.com/acme/*',
      groupTitle: 'Dev',
      folderTitle: 'Repos',
      color: 'blue' as const,
      priority: 1,
      enabled: true,
    };
    const parsedRules = parseGroupingRules([
      validRule,
      { id: 123, pattern: 'bad' },
      { id: 'r2', pattern: 'ok.com/*', groupTitle: 'OK', color: 'neon', priority: 2, enabled: true },
    ]);
    expect(parsedRules).toEqual([validRule]);

    const sampleWindow = {
      windowId: 1,
      focused: true,
      pinnedTabs: [],
      groups: [],
      ungrouped: [],
    };
    expect(
      parseServerMessage({
        type: 'patch',
        baseRevision: 1,
        revision: 2,
        windows: [sampleWindow],
        preferences: DEFAULT_PREFERENCES,
        lastUpdatedAt: 1700000000000,
        groupingRules: [validRule],
      }),
    ).toMatchObject({ type: 'patch', groupingRules: [validRule] });

    expect(
      parseServerMessage({
        type: 'ack',
        commandId: 'cmd-apply',
        ok: true,
        revision: 3,
        affectedCount: 4,
        exportedJson: '{}',
        snapshotId: 'snap-99',
      }),
    ).toMatchObject({ type: 'ack', affectedCount: 4, exportedJson: '{}', snapshotId: 'snap-99' });

    const snapCommands = [
      { type: 'createManualSnapshot', label: 'Sprint Backup', scrubQueryParams: true },
      { type: 'exportSnapshotJson', snapshotId: 'snap-1', scrubQueryParams: true, includeRules: true },
      { type: 'importSnapshotJson', json: '{}', label: 'Imported', scrubQueryParams: true, importRules: true },
    ];
    snapCommands.forEach((payload, i) => {
      expect(
        parseClientMessage({ type: 'command', commandId: `sc-${i}`, payload }),
      ).toEqual({ type: 'command', commandId: `sc-${i}`, payload });
    });

    const importedState = {
      revision: 1,
      windows: [sampleWindow],
      preferences: DEFAULT_PREFERENCES,
      lastUpdatedAt: 1,
      recoverySnapshots: [
        {
          id: 'imp-1',
          createdAt: 1,
          reason: 'imported' as const,
          label: 'Backup',
          scrubbedQueryParams: true,
          windowCount: 1,
          tabCount: 2,
          folderCount: 1,
        },
      ],
    };
    expect(parseServerMessage({ type: 'snapshot', state: importedState })).toEqual({
      type: 'snapshot',
      state: importedState,
    });

    // v1.1 Assisted Grouping commands & suggestions payload
    const sugCommands = [
      { type: 'acceptSuggestion', suggestionId: 'sug-1' },
      { type: 'dismissSuggestion', suggestionId: 'sug-1' },
      { type: 'dismissAllSuggestions', windowId: 1 },
    ];
    sugCommands.forEach((payload, i) => {
      expect(
        parseClientMessage({ type: 'command', commandId: `sg-${i}`, payload }),
      ).toEqual({ type: 'command', commandId: `sg-${i}`, payload });
    });

    const withSugState = {
      ...importedState,
      suggestions: [
        {
          id: 'sug-1',
          windowId: 1,
          tabNodeId: 't-9',
          tabId: 9,
          tabTitle: 'Issue #51',
          tabUrl: 'https://github.com/acme/nested-tabs/issues/51',
          targetGroupNodeId: 'g-1',
          targetGroupTitle: 'Development',
          targetGroupColor: 'blue' as const,
          score: 86,
          runnerUpScore: 18,
          margin: 68,
          band: 'would-auto' as const,
          reasons: ['Same repo acme/nested-tabs'],
          signals: [{ id: 'workspace' as const, label: 'Structured Workspace', points: 35, max: 35 }],
          dismissKey: 't-9|https://github.com/acme/nested-tabs/issues/51|grp:g-1',
        },
      ],
    };
    expect(parseServerMessage({ type: 'snapshot', state: withSugState })).toEqual({
      type: 'snapshot',
      state: withSugState,
    });

    // Cross-field check: snapshot with suggestThreshold > autoThreshold must be rejected
    const invalidGroupingState = {
      ...withSugState,
      preferences: {
        ...DEFAULT_PREFERENCES,
        grouping: {
          mode: 'assisted' as const,
          autoThreshold: 55,
          minMargin: 20,
          suggestThreshold: 70,
        },
      },
    };
    expect(parseServerMessage({ type: 'snapshot', state: invalidGroupingState })).toBeNull();

    // Partial client updatePreferences patch with autoThreshold alone remains valid
    expect(
      parseClientMessage({
        type: 'command',
        commandId: 'gp-1',
        payload: { type: 'updatePreferences', patch: { grouping: { autoThreshold: 55 } } },
      }),
    ).toEqual({
      type: 'command',
      commandId: 'gp-1',
      payload: { type: 'updatePreferences', patch: { grouping: { autoThreshold: 55 } } },
    });

    // v1.2 commands & simulation ack
    const v12Commands = [
      { type: 'simulateUrlDecision', url: 'https://github.com/acme/repo/issues/1', windowId: 1, openerTabId: 2 },
      { type: 'promoteAffinityToRule', promotionId: 'promo-1' },
      { type: 'dismissRulePromotion', promotionId: 'promo-1' },
      { type: 'toggleTabManualLock', nodeId: 't-1', locked: true },
      { type: 'discardIdleTabs', windowId: 1 },
      { type: 'closeDuplicateTabs', windowId: 1 },
    ];
    v12Commands.forEach((payload, i) => {
      expect(
        parseClientMessage({ type: 'command', commandId: `v12-${i}`, payload }),
      ).toEqual({ type: 'command', commandId: `v12-${i}`, payload });
    });

    const simAck = {
      type: 'ack' as const,
      commandId: 'sim-1',
      ok: true,
      revision: 3,
      simulation: {
        url: 'https://github.com/acme/repo/issues/1',
        verdict: 'auto-assign' as const,
        targetGroupNodeId: 'grp-dev',
        targetGroupTitle: 'Dev',
        score: 86,
        runnerUpScore: 10,
        margin: 76,
        reasons: ['Same repo github.com/acme/repo'],
        signals: [{ id: 'affinity' as const, label: 'Feedback Affinity', points: 8, max: 10 }],
      },
    };
    expect(parseServerMessage(simAck)).toEqual(simAck);
  });
});
