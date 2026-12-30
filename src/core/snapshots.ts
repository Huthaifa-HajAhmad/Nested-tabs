import * as v from 'valibot';
import {
  PersistedWorkspaceSnapshotSchema,
  type PersistedNodeRecord,
  type PersistedWorkspaceSnapshot,
} from './recovery';
import { GroupingRuleSchema } from './schemas';
import type { GroupingRule, Preferences } from './types';

const SNAPSHOT_BUNDLE_FORMAT = 'nested-tabs-snapshot';
const SNAPSHOT_BUNDLE_VERSION = 1;
export const MAX_IMPORT_JSON_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_NODES = 5_000;
export const MAX_IMPORT_DEPTH = 32;
export const MAX_GROUPING_RULES = 200;

export interface ExportedWorkspaceBundle {
  format: typeof SNAPSHOT_BUNDLE_FORMAT;
  version: typeof SNAPSHOT_BUNDLE_VERSION;
  exportedAt: number;
  label?: string;
  scrubbedQueryParams: boolean;
  snapshot: PersistedWorkspaceSnapshot;
  groupingRules: GroupingRule[];
  preferences?: Record<string, unknown>;
}

const ExportedWorkspaceBundleSchema = v.object({
  format: v.literal(SNAPSHOT_BUNDLE_FORMAT),
  version: v.literal(SNAPSHOT_BUNDLE_VERSION),
  exportedAt: v.number(),
  label: v.exactOptional(v.string()),
  scrubbedQueryParams: v.exactOptional(v.boolean()),
  snapshot: PersistedWorkspaceSnapshotSchema,
  groupingRules: v.exactOptional(v.array(GroupingRuleSchema)),
  // Checked field by field on import, so one unknown setting does not reject the whole file.
  preferences: v.exactOptional(v.record(v.string(), v.unknown())),
});

export type ImportSnapshotParseResult =
  | {
      ok: true;
      snapshot: PersistedWorkspaceSnapshot;
      groupingRules: GroupingRule[];
      label?: string;
      scrubbedQueryParams: boolean;
      preferences?: Record<string, unknown>;
    }
  | {
      ok: false;
      code: 'INVALID_SNAPSHOT_JSON' | 'UNSAFE_SNAPSHOT_URL';
      message: string;
    };

