import type { LiveBindingMap } from '../core/types';

export function parseTabActivityMap(raw: unknown): Map<number, number> {
  const out = new Map<number, number>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const tid = Number(k);
    if (Number.isInteger(tid) && typeof v === 'number' && Number.isFinite(v)) {
      out.set(tid, v);
    }
  }
  return out;
}

export function parseBindings(raw: unknown): LiveBindingMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tabToNodeId: {}, groupToNodeId: {} };
  }
  const obj = raw as Record<string, unknown>;
  const tabToNodeId: Record<string, string> = {};
  const groupToNodeId: Record<string, string> = {};

  if (obj.tabToNodeId && typeof obj.tabToNodeId === 'object') {
    for (const [k, v] of Object.entries(obj.tabToNodeId as Record<string, unknown>)) {
      if (typeof v === 'string') tabToNodeId[k] = v;
    }
  }
  if (obj.groupToNodeId && typeof obj.groupToNodeId === 'object') {
    for (const [k, v] of Object.entries(obj.groupToNodeId as Record<string, unknown>)) {
      if (typeof v === 'string') groupToNodeId[k] = v;
    }
  }
  return { tabToNodeId, groupToNodeId };
}

export function parseCollapsedIds(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((item): item is string => typeof item === 'string'));
}

export function parseFocusRoots(raw: unknown): Map<number, string> {
  const out = new Map<number, string>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const winId = Number(k);
    if (Number.isInteger(winId) && typeof v === 'string' && v.length > 0) {
      out.set(winId, v);
    }
  }
  return out;
}
