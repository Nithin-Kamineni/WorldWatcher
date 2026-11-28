import { create } from 'zustand';
import { apiConditionToCondition } from '../api/adapters';
import * as conditionsApi from '../api/resources/conditions';
import { dedupeConditionsByName, type Condition } from '../types/condition';

/** The compendium's conditions (Prone, Grappled, Exhaustion...) for @-mentions and their hover
 * card. Global reference data - not per campaign - loaded once, on first use. Separate from
 * useEffectCatalogStore, which is the token status picker's name-keyed catalogue (it merges
 * conditions with spell markers and custom effects, and drops ids). */
interface ConditionStoreState {
  byId: Record<string, Condition>;
  /** One per name, sorted - what the mention picker lists. */
  unique: Condition[];
  loaded: boolean;
  fetchConditions: () => Promise<void>;
}

let inFlight: Promise<void> | null = null;

export const useConditionStore = create<ConditionStoreState>((set, get) => ({
  byId: {},
  unique: [],
  loaded: false,

  fetchConditions: () => {
    if (get().loaded) return Promise.resolve();
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const page = await conditionsApi.listConditions({ limit: 500 });
        const all = page.items.map(apiConditionToCondition);
        set({ byId: Object.fromEntries(all.map((c) => [c.id, c])), unique: dedupeConditionsByName(all), loaded: true });
      } catch (err) {
        // Mentions of conditions simply do not appear in the picker; nothing else depends on it.
        console.error('Failed to load conditions', err);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },
}));
