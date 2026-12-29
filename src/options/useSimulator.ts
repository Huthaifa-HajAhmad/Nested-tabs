import { type FormEvent, useMemo, useState } from 'react';
import type { SimulatedUrlDecision, TabNode, WindowTreeSnapshot } from '../core/types';
import type { WorkspaceClientStore } from '../ui/client-store';
import { collectTabsInNodes } from './collect-tabs';

export function useSimulator(store: WorkspaceClientStore, windows: WindowTreeSnapshot[]) {
  const [simUrl, setSimUrl] = useState('https://github.com/acme/nested-tabs/issues/77');
  const [simWindowId, setSimWindowId] = useState<number | null>(null);
  const [simOpenerTabId, setSimOpenerTabId] = useState('');
  const [simResult, setSimResult] = useState<SimulatedUrlDecision | null>(null);
  const [simBusy, setSimBusy] = useState(false);

  const simTargetWindow = useMemo(() => {
    if (windows.length === 0) return null;
    if (simWindowId !== null) {
      const found = windows.find((w) => w.windowId === simWindowId);
      if (found) return found;
    }
    return windows.find((w) => w.focused) ?? windows[0] ?? null;
  }, [windows, simWindowId]);

  const simWindowTabs = useMemo(() => {
    if (!simTargetWindow) return [];
    const list: TabNode[] = [];
    for (const grp of simTargetWindow.groups) collectTabsInNodes(grp.children, list);
    collectTabsInNodes(simTargetWindow.ungrouped, list);
    return list;
  }, [simTargetWindow]);

  function handleSimulate(event: FormEvent) {
    event.preventDefault();
    const url = simUrl.trim();
    if (!url) return;
    setSimBusy(true);
    const openerTabId = simOpenerTabId ? Number(simOpenerTabId) : undefined;
    void store
      .sendCommand({
        type: 'simulateUrlDecision',
        url,
        ...(simTargetWindow ? { windowId: simTargetWindow.windowId } : {}),
        ...(openerTabId !== undefined && Number.isFinite(openerTabId) ? { openerTabId } : {}),
      })
      .then((res) => {
        if (res.ok && res.simulation) {
          setSimResult(res.simulation);
        } else {
          setSimResult(null);
        }
      })
      .catch(() => setSimResult(null))
      .finally(() => setSimBusy(false));
  }

  return {
    simUrl,
    setSimUrl,
    setSimWindowId,
    simOpenerTabId,
    setSimOpenerTabId,
    simResult,
    simBusy,
    simTargetWindow,
    simWindowTabs,
    handleSimulate,
  };
}
