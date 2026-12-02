/** `world.describe` (Plan 12 S1, checklist NM2): the map as Claude should read it before planning -
 * compact JSON, a few kB at most. Canvas, then LANDMASSES with stable-per-call ids L1.. (connected
 * components of the land mask on a coarse grid, largest first, small islands summarised), an
 * elevation summary, rivers, territories, pins and labels - each list capped.
 *
 * Why: the chat used to re-run `landmass.generate` to "find" the island it was asked to divide.
 * With landmass ids it can say "territories on L1" and never touch the land.
 *
 * The core (`describeWorld`, `sampleMaskGrid`, `landmasses`) is pure and node-tested; only
 * `describeEditorWorld` reads an Editor. */
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { ELEVATION_LAYER_ID } from '../document/elevation';
import type { LabelItem } from '../document/labels';
import type { PinItem } from '../document/pins';
import type { RiverItem } from '../document/rivers';
import type { RegionItem } from '../document/vector';
import { normalizePeopleRecord } from '../worldgen/people/record';
import type { PeopleRecord } from '../worldgen/people/types';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What `sampleMaskGrid` reads: a SparseMaskTiles (R8) or a test double. */
export interface MaskSource {
  readonly tileSize: number;
  readonly scale: number;
  readonly maskWidth: number;
  readonly maskHeight: number;
  readonly channels?: number;
  getTile(tx: number, ty: number): Uint8Array | undefined;
}

/** A coarse sample of a mask: cell (i, j) covers image px [ox + i*cell, ox + (i+1)*cell). */
export interface MaskGrid {
  w: number;
  h: number;
  /** Image px per cell. */
  cell: number;
  ox: number;
  oy: number;
  data: Uint8Array;
}

/** Longest side of the sampling grid. 512 keeps a 16K map at 32 px a cell, ~2 ms. */
export const DESCRIBE_GRID_MAX = 512;
/** Output budget: the JSON is trimmed (lists shortened) until it fits. */
export const DESCRIBE_MAX_CHARS = 4000;
const MAX_LANDMASSES = 10;
const MAX_TERRITORIES = 24;
const MAX_PINS = 24;
const MAX_LABELS = 40;
const MAX_RIVERS = 12;
const MAX_PEAKS = 5;
const MAX_KINGDOMS = 16;

/** Sample a mask at <= `maxSide` cells on the long side of `rect` (default the whole image), one
 * point per cell (its centre). Never finer than the mask itself. */
export function sampleMaskGrid(src: MaskSource, imageW: number, imageH: number, maxSide = DESCRIBE_GRID_MAX, rect?: Rect | null): MaskGrid {
  const r = clampRect(rect ?? { x: 0, y: 0, width: imageW, height: imageH }, imageW, imageH);
  const cell = Math.max(1 / src.scale, Math.max(r.width, r.height) / maxSide);
  const w = Math.max(1, Math.ceil(r.width / cell));
  const h = Math.max(1, Math.ceil(r.height / cell));
  const data = new Uint8Array(w * h);
  const ts = src.tileSize;
  const ch = src.channels ?? 1;
  for (let j = 0; j < h; j++) {
    const my = Math.floor((r.y + (j + 0.5) * cell) * src.scale);
    if (my < 0 || my >= src.maskHeight) continue;
    const ty = Math.floor(my / ts);
    const oy = my - ty * ts;
    for (let i = 0; i < w; i++) {
      const mx = Math.floor((r.x + (i + 0.5) * cell) * src.scale);
      if (mx < 0 || mx >= src.maskWidth) continue;
      const tx = Math.floor(mx / ts);
      const tile = src.getTile(tx, ty);
      if (!tile) continue;
      data[j * w + i] = tile[(oy * ts + (mx - tx * ts)) * ch];
    }
  }
  return { w, h, cell, ox: r.x, oy: r.y, data };
}

function clampRect(r: Rect, W: number, H: number): Rect {
  const x = Math.max(0, Math.min(W, r.x));
  const y = Math.max(0, Math.min(H, r.y));
  return { x, y, width: Math.max(1, Math.min(W, r.x + r.width) - x), height: Math.max(1, Math.min(H, r.y + r.height) - y) };
}

