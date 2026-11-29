/** What a publish has to do (Phase 8, decided 8R) - pure, `publishPlan.test.ts`.
 *
 * Inputs: the document's render keys (`renderKey.ts`), the server's publish state
 * (`GET /map-projects/{id}/publish`) and the saved revision. Output: at most two RENDERS and/or
 * STAMPS, in order:
 *
 * - No GM-only layer (`!keys.split`): one render, variant `both` - the GM render is the player
 *   render. If the GM render is already of this key, a `both` stamp just points the player
 *   column at it and advances the revisions.
 * - A GM-only layer: the GM render (`gm`) and the player render (`player`, GM-only layers
 *   hidden), each rendered only if its key changed, else stamped if its revision is behind.
 *
 * A render is ~1-10 s per pass at 8K; a stamp is one request. A pin-only session therefore
 * leaves the editor with a stamp, never a render. */
import type { RenderKeys } from './renderKey';

export type PublishVariant = 'gm' | 'player' | 'both';

export interface PublishSideState {
  revision: number;
  key: string | null;
}

export interface PublishStateLike {
  rendered_asset_id: string | null;
  player_asset_id: string | null;
  gm: PublishSideState | null;
  player: PublishSideState | null;
}

export type PublishStep = { kind: 'render'; variant: PublishVariant } | { kind: 'stamp'; variant: PublishVariant };

export function planPublish(keys: RenderKeys, state: PublishStateLike, revision: number, opts: { force?: boolean } = {}): PublishStep[] {
  const force = !!opts.force;
  const gmFresh = !force && !!state.rendered_asset_id && state.gm?.key === keys.gm;
  const gmBehind = (state.gm?.revision ?? 0) < revision;
  if (!keys.split) {
    if (!gmFresh) return [{ kind: 'render', variant: 'both' }];
    const playerFresh = state.player_asset_id === state.rendered_asset_id && state.player?.key === keys.player;
    const playerBehind = (state.player?.revision ?? 0) < revision;
    return !playerFresh || gmBehind || playerBehind ? [{ kind: 'stamp', variant: 'both' }] : [];
  }
  const steps: PublishStep[] = [];
  if (!gmFresh) steps.push({ kind: 'render', variant: 'gm' });
  else if (gmBehind) steps.push({ kind: 'stamp', variant: 'gm' });
  // The player KEY decides, never the asset ids: a player column still pointing at a `both`
  // render from before the layer went GM-only carries the old player key, which included that
  // layer - so it reads stale and re-renders. (Identical bytes - an empty GM-only layer - share
  // one asset row legitimately.)
  const playerFresh = !force && !!state.player_asset_id && state.player?.key === keys.player;
  if (!playerFresh) steps.push({ kind: 'render', variant: 'player' });
  else if ((state.player?.revision ?? 0) < revision) steps.push({ kind: 'stamp', variant: 'player' });
  return steps;
}

/** Is there anything to publish? (Cheap: the editor's "unpublished changes" chip.) */
export function needsPublish(keys: RenderKeys, state: PublishStateLike, revision: number): { render: boolean; stamp: boolean } {
  const steps = planPublish(keys, state, revision);
  return { render: steps.some((s) => s.kind === 'render'), stamp: steps.some((s) => s.kind === 'stamp') };
}
