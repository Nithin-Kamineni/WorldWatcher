import { describe, expect, it, vi } from 'vitest';
import { apiMapTokenToPlacedToken, applyApiFloorMetaPatch, assembleMapFloor } from './adapters';
import type { ApiMapFloor, ApiMapToken } from './types';

// client.ts reads window.location at import time to build the API base URL; the adapters only
// need assetFileUrl from it, and these tests run in plain node. (vi.mock is hoisted above the
// imports, so adapters - and resources/assets, which also imports client - get the stub.)
vi.mock('./client', () => ({
  assetFileUrl: (id: string | null | undefined) => (id ? `asset://${id}` : ''),
}));

function apiToken(rawData: unknown, extra: Partial<ApiMapToken> = {}): ApiMapToken {
  return {
    id: 't1',
    map_floor_id: 'f1',
    token_definition_id: null,
    creature_id: 'c1',
    character_id: null,
    encounter_creature_id: null,
    name: 'Goblin',
    image_asset_id: 'img1',
    x: 10,
    y: 20,
    size: 1,
    outline_color: '#fff',
    current_hp: 7,
    max_hp: 7,
    concentrating: false,
    death_save_successes: 0,
    death_save_failures: 0,
    effects: [],
    notes: null,
    raw_data: rawData,
    created_at: '',
    updated_at: '',
    ...extra,
  };
}

function apiFloor(rawData: unknown, extra: Partial<ApiMapFloor> = {}): ApiMapFloor {
  return {
    id: 'f1',
    map_id: 'm1',
    name: 'Ground',
    sort_order: 0,
    background_asset_id: 'bg1',
    width: null,
    height: null,
    flipped_horizontal: false,
    flipped_vertical: false,
    rotation: 0,
    locked_encounter_id: null,
    walls: null,
    doors: null,
    lighting: null,
    terrain: null,
    raw_data: rawData,
    created_at: '',
    updated_at: '',
    ...extra,
  };
}

describe('apiMapTokenToPlacedToken raw_data (F1.9)', () => {
  it('lifts the modelled keys into fields and keeps every other key in rawDataExtra', () => {
    const token = apiMapTokenToPlacedToken(
      apiToken({
        tempHp: 5,
        reactionSpent: true,
        visionRadius: 0,
        resources: { spellSlots: [{ current: 2, max: 3 }], counters: [] },
        futureFeature: { a: 1 },
        lightRadius: 30,
      }),
    );
    expect(token.tempHp).toBe(5);
    expect(token.reactionSpent).toBe(true);
    expect(token.visionRadius).toBe(0); // an explicit 0 (Blind) survives, it is not "unset"
    expect(token.resources?.spellSlots[0]).toEqual({ current: 2, max: 3 });
    expect(token.rawDataExtra).toEqual({ futureFeature: { a: 1 }, lightRadius: 30 });
  });

  it('has no rawDataExtra when every key is modelled', () => {
    const token = apiMapTokenToPlacedToken(apiToken({ tempHp: 3 }));
    expect(token.tempHp).toBe(3);
    expect(token.rawDataExtra).toBeUndefined();
  });

  it('drops wrongly-typed modelled keys rather than trusting them, and does not leak them into rawDataExtra', () => {
    const token = apiMapTokenToPlacedToken(apiToken({ tempHp: '5', reactionSpent: 1, visionRadius: null }));
    expect(token.tempHp).toBeUndefined();
    expect(token.reactionSpent).toBeUndefined();
    expect(token.visionRadius).toBeUndefined();
    expect(token.rawDataExtra).toBeUndefined();
  });

  it.each([null, undefined, 'junk', [1, 2]])('tolerates a non-object raw_data (%s)', (raw) => {
    const token = apiMapTokenToPlacedToken(apiToken(raw));
    expect(token.rawDataExtra).toBeUndefined();
    expect(token.tempHp).toBeUndefined();
    expect(token.x).toBe(10);
  });

  it('maps the relational columns', () => {
    const token = apiMapTokenToPlacedToken(apiToken(null, { current_hp: 3, max_hp: 9, death_save_failures: 2 }));
    expect(token.tokenId).toBe('c1');
    expect(token.imageSrc).toBe('asset://img1');
    expect(token.hp).toEqual({ current: 3, max: 9 });
    expect(token.deathSaves).toEqual({ successes: 0, failures: 2 });
  });
});

