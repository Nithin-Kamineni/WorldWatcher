import { describe, expect, it } from 'vitest';
import { assembleMapFloor } from '../../api/adapters';
import type { ApiMap, ApiMapFloor, ApiMapToken } from '../../api/types';
import type { MapData, MapFloor } from '../../types/map';
import type { FloorFieldGroup } from './floorEchoGuard';
import { mergeRemoteMap, missingFloorIds } from './remoteMapMerge';

function apiFloor(id: string, extra: Partial<ApiMapFloor> = {}): ApiMapFloor {
  return {
    id,
    map_id: 'm1',
    name: `Floor ${id}`,
    sort_order: 0,
    background_asset_id: `bg-${id}`,
    width: null,
    height: null,
    flipped_horizontal: false,
    flipped_vertical: false,
    rotation: 0,
    locked_encounter_id: null,
    walls: [{ id: 'w1', x1: 0, y1: 0, x2: 10, y2: 0 }],
    doors: null,
    lighting: null,
    terrain: null,
    raw_data: { authoredStage: { width: 800, height: 600 } },
    created_at: '',
    updated_at: '',
    ...extra,
  };
}

function apiMap(extra: Partial<ApiMap> = {}): ApiMap {
  return {
    id: 'm1',
    campaign_id: 'c1',
    location_id: null,
    name: 'Keep',
    slug: 'keep',
    description: null,
    map_kinds: ['battle'],
    map_location_text: null,
    setting: null,
    activity: null,
    grid_enabled: true,
    grid_size: 18,
    grid_color: 'red',
    grid_thickness: 1,
    grid_type: 'square',
    primary_floor_id: 'f1',
    settings: null,
    raw_data: null,
    created_at: '',
    updated_at: '',
    ...extra,
  };
}

const token = { id: 't1', floor_id: 'f1', x: 5, y: 6 } as unknown as ApiMapToken;

function localMap(floors: MapFloor[]): MapData {
  return {
    id: 'm1',
    name: 'Keep',
    slug: 'keep',
    description: '',
    kinds: ['battle'],
    floors,
    primaryFloorId: 'f1',
    gridEnabled: true,
    gridSize: 18,
    gridColor: 'red',
    gridThickness: 1,
    gridType: 'square',
    createdAt: 0,
    updatedAt: 0,
  };
}

const NONE = (): ReadonlySet<FloorFieldGroup> => new Set();

describe('mergeRemoteMap', () => {
  const f1 = assembleMapFloor(apiFloor('f1'), [token], []);

  it('returns the same map when the server says nothing new', () => {
    const local = localMap([f1]);
    expect(mergeRemoteMap(local, apiMap(), [apiFloor('f1')], new Map(), NONE)).toBe(local);
  });

  it('adds a new floor and applies a grid change, keeping unchanged floors by identity', () => {
    const local = localMap([f1]);
    const f2 = assembleMapFloor(apiFloor('f2', { sort_order: 1 }), [], []);
    const floors = [apiFloor('f1'), apiFloor('f2', { sort_order: 1 })];
    expect(missingFloorIds(local, floors)).toEqual(['f2']);
    const next = mergeRemoteMap(local, apiMap({ grid_size: 30 }), floors, new Map([['f2', f2]]), NONE);
    expect(next.gridSize).toBe(30);
    expect(next.floors.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(next.floors[0]).toBe(f1);
    expect(next.floors[1]).toBe(f2);
  });

  it('updates a changed floor (image, authoredStage, name) but never its tokens', () => {
    const local = localMap([f1]);
    const changed = apiFloor('f1', {
      name: 'Cellar',
      background_asset_id: 'bg-new',
      raw_data: { authoredStage: { width: 1600, height: 1200, fitScale: 2 } },
    });
    const next = mergeRemoteMap(local, apiMap(), [changed], new Map(), NONE);
    const floor = next.floors[0];
    expect(floor).not.toBe(f1);
    expect(floor.name).toBe('Cellar');
    expect(floor.imageSrc).toContain('bg-new');
    expect(floor.authoredStage).toEqual({ width: 1600, height: 1200, fitScale: 2 });
    expect(floor.placedTokens).toBe(f1.placedTokens);
    expect(floor.walls).toBe(f1.walls);
  });

  it('keeps local values for groups this client is writing', () => {
    const local = localMap([f1]);
    const next = mergeRemoteMap(local, apiMap(), [apiFloor('f1', { walls: [] })], new Map(), () => new Set<FloorFieldGroup>(['walls']));
    expect(next).toBe(local);
  });

  it('keeps a local floor the server does not list (a create may be in flight)', () => {
    const pending = assembleMapFloor(apiFloor('f9'), [], []);
    const local = localMap([f1, pending]);
    expect(mergeRemoteMap(local, apiMap(), [apiFloor('f1')], new Map(), NONE)).toBe(local);
  });
});
