/** Vector items: paths, territories (regions) and shapes (Phase 5, Plan/05 §1.1, Plan/03 §7).
 *
 * `doc.paths`, `doc.regions` and `doc.shapes` are UNORDERED sets keyed by `id`, exactly like a
 * stamps layer's objects (document/objects.ts): every edit is a small `VectorDelta` (put these,
 * remove those) written through `Editor.writeVector`, journaled as `{t:'vector'}` and undone with
 * its inverse - never `writeDoc` of a whole array. Draw order is computed (`z` / `sort`, then id).
 *
 * Every item names its layer: paths and shapes live on `paths` layers (render order 8, below the
 * objects), territories on `regions` layers (order 9). Points are FLAT image-px arrays
 * `[x0, y0, x1, y1, ...]` - compact in JSON and what the maths in `core/vector/` takes.
 *
 * Optional fields are omitted when default, so the JSON stays small. Pure; `vector.test.ts`. */
import { applyObjectDelta, invertObjectDelta } from './objects';
import type { LabelItem } from './labels';
import type { OverlayItem } from './overlays';
import type { PinItem } from './pins';
import type { DoorItem, LightItem, WallItem } from './battle';

// ------------------------------------------------------------------------------ styles

/** Wonderdraft's 10 path styles (0A extracted their strips: textures/paths/path_*.png, 16 px tall)
 * plus the 5 generated textured styles (Inkarnate-style, decided 2026-11-29: both map modes). */
export const WD_PATH_STYLES = ['solid', 'blended', 'dotted', 'dashed', 'dashDot', 'dashDotDot', 'arrows', 'double', 'hash', 'outlined'] as const;
export const TEXTURED_PATH_STYLES = ['road', 'cobble', 'stream', 'cliff', 'wall'] as const;
export type WdPathStyle = (typeof WD_PATH_STYLES)[number];
export type TexturedPathStyle = (typeof TEXTURED_PATH_STYLES)[number];
export type PathStyle = WdPathStyle | TexturedPathStyle;
export const PATH_STYLES: readonly PathStyle[] = [...WD_PATH_STYLES, ...TEXTURED_PATH_STYLES];

export interface PathStyleInfo {
  label: string;
  /** Wonderdraft strip name under /editor-textures/paths (WD styles only). */
  wdTexture?: string;
  /** The strip's width / height: one repeat of the pattern is `period x width` image px along
   * the curve (WD strips are 16 px tall; path_dash is 48 -> a period of 3 widths). */
  period: number;
  textured: boolean;
}

export const PATH_STYLE_INFO: Record<PathStyle, PathStyleInfo> = {
  solid: { label: 'Solid', wdTexture: 'path_solid', period: 3, textured: false },
  blended: { label: 'Blended', wdTexture: 'path_blended', period: 3, textured: false },
  dotted: { label: 'Dotted', wdTexture: 'path_circle', period: 2, textured: false },
  dashed: { label: 'Dashed', wdTexture: 'path_dash', period: 3, textured: false },
  dashDot: { label: 'Dash-dot', wdTexture: 'path_dash_dot', period: 3.5, textured: false },
  dashDotDot: { label: 'Dash-dot-dot', wdTexture: 'path_dash_dot_dot', period: 4.5, textured: false },
  arrows: { label: 'Arrows', wdTexture: 'path_directional', period: 3, textured: false },
  double: { label: 'Double', wdTexture: 'path_double_paired', period: 3, textured: false },
  hash: { label: 'Hash marks', wdTexture: 'path_hash_marks', period: 4.5, textured: false },
  outlined: { label: 'Outlined', wdTexture: 'path_solid_outlined', period: 3, textured: false },
  road: { label: 'Dirt road', period: 2, textured: true },
  cobble: { label: 'Cobblestone', period: 1, textured: true },
  stream: { label: 'Stream', period: 3, textured: true },
  cliff: { label: 'Cliff edge', period: 2, textured: true },
  wall: { label: 'Stone wall', period: 1, textured: true },
};

/** Wonderdraft's 4 territory border strips (textures/borders/border_*.png). */
export const BORDER_STYLES = ['solid', 'dash', 'darkDot', 'gradient'] as const;
export type BorderStyle = (typeof BORDER_STYLES)[number];
export const BORDER_TEXTURE: Record<BorderStyle, string> = {
  solid: 'border_solid',
  dash: 'border_dash',
  darkDot: 'border_dark_dot',
  gradient: 'border_gradient',
};

