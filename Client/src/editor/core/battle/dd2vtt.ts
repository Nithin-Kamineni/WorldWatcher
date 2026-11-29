/** Universal VTT (`.dd2vtt`) - export a battlemap floor, import one as a new battlemap (Phase 7,
 * Plan/03 §14, decision 7). Pure; `dd2vtt.test.ts` validates the output against `DD2VTT_SCHEMA`
 * and pins the round trip.
 *
 * The format is Dungeondraft's export, read by Foundry's Universal Battlemap Importer, Arkenforge,
 * Owlbear and others. One JSON object:
 *
 *     format                 0.3
 *     resolution             { map_origin {x,y}, map_size {x,y} (squares), pixels_per_grid }
 *     line_of_sight          walls: polylines of {x,y} in GRID units (1 = one square)
 *     objects_line_of_sight  sight-blocking objects (same shape; we export none, import them as walls)
 *     portals                doors: { position (centre), bounds [2 points], rotation (radians),
 *                            closed, freestanding }
 *     environment            { baked_lighting, ambient_light "AARRGGBB" }
 *     lights                 { position, range (squares), intensity, color "AARRGGBB", shadows }
 *     image                  base64 PNG of the map
 *
 * Grid units: image px = (g - map_origin) x pixels_per_grid, and integer g is a grid line. Our
 * grid lines sit at `offset + n x pxPerSquare`, so g = (x - offset) / pxPerSquare and the origin
 * is -offset / pxPerSquare (0 for an unshifted grid, the usual case).
 *
 * Walls / doors / lights come from `floorBattleData` (toMapFloor.ts) - the same items "send to
 * map" copies; nothing is re-derived. Lossy on purpose (the format has no room for them): a
 * light's bright radius (import: half the dim radius), flicker, GM-only (exported like any
 * light), secret doors (exported as CLOSED portals), wall candidates (exported as walls). The
 * image is not built here - the server resizes the floor render and splices it in
 * (Server/app/services/vtt.py), so an 8K base64 string never lives in the tab. */
import { DEFAULT_FLOOR, FILTER_DEFAULTS, docFloors, type DoorItem, type LightItem, type WallItem } from '../document/battle';
import { createDocument, makeLayer, MAX_CANVAS, MIN_CANVAS } from '../document/createDocument';
import type { PlacedObject } from '../document/objects';
import type { JsonSchema } from '../automation/schema';
import type { MapProjectDoc } from '../document/types';
import { newVectorId } from '../document/vector';
import { floorBattleData } from './toMapFloor';

export const DD2VTT_FORMAT = 0.3;
/** The export dialog's choices; VTTs struggle with 8K base64, so 100 is the default. */
export const VTT_PX_PER_GRID_CHOICES = [70, 100, 140, 200, 256] as const;
export const VTT_DEFAULT_PX_PER_GRID = 100;
export const VTT_MIN_PX_PER_GRID = 10;
export const VTT_MAX_PX_PER_GRID = 512;

export interface VttPoint {
  x: number;
  y: number;
}

export interface Dd2VttPortal {
  position: VttPoint;
  bounds: [VttPoint, VttPoint];
  rotation: number;
  closed: boolean;
  freestanding: boolean;
}

export interface Dd2VttLight {
  position: VttPoint;
  /** Squares. */
  range: number;
  intensity: number;
  /** "AARRGGBB" hex. */
  color: string;
  shadows: boolean;
}

export interface Dd2Vtt {
  format: number;
  resolution: { map_origin: VttPoint; map_size: VttPoint; pixels_per_grid: number };
  line_of_sight: VttPoint[][];
  objects_line_of_sight: VttPoint[][];
  portals: Dd2VttPortal[];
  environment: { baked_lighting: boolean; ambient_light: string };
  lights: Dd2VttLight[];
  /** Base64 PNG; '' until the server splices the picture in. */
  image: string;
}

// ------------------------------------------------------------------------------ schema

