/** Battlemap items: walls, doors, lights, floors and filter layers (Phase 7, Plan/03 §10).
 *
 * `doc.walls`, `doc.doors` and `doc.lights` are three more VectorCollections on the Phase 5
 * machinery: UNORDERED sets keyed by id, edited only through `Editor.writeVector` deltas
 * (journal `{t:'vector'}`, one-step drags, Esc, layer delete takes the items, VectorIndex).
 * Walls and doors live on `walls` layers, lights on `lights` layers.
 *
 * **Walls and doors are in IMAGE px, the same shape as the play map's `map_floors.walls` /
 * `doors` (types/fog.ts)**, so "send to map" is a copy (`toMapFloor.ts` only strips the editor
 * fields). Lights are image px too; their radii are FEET (5e bright / dim), converted on the play
 * map through the floor's grid.
 *
 * **Floors** (decided 2026-11-29): one project, `doc.floors` = the floor list, and every layer
 * belongs to one floor (`layer.floor`, omitted = the first floor). Floor N sends to the
 * `map_floors` row matched by `raw_data.editorFloorId`. An atlas has no floors (one implicit).
 *
 * Pure; `battle.test.ts`. */
import type { Layer, MapProjectDoc } from './types';

// ------------------------------------------------------------------------------ walls / doors

/** Where an auto-wall candidate came from (it stays highlighted until accepted). */
export type WallCandidateSource = 'geometry' | 'opencv';

export interface WallItem {
  id: string;
  /** A `walls` layer. */
  layer: string;
  /** Flat image px `[x0, y0, x1, y1, ...]`, at least 2 points. */
  points: number[];
  /** An auto-wall candidate not yet accepted (decided: auto-walls APPEND candidates). Sent like
   * any wall; the send dialog counts the unreviewed ones. */
  candidate?: WallCandidateSource;
}

export interface DoorItem {
  id: string;
  /** A `walls` layer (doors share their layer with the walls). */
  layer: string;
  /** `[x1, y1, x2, y2]` image px - one opening. */
  points: number[];
  /** Starts open on the play map. Default false (closed). */
  open?: boolean;
  /** A secret door: players get it as a plain wall while closed (floor player filter). */
  secret?: boolean;
}

// ------------------------------------------------------------------------------ lights

export const LIGHT_FLICKERS = ['none', 'torch', 'pulse'] as const;
export type LightFlicker = (typeof LIGHT_FLICKERS)[number];

export interface LightItem {
  id: string;
  /** A `lights` layer. */
  layer: string;
  /** Image px. */
  x: number;
  y: number;
  /** FEET (5e): bright light radius, then dim light out to `dim` (>= bright). */
  bright: number;
  dim: number;
  /** '#rrggbb'. */
  colour: string;
  /** 0..1, default 1. */
  intensity?: number;
  /** Default 'none'. Animated in the editor preview and on the play map. */
  flicker?: LightFlicker;
  /** Walls (and closed doors) stop the light. Default true - stored only when false. */
  ignoreWalls?: boolean;
  /** Hidden from players (dropped by the floor player filter). */
  gmOnly?: boolean;
}

/** A torch: 20 ft bright, 20 more dim (PHB). */
export const DEFAULT_LIGHT: Omit<LightItem, 'id' | 'layer' | 'x' | 'y'> = { bright: 20, dim: 40, colour: '#ffb35c' };

export const LIGHT_PRESETS: ReadonlyArray<{ name: string; bright: number; dim: number; colour: string; flicker?: LightFlicker }> = [
  { name: 'Candle', bright: 5, dim: 10, colour: '#ffc27a', flicker: 'torch' },
  { name: 'Torch', bright: 20, dim: 40, colour: '#ffb35c', flicker: 'torch' },
  { name: 'Lantern', bright: 30, dim: 60, colour: '#ffd59a' },
  { name: 'Light (cantrip)', bright: 20, dim: 40, colour: '#f4f1ff' },
  { name: 'Daylight', bright: 60, dim: 120, colour: '#fff8e8' },
  { name: 'Magic glow', bright: 10, dim: 20, colour: '#8fb6ff', flicker: 'pulse' },
];

// ------------------------------------------------------------------------------ floors

export interface FloorSpec {
  /** Stable id; sent as `map_floors.raw_data.editorFloorId`. */
  id: string;
  name: string;
}

export const DEFAULT_FLOOR: FloorSpec = { id: 'f1', name: 'Ground floor' };