/** New-path defaults per map mode (decided 2026-11-29). Battlemap width is one grid square. */
export function defaultPathStyle(mode: 'atlas' | 'battlemap', pxPerSquare = 140): { style: PathStyle; width: number; colour: string } {
  return mode === 'atlas' ? { style: 'dashed', width: 3, colour: '#3b2a1a' } : { style: 'road', width: pxPerSquare, colour: '#8a6f4e' };
}

// ------------------------------------------------------------------------------ items

export interface PathItem {
  id: string;
  /** A `paths` layer. */
  layer: string;
  /** Catmull-Rom control points, flat image px. At least 2 points (4 numbers). */
  points: number[];
  /** A loop (a wall around a keep, a moat). Default false. */
  closed?: boolean;
  style: PathStyle;
  /** '#rrggbb'. Textured styles tint by it (white = the texture's own colour). */
  colour: string;
  /** Image px. */
  width: number;
  /** 0..1 hand-drawn wobble (WD "roughness"). Default 0. Seeded by `seed` (integer hash). */
  roughness?: number;
  seed?: number;
  /** 0..1, default 1. */
  opacity?: number;
  /** WD "Draw over symbols": drawn above the objects group instead of under it. */
  overObjects?: boolean;
  /** Order inside the layer; ties break on id. Default 0. */
  z?: number;
  /** Straight segments between control points instead of the spline. */
  sharp?: boolean;
  /** Phase 7: "Auto-walls from map" makes walls along it. Default: ON for the wall and cliff
   * styles, off otherwise - stored only when it differs (`pathBlocksSight`). */
  blocksSight?: boolean;
}

export interface RegionItem {
  id: string;
  /** A `regions` layer. */
  layer: string;
  /** Closed polygon, flat image px (the polygon as placed; smoothing is applied at draw time). */
  points: number[];
  name?: string;
  colour: string;
  /** Image px. */
  borderWidth: number;
  borderStyle: BorderStyle;
  /** 0..1 fill alpha. */
  innerOpacity: number;
  /** 0..1 -> Chaikin rounds (core/vector/polygon.ts `smoothRounds`). Default 0. */
  smoothing?: number;
  /** WD "sorting adjustment": higher draws on top and HIDES lower territories' fill and border
   * inside itself (decided 2026-11-29); ties break on id. Default 0. */
  sort?: number;
  /** Phase 8: the faction this territory belongs to (a `factions` uuid - reference, never
   * duplicate). Colour then comes from the faction (core/atlas/links.ts `territoryColour`), and
   * a click in the Atlas viewer opens it. */
  factionId?: string;
  /** Phase 8 (Q7): a secret faction - the link and the faction's name never reach players. The
   * shape itself is art; to hide the whole territory put it on a GM-only layer. */
  gmOnly?: boolean;
  /** Phase 8: the territory's detail map (a child `map_projects` uuid). */
  detailProjectId?: string;
  /** Plan 12 S6: nested borders. Set only on territories that are part of a hierarchy; the border
   * is then styled by level at DRAW time (`regionLevelBorder`): kingdom thicker solid, province
   * thinner dashed, city thin. Omitted = drawn exactly as its own style says. */
  level?: RegionLevel;
  /** Plan 12 S6: the containing territory's id (a province's kingdom). */
  parentId?: string;
}

export type RegionLevel = 'kingdom' | 'province' | 'city';
export const REGION_LEVELS: readonly RegionLevel[] = ['kingdom', 'province', 'city'];

/** Plan 12 S6: the border a territory with a `level` draws with (draw time only; the stored
 * borderWidth / borderStyle are untouched). A territory without a level keeps its own. */
export function regionLevelBorder(r: Pick<RegionItem, 'level' | 'borderWidth' | 'borderStyle'>): { width: number; style: BorderStyle } {
  switch (r.level) {
    case 'kingdom':
      return { width: r.borderWidth * 1.5, style: 'solid' };
    case 'province':
      return { width: r.borderWidth * 0.6, style: 'dash' };
    case 'city':
      return { width: r.borderWidth * 0.4, style: r.borderStyle };
    default:
      return { width: r.borderWidth, style: r.borderStyle };
  }
}

/** Plan 12 S6 (Plan 12 section 9): a regions layer's draw-time switches. `params.fill === false`
 * hides every territory's colour wash, `params.border === false` the border lines, and
 * `params.domain === true` makes it a DOMAINS layer (`isDomainLayer`). */