export interface Landmass {
  id: string;
  /** Map units² (canvas.units). */
  area: number;
  /** Share of the described area that is this landmass, 0..1. */
  share: number;
  /** Image px. */
  centre: { x: number; y: number };
  bbox: Rect;
  /** Crosses the globe's seam (equirect maps). */
  wraps?: boolean;
}

export interface LandmassResult {
  /** Largest first, at most MAX_LANDMASSES. */
  list: Landmass[];
  /** Everything after the list. */
  smaller: { count: number; area: number } | null;
  /** Component index per cell (-1 = sea), in `list` order for the listed ones. */
  labels: Int32Array;
  landShare: number;
}

/** 4-connected components of `grid` cells >= `threshold`. `wrapX`: the left and right columns
 * touch (a globe). Pure. */
export function landmasses(grid: MaskGrid, perPixel: number, opts: { wrapX?: boolean; threshold?: number; max?: number } = {}): LandmassResult {
  const { w, h, data, cell } = grid;
  const thr = opts.threshold ?? 128;
  const labels = new Int32Array(w * h).fill(-1);
  type Comp = { n: number; sx: number; sy: number; x0: number; y0: number; x1: number; y1: number; wraps: boolean };
  const comps: Comp[] = [];
  const stack: number[] = [];
  let land = 0;
  for (let start = 0; start < w * h; start++) {
    if (data[start] < thr || labels[start] !== -1) continue;
    const id = comps.length;
    const c: Comp = { n: 0, sx: 0, sy: 0, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, wraps: false };
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const k = stack.pop()!;
      const x = k % w;
      const y = (k - x) / w;
      c.n++;
      c.sx += x;
      c.sy += y;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      const visit = (nx: number, ny: number, wrapped: boolean) => {
        const nk = ny * w + nx;
        if (data[nk] < thr || labels[nk] !== -1) return;
        if (wrapped) c.wraps = true;
        labels[nk] = id;
        stack.push(nk);
      };
      if (x > 0) visit(x - 1, y, false);
      else if (opts.wrapX && w > 1) visit(w - 1, y, true);
      if (x < w - 1) visit(x + 1, y, false);
      else if (opts.wrapX && w > 1) visit(0, y, true);
      if (y > 0) visit(x, y - 1, false);
      if (y < h - 1) visit(x, y + 1, false);
    }
    land += c.n;
    comps.push(c);
  }
  const order = comps.map((_, i) => i).sort((a, b) => comps[b].n - comps[a].n || a - b);
  const max = opts.max ?? MAX_LANDMASSES;
  const rank = new Int32Array(comps.length);
  order.forEach((ci, r) => (rank[ci] = r));
  for (let k = 0; k < labels.length; k++) if (labels[k] >= 0) labels[k] = rank[labels[k]];
  const unit2 = (cell * perPixel) ** 2;
  const total = w * h;
  const list: Landmass[] = order.slice(0, max).map((ci, r) => {
    const c = comps[ci];
    return {
      id: `L${r + 1}`,
      area: round3(c.n * unit2),
      share: round3(c.n / total),
      centre: { x: Math.round(grid.ox + (c.sx / c.n + 0.5) * cell), y: Math.round(grid.oy + (c.sy / c.n + 0.5) * cell) },
      bbox: { x: Math.round(grid.ox + c.x0 * cell), y: Math.round(grid.oy + c.y0 * cell), width: Math.round((c.x1 - c.x0 + 1) * cell), height: Math.round((c.y1 - c.y0 + 1) * cell) },
      ...(c.wraps ? { wraps: true } : {}),
    };
  });
  const rest = order.slice(max);
  const restCells = rest.reduce((s, ci) => s + comps[ci].n, 0);
  return { list, smaller: rest.length ? { count: rest.length, area: round3(restCells * unit2) } : null, labels, landShare: round3(land / total) };
}

