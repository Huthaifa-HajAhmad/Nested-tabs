import { useState } from 'react';
import type { WorkspaceClientStore } from '../ui/client-store';

export function useDecisionActions(store: WorkspaceClientStore) {
  const [busySuggestionId, setBusySuggestionId] = useState<string | null>(null);
  const [busyPromotionId, setBusyPromotionId] = useState<string | null>(null);
  const [lifecycleStatus, setLifecycleStatus] = useState<string | null>(null);

  function acceptSuggestion(suggestionId: string) {
    if (busySuggestionId !== null) return;
    setBusySuggestionId(suggestionId);
    void store
      .sendCommand({ type: 'acceptSuggestion', suggestionId })
      .finally(() => setBusySuggestionId(null));
  }

  function dismissSuggestion(suggestionId: string) {
    if (busySuggestionId !== null) return;
    setBusySuggestionId(suggestionId);
    void store
      .sendCommand({ type: 'dismissSuggestion', suggestionId })
      .finally(() => setBusySuggestionId(null));
  }

  function promoteRule(promotionId: string) {
    setBusyPromotionId(promotionId);
    void store
      .sendCommand({ type: 'promoteAffinityToRule', promotionId })
      .finally(() => setBusyPromotionId(null));
  }

  function dismissPromotion(promotionId: string) {
    setBusyPromotionId(promotionId);
    void store
      .sendCommand({ type: 'dismissRulePromotion', promotionId })
      .finally(() => setBusyPromotionId(null));
  }

  function unlockTab(nodeId: string) {
    void store.sendCommand({ type: 'toggleTabManualLock', nodeId, locked: false });
  }

  function discardIdleTabsNow() {
    setLifecycleStatus(null);
    void store.sendCommand({ type: 'discardIdleTabs' }).then((res) => {
      if (res.ok) {
        setLifecycleStatus(`Discarded ${res.affectedCount ?? 0} idle tab(s).`);
      }
    });
  }

  return {
    busySuggestionId,
    busyPromotionId,
    lifecycleStatus,
    acceptSuggestion,
    dismissSuggestion,
    promoteRule,
    dismissPromotion,
    unlockTab,
    discardIdleTabsNow,
  };
}