export function regionLayerShowsFill(layer: { params?: Record<string, unknown> } | undefined): boolean {
  return layer?.params?.fill !== false;
}
export function regionLayerShowsBorder(layer: { params?: Record<string, unknown> } | undefined): boolean {
  return layer?.params?.border !== false;
}
/** A domains layer: its territories OVERLAP and BLEND (influence, faiths, cultures) - no
 * territory hides another, unlike a normal regions layer where the higher sort clips the lower. */
export function isDomainLayer(layer: { kind?: string; params?: Record<string, unknown> } | undefined): boolean {
  return !!layer && (layer.kind === undefined || layer.kind === 'regions') && layer.params?.domain === true;
}
/** 0..1: how much a domain territory's fill fades from its core outward (0 = flat). */
export function domainFade(layer: { params?: Record<string, unknown> } | undefined): number {
  const v = layer?.params?.domainFade;
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

export type ShapeKind = 'polygon' | 'rect' | 'ellipse';

export interface ShapeFill {
  /** A splat material id (paint/materials.ts: generated ids or `wd:<name>`), or null = flat colour. */
  material: string | null;
  colour: string;
  /** 0..1 */
  opacity: number;
  /** Material repeat multiplier. Default 1. */
  scale?: number;
}

export interface ShapeBorder {
  /** A path style (its strip / texture runs round the outline). */
  style: PathStyle;
  colour: string;
  width: number;
}

export interface ShapeItem {
  id: string;
  /** A `paths` layer (shapes draw with the paths, order 8: floors, buildings, ponds). */
  layer: string;
  kind: ShapeKind;
  /** polygon: the outline, flat image px. rect / ellipse: unused ([]). */
  points: number[];
  /** rect / ellipse: centre, half-sizes, rotation (radians, clockwise). */
  box?: { cx: number; cy: number; rx: number; ry: number; rot?: number };
  fill: ShapeFill;
  border?: ShapeBorder | null;
  z?: number;
  /** Phase 7: "Auto-walls from map" makes walls along the outline. Default: ON when the border
   * is the wall or cliff style, off otherwise - stored only when it differs (`shapeBlocksSight`). */
  blocksSight?: boolean;
}

/** Phase 7: the path / shape styles that block sight unless told otherwise. */
const SIGHT_STYLES: ReadonlySet<PathStyle> = new Set<PathStyle>(['wall', 'cliff']);

/** Does this path make walls ("Auto-walls from map")? */
export function pathBlocksSight(p: Pick<PathItem, 'style' | 'blocksSight'>): boolean {
  return p.blocksSight ?? SIGHT_STYLES.has(p.style);
}

/** Does this shape's outline make walls? */
export function shapeBlocksSight(s: Pick<ShapeItem, 'border' | 'blocksSight'>): boolean {
  return s.blocksSight ?? (!!s.border && SIGHT_STYLES.has(s.border.style));
}

/** Phase 6 added `labels` (document/labels.ts) and `overlays` (document/overlays.ts): same delta
 * machinery, same journal record, same undo. Listeners filter on `coll`. */
export type VectorCollection = 'paths' | 'regions' | 'shapes' | 'labels' | 'overlays' | 'pins' | 'walls' | 'doors' | 'lights';
/** Phase 8 added `pins` (document/pins.ts); Phase 7 `walls`, `doors`, `lights` (document/battle.ts). */
export const VECTOR_COLLECTIONS: readonly VectorCollection[] = ['paths', 'regions', 'shapes', 'labels', 'overlays', 'pins', 'walls', 'doors', 'lights'];

export interface VectorItemMap {
  paths: PathItem;
  regions: RegionItem;
  shapes: ShapeItem;
  labels: LabelItem;
  overlays: OverlayItem;
  pins: PinItem;
  walls: WallItem;
  doors: DoorItem;
  lights: LightItem;
}
export type VectorItem = PathItem | RegionItem | ShapeItem | LabelItem | OverlayItem | PinItem | WallItem | DoorItem | LightItem;

export type VectorLayerKind = 'paths' | 'regions' | 'labels' | 'overlays' | 'pins' | 'walls' | 'lights';
/** The layer kind a collection's items live on. */
export const COLLECTION_LAYER_KIND: Record<VectorCollection, VectorLayerKind> = {
  paths: 'paths',
  regions: 'regions',
  shapes: 'paths',
  labels: 'labels',
  overlays: 'overlays',
  pins: 'pins',
  walls: 'walls',
  doors: 'walls',
  lights: 'lights',
};
/** "a paths layer" / "a labels layer" in notices. */
export const VECTOR_LAYER_NOUN: Record<VectorLayerKind, string> = { paths: 'paths', regions: 'regions', labels: 'labels', overlays: 'overlay', pins: 'pin group', walls: 'walls', lights: 'lights' };
/** Default name of the layer the first item of a collection creates. */
export const VECTOR_LAYER_NAME: Record<VectorLayerKind, string> = { paths: 'Paths', regions: 'Regions', labels: 'Labels', overlays: 'Overlays', pins: 'Pins', walls: 'Walls', lights: 'Lights' };

/** One edit of one collection: install `put` (replace by id, or add), then delete `remove`. */
export interface VectorDelta<T extends { id: string } = VectorItem> {
  put: T[];
  remove: string[];
}

/** Immutable apply (untouched items keep identity - renderers and the geometry cache rely on it). */
export function applyVectorDelta<T extends { id: string }>(list: readonly T[] | undefined, delta: VectorDelta<T>): T[] {
  return applyObjectDelta(list, delta);
}

/** The inverse of `delta` against `list` (the state BEFORE it applies). */
export function invertVectorDelta<T extends { id: string }>(list: readonly T[] | undefined, delta: VectorDelta<T>): VectorDelta<T> {
  return invertObjectDelta(list, delta);
}

/** Rough undo RAM of a delta. */
export function vectorDeltaBytes(d: VectorDelta<{ id: string }>): number {
  let n = d.remove.length * 16;
  for (const it of d.put) {
    const o = it as { points?: number[]; spline?: number[]; text?: string };
    n += 96 + 12 * ((o.points?.length ?? 0) + (o.spline?.length ?? 0)) + 2 * (o.text?.length ?? 0);
  }
  return n;
}

// ------------------------------------------------------------------------------ normalise

const HEX = /^#[0-9a-fA-F]{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function flatPoints(raw: unknown, min: number): number[] | null {
  if (!Array.isArray(raw) || raw.length % 2 !== 0 || raw.length < min * 2) return null;
  for (const v of raw) if (!finite(v)) return null;
  return raw as number[];
}

