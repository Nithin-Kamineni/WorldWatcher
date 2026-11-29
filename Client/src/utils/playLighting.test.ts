import { describe, expect, it } from 'vitest';
import { imagePxPerFoot, lightingMode } from './playLighting';
import { EMPTY_LIGHTING, normalizeFloorLighting } from '../types/lighting';
import { applyApiFloorMetaPatch, assembleMapFloor } from '../api/adapters';
import { playerFloor } from '../editor/core/battle/floorVisibility';
import { computeBackgroundFit } from './mapFit';
import type { ApiMapFloor } from '../api/types';

function apiFloor(extra: Partial<ApiMapFloor> = {}): ApiMapFloor {
  return {
    id: 'f1', map_id: 'm1', name: 'Ground', sort_order: 0, background_asset_id: 'bg1', width: null, height: null,
    flipped_horizontal: false, flipped_vertical: false, rotation: 0, locked_encounter_id: null,
    walls: null, doors: null, lighting: null, terrain: null, raw_data: null, created_at: '', updated_at: '',
    ...extra,
  };
}

const LIT = { ambient: 0.8, lights: [{ id: 'q1', x: 100, y: 100, bright: 20, dim: 40, colour: '#ffb35c', flicker: 'torch' }, { id: 'q2', x: 900, y: 100, bright: 10, dim: 20, colour: '#8fb6ff', gmOnly: true }] };

describe('play map lighting', () => {
  it('feet -> image px goes through the floor grid and the fit (a sent battlemap keeps 28 px/ft)', () => {
    // Editor: 140 image px per 5 ft square. Sent at a fit scale of 0.25 with grid_size = 35 stage px.
    expect(imagePxPerFoot(35, 0.25)).toBe(28);
    const fit = computeBackgroundFit(2000, 1400, 8000, 5600)!;
    expect(imagePxPerFoot(140 * fit.scale, fit.scale)).toBeCloseTo(28);
    expect(imagePxPerFoot(0, 1)).toBe(0);
    expect(imagePxPerFoot(50, 0)).toBe(0);
  });

  it('picks night / glow / none', () => {
    expect(lightingMode(EMPTY_LIGHTING)).toBe('none');
    expect(lightingMode(normalizeFloorLighting(LIT))).toBe('night');
    expect(lightingMode(normalizeFloorLighting({ ambient: 0, lights: LIT.lights }))).toBe('glow');
  });

  it('a REST echo with the same lighting keeps the MapFloor.lighting identity; a change lands', () => {
    const before = assembleMapFloor(apiFloor({ lighting: LIT }), [], []);
    expect(before.lighting?.lights).toHaveLength(2);
    const echo = applyApiFloorMetaPatch(before, apiFloor({ lighting: structuredClone(LIT) }));
    expect(echo.lighting).toBe(before.lighting);
    const changed = applyApiFloorMetaPatch(before, apiFloor({ lighting: { ...LIT, ambient: 0.5 } }));
    expect(changed.lighting).not.toBe(before.lighting);
    expect(changed.lighting?.ambient).toBe(0.5);
  });

  it('the player view lighting drops GM-only lights (playerFloor -> normalize)', () => {
    const pf = playerFloor({ walls: [], doors: [{ id: 'd1', points: [0, 0, 10, 0], open: false, secret: true }], lighting: LIT });
    const lit = normalizeFloorLighting(pf.lighting);
    expect(lit.lights.map((l) => l.id)).toEqual(['q1']);
    expect(lit.lights[0].flicker).toBe('torch');
    expect(pf.doors).toHaveLength(0);
    expect(pf.walls).toHaveLength(1);
  });
});