/** The document's floors (an atlas or a pre-Phase 7 battlemap has one implicit floor). */
export function docFloors(doc: Pick<MapProjectDoc, 'floors'>): FloorSpec[] {
  return doc.floors && doc.floors.length ? doc.floors : [DEFAULT_FLOOR];
}

/** The floor a layer belongs to: its own if it names an existing one, else the first. */
export function layerFloor(doc: Pick<MapProjectDoc, 'floors'>, layer: Pick<Layer, 'floor'>): string {
  const floors = docFloors(doc);
  return layer.floor && floors.some((f) => f.id === layer.floor) ? layer.floor : floors[0].id;
}

/** Ids of every layer on `floorId`. */
export function floorLayerIds(doc: Pick<MapProjectDoc, 'floors' | 'groups'>, floorId: string): Set<string> {
  const out = new Set<string>();
  for (const g of doc.groups) for (const l of g.layers) if (layerFloor(doc, l) === floorId) out.add(l.id);
  return out;
}

/** Ids of every layer NOT on `floorId` - what the scene hides while that floor is shown, and
 * what an export of that floor leaves out (`EditorScene.exportHiddenLayers`). */
export function offFloorLayerIds(doc: Pick<MapProjectDoc, 'floors' | 'groups'>, floorId: string): string[] {
  const out: string[] = [];
  for (const g of doc.groups) for (const l of g.layers) if (layerFloor(doc, l) !== floorId) out.push(l.id);
  return out;
}

// ------------------------------------------------------------------------------ filters

/** Filter layers (kind 'filter', decided 2026-11-29). Each has an R8 mask store = the layer id
 * that marks where the filter is REMOVED (empty mask = the whole map, so a new filter costs no
 * tiles). Baked into the render on send - except `night`, which becomes the floor's ambient
 * darkness on the play map so lights can still cut through it there. */
export const FILTER_KINDS = ['night', 'mist', 'underwater', 'vignette', 'grade'] as const;
export type FilterKind = (typeof FILTER_KINDS)[number];

export interface FilterParams {
  filter: FilterKind;
  /** 0..1 */
  strength: number;
  /** '#rrggbb' tint (night blue, mist white, underwater teal; grade = the shadow colour). */
  colour: string;
  /** grade only: the highlight colour. */
  colour2?: string;
}

export const FILTER_DEFAULTS: Record<FilterKind, FilterParams> = {
  night: { filter: 'night', strength: 0.7, colour: '#1a2a55' },
  mist: { filter: 'mist', strength: 0.5, colour: '#dfe6ea' },
  underwater: { filter: 'underwater', strength: 0.6, colour: '#1f7a8c' },
  vignette: { filter: 'vignette', strength: 0.6, colour: '#000000' },
  grade: { filter: 'grade', strength: 0.5, colour: '#2b1d3a', colour2: '#ffe6b0' },
};

export const FILTER_LABEL: Record<FilterKind, string> = {
  night: 'Night',
  mist: 'Mist',
  underwater: 'Underwater',
  vignette: 'Vignette',
  grade: 'Colour grade',
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A filter layer's params, defaulted (unknown keys are kept by migrate, this only reads). */
export function filterParams(layer: Pick<Layer, 'params'>): FilterParams {
  const p = layer.params ?? {};
  const kind = (FILTER_KINDS as readonly string[]).includes(p.filter as string) ? (p.filter as FilterKind) : 'night';
  const d = FILTER_DEFAULTS[kind];
  const out: FilterParams = {
    filter: kind,
    strength: finite(p.strength) ? clamp01(p.strength) : d.strength,
    colour: typeof p.colour === 'string' && HEX.test(p.colour) ? p.colour : d.colour,
  };
  const c2 = typeof p.colour2 === 'string' && HEX.test(p.colour2) ? p.colour2 : d.colour2;
  if (c2) out.colour2 = c2;
  return out;
}

/** The play map's ambient darkness for a floor: the strongest visible, non-GM night filter on it
 * (0 = none). Its mask is not carried (the play map's ambient is uniform; lights cut through). */
export function floorAmbient(doc: Pick<MapProjectDoc, 'floors' | 'groups'>, floorId: string): number {
  let a = 0;
  for (const g of doc.groups)
    for (const l of g.layers) {
      if (l.kind !== 'filter' || !l.visible || layerFloor(doc, l) !== floorId) continue;
      const p = filterParams(l);
      if (p.filter === 'night') a = Math.max(a, p.strength * l.opacity);
    }
  return a;
}

// ------------------------------------------------------------------------------ normalise

function flatPoints(raw: unknown, min: number, max = Infinity): number[] | null {
  if (!Array.isArray(raw) || raw.length % 2 !== 0 || raw.length < min * 2 || raw.length > max * 2) return null;
  for (const v of raw) if (!finite(v)) return null;
  return raw as number[];
}

export function normalizeWall(raw: unknown): WallItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  const points = flatPoints(raw.points, 2);
  if (!points) return null;
  const w: WallItem = { id: raw.id, layer: raw.layer, points };
  if (raw.candidate === 'geometry' || raw.candidate === 'opencv') w.candidate = raw.candidate;
  return w;
}