export function scrubUrlForExport(rawUrl: string, scrubQueryParams: boolean): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.username = '';
    parsed.password = '';
    if (scrubQueryParams) {
      parsed.search = '';
      parsed.hash = '';
    }
    return parsed.toString();
  } catch {
    const noCreds = trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, '$1');
    return scrubQueryParams ? (noCreds.split(/[?#]/)[0] ?? noCreds) : noCreds;
  }
}

function scrubNodes(nodes: PersistedNodeRecord[], scrubQueryParams: boolean): PersistedNodeRecord[] {
  return nodes.map((node) => {
    if (node.kind === 'folder') {
      return {
        ...node,
        children: scrubNodes(node.children, scrubQueryParams),
      };
    }
    return {
      ...node,
      rawUrl: scrubUrlForExport(node.rawUrl, scrubQueryParams),
      normalizedUrl: scrubUrlForExport(node.normalizedUrl, scrubQueryParams),
      children: scrubNodes(node.children, scrubQueryParams),
    };
  });
}

export function scrubSnapshotUrls(
  snapshot: PersistedWorkspaceSnapshot,
  scrubQueryParams: boolean,
): PersistedWorkspaceSnapshot {
  return {
    ...snapshot,
    collapsedNodeIds: [...snapshot.collapsedNodeIds],
    windows: snapshot.windows.map((win) => ({
      ...win,
      pinnedUrls: win.pinnedUrls.map((u) => scrubUrlForExport(u, scrubQueryParams)),
      groups: win.groups.map((g) => ({
        ...g,
        children: scrubNodes(g.children, scrubQueryParams),
      })),
      ungrouped: scrubNodes(win.ungrouped, scrubQueryParams),
    })),
  };
}

/** Group IDs exist only in this browser, so the keep-open list cannot move to another one. */
function portablePreferences(preferences: Record<string, unknown>): Record<string, unknown> {
  return { ...preferences, focus: { ...Object(preferences.focus), keepOpenGroupIds: undefined } };
}

export function buildExportWorkspaceBundle(input: {
  snapshot: PersistedWorkspaceSnapshot;
  groupingRules?: GroupingRule[];
  preferences?: Preferences;
  label?: string;
  scrubQueryParams: boolean;
  exportedAt: number;
}): ExportedWorkspaceBundle {
  const cleanLabel = input.label?.trim();
  return {
    format: SNAPSHOT_BUNDLE_FORMAT,
    version: SNAPSHOT_BUNDLE_VERSION,
    exportedAt: input.exportedAt,
    ...(cleanLabel ? { label: cleanLabel } : {}),
    scrubbedQueryParams: input.scrubQueryParams,
    snapshot: scrubSnapshotUrls(input.snapshot, input.scrubQueryParams),
    groupingRules: (input.groupingRules ?? []).slice(0, MAX_GROUPING_RULES).map((r) => ({ ...r })),
    ...(input.preferences ? { preferences: portablePreferences({ ...input.preferences }) } : {}),
  };
}

function isUnsafeUrlScheme(rawUrl: string): boolean {
  // eslint-disable-next-line no-control-regex -- intentionally strips ASCII control chars to block obfuscated schemes
  const collapsed = rawUrl.replace(/[\u0000-\u0020]+/g, '');
  if (!collapsed) return false;
  if (/^(?:javascript|vbscript|data):/i.test(collapsed)) return true;
  try {
    const proto = new URL(rawUrl.trim()).protocol.toLowerCase();
    return proto === 'javascript:' || proto === 'vbscript:' || proto === 'data:';
  } catch {
    return false;
  }
}

function urlIsCleanOfSecrets(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (trimmed.includes('?') || trimmed.includes('#')) return false;
  try {
    const parsed = new URL(trimmed);
    return !parsed.username && !parsed.password;
  } catch {
    return !/^[a-z][a-z0-9+.-]*:\/\/[^/?#@]*@/i.test(trimmed);
  }
}

function isSnapshotActuallyScrubbed(snapshot: PersistedWorkspaceSnapshot): boolean {
  const stack: PersistedNodeRecord[][] = [];
  for (const win of snapshot.windows) {
    for (const pinned of win.pinnedUrls) {
      if (!urlIsCleanOfSecrets(pinned)) return false;
    }
    for (const grp of win.groups) {
      if (grp.children.length > 0) stack.push(grp.children);
    }
    if (win.ungrouped.length > 0) stack.push(win.ungrouped);
  }
  while (stack.length > 0) {
    const list = stack.pop()!;
    for (const node of list) {
      if (node.kind === 'tab') {
        if (!urlIsCleanOfSecrets(node.rawUrl) || !urlIsCleanOfSecrets(node.normalizedUrl)) {
          return false;
        }
      }
      if (node.children.length > 0) stack.push(node.children);
    }
  }
  return true;
}

function precheckRawSnapshotBounds(
  parsedRaw: unknown,
): { ok: true } | { ok: false; code: 'INVALID_SNAPSHOT_JSON'; message: string } {
  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
      message: 'Snapshot payload must be a JSON object.',
    };
  }
  const rawObj = parsedRaw as Record<string, unknown>;
  const rawSnap =
    rawObj.format === SNAPSHOT_BUNDLE_FORMAT &&
    rawObj.snapshot &&
    typeof rawObj.snapshot === 'object' &&
    !Array.isArray(rawObj.snapshot)
      ? (rawObj.snapshot as Record<string, unknown>)
      : rawObj;

  if (Array.isArray(rawSnap.collapsedNodeIds) && rawSnap.collapsedNodeIds.length > MAX_IMPORT_NODES) {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
      message: `Snapshot exceeds maximum node count (${MAX_IMPORT_NODES}).`,
    };
  }

  if (Array.isArray(rawSnap.windows)) {
    let nodeCount = 0;
    const stack: Array<{ list: unknown[]; depth: number }> = [];
    for (const winRaw of rawSnap.windows) {
      if (!winRaw || typeof winRaw !== 'object' || Array.isArray(winRaw)) continue;
      const winObj = winRaw as Record<string, unknown>;
      if (Array.isArray(winObj.pinnedUrls)) {
        nodeCount += winObj.pinnedUrls.length;
        if (nodeCount > MAX_IMPORT_NODES) {
          return {
            ok: false,
            code: 'INVALID_SNAPSHOT_JSON',
            message: `Snapshot exceeds maximum node count (${MAX_IMPORT_NODES}).`,
          };
        }
      }
      if (Array.isArray(winObj.groups)) {
        for (const grpRaw of winObj.groups) {
          if (!grpRaw || typeof grpRaw !== 'object' || Array.isArray(grpRaw)) continue;
          const grpObj = grpRaw as Record<string, unknown>;
          if (Array.isArray(grpObj.children) && grpObj.children.length > 0) {
            stack.push({ list: grpObj.children, depth: 1 });
          }
        }
      }
      if (Array.isArray(winObj.ungrouped) && winObj.ungrouped.length > 0) {
        stack.push({ list: winObj.ungrouped, depth: 1 });
      }
    }

    while (stack.length > 0) {
      const frame = stack.pop()!;
      if (frame.depth > MAX_IMPORT_DEPTH) {
        return {
          ok: false,
          code: 'INVALID_SNAPSHOT_JSON',
          message: `Snapshot nesting exceeds maximum depth (${MAX_IMPORT_DEPTH}).`,
        };
      }
      for (const item of frame.list) {
        nodeCount += 1;
        if (nodeCount > MAX_IMPORT_NODES) {
          return {
            ok: false,
            code: 'INVALID_SNAPSHOT_JSON',
            message: `Snapshot exceeds maximum node count (${MAX_IMPORT_NODES}).`,
          };
        }
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const children = (item as Record<string, unknown>).children;
          if (Array.isArray(children) && children.length > 0) {
            if (frame.depth + 1 > MAX_IMPORT_DEPTH) {
              return {
                ok: false,
                code: 'INVALID_SNAPSHOT_JSON',
                message: `Snapshot nesting exceeds maximum depth (${MAX_IMPORT_DEPTH}).`,
              };
            }
            stack.push({ list: children, depth: frame.depth + 1 });
          }
        }
      }
    }
  }

  return { ok: true };
}