/** Three significant figures (areas span 10 to 10^8 units²). */
export function round3(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  const p = Math.pow(10, 2 - Math.floor(Math.log10(Math.abs(v))));
  return Math.round(v * p) / p;
}

/** Polygon area (image px², shoelace) of FLAT points. */
export function polygonArea(points: readonly number[]): number {
  let a = 0;
  const n = points.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += points[2 * i] * points[2 * j + 1] - points[2 * j] * points[2 * i + 1];
  }
  return Math.abs(a) / 2;
}

/** Bounding box of FLAT points. */
export function pointsBounds(points: readonly number[]): Rect | null {
  if (points.length < 2) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const inside = (r: Rect | null | undefined, x: number, y: number) => !r || (x >= r.x && y >= r.y && x <= r.x + r.width && y <= r.y + r.height);
const roundRect = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });

export interface WorldDescribeInput {
  name?: string;
  mode?: string;
  canvas: { width: number; height: number; units: { name: string; perPixel: number }; projection?: 'flat' | 'equirect' };
  /** The land mask sampled (null = no land layer / no land). */
  land: MaskGrid | null;
  /** The elevation layer sampled on the SAME grid as `land`, when it has data. */
  elevation?: MaskGrid | null;
  rivers?: readonly RiverItem[];
  regions?: readonly RegionItem[];
  pins?: readonly PinItem[];
  labels?: readonly LabelItem[];
  /** A pin group's (pins layer's) name. */
  pinGroupName?: (layerId: string) => string | undefined;
  area?: Rect | null;
  /** Plan 12 S6: `doc.people` - what the people stage made (kingdoms, settlements). */
  people?: PeopleRecord | null;
}

/** Plan 12 S6: the settled map in a few lines - kingdoms with their capitals, settlement counts. */
function peopleSummary(rec: PeopleRecord): Record<string, unknown> {
  const byPin = new Map(rec.settlements.map((s) => [s.pinId, s]));
  const byTier: Record<string, number> = {};
  for (const s of rec.settlements) byTier[s.tier] = (byTier[s.tier] ?? 0) + 1;
  return {
    settlements: { count: rec.settlements.length, ...byTier },
    ...(rec.kingdoms.length
      ? {
          kingdoms: rec.kingdoms.slice(0, MAX_KINGDOMS).map((k, i) => ({
            name: k.name,
            ...(k.capital && byPin.get(k.capital) ? { capital: byPin.get(k.capital)!.name } : {}),
            settlements: rec.settlements.filter((s) => s.kingdom === i).length,
            provinces: k.provinces.length,
            ...(k.regionIds[0] ? { territory: k.regionIds[0] } : {}),
          })),
        }
      : {}),
    ...(rec.cultures.length ? { languages: rec.cultures.map((c) => c.language || c.name) } : {}),
    ...(rec.strongholds.length ? { strongholds: rec.strongholds.length } : {}),
    ...(rec.landmarks.length ? { landmarks: rec.landmarks.length } : {}),
    ...(rec.roads ? { roads: rec.roads } : {}),
    ...(rec.seaLanes ? { seaLanes: rec.seaLanes } : {}),
  };
}