const num: JsonSchema = { type: 'number' };
const point: JsonSchema = { type: 'object', properties: { x: num, y: num }, required: ['x', 'y'] };
const polyline: JsonSchema = { type: 'array', items: point, minItems: 2 };
const ARGB: JsonSchema = { type: 'string', minLength: 8, maxLength: 8 };

/** What a Universal VTT reader needs, as JSON Schema (validated with automation/schema.ts). */
export const DD2VTT_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['format', 'resolution', 'line_of_sight', 'portals', 'environment', 'lights', 'image'],
  properties: {
    format: { type: 'number', minimum: 0.1 },
    resolution: {
      type: 'object',
      required: ['map_origin', 'map_size', 'pixels_per_grid'],
      properties: {
        map_origin: point,
        map_size: { type: 'object', properties: { x: { type: 'number', minimum: 0 }, y: { type: 'number', minimum: 0 } }, required: ['x', 'y'] },
        pixels_per_grid: { type: 'integer', minimum: 1 },
      },
    },
    line_of_sight: { type: 'array', items: polyline },
    objects_line_of_sight: { type: 'array', items: polyline },
    portals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['position', 'bounds', 'rotation', 'closed', 'freestanding'],
        properties: { position: point, bounds: { type: 'array', items: point, minItems: 2, maxItems: 2 }, rotation: num, closed: { type: 'boolean' }, freestanding: { type: 'boolean' } },
      },
    },
    environment: { type: 'object', required: ['baked_lighting', 'ambient_light'], properties: { baked_lighting: { type: 'boolean' }, ambient_light: ARGB } },
    lights: {
      type: 'array',
      items: {
        type: 'object',
        required: ['position', 'range', 'intensity', 'color', 'shadows'],
        properties: { position: point, range: { type: 'number', minimum: 0 }, intensity: { type: 'number', minimum: 0 }, color: ARGB, shadows: { type: 'boolean' } },
      },
    },
    image: { type: 'string' },
  },
};

// ------------------------------------------------------------------------------ helpers

/** 4 decimals, and never -0 (it would print as 0 in JSON but break deep-equality). */
const round4 = (v: number) => Math.round(v * 10000) / 10000 + 0;
const mod = (a: number, m: number) => ((a % m) + m) % m;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** '#rrggbb' -> 'ffrrggbb'. */
export function hexToArgb(hex: string, alpha = 255): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  return `${Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0')}${(m ? m[1] : 'ffffff').toLowerCase()}`;
}