function validateSnapshotTree(
  snapshot: PersistedWorkspaceSnapshot,
): { ok: true } | { ok: false; code: 'INVALID_SNAPSHOT_JSON' | 'UNSAFE_SNAPSHOT_URL'; message: string } {
  let nodeCount = 0;

  const checkNodes = (
    nodes: PersistedNodeRecord[],
    depth: number,
  ): { ok: true } | { ok: false; code: 'INVALID_SNAPSHOT_JSON' | 'UNSAFE_SNAPSHOT_URL'; message: string } => {
    if (depth > MAX_IMPORT_DEPTH) {
      return {
        ok: false,
        code: 'INVALID_SNAPSHOT_JSON',
        message: `Snapshot nesting exceeds maximum depth (${MAX_IMPORT_DEPTH}).`,
      };
    }
    for (const node of nodes) {
      nodeCount += 1;
      if (nodeCount > MAX_IMPORT_NODES) {
        return {
          ok: false,
          code: 'INVALID_SNAPSHOT_JSON',
          message: `Snapshot exceeds maximum node count (${MAX_IMPORT_NODES}).`,
        };
      }
      if (node.kind === 'tab') {
        if (isUnsafeUrlScheme(node.rawUrl) || isUnsafeUrlScheme(node.normalizedUrl)) {
          return {
            ok: false,
            code: 'UNSAFE_SNAPSHOT_URL',
            message: 'Snapshot contains a disallowed URL scheme (javascript:/vbscript:/data:).',
          };
        }
      }
      const childRes = checkNodes(node.children, depth + 1);
      if (!childRes.ok) return childRes;
    }
    return { ok: true };
  };

  if (snapshot.collapsedNodeIds.length > MAX_IMPORT_NODES) {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
      message: `Snapshot exceeds maximum node count (${MAX_IMPORT_NODES}).`,
    };
  }

  for (const win of snapshot.windows) {
    nodeCount += win.pinnedUrls.length;
    if (nodeCount > MAX_IMPORT_NODES) {
      return {
        ok: false,
        code: 'INVALID_SNAPSHOT_JSON',
        message: `Snapshot exceeds maximum node count (${MAX_IMPORT_NODES}).`,
      };
    }
    for (const pinnedUrl of win.pinnedUrls) {
      if (isUnsafeUrlScheme(pinnedUrl)) {
        return {
          ok: false,
          code: 'UNSAFE_SNAPSHOT_URL',
          message: 'Snapshot contains a disallowed pinned URL scheme.',
        };
      }
    }
    for (const grp of win.groups) {
      const grpRes = checkNodes(grp.children, 1);
      if (!grpRes.ok) return grpRes;
    }
    const ungRes = checkNodes(win.ungrouped, 1);
    if (!ungRes.ok) return ungRes;
  }

  return { ok: true };
}

