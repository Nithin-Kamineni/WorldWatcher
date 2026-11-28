import { mapPath } from '../../../routes/paths';
/** The minimum a "Run on map" target needs - an ApiMap row satisfies it. */
export interface RunOnMapCandidate {
  id: string;
  name: string;
  updated_at: string;
}

/** Which map "Run on map" should open, best first: the map this DM last had open (when it
 * belongs to this campaign), then the most recently updated. The first entry is what the
 * button's main click opens; the rest fill its "pick another map" menu. */
export function orderMapsForRun<T extends RunOnMapCandidate>(maps: T[], lastVisitedMapId?: string | null): T[] {
  return [...maps].sort((a, b) => {
    if (lastVisitedMapId) {
      if (a.id === lastVisitedMapId) return -1;
      if (b.id === lastVisitedMapId) return 1;
    }
    return (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) || a.name.localeCompare(b.name);
  });
}

/**
 * Where "Run on map" runs (checklist PM2): in the Play page's live Map pane when one is open
 * for this campaign and the DM did not pick some other map, otherwise on the full map page.
 * Running in the pane keeps the DM on the Play screen with the encounter beside their notes;
 * picking a different map from the menu is an explicit "not that room", so it still navigates.
 */
export function runOnMapTarget(livePaneMapId: string | null | undefined, chosenMapId?: string): 'pane' | 'page' {
  if (!livePaneMapId) return 'page';
  return chosenMapId === undefined || chosenMapId === livePaneMapId ? 'pane' : 'page';
}

/** The Map page URL that starts running an encounter (the Map page reads `runEncounter`). */
export function runOnMapPath(worldId: string, campaignId: string, mapId: string, encounterId: string): string {
  return mapPath(worldId, campaignId, mapId, `?runEncounter=${encodeURIComponent(encounterId)}`);
}
