export {
  computeAffinityPoints,
  computeRulePromotions,
  recordExplicitUserAffinity,
} from './grouping/affinity';
export {
  buildSuggestionDismissKey,
  classifyCandidateUrl,
  extractWorkspaceKeys,
} from './grouping/signals';
import { simulateUrlDecision as simulateUrlDecisionImpl } from './grouping/simulate';
import { evaluateWindowSuggestions as evaluateWindowSuggestionsImpl } from './grouping/suggestions';
import {
  MAX_WINDOW_SUGGESTIONS,
  type EvaluateWindowSuggestionsInput,
  type SimulateUrlDecisionInput,
  type TabRuntimeHint,
} from './grouping/types';
import type { AssistedSuggestion, SimulatedUrlDecision } from './types';

export {
  MAX_WINDOW_SUGGESTIONS,
  type EvaluateWindowSuggestionsInput,
  type SimulateUrlDecisionInput,
  type TabRuntimeHint,
};

export const evaluateWindowSuggestions: (
  input: EvaluateWindowSuggestionsInput,
) => AssistedSuggestion[] = evaluateWindowSuggestionsImpl;

export const simulateUrlDecision: (input: SimulateUrlDecisionInput) => SimulatedUrlDecision =
  simulateUrlDecisionImpl;
