/** Lights on a play-map floor: `map_floors.lighting` (JSONB), written by the map editor's "Send
 * to campaign map" (Phase 7, Plan/03 §14) and drawn live by the play map.
 *
 * Positions are IMAGE px (like walls and fog - they stay glued to the art through any re-fit);
 * radii are FEET (5e bright / dim), turned into image px through the floor's grid:
 * image px per foot = (grid_size / fit.scale) / 5. A battlemap sent from the editor has exactly
 * the editor's px per square there, so a 20 ft torch covers the same four squares on both.
 *
 * Decided 2026-11-29: lights are VISUAL only - they do not gate line of sight (that is a
 * follow-up with the player view, PV10). `ambient` dims the whole floor (a night filter in the
 * editor becomes this); lights cut through it. */

export type LightFlicker = 'none' | 'torch' | 'pulse';

export interface FloorLight {
  id: string;
  /** Image px. */
  x: number;
  y: number;
  /** Feet. dim >= bright. */
  bright: number;
  dim: number;
  /** '#rrggbb' */
  colour: string;
  /** 0..1, default 1. */
  intensity?: number;
  flicker?: LightFlicker;
  /** Walls and closed doors do NOT stop it. Default false (they do). */
  ignoreWalls?: boolean;
  /** DM-only; the floor player filter drops it. */
  gmOnly?: boolean;
}

export interface FloorLighting {
  /** 0 = daylight (no darkness), 1 = pitch black outside the lights. */
  ambient: number;
  lights: FloorLight[];
}

export const EMPTY_LIGHTING: FloorLighting = { ambient: 0, lights: [] };

const HEX = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `map_floors.lighting` as stored (null on every floor before Phase 7, or junk) -> a valid value.
 * Returns the shared EMPTY_LIGHTING for "nothing", so an unlit floor keeps one identity. */
export function normalizeFloorLighting(raw: unknown): FloorLighting {
  if (!isObj(raw)) return EMPTY_LIGHTING;
  const ambient = finite(raw.ambient) ? Math.min(1, Math.max(0, raw.ambient)) : 0;
  const lights: FloorLight[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.lights))
    for (const r of raw.lights) {
      if (!isObj(r) || typeof r.id !== 'string' || !r.id || seen.has(r.id) || !finite(r.x) || !finite(r.y)) continue;
      const bright = finite(r.bright) && r.bright >= 0 ? r.bright : 0;
      const dim = finite(r.dim) && r.dim >= bright ? r.dim : bright;
      if (dim <= 0) continue;
      seen.add(r.id);
      const l: FloorLight = { id: r.id, x: r.x, y: r.y, bright, dim, colour: typeof r.colour === 'string' && HEX.test(r.colour) ? r.colour : '#ffb35c' };
      if (finite(r.intensity) && r.intensity < 1) l.intensity = Math.max(0, r.intensity);
      if (r.flicker === 'torch' || r.flicker === 'pulse') l.flicker = r.flicker;
      if (r.ignoreWalls === true) l.ignoreWalls = true;
      if (r.gmOnly === true) l.gmOnly = true;
      lights.push(l);
    }
  if (ambient === 0 && lights.length === 0) return EMPTY_LIGHTING;
  return { ambient, lights };
}