/** 'AARRGGBB' (or 'RRGGBB', '#...') -> '#rrggbb', or null. */
export function argbToHex(argb: unknown): string | null {
  if (typeof argb !== 'string') return null;
  const s = argb.trim().replace(/^#/, '');
  if (/^[0-9a-f]{8}$/i.test(s)) return `#${s.slice(2).toLowerCase()}`;
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toLowerCase()}`;
  return null;
}

/** The floor's ambient darkness (0 = day, 1 = black) as the environment's ambient light colour. */
export function ambientToArgb(ambient: number): string {
  const v = Math.round(255 * (1 - Math.max(0, Math.min(1, ambient))));
  const h = v.toString(16).padStart(2, '0');
  return `ff${h}${h}${h}`;
}

/** Ambient light colour -> darkness 0..1 (1 - its luminance). */
export function argbToAmbient(argb: unknown): number {
  const hex = argbToHex(argb);
  if (!hex) return 0;
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return round4(Math.max(0, Math.min(1, 1 - lum)));
}

// ------------------------------------------------------------------------------ export

export interface Dd2VttExport {
  /** `image` is '' - the server fills it. */
  file: Dd2Vtt;
  /** The image the server must produce (the floor render resized to `pixels_per_grid`). */
  imageWidth: number;
  imageHeight: number;
  summary: { walls: number; doors: number; secretDoors: number; lights: number; pxPerGrid: number; squares: VttPoint };
}

export function clampPxPerGrid(v: number): number {
  return Math.max(VTT_MIN_PX_PER_GRID, Math.min(VTT_MAX_PX_PER_GRID, Math.round(v) || VTT_DEFAULT_PX_PER_GRID));
}

/** The dd2vtt for one floor of a battlemap at `pxPerGrid` image px per square. */
export function buildDd2vtt(doc: Pick<MapProjectDoc, 'canvas' | 'groups' | 'floors' | 'walls' | 'doors' | 'lights'>, floorId: string, pxPerGrid = VTT_DEFAULT_PX_PER_GRID): Dd2VttExport {
  const ppg = clampPxPerGrid(pxPerGrid);
  const { width: W, height: H, grid } = doc.canvas;
  const pps = Math.max(1e-6, grid.pxPerSquare);
  const fps = Math.max(1e-6, grid.feetPerSquare);
  const ox = mod(grid.offsetX, pps);
  const oy = mod(grid.offsetY, pps);
  const g = (x: number, y: number): VttPoint => ({ x: round4((x - ox) / pps), y: round4((y - oy) / pps) });
  const imageWidth = Math.max(1, Math.round((W * ppg) / pps));
  const imageHeight = Math.max(1, Math.round((H * ppg) / pps));
  const data = floorBattleData(doc, floorId, 1);

  const lineOfSight: VttPoint[][] = [];
  for (const w of data.walls) {
    const pts: VttPoint[] = [];
    for (let i = 0; i + 1 < w.points.length; i += 2) pts.push(g(w.points[i], w.points[i + 1]));
    if (pts.length >= 2) lineOfSight.push(pts);
  }
  let secretDoors = 0;
  const portals: Dd2VttPortal[] = data.doors.map((d) => {
    const [x1, y1, x2, y2] = d.points;
    if (d.secret) secretDoors++;
    return {
      position: g((x1 + x2) / 2, (y1 + y2) / 2),
      bounds: [g(x1, y1), g(x2, y2)],
      rotation: round4(Math.atan2(y2 - y1, x2 - x1)),
      // A secret door goes out CLOSED whatever its state: the VTT has no "secret", and an open
      // gap where the players should see wall gives it away.
      closed: d.secret ? true : !d.open,
      freestanding: false,
    };
  });
  const lights: Dd2VttLight[] = [];
  for (const l of data.lighting.lights) {
    const dim = Math.max(l.dim, l.bright);
    if (dim <= 0) continue;
    lights.push({ position: g(l.x, l.y), range: round4(dim / fps), intensity: round4(l.intensity ?? 1), color: hexToArgb(l.colour), shadows: !l.ignoreWalls });
  }
  const squares = { x: round4(imageWidth / ppg), y: round4(imageHeight / ppg) };
  return {
    file: {
      format: DD2VTT_FORMAT,
      resolution: { map_origin: { x: round4(-ox / pps), y: round4(-oy / pps) }, map_size: squares, pixels_per_grid: ppg },
      line_of_sight: lineOfSight,
      objects_line_of_sight: [],
      portals,
      environment: { baked_lighting: false, ambient_light: ambientToArgb(data.lighting.ambient) },
      lights,
      image: '',
    },
    imageWidth,
    imageHeight,
    summary: { walls: lineOfSight.length, doors: portals.length, secretDoors, lights: lights.length, pxPerGrid: ppg, squares },
  };
}

/** One file name per floor: "<map>.dd2vtt", or "<map> - <floor>.dd2vtt" on a multi-floor map. */
export function vttFileStem(mapName: string, doc: Pick<MapProjectDoc, 'floors'>, floorId: string): string {
  const floors = docFloors(doc);
  if (floors.length < 2) return mapName || 'map';
  const f = floors.find((x) => x.id === floorId) ?? DEFAULT_FLOOR;
  return `${mapName || 'map'} - ${f.name}`;
}

// ------------------------------------------------------------------------------ import

/** A dd2vtt as read (without its image), every field checked. Bad entries are dropped and
 * counted, never thrown - a VTT file from some other tool is often a little off. */
export interface ParsedDd2Vtt {
  format: number | null;
  pixelsPerGrid: number;
  origin: VttPoint;
  mapSize: VttPoint | null;
  walls: VttPoint[][];
  portals: Array<{ a: VttPoint; b: VttPoint; closed: boolean }>;
  lights: Array<{ position: VttPoint; range: number; intensity: number; colour: string; shadows: boolean }>;
  bakedLighting: boolean;
  /** 0..1 darkness from `environment.ambient_light`. */
  ambient: number;
  skipped: number;
}

function readPoint(raw: unknown): VttPoint | null {
  return isObj(raw) && finite(raw.x) && finite(raw.y) ? { x: raw.x, y: raw.y } : null;
}

function readPolyline(raw: unknown): VttPoint[] | null {
  if (!Array.isArray(raw)) return null;
  const pts = raw.map(readPoint);
  if (pts.some((p) => !p) || pts.length < 2) return null;
  return pts as VttPoint[];
}

export function parseDd2vtt(raw: unknown): ParsedDd2Vtt {
  if (!isObj(raw)) throw new Error('Not a Universal VTT file (not a JSON object).');
  const res = raw.resolution;
  if (!isObj(res) || !finite(res.pixels_per_grid) || res.pixels_per_grid <= 0) throw new Error('Not a Universal VTT file (no resolution.pixels_per_grid).');
  let skipped = 0;
  const walls: VttPoint[][] = [];
  for (const key of ['line_of_sight', 'objects_line_of_sight'] as const) {
    const list = raw[key];
    if (!Array.isArray(list)) continue;
    for (const w of list) {
      const p = readPolyline(w);
      if (p) walls.push(p);
      else skipped++;
    }
  }
  const portals: ParsedDd2Vtt['portals'] = [];
  if (Array.isArray(raw.portals))
    for (const d of raw.portals) {
      const b = isObj(d) && Array.isArray(d.bounds) && d.bounds.length >= 2 ? [readPoint(d.bounds[0]), readPoint(d.bounds[1])] : null;
      if (!b || !b[0] || !b[1]) {
        skipped++;
        continue;
      }
      portals.push({ a: b[0], b: b[1], closed: (d as Record<string, unknown>).closed !== false });
    }
  const lights: ParsedDd2Vtt['lights'] = [];
  if (Array.isArray(raw.lights))
    for (const l of raw.lights) {
      const p = isObj(l) ? readPoint(l.position) : null;
      if (!p || !isObj(l) || !finite(l.range) || l.range <= 0) {
        skipped++;
        continue;
      }
      lights.push({ position: p, range: l.range, intensity: finite(l.intensity) ? Math.max(0, l.intensity) : 1, colour: argbToHex(l.color) ?? '#ffffff', shadows: l.shadows !== false });
    }
  const env = isObj(raw.environment) ? raw.environment : {};
  return {
    format: finite(raw.format) ? raw.format : null,
    pixelsPerGrid: res.pixels_per_grid,
    origin: readPoint(res.map_origin) ?? { x: 0, y: 0 },
    mapSize: readPoint(res.map_size),
    walls,
    portals,
    lights,
    bakedLighting: env.baked_lighting === true,
    ambient: argbToAmbient(env.ambient_light),
    skipped,
  };
}

export interface VttImportImage {
  /** The `editor_assets` row of the picture (kind 'map-image', anchored top-left). */
  editorAssetId: string;
  /** The stored picture (may be shrunk to fit 8192). */
  imageWidth: number;
  imageHeight: number;
  /** The source picture's size - what the map is sized from. */
  sourceWidth: number;
  sourceHeight: number;
}

export interface VttImportPlan {
  doc: MapProjectDoc;
  /** Image px per editor px of the source (1 unless the source was over MAX_CANVAS). */
  scale: number;
  summary: { walls: number; doors: number; lights: number; skipped: number; squares: VttPoint; pxPerSquare: number; night: number };
}

/** A NEW battlemap document from a parsed dd2vtt and its uploaded picture: the canvas is the
 * picture at its own pixels_per_grid, the picture is ONE stamp spanning it on a locked "Imported
 * map" layer (part of the art, unlike a trace), walls / doors / lights on the default layers, and
 * a dark ambient (when the lighting is not baked into the picture) becomes a night filter. */
export function buildVttImportDocument(p: ParsedDd2Vtt, img: VttImportImage, opts: { feetPerSquare?: number; ids?: (coll: 'walls' | 'doors' | 'lights') => string } = {}): VttImportPlan {
  const fps = opts.feetPerSquare ?? 5;
  const id = opts.ids ?? newVectorId;
  const srcW = Math.max(1, img.sourceWidth);
  const srcH = Math.max(1, img.sourceHeight);
  const k = Math.min(1, MAX_CANVAS / Math.max(srcW, srcH));
  const width = Math.max(MIN_CANVAS, Math.round(srcW * k));
  const height = Math.max(MIN_CANVAS, Math.round(srcH * k));
  const pps = p.pixelsPerGrid * k;
  const doc = createDocument({ mode: 'battlemap', width, height, pxPerSquare: pps, feetPerSquare: fps });
  doc.canvas.grid.offsetX = round4(mod(-p.origin.x * pps, pps));
  doc.canvas.grid.offsetY = round4(mod(-p.origin.y * pps, pps));
  // The picture already has its own grid painted on, as VTT maps usually do: keep ours hidden.
  doc.canvas.grid.visible = false;
  doc.canvas.grid.exported = false;
  const px = (q: VttPoint) => [round4((q.x - p.origin.x) * pps), round4((q.y - p.origin.y) * pps)];

  const objects = doc.groups.find((g) => g.id === 'objects')!;
  const layer = makeLayer('stamps', 'Imported map', { ySort: false });
  layer.locked = true;
  objects.layers.unshift(layer);
  const stamp: PlacedObject = { id: 'vttimage', asset: img.editorAssetId, x: 0, y: 0 };
  const s = (srcW * k) / Math.max(1, img.imageWidth);
  if (Math.abs(s - 1) > 1e-9) stamp.scale = s;
  doc.objects[layer.id] = [stamp];

  const wallLayer = doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'walls')!.id;
  const lightLayer = doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'lights')!.id;
  doc.walls = p.walls.map((w): WallItem => ({ id: id('walls'), layer: wallLayer, points: w.flatMap(px) }));
  doc.doors = p.portals.map((d): DoorItem => {
    const out: DoorItem = { id: id('doors'), layer: wallLayer, points: [...px(d.a), ...px(d.b)] };
    if (!d.closed) out.open = true;
    return out;
  });
  doc.lights = p.lights.map((l): LightItem => {
    const [x, y] = px(l.position);
    const dim = round4(l.range * fps);
    const out: LightItem = { id: id('lights'), layer: lightLayer, x, y, bright: round4(dim / 2), dim, colour: l.colour };
    if (l.intensity < 1) out.intensity = round4(l.intensity);
    if (!l.shadows) out.ignoreWalls = true;
    return out;
  });
  const night = p.bakedLighting ? 0 : p.ambient >= 0.05 ? p.ambient : 0;
  if (night > 0) {
    const effects = doc.groups.find((g) => g.id === 'effects')!;
    effects.layers.unshift(makeLayer('filter', 'Night', { ...FILTER_DEFAULTS.night, strength: night }));
  }
  doc.raw = { ...(doc.raw ?? {}), universalVtt: { format: p.format, pixelsPerGrid: p.pixelsPerGrid, origin: p.origin, mapSize: p.mapSize, bakedLighting: p.bakedLighting, ambient: p.ambient, skipped: p.skipped } };
  return {
    doc,
    scale: k,
    summary: {
      walls: doc.walls.length,
      doors: doc.doors.length,
      lights: doc.lights.length,
      skipped: p.skipped,
      squares: { x: round4(srcW / p.pixelsPerGrid), y: round4(srcH / p.pixelsPerGrid) },
      pxPerSquare: round4(pps),
      night,
    },
  };
}
