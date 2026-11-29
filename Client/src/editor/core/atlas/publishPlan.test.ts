import { describe, expect, it } from 'vitest';
import { planPublish, type PublishStateLike } from './publishPlan';

const keys = (split: boolean, gm = 'G', player = 'P') => ({ gm, player, split });
const none: PublishStateLike = { rendered_asset_id: null, player_asset_id: null, gm: null, player: null };
const pub = (gm: [number, string] | null, player: [number, string] | null, ids: [string | null, string | null] = ['a', 'a']): PublishStateLike => ({
  rendered_asset_id: ids[0],
  player_asset_id: ids[1],
  gm: gm && { revision: gm[0], key: gm[1] },
  player: player && { revision: player[0], key: player[1] },
});

describe('planPublish', () => {
  it('never published: one render (both) without a GM-only layer, two with one', () => {
    expect(planPublish(keys(false), none, 3)).toEqual([{ kind: 'render', variant: 'both' }]);
    expect(planPublish(keys(true), none, 3)).toEqual([
      { kind: 'render', variant: 'gm' },
      { kind: 'render', variant: 'player' },
    ]);
  });

  it('pin-only session (keys unchanged, revision moved): stamps, never renders', () => {
    expect(planPublish(keys(false), pub([2, 'G'], [2, 'P']), 5)).toEqual([{ kind: 'stamp', variant: 'both' }]);
    expect(planPublish(keys(true), pub([2, 'G'], [2, 'P'], ['a', 'b']), 5)).toEqual([
      { kind: 'stamp', variant: 'gm' },
      { kind: 'stamp', variant: 'player' },
    ]);
  });

  it('up to date: nothing', () => {
    expect(planPublish(keys(false), pub([5, 'G'], [5, 'P']), 5)).toEqual([]);
    expect(planPublish(keys(true), pub([5, 'G'], [5, 'P'], ['a', 'b']), 5)).toEqual([]);
  });

  it('only the GM-only layer changed: re-render the GM render, stamp the player one', () => {
    expect(planPublish(keys(true, 'G2'), pub([2, 'G'], [2, 'P'], ['a', 'b']), 3)).toEqual([
      { kind: 'render', variant: 'gm' },
      { kind: 'stamp', variant: 'player' },
    ]);
  });

  it('a layer went GM-only after a `both` publish: the old player key is stale -> player render', () => {
    expect(planPublish(keys(true, 'G', 'P-without-layer'), pub([2, 'G'], [2, 'P'], ['a', 'a']), 3)).toEqual([
      { kind: 'stamp', variant: 'gm' },
      { kind: 'render', variant: 'player' },
    ]);
  });

  it('GM-only flag removed: GM render still good -> a `both` stamp repoints the player column', () => {
    expect(planPublish(keys(false), pub([3, 'G'], [3, 'P-old'], ['a', 'b']), 3)).toEqual([{ kind: 'stamp', variant: 'both' }]);
  });

  it('force renders everything', () => {
    expect(planPublish(keys(false), pub([5, 'G'], [5, 'P']), 5, { force: true })).toEqual([{ kind: 'render', variant: 'both' }]);
  });
});