export function parseImportedWorkspaceBundle(
  rawJson: string,
  options: { scrubQueryParams?: boolean } = {},
): ImportSnapshotParseResult {
  const byteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(rawJson).byteLength
      : rawJson.length;
  if (byteLength > MAX_IMPORT_JSON_BYTES) {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
      message: `Snapshot JSON exceeds maximum size (${MAX_IMPORT_JSON_BYTES} bytes).`,
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
      message: 'Snapshot payload is not valid JSON.',
    };
  }

  const precheck = precheckRawSnapshotBounds(parsedRaw);
  if (!precheck.ok) return precheck;

  const bundleRes = v.safeParse(ExportedWorkspaceBundleSchema, parsedRaw);
  if (bundleRes.success) {
    const bundle = bundleRes.output;
    const valid = validateSnapshotTree(bundle.snapshot);
    if (!valid.ok) return valid;
    const shouldScrub = Boolean(options.scrubQueryParams);
    const snapshot = scrubSnapshotUrls(bundle.snapshot, shouldScrub);
    return {
      ok: true,
      snapshot,
      groupingRules: (bundle.groupingRules ?? []).slice(0, MAX_GROUPING_RULES),
      ...(bundle.label ? { label: bundle.label } : {}),
      ...(bundle.preferences ? { preferences: portablePreferences(bundle.preferences) } : {}),
      scrubbedQueryParams:
        shouldScrub || (Boolean(bundle.scrubbedQueryParams) && isSnapshotActuallyScrubbed(snapshot)),
    };
  }

  if ((parsedRaw as Record<string, unknown>).format === SNAPSHOT_BUNDLE_FORMAT) {
    return {
      ok: false,
      code: 'INVALID_SNAPSHOT_JSON',
      message: 'Snapshot JSON does not match nested-tabs-snapshot schema v1.',
    };
  }

  const bareRes = v.safeParse(PersistedWorkspaceSnapshotSchema, parsedRaw);
  if (bareRes.success) {
    const valid = validateSnapshotTree(bareRes.output);
    if (!valid.ok) return valid;
    const shouldScrub = Boolean(options.scrubQueryParams);
    return {
      ok: true,
      snapshot: scrubSnapshotUrls(bareRes.output, shouldScrub),
      groupingRules: [],
      scrubbedQueryParams: shouldScrub,
    };
  }

  return {
    ok: false,
    code: 'INVALID_SNAPSHOT_JSON',
    message: 'Snapshot JSON does not match nested-tabs-snapshot schema v1.',
  };
}