/** The description as a plain JSON object, trimmed to DESCRIBE_MAX_CHARS. Pure. */
export function describeWorld(input: WorldDescribeInput, maxChars = DESCRIBE_MAX_CHARS): Record<string, unknown> {
  const { canvas } = input;
  const perPixel = canvas.units.perPixel || 1;
  const area = input.area ? roundRect(input.area) : null;
  const out: Record<string, unknown> = {
    ...(input.name ? { name: input.name } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    canvas: { width: canvas.width, height: canvas.height, units: canvas.units.name, perPixel, projection: canvas.projection ?? 'flat' },
    ...(area ? { area } : {}),
    coords: 'image px, (0,0) = top-left',
  };

  let comps: LandmassResult | null = null;
  if (input.land) {
    comps = landmasses(input.land, perPixel, { wrapX: !area && canvas.projection === 'equirect' });
    out.land = comps.list.length ? { share: comps.landShare, landmasses: comps.list, ...(comps.smaller ? { smallerIslands: comps.smaller } : {}) } : { share: 0, landmasses: [], note: 'No land yet.' };
  } else out.land = { share: 0, landmasses: [], note: 'No land yet.' };

  const elev = input.elevation && input.land && input.elevation.w === input.land.w && input.elevation.h === input.land.h ? input.elevation : null;
  if (elev && comps) out.elevation = elevationSummary(elev, comps);

  const rivers = (input.rivers ?? []).filter((r) => r.points.length >= 4 && (!area || anyPointInside(r.points, area)));
  if (rivers.length)
    out.rivers = {
      count: rivers.length,
      list: rivers.slice(0, MAX_RIVERS).map((r) => ({
        id: r.id,
        from: { x: Math.round(r.points[0]), y: Math.round(r.points[1]) },
        to: { x: Math.round(r.points[r.points.length - 2]), y: Math.round(r.points[r.points.length - 1]) },
        width: r.width,
      })),
    };

  const regions = (input.regions ?? [])
    .map((t) => ({ t, b: pointsBounds(t.points) }))
    .filter(({ b }) => b && inside(area, b.x + b.width / 2, b.y + b.height / 2));
  if (regions.length)
    out.territories = {
      count: regions.length,
      list: regions.slice(0, MAX_TERRITORIES).map(({ t, b }) => ({
        id: t.id,
        ...(t.name ? { name: t.name } : {}),
        ...(t.factionId ? { factionId: t.factionId } : {}),
        ...(t.gmOnly ? { gmOnly: true } : {}),
        area: round3(polygonArea(t.points) * perPixel * perPixel),
        centre: { x: Math.round(b!.x + b!.width / 2), y: Math.round(b!.y + b!.height / 2) },
        ...(comps && input.land ? onLandmass(input.land, comps, b!.x + b!.width / 2, b!.y + b!.height / 2) : {}),
      })),
    };

  const pins = (input.pins ?? []).filter((p) => inside(area, p.x, p.y));
  if (pins.length)
    out.pins = {
      count: pins.length,
      list: pins.slice(0, MAX_PINS).map((p) => ({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), ...(p.link ? { link: p.link.type } : { link: null }), ...(input.pinGroupName?.(p.layer) ? { group: input.pinGroupName(p.layer) } : {}) })),
    };

  const labels = (input.labels ?? []).filter((l) => inside(area, l.x, l.y));
  if (labels.length)
    out.labels = {
      count: labels.length,
      list: labels.slice(0, MAX_LABELS).map((l) => ({ id: l.id, text: l.text.replace(/\s+/g, ' ').trim().slice(0, 40), x: Math.round(l.x), y: Math.round(l.y) })),
    };

  if (input.people) out.people = peopleSummary(input.people);

  return fitBudget(out, maxChars);
}

function anyPointInside(points: readonly number[], r: Rect): boolean {
  for (let i = 0; i + 1 < points.length; i += 2) if (inside(r, points[i], points[i + 1])) return true;
  return false;
}

/** Which listed landmass the point is on, if any. */
function onLandmass(grid: MaskGrid, comps: LandmassResult, x: number, y: number): { landmass?: string } {
  const i = Math.floor((x - grid.ox) / grid.cell);
  const j = Math.floor((y - grid.oy) / grid.cell);
  if (i < 0 || j < 0 || i >= grid.w || j >= grid.h) return {};
  const k = comps.labels[j * grid.w + i];
  return k >= 0 && k < comps.list.length ? { landmass: comps.list[k].id } : {};
}

