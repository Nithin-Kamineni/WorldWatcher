import { create } from 'zustand';

/** What a live Play Map pane offers the rest of the Play page while it is mounted. */
export interface LiveMapPane {
  mapId: string;
  mapName: string;
  /** useMapSession.handleRunEncounter on the pane's floor: places the encounter around the
   * pane's view centre, rolls initiative and starts turn 1 (or adds them mid-fight). */
  runEncounter: (encounterId: string) => Promise<void>;
}

interface LiveMapPaneState {
  byCampaignId: Record<string, LiveMapPane>;
  register: (campaignId: string, pane: LiveMapPane) => void;
  /** Only removes the entry if it is still `pane` - a re-register (map switched in the pane)
   * must not be undone by the old effect's cleanup running after it. */
  unregister: (campaignId: string, pane: LiveMapPane) => void;
}

/**
 * Which campaign has a live Map pane on the Play page right now (checklist PM2), so "Run on map"
 * in Play's Encounters sub-window can run the encounter in that pane instead of navigating off
 * the Play page to the full map. A Play page runs at most one live map (mapPaneOwner), so one
 * entry per campaign. Session-only and never persisted: it describes what is mounted.
 */
export const useLiveMapPaneStore = create<LiveMapPaneState>((set) => ({
  byCampaignId: {},
  register: (campaignId, pane) => set((s) => ({ byCampaignId: { ...s.byCampaignId, [campaignId]: pane } })),
  unregister: (campaignId, pane) =>
    set((s) => {
      if (s.byCampaignId[campaignId] !== pane) return s;
      const next = { ...s.byCampaignId };
      delete next[campaignId];
      return { byCampaignId: next };
    }),
}));
