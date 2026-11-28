import { create } from 'zustand';
import type { Creature, CreatureCategory } from '../types/creature';
import { apiCreatureToCreature, creatureToApiPayload } from '../api/adapters';
import * as creaturesApi from '../api/resources/creatures';

/** 'own' = just this campaign's homebrew (legacy behavior). 'own_or_global' = this campaign's
 * homebrew plus the shared/global reference library (campaign_id IS NULL server-side).
 * 'all' = every campaign's homebrew plus the global library, no campaign filtering at all. */
export type CreatureScope = 'own' | 'own_or_global' | 'all';

export interface CreatureBrowseParams {
  campaignId: string;
  /** Omit to include every category (monsters + NPCs). */
  category?: CreatureCategory;
  scope: CreatureScope;
  /** 1-indexed page number */
  page: number;
  pageSize: number;
  search?: string;
  relation?: string[];
  importance?: string[];
  /** monster-only filters */
  alignment?: string[];
  creatureType?: string[];
  acMin?: number;
  acMax?: number;
  crMin?: number;
  crMax?: number;
}

interface CreatureBrowseResult {
  items: Creature[];
  total: number;
}

interface CreatureStoreState {
  creaturesByCampaignId: Record<string, Creature[]>;
  loadedByCampaignId: Record<string, boolean>;
  fetchCreaturesForCampaign: (campaignId: string) => Promise<void>;
  /** Re-reads a campaign's creatures, ignoring the once-only guard on
   * `fetchCreaturesForCampaign`. Restoring an edit from the World Manager's history
   * rewrites rows server-side (or brings a deleted one back) without this store ever
   * seeing it, so that is the one path that has to be able to force a reload. */
  reloadCreaturesForCampaign: (campaignId: string) => Promise<void>;
  addCreatureToCampaign: (campaignId: string, creature: Creature) => void;
  updateCreatureInCampaign: (campaignId: string, creature: Creature) => void;
  deleteCreatureFromCampaign: (campaignId: string, creatureId: string) => void;

  /** Paginated/searchable view backing the Monsters & NPCs tables - independent of
   * creaturesByCampaignId (which stays a full, campaign-only list for map/encounter lookups). */
  creatureBrowse: CreatureBrowseResult | null;
  creatureBrowseLoading: boolean;
  fetchCreatureBrowse: (params: CreatureBrowseParams) => Promise<void>;

  /** Separate slot for "pick a creature" UI nested inside another view (NpcFormDialog's
   * base-creature search/randomizer) - must not share `creatureBrowse` with the table it's
   * nested inside of, or fetching monsters for the picker clobbers the parent NPC/Monster
   * table's own browse results out from under it. */
  creaturePickerBrowse: CreatureBrowseResult | null;
  creaturePickerBrowseLoading: boolean;
  fetchCreaturePickerBrowse: (params: CreatureBrowseParams) => Promise<void>;

  /** On-demand single-creature cache, keyed by id - last-resort fallback for map token stat
   * lookups when a token's linked creature isn't in creaturesByCampaignId/creatureBrowse/
   * creaturePickerBrowse (e.g. dropped from the global catalog in a session where the browse
   * panel was never opened, or its cache is stale). */
  creaturesById: Record<string, Creature>;
  fetchCreatureById: (id: string) => Promise<Creature | undefined>;
}

// Module-level (not store state) so setting it doesn't trigger a re-render - it only guards
// against a slow, stale request overwriting a newer one's result.
let browseRequestId = 0;
let pickerBrowseRequestId = 0;