const colour = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d);

export function normalizePath(raw: unknown): PathItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  const points = flatPoints(raw.points, 2);
  if (!points) return null;
  const style = (PATH_STYLES as readonly string[]).includes(raw.style as string) ? (raw.style as PathStyle) : 'solid';
  const p: PathItem = { id: raw.id, layer: raw.layer, points, style, colour: colour(raw.colour, '#3b2a1a'), width: finite(raw.width) && raw.width > 0 ? raw.width : 3 };
  if (raw.closed === true && points.length >= 6) p.closed = true;
  if (finite(raw.roughness) && raw.roughness > 0) p.roughness = clamp01(raw.roughness);
  if (finite(raw.seed) && Number.isInteger(raw.seed)) p.seed = raw.seed >>> 0;
  if (finite(raw.opacity) && raw.opacity < 1) p.opacity = clamp01(raw.opacity);
  if (raw.overObjects === true) p.overObjects = true;
  if (finite(raw.z) && raw.z !== 0) p.z = raw.z;
  if (raw.sharp === true) p.sharp = true;
  if (typeof raw.blocksSight === 'boolean' && raw.blocksSight !== SIGHT_STYLES.has(style)) p.blocksSight = raw.blocksSight;
  return p;
}

export function normalizeRegion(raw: unknown): RegionItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  const points = flatPoints(raw.points, 3);
  if (!points) return null;
  const r: RegionItem = {
    id: raw.id,
    layer: raw.layer,
    points,
    colour: colour(raw.colour, '#b03a2e'),
    borderWidth: finite(raw.borderWidth) && raw.borderWidth >= 0 ? raw.borderWidth : 4,
    borderStyle: (BORDER_STYLES as readonly string[]).includes(raw.borderStyle as string) ? (raw.borderStyle as BorderStyle) : 'solid',
    innerOpacity: finite(raw.innerOpacity) ? clamp01(raw.innerOpacity) : 0.25,
  };
  if (typeof raw.name === 'string' && raw.name) r.name = raw.name;
  if (finite(raw.smoothing) && raw.smoothing > 0) r.smoothing = clamp01(raw.smoothing);
  if (finite(raw.sort) && raw.sort !== 0) r.sort = raw.sort;
  if (typeof raw.factionId === 'string' && UUID_RE.test(raw.factionId)) r.factionId = raw.factionId.toLowerCase();
  if (raw.gmOnly === true) r.gmOnly = true;
  if (typeof raw.detailProjectId === 'string' && UUID_RE.test(raw.detailProjectId)) r.detailProjectId = raw.detailProjectId.toLowerCase();
  if ((REGION_LEVELS as readonly string[]).includes(raw.level as string)) r.level = raw.level as RegionLevel;
  if (typeof raw.parentId === 'string' && raw.parentId && raw.parentId !== raw.id) r.parentId = raw.parentId;
  return r;
}

