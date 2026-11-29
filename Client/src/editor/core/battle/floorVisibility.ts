/** THE player filter for a play-map floor's walls, doors and lights (Phase 7; feeds PV10).
 *
 * A line-for-line mirror of `Server/app/services/floor_visibility.py` `player_floor`. Both run
 * the SAME cases (`floorFilter.cases.json`: vitest and tests/test_floor_visibility.py), so they
 * cannot drift. Anything a player can receive goes through the server side - the UI hiding
 * something is never the only guard.
 *
 * Rules (decided 2026-11-29):
 *  1. Walls pass unchanged (id + points only).
 *  2. A CLOSED SECRET door becomes a plain wall with an opaque id (`secretWallId`) - nothing
 *     about it (id prefix, the `open` flag) says "door". An OPEN secret door is an ordinary door.
 *  3. Doors lose the `secret` flag.
 *  4. GM-only lights are dropped; the `gmOnly` flag is dropped from the rest.
 *  5. Ambient passes unchanged.
 *
 * Works on raw JSON (null / junk collections read as empty) and never mutates its input. */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** FNV-1a 32 of the door id -> `w` + 8 hex. Stable (a re-send keeps it), opaque, mirrored in
 * Python. Hashes UTF-16 code units; ids are ASCII so Python's ord() matches. */
export function secretWallId(doorId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < doorId.length; i++) {
    h ^= doorId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `w${h.toString(16).padStart(8, '0')}`;
}

export interface PlayerFloorInput {
  walls?: unknown;
  doors?: unknown;
  lighting?: unknown;
}

export interface PlayerFloor {
  walls: Array<{ id: string; points: number[] }>;
  doors: Array<{ id: string; points: number[]; open: boolean }>;
  lighting: { ambient: number; lights: Obj[] };
}

export function playerFloor(floor: PlayerFloorInput): PlayerFloor {
  const walls: PlayerFloor['walls'] = [];
  for (const w of arr(floor.walls)) if (isObj(w) && typeof w.id === 'string' && Array.isArray(w.points)) walls.push({ id: w.id, points: w.points as number[] });
  const doors: PlayerFloor['doors'] = [];
  for (const d of arr(floor.doors)) {
    if (!isObj(d) || typeof d.id !== 'string' || !Array.isArray(d.points)) continue;
    const open = d.open === true;
    if (d.secret === true && !open) walls.push({ id: secretWallId(d.id), points: d.points as number[] });
    else doors.push({ id: d.id, points: d.points as number[], open });
  }
  const lightingRaw = isObj(floor.lighting) ? floor.lighting : {};
  const ambient = typeof lightingRaw.ambient === 'number' && Number.isFinite(lightingRaw.ambient) ? lightingRaw.ambient : 0;
  const lights: Obj[] = [];
  for (const l of arr(lightingRaw.lights)) {
    if (!isObj(l) || l.gmOnly === true) continue;
    const rest: Obj = {};
    for (const [k, v] of Object.entries(l)) if (k !== 'gmOnly') rest[k] = v;
    lights.push(rest);
  }
  return { walls, doors, lighting: { ambient, lights } };
}