export const useCreatureStore = create<CreatureStoreState>((set, get) => ({
  creaturesByCampaignId: {},
  loadedByCampaignId: {},

  fetchCreaturesForCampaign: async (campaignId) => {
    if (get().loadedByCampaignId[campaignId]) return;
    try {
      const page = await creaturesApi.listCreatures({ campaign_id: campaignId, limit: 200 });
      set((state) => ({
        creaturesByCampaignId: { ...state.creaturesByCampaignId, [campaignId]: page.items.map(apiCreatureToCreature) },
        loadedByCampaignId: { ...state.loadedByCampaignId, [campaignId]: true },
      }));
    } catch (err) {
      console.error(`Failed to load creatures for campaign ${campaignId}`, err);
    }
  },

  reloadCreaturesForCampaign: async (campaignId) => {
    try {
      const page = await creaturesApi.listCreatures({ campaign_id: campaignId, limit: 200 });
      set((state) => ({
        creaturesByCampaignId: { ...state.creaturesByCampaignId, [campaignId]: page.items.map(apiCreatureToCreature) },
        loadedByCampaignId: { ...state.loadedByCampaignId, [campaignId]: true },
      }));
    } catch (err) {
      console.error(`Failed to reload creatures for campaign ${campaignId}`, err);
    }
  },

  addCreatureToCampaign: (campaignId, creature) => {
    set((state) => ({
      creaturesByCampaignId: {
        ...state.creaturesByCampaignId,
        [campaignId]: [...(state.creaturesByCampaignId[campaignId] ?? []), creature],
      },
      creatureBrowse: state.creatureBrowse
        ? { items: [creature, ...state.creatureBrowse.items], total: state.creatureBrowse.total + 1 }
        : state.creatureBrowse,
    }));
    creatureToApiPayload(creature, campaignId, creature.category as CreatureCategory)
      .then((payload) => creaturesApi.createCreature({ id: creature.id, ...payload }))
      .catch((err) => console.error('Failed to persist new creature', err));
  },

  updateCreatureInCampaign: (campaignId, creature) => {
    set((state) => ({
      creaturesByCampaignId: {
        ...state.creaturesByCampaignId,
        [campaignId]: (state.creaturesByCampaignId[campaignId] ?? []).map((existing) =>
          existing.id === creature.id ? creature : existing,
        ),
      },
      creatureBrowse: state.creatureBrowse
        ? { ...state.creatureBrowse, items: state.creatureBrowse.items.map((c) => (c.id === creature.id ? creature : c)) }
        : state.creatureBrowse,
    }));
    creatureToApiPayload(creature, campaignId, creature.category as CreatureCategory)
      .then((payload) => creaturesApi.updateCreature(creature.id, payload))
      .catch((err) => console.error('Failed to persist creature update', err));
  },

  deleteCreatureFromCampaign: (campaignId, creatureId) => {
    set((state) => ({
      creaturesByCampaignId: {
        ...state.creaturesByCampaignId,
        [campaignId]: (state.creaturesByCampaignId[campaignId] ?? []).filter(
          (existing) => existing.id !== creatureId,
        ),
      },
      creatureBrowse: state.creatureBrowse
        ? {
            items: state.creatureBrowse.items.filter((c) => c.id !== creatureId),
            total: state.creatureBrowse.items.some((c) => c.id === creatureId)
              ? state.creatureBrowse.total - 1
              : state.creatureBrowse.total,
          }
        : state.creatureBrowse,
    }));
    creaturesApi.deleteCreature(creatureId).catch((err) => console.error('Failed to delete creature', err));
  },

  creatureBrowse: null,
  creatureBrowseLoading: false,

  fetchCreatureBrowse: async (params) => {
    const requestId = ++browseRequestId;
    set({ creatureBrowseLoading: true });
    try {
      const page = await creaturesApi.listCreatures({
        campaign_id: params.campaignId,
        scope: params.scope,
        category: params.category,
        q: params.search || undefined,
        relation: params.relation?.length ? params.relation.join(',') : undefined,
        importance: params.importance?.length ? params.importance.join(',') : undefined,
        alignment: params.alignment?.length ? params.alignment.join(',') : undefined,
        creature_type: params.creatureType?.length ? params.creatureType.join(',') : undefined,
        ac_min: params.acMin,
        ac_max: params.acMax,
        cr_min: params.crMin,
        cr_max: params.crMax,
        limit: params.pageSize,
        offset: (params.page - 1) * params.pageSize,
      });
      if (requestId !== browseRequestId) return; // a newer request already landed
      set({
        creatureBrowse: { items: page.items.map(apiCreatureToCreature), total: page.meta.total },
        creatureBrowseLoading: false,
      });
    } catch (err) {
      if (requestId !== browseRequestId) return;
      console.error('Failed to load creatures page', err);
      set({ creatureBrowseLoading: false });
    }
  },

  creaturePickerBrowse: null,
  creaturePickerBrowseLoading: false,

  fetchCreaturePickerBrowse: async (params) => {
    const requestId = ++pickerBrowseRequestId;
    set({ creaturePickerBrowseLoading: true });
    try {
      const page = await creaturesApi.listCreatures({
        campaign_id: params.campaignId,
        scope: params.scope,
        category: params.category,
        q: params.search || undefined,
        limit: params.pageSize,
        offset: (params.page - 1) * params.pageSize,
      });
      if (requestId !== pickerBrowseRequestId) return;
      set({
        creaturePickerBrowse: { items: page.items.map(apiCreatureToCreature), total: page.meta.total },
        creaturePickerBrowseLoading: false,
      });
    } catch (err) {
      if (requestId !== pickerBrowseRequestId) return;
      console.error('Failed to load creature picker page', err);
      set({ creaturePickerBrowseLoading: false });
    }
  },

  creaturesById: {},

  fetchCreatureById: async (id) => {
    const cached = get().creaturesById[id];
    if (cached) return cached;
    // A creature this session just created (optimistically, with a client id) is already in a
    // campaign list but may not have reached the server yet - asking for it by id then 404s.
    // That is what "Save NPC" -> open it in the Stats sub-window did.
    const local = Object.values(get().creaturesByCampaignId)
      .flat()
      .find((c) => c.id === id);
    if (local) {
      set((state) => ({ creaturesById: { ...state.creaturesById, [id]: local } }));
      return local;
    }
    try {
      const apiCreature = await creaturesApi.getCreature(id);
      const creature = apiCreatureToCreature(apiCreature);
      set((state) => ({ creaturesById: { ...state.creaturesById, [id]: creature } }));
      return creature;
    } catch (err) {
      console.error(`Failed to load creature ${id}`, err);
      return undefined;
    }
  },
}));

export function getCreaturesForCampaign(
  creaturesByCampaignId: Record<string, Creature[]>,
  campaignId: string | undefined,
): Creature[] {
  if (!campaignId) return [];
  return creaturesByCampaignId[campaignId] ?? [];
}