function elevationSummary(elev: MaskGrid, comps: LandmassResult): Record<string, unknown> {
  let max = 0;
  let sum = 0;
  let n = 0;
  for (let k = 0; k < elev.data.length; k++) {
    if (comps.labels[k] < 0) continue;
    const v = elev.data[k];
    if (v > max) max = v;
    sum += v;
    n++;
  }
  if (!max) return { note: 'Flat - no heights painted.' };
  // Peaks: the highest cells, each suppressing its neighbourhood (8 % of the long side).
  const radius = Math.max(2, Math.round(Math.max(elev.w, elev.h) * 0.08));
  const taken: Array<{ i: number; j: number }> = [];
  const idx = Array.from({ length: elev.data.length }, (_, k) => k)
    .filter((k) => comps.labels[k] >= 0 && elev.data[k] > 0)
    .sort((a, b) => elev.data[b] - elev.data[a] || a - b);
  const peaks: Array<Record<string, unknown>> = [];
  for (const k of idx) {
    if (peaks.length >= MAX_PEAKS) break;
    const i = k % elev.w;
    const j = (k - i) / elev.w;
    if (taken.some((t) => Math.abs(t.i - i) <= radius && Math.abs(t.j - j) <= radius)) continue;
    taken.push({ i, j });
    const lm = comps.labels[k];
    peaks.push({
      x: Math.round(elev.ox + (i + 0.5) * elev.cell),
      y: Math.round(elev.oy + (j + 0.5) * elev.cell),
      height: elev.data[k],
      ...(lm < comps.list.length ? { landmass: comps.list[lm].id } : {}),
    });
  }
  return { scale: '0..255', max, meanOnLand: Math.round(sum / Math.max(1, n)), peaks };
}

/** Shorten the longest lists until the JSON fits. */
function fitBudget(out: Record<string, unknown>, maxChars: number): Record<string, unknown> {
  const lists: Array<{ get: () => unknown[] | undefined; set: (l: unknown[]) => void }> = [];
  for (const key of ['labels', 'pins', 'territories', 'rivers'] as const) {
    const block = out[key] as { list?: unknown[] } | undefined;
    if (block?.list) lists.push({ get: () => block.list, set: (l) => (block.list = l) });
  }
  const people = out.people as { kingdoms?: unknown[] } | undefined;
  if (people?.kingdoms) lists.push({ get: () => people.kingdoms, set: (l) => (people.kingdoms = l) });
  const land = out.land as { landmasses?: unknown[] } | undefined;
  if (land?.landmasses) lists.push({ get: () => land.landmasses, set: (l) => (land.landmasses = l) });
  let guard = 0;
  while (JSON.stringify(out).length > maxChars && guard++ < 200) {
    const longest = lists.filter((l) => (l.get()?.length ?? 0) > 1).sort((a, b) => (b.get()!.length - a.get()!.length))[0];
    if (!longest) break;
    const l = longest.get()!;
    longest.set(l.slice(0, Math.max(1, Math.floor(l.length * 0.75))));
    out.truncated = true;
  }
  return out;
}

/** The open map, described (`world.describe`). */
export function describeEditorWorld(editor: Editor, area?: Rect | null): Record<string, unknown> {
  const doc = editor.doc;
  const c = doc.canvas;
  const landId = allLayers(doc).find((l) => l.kind === 'land')?.id;
  const landStore = landId ? editor.raster.get(landId) : undefined;
  const land = landStore && landStore.tileCount > 0 ? sampleMaskGrid(landStore, c.width, c.height, DESCRIBE_GRID_MAX, area) : null;
  const elevStore = editor.raster.get(ELEVATION_LAYER_ID);
  const elevation = land && elevStore && elevStore.tileCount > 0 ? sampleMaskGrid(elevStore, c.width, c.height, DESCRIBE_GRID_MAX, area) : null;
  const layers = allLayers(doc);
  return describeWorld({
    name: editor.name,
    mode: doc.mode,
    canvas: { width: c.width, height: c.height, units: c.units, projection: c.projection },
    land,
    elevation: elevation && land && elevation.w === land.w && elevation.h === land.h ? elevation : null,
    rivers: doc.rivers ?? [],
    regions: doc.regions,
    pins: doc.pins,
    labels: doc.labels,
    pinGroupName: (id) => layers.find((l) => l.id === id)?.name,
    area: area ?? null,
    people: normalizePeopleRecord(doc.people),
  });
}
