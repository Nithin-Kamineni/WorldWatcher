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
import { playerViewPath as playerViewRoute } from '../routes/paths';

export const PLAYER_VIEW_CHANNEL = 'worldwatcher-player-view';

export type PlayerViewMessage =
  | { type: 'hello'; mapId: string }
  | {
      type: 'state';
      mapId: string;
      floorId: string;
      visionSquares: number;
      /** When the sending DM surface last claimed the player view (ms epoch) - see
       * shouldAdoptPlayerViewState. Optional so a message from an older tab still reads. */
      claimedAt?: number;
    };

export type PlayerViewState = Extract<PlayerViewMessage, { type: 'state' }>;

/**
 * Which DM surface the player view follows when more than one is open on the map (checklist
 * PM5): the map page in one tab and Play's Map pane in another, each on its own floor.
 *
 * The rule is "the DM screen you used last wins". Each surface claims the player view when it
 * opens, when its tab gains focus or becomes visible, and when the DM changes its floor or
 * sight range; every announcement carries that claim's time. The player view adopts a state
 * only if its claim is at least as recent as the one it is showing. That makes it
 * deterministic - before, both surfaces answered a new player window's hello and whichever
 * message happened to arrive second won - and it matches what the DM is doing: the tab in
 * front of them is the one running the table. A forgotten map-page tab in the background can
 * no longer drag the players back onto a floor the DM left an hour ago, which a fixed "map
 * page beats the pane" rule would do.
 *
 * Ties go to the incoming message (the same surface re-announcing). A message with no claim
 * (an older tab) counts as claim 0: it is adopted only while nothing newer has been seen.
 */
export function shouldAdoptPlayerViewState(current: { claimedAt?: number } | null, incoming: { claimedAt?: number }): boolean {
  if (!current) return true;
  return (incoming.claimedAt ?? 0) >= (current.claimedAt ?? 0);
}

export function playerViewPath(worldId: string, campaignId: string, mapId: string, floorId?: string): string {
  const base = playerViewRoute(worldId, campaignId, mapId);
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