describe('assembleMapFloor raw_data', () => {
  const fog = { enabled: true, cols: 4, rows: 2, explored: 'AA==' };
  const initiative = { status: 'active', entries: [], currentEntryId: null, round: 3 };

  it('keeps unmodelled floor raw_data keys in rawDataExtra and models the rest', () => {
    const floor = assembleMapFloor(
      apiFloor({ initiative, fog, authoredStage: { width: 1200, height: 800 }, weather: 'storm', lighting2: [1] }),
      [],
      [],
    );
    expect(floor.rawDataExtra).toEqual({ weather: 'storm', lighting2: [1] });
    expect(floor.fog).toEqual(fog);
    expect(floor.initiative.round).toBe(3);
    expect(floor.authoredStage).toEqual({ width: 1200, height: 800 });
  });

  it('has no rawDataExtra when every key is modelled', () => {
    expect(assembleMapFloor(apiFloor({ fog }), [], []).rawDataExtra).toBeUndefined();
    expect(assembleMapFloor(apiFloor(null), [], []).rawDataExtra).toBeUndefined();
  });

  it('reads authoredStage.fitScale when it is positive (F1.8)', () => {
    const floor = assembleMapFloor(apiFloor({ authoredStage: { width: 1200, height: 800, fitScale: 0.42 } }), [], []);
    expect(floor.authoredStage).toEqual({ width: 1200, height: 800, fitScale: 0.42 });
  });

  it.each([0, -1, Number.NaN, '0.5', null])('ignores a non-positive or non-numeric fitScale (%s)', (fitScale) => {
    const floor = assembleMapFloor(apiFloor({ authoredStage: { width: 1200, height: 800, fitScale } }), [], []);
    expect(floor.authoredStage).toEqual({ width: 1200, height: 800 });
  });

  it('an authoredStage without a usable size is absent, not half-trusted', () => {
    expect(assembleMapFloor(apiFloor({ authoredStage: { width: 0, height: 800, fitScale: 1 } }), [], []).authoredStage).toBeUndefined();
    expect(assembleMapFloor(apiFloor({}), [], []).authoredStage).toBeUndefined();
  });

  it('a floor saved before fog existed comes back fog-off with nothing explored', () => {
    expect(assembleMapFloor(apiFloor({}), [], []).fog).toEqual({ enabled: false, cols: 0, rows: 0, explored: '' });
  });

  it('carries token raw_data extras through on every placed token', () => {
    const floor = assembleMapFloor(apiFloor(null), [apiToken({ tempHp: 2, keepMe: true })], []);
    expect(floor.placedTokens[0].tempHp).toBe(2);
    expect(floor.placedTokens[0].rawDataExtra).toEqual({ keepMe: true });
  });
});

describe('applyApiFloorMetaPatch', () => {
  it('refreshes rawDataExtra and keeps a pinned authoredStage when the patch has none', () => {
    const before = assembleMapFloor(apiFloor({ authoredStage: { width: 1000, height: 700, fitScale: 0.5 }, a: 1 }), [], []);
    const after = applyApiFloorMetaPatch(before, apiFloor({ b: 2 }));
    expect(after.rawDataExtra).toEqual({ b: 2 });
    expect(after.authoredStage).toEqual({ width: 1000, height: 700, fitScale: 0.5 });
  });

  it('keeps the previous walls / fog references when an echo carries identical content', () => {
    const walls = [{ id: 'w1', points: [0, 0, 10, 10] }];
    const raw = { fog: { enabled: true, cols: 2, rows: 2, explored: 'AA==' } };
    const before = assembleMapFloor(apiFloor(raw, { walls }), [], []);
    const after = applyApiFloorMetaPatch(before, apiFloor(structuredClone(raw), { walls: structuredClone(walls) }));
    expect(after.walls).toBe(before.walls);
    expect(after.fog).toBe(before.fog);
  });

  // MP22: the echo of a write made BEFORE a fog toggle lands after it.
  it('keeps a newer local fog toggle when the raw group is being written locally', () => {
    const before = assembleMapFloor(apiFloor({ fog: { enabled: true, cols: 2, rows: 2, explored: 'AA==' } }), [], []);
    const staleEcho = apiFloor({ fog: { enabled: false, cols: 2, rows: 2, explored: 'AA==' }, initiative: null });
    const kept = applyApiFloorMetaPatch(before, staleEcho, new Set(['raw']));
    expect(kept.fog).toBe(before.fog);
    expect(kept.fog.enabled).toBe(true);
    expect(kept.initiative).toBe(before.initiative);
    // Without the guard the echo still wins, exactly as before (remote changes must land).
    expect(applyApiFloorMetaPatch(before, staleEcho).fog.enabled).toBe(false);
  });

  it('only shields the groups being written: walls/meta from the echo still land', () => {
    const before = assembleMapFloor(apiFloor({ fog: { enabled: true, cols: 2, rows: 2, explored: 'AA==' } }), [], []);
    const walls = [{ id: 'w9', points: [1, 2, 3, 4] }];
    const echo = apiFloor({ fog: { enabled: false, cols: 2, rows: 2, explored: 'AA==' } }, { walls, rotation: 90 });
    const after = applyApiFloorMetaPatch(before, echo, new Set(['raw']));
    expect(after.fog.enabled).toBe(true);
    expect(after.rotation).toBe(90);
    expect(after.walls).toEqual(walls);
    const shielded = applyApiFloorMetaPatch(before, echo, new Set(['walls', 'meta']));
    expect(shielded.walls).toBe(before.walls);
    expect(shielded.rotation).toBe(before.rotation);
    expect(shielded.fog.enabled).toBe(false);
  });
});
