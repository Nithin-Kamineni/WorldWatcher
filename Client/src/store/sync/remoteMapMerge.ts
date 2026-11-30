import { applyApiFloorMetaPatch } from '../../api/adapters';
import type { ApiMap, ApiMapFloor } from '../../api/types';
import type { GridType, MapData, MapFloor } from '../../types/map';
import type { FloorFieldGroup } from './floorEchoGuard';

/**
 * ED7a (4): merges a refetched map + floor list into the map an open session already holds, for a
 * `map:updated` that this client did not cause (the map editor's Send to campaign map, another
 * device's grid change).
 *
 * - Grid, name, slug and primary floor come from the server.
 * - A floor the session already has goes through `applyApiFloorMetaPatch` (tokens and shapes are
 *   never touched - they have their own messages) and keeps its OBJECT IDENTITY when nothing in
 *   it changed, so the LOS memo and the Pixi layers see no change. `keepLocal(floorId)` is the
 *   floor echo guard: groups this client is writing keep their local value.
 * - A floor the session lacks is taken from `newFloors` (assembled with its tokens / shapes by the
 *   caller - see `missingFloorIds`). One that is missing there too is skipped.
 * - A local floor the server no longer lists is KEPT: it may be a create still in flight.
 *
 * Returns `local` itself when nothing changed.
 */
export function mergeRemoteMap(
  local: MapData,
  apiMap: ApiMap,
  apiFloors: readonly ApiMapFloor[],
  newFloors: ReadonlyMap<string, MapFloor>,
  keepLocal: (floorId: string) => ReadonlySet<FloorFieldGroup>,
): MapData {
  const localById = new Map(local.floors.map((f) => [f.id, f]));
  const ordered = [...apiFloors].sort((a, b) => a.sort_order - b.sort_order);
  const seen = new Set<string>();
  const floors: MapFloor[] = [];
  for (const apiFloor of ordered) {
    const existing = localById.get(apiFloor.id);
    if (existing) {
      floors.push(mergeFloor(existing, apiFloor, keepLocal(apiFloor.id)));
      seen.add(apiFloor.id);
    } else {
      const fresh = newFloors.get(apiFloor.id);
      if (fresh) floors.push(fresh);
    }
  }
  for (const f of local.floors) if (!seen.has(f.id) && !floors.includes(f)) floors.push(f);

  const floorsUnchanged = floors.length === local.floors.length && floors.every((f, i) => f === local.floors[i]);
  const primaryFloorId =
    apiMap.primary_floor_id && floors.some((f) => f.id === apiMap.primary_floor_id) ? apiMap.primary_floor_id : local.primaryFloorId;
  const scalars = {
    name: apiMap.name,
    slug: apiMap.slug ?? local.slug,
    primaryFloorId,
    gridEnabled: apiMap.grid_enabled,
    gridSize: apiMap.grid_size,
    gridColor: apiMap.grid_color,
    gridThickness: apiMap.grid_thickness,
    gridType: apiMap.grid_type as GridType,
  };
  const scalarsUnchanged = (Object.keys(scalars) as (keyof typeof scalars)[]).every((k) => scalars[k] === local[k]);
  if (floorsUnchanged && scalarsUnchanged) return local;
  return { ...local, ...scalars, floors: floorsUnchanged ? local.floors : floors };
}

/** Floors the server lists that the session does not have yet - the caller loads their tokens and
 * shapes and passes them back as `newFloors`. */
export function missingFloorIds(local: MapData, apiFloors: readonly ApiMapFloor[]): string[] {
  const have = new Set(local.floors.map((f) => f.id));
  return apiFloors.filter((f) => !have.has(f.id)).map((f) => f.id);
}

function mergeFloor(floor: MapFloor, data: ApiMapFloor, keepLocal: ReadonlySet<FloorFieldGroup>): MapFloor {
  const patched = applyApiFloorMetaPatch(floor, data, keepLocal);
  const next = keepLocal.has('meta') || patched.name === data.name ? patched : { ...patched, name: data.name };
  return floorContentKey(next) === floorContentKey(floor) ? floor : next;
}

/** Everything but tokens and shapes, which the meta patch never changes. Runs once per floor per
 * `map:updated` - never per token move. */
function floorContentKey(floor: MapFloor): string {
  return JSON.stringify({ ...floor, placedTokens: undefined, shapes: undefined });
}