export function normalizeShape(raw: unknown): ShapeItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  const kind: ShapeKind = raw.kind === 'rect' || raw.kind === 'ellipse' ? raw.kind : 'polygon';
  const fillRaw = isObj(raw.fill) ? raw.fill : {};
  const fill: ShapeFill = {
    material: typeof fillRaw.material === 'string' && fillRaw.material ? fillRaw.material : null,
    colour: colour(fillRaw.colour, '#8a7f6e'),
    opacity: finite(fillRaw.opacity) ? clamp01(fillRaw.opacity) : 1,
  };
  if (finite(fillRaw.scale) && fillRaw.scale > 0 && fillRaw.scale !== 1) fill.scale = fillRaw.scale;
  const s: ShapeItem = { id: raw.id, layer: raw.layer, kind, points: [], fill };
  if (kind === 'polygon') {
    const points = flatPoints(raw.points, 3);
    if (!points) return null;
    s.points = points;
  } else {
    const b = isObj(raw.box) ? raw.box : null;
    if (!b || !finite(b.cx) || !finite(b.cy) || !finite(b.rx) || !finite(b.ry) || b.rx <= 0 || b.ry <= 0) return null;
    s.box = { cx: b.cx, cy: b.cy, rx: b.rx, ry: b.ry };
    if (finite(b.rot) && b.rot !== 0) s.box.rot = b.rot;
  }
  if (isObj(raw.border)) {
    const br = raw.border;
    if ((PATH_STYLES as readonly string[]).includes(br.style as string) && finite(br.width) && br.width > 0) s.border = { style: br.style as PathStyle, colour: colour(br.colour, '#3b2a1a'), width: br.width };
  }
  if (finite(raw.z) && raw.z !== 0) s.z = raw.z;
  if (typeof raw.blocksSight === 'boolean' && raw.blocksSight !== (!!s.border && SIGHT_STYLES.has(s.border.style))) s.blocksSight = raw.blocksSight;
  return s;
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

/** A stored collection: invalid entries dropped, duplicate ids keep the first. */
export const normalizePaths = (raw: unknown): PathItem[] => normalizeList(raw, normalizePath);
export const normalizeRegions = (raw: unknown): RegionItem[] => normalizeList(raw, normalizeRegion);
export const normalizeShapes = (raw: unknown): ShapeItem[] => normalizeList(raw, normalizeShape);

// ------------------------------------------------------------------------------ order

/** Paths and shapes inside a layer: z, then id. */
export function compareZ(a: { id: string; z?: number }, b: { id: string; z?: number }): number {
  const d = (a.z ?? 0) - (b.z ?? 0);
  if (d !== 0) return d;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Territories: lower sort first (drawn under); a higher one hides the lower inside itself. */
export function compareRegionOrder(a: RegionItem, b: RegionItem): number {
  const d = (a.sort ?? 0) - (b.sort ?? 0);
  if (d !== 0) return d;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

let seq = 0;
const ID_PREFIX: Record<VectorCollection, string> = { paths: 'p', regions: 'r', shapes: 's', labels: 'l', overlays: 'o', pins: 'n', walls: 'w', doors: 'd', lights: 'q' };

/** A fresh id: `p` path, `r` region, `s` shape, `l` label, `o` overlay, `n` pin, `w` wall, `d` door,
 * `q` light. */
export function newVectorId(coll: VectorCollection): string {
  seq = (seq + 1) % 0x10000;
  const rnd = typeof crypto !== 'undefined' && 'getRandomValues' in crypto ? crypto.getRandomValues(new Uint32Array(2)) : [Math.random() * 2 ** 32, Math.random() * 2 ** 32];
  return `${ID_PREFIX[coll]}${(rnd[0] >>> 0).toString(36)}${(rnd[1] >>> 0).toString(36)}${seq.toString(36)}`;
}
