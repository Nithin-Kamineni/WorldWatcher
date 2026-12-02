/** Plan 12 S10 R8 / F2: which part of a campaign's party trail the editor still has to reveal on
 * this map's Unexplored layer. The trail and `revealedPoints` live in `campaigns.table_state`
 * (`state.party`, see types/tableTop.ts PartyState); the Atlas page grows the trail, the editor
 * reveals the new part the next time the map opens and moves `revealedPoints` on.
 *
 * Pure: takes the raw (un-normalised) state, so a malformed record yields null, never a throw. */
import { normalizeParty } from '../../../utils/tableState';

export interface PendingTrail {
  /** Flat image px to reveal along: from the last revealed point (so the band joins up) onward. */
  points: number[];
  /** The trail's point count now - what `revealedPoints` becomes once revealed. */
  total: number;
}

/** Null when the party is not on `projectId` or nothing new was walked. */
export function pendingPartyTrail(rawState: unknown, projectId: string): PendingTrail | null {
  let party;
  try {
    party = normalizeParty((rawState as { party?: unknown } | null | undefined)?.party);
  } catch {
    return null;
  }
  if (!party || party.projectId !== projectId) return null;
  const total = Math.floor(party.trail.length / 2);
  if (total <= party.revealedPoints) return null;
  const from = Math.max(0, party.revealedPoints - 1);
  return { points: party.trail.slice(from * 2, total * 2), total };
}

/** A copy of the raw state with `party.revealedPoints = total`, every other key kept as it was
 * (the editor must not rewrite fields it doesn't own). Null when the party moved to another map. */
export function withRevealedPoints(rawState: unknown, projectId: string, total: number): Record<string, unknown> | null {
  if (!rawState || typeof rawState !== 'object' || Array.isArray(rawState)) return null;
  const state = rawState as Record<string, unknown>;
  const party = state.party;
  if (!party || typeof party !== 'object' || Array.isArray(party)) return null;
  if ((party as { projectId?: unknown }).projectId !== projectId) return null;
  return { ...state, party: { ...(party as Record<string, unknown>), revealedPoints: total } };
}