export function normalizeDoor(raw: unknown): DoorItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  const points = flatPoints(raw.points, 2, 2);
  if (!points) return null;
  const d: DoorItem = { id: raw.id, layer: raw.layer, points };
  if (raw.open === true) d.open = true;
  if (raw.secret === true) d.secret = true;
  return d;
}

export function normalizeLight(raw: unknown): LightItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  if (!finite(raw.x) || !finite(raw.y)) return null;
  const bright = finite(raw.bright) && raw.bright >= 0 ? Math.min(raw.bright, 1000) : DEFAULT_LIGHT.bright;
  const dim = finite(raw.dim) && raw.dim >= 0 ? Math.min(Math.max(raw.dim, bright), 1000) : Math.max(bright, DEFAULT_LIGHT.dim);
  const l: LightItem = { id: raw.id, layer: raw.layer, x: raw.x, y: raw.y, bright, dim, colour: typeof raw.colour === 'string' && HEX.test(raw.colour) ? raw.colour : DEFAULT_LIGHT.colour };
  if (finite(raw.intensity) && raw.intensity < 1) l.intensity = clamp01(raw.intensity);
  if ((LIGHT_FLICKERS as readonly string[]).includes(raw.flicker as string) && raw.flicker !== 'none') l.flicker = raw.flicker as LightFlicker;
  if (raw.ignoreWalls === true) l.ignoreWalls = true;
  if (raw.gmOnly === true) l.gmOnly = true;
  return l;
}

function normalizeList<T extends { id: string }>(raw: unknown, one: (r: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of raw) {
    const it = one(r);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

export const normalizeWalls = (raw: unknown): WallItem[] => normalizeList(raw, normalizeWall);
export const normalizeDoors = (raw: unknown): DoorItem[] => normalizeList(raw, normalizeDoor);
export const normalizeLights = (raw: unknown): LightItem[] => normalizeList(raw, normalizeLight);

const FLOOR_ID = /^[A-Za-z0-9_-]{1,40}$/;

/** Stored floors: bad entries and duplicate ids dropped; omitted when there are none. */
export function normalizeFloors(raw: unknown): FloorSpec[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: FloorSpec[] = [];
  for (const r of raw) {
    if (!isObj(r) || typeof r.id !== 'string' || !FLOOR_ID.test(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, name: typeof r.name === 'string' && r.name.trim() ? r.name.slice(0, 80) : `Floor ${out.length + 1}` });
  }
  return out;
}

// ------------------------------------------------------------------------------ geometry

export function wallBounds(w: { points: readonly number[] }): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < w.points.length; i += 2) {
    const x = w.points[i];
    const y = w.points[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Image px per foot on this document's grid (140 px / 5 ft = 28). */
export function pxPerFoot(doc: Pick<MapProjectDoc, 'canvas'>): number {
  const g = doc.canvas.grid;
  return g.pxPerSquare / Math.max(1e-6, g.feetPerSquare);
}

/** A light's bounds: its dim circle in image px (`ppf` = pxPerFoot). */
export function lightBounds(l: LightItem, ppf: number): { minX: number; minY: number; maxX: number; maxY: number } {
  const r = Math.max(l.dim, l.bright) * ppf;
  return { minX: l.x - r, minY: l.y - r, maxX: l.x + r, maxY: l.y + r };
}

/** Distance from (x, y) to a polyline, or null beyond `tol`. */
export function polylineDistance(points: readonly number[], x: number, y: number, tol: number): number | null {
  let best = Infinity;
  for (let i = 0; i + 3 < points.length; i += 2) {
    const ax = points[i];
    const ay = points[i + 1];
    const bx = points[i + 2];
    const by = points[i + 3];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < best) best = d;
  }
  return best <= tol ? best : null;
}

/** Light hit: its handle (a small disc at the centre, `handle` image px). */
export function lightHitDistance(l: LightItem, x: number, y: number, tol: number): number | null {
  const d = Math.hypot(x - l.x, y - l.y);
  return d <= tol ? d : null;
}
