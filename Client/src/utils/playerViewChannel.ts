/**
 * Same-browser link between the DM's map page and its player view window (FOG5).
 *
 * The map's CONTENT reaches the player view over the floor's WebSocket room, exactly as it
 * reaches any other client - that works across machines. Two things are not content and never
 * touch the server: which floor the DM is looking at, and the DM's sight-range slider (local
 * state on the map page). Those ride this BroadcastChannel, so a player window opened from the
 * DM's browser follows floor switches and range changes. A player view on another machine
 * still works; it just stays on the floor in its URL at the default range.
 */
export const PLAYER_VIEW_CHANNEL = 'worldwatcher-player-view';

export type PlayerViewMessage =
  | { type: 'hello'; mapId: string }
  | { type: 'state'; mapId: string; floorId: string; visionSquares: number };

export function playerViewPath(worldId: string, campaignId: string, mapId: string, floorId?: string): string {
  const base = `/w/${worldId}/c/${campaignId}/maps/${mapId}/player`;
  return floorId ? `${base}?floor=${encodeURIComponent(floorId)}` : base;
}

/** null where BroadcastChannel is unavailable - the player view then simply does not follow. */
export function openPlayerViewChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(PLAYER_VIEW_CHANNEL);
  } catch {
    return null;
  }
}
