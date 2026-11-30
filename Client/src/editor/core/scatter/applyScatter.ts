/** Scatter on the editor (Phase 4): the brush's dabs (main thread, sync - a dab is a few hundred
 * cells, well under the 4 ms budget) and area fills (worker + GPU, `workers/scatter.worker.ts`;
 * node tests run the same CPU function synchronously). Objects go through the editor's object
 * funnel only: `objectStrokeAdd` for a drag, one object stroke chunked across frames for a big
 * fill - ONE undo step either way.
 *
 * Plain TS; no React, no Pixi. */
import { DEFAULT_STAMPS_LAYER_NAME } from '../objects/stampsLayer';
import { allLayers, findLayer } from '../document/createDocument';
import type { PlacedObject } from '../document/objects';
import type { Editor } from '../Editor';
import { capHalfWidthMask } from '../../../engine/sphereCap';
import type { Paths } from '../raster/polygon';
import { runScatterJobCpu, type LandTiles, type ScatterBackendPref, type ScatterClip, type ScatterJobInput, type ScatterJobOutput, type ScatterRegion } from './job';
import { footprintScale, footprintScales } from '../objects/footprint';
import { normalizeScatterParams, scatterGrid, scatterObject, SCATTER_DEFAULTS, SPACING_FACTOR_DEFAULT, UNITS, type ScatterParams } from './placement';

/** The knobs the tools and automation expose (Wonderdraft's tree / mountain brush, Plan/01 §8). */
export interface ScatterOptions {
  /** u32. */
  seed: number;
  /** Min anchor spacing as a fraction of the sprite footprint (scaled width). */
  spacing: number;
  /** 0..1 */
  density: number;
  /** Symbol scale, 1 = 100%. */
  scale: number;
  scaleJitter: number;
  /** Degrees. */
  rotJitter: number;
  flipChance: number;
  clip: ScatterClip;
  /** What existing objects block: 0 none, 1 this layer (default), 2 every stamps layer. */
  avoid: 0 | 1 | 2;
}

export const SCATTER_OPTION_DEFAULTS: ScatterOptions = {
  seed: 1,
  spacing: SPACING_FACTOR_DEFAULT,
  density: SCATTER_DEFAULTS.density,
  scale: SCATTER_DEFAULTS.scale,
  scaleJitter: SCATTER_DEFAULTS.scaleJitter,
  rotJitter: SCATTER_DEFAULTS.rotJitter,
  flipChance: SCATTER_DEFAULTS.flipChance,
  clip: 'all',
  avoid: 1,
};

/** A big fill is applied in chunks of this many objects per frame (one undo step). */
const APPLY_CHUNK = 5000;
/** Fills over this many objects are refused (raise the spacing / lower the density). */
export const MAX_FILL_OBJECTS = 250_000;

/** The assets to scatter: explicit ones, else the stamp palette. */
export function scatterAssets(editor: Editor, explicit?: readonly string[]): string[] {
  const ids = explicit && explicit.length ? explicit : editor.palette.assets;
  return [...new Set(ids.filter((a) => typeof a === 'string' && a))];
}

/** Mean footprint (scaled sprite width, world px) of the assets at symbol scale 1. */
export function paletteFootprint(editor: Editor, assets: readonly string[]): number {
  if (!assets.length) return 64;
  let sum = 0;
  for (const id of assets) {
    const a = editor.assets.get(id);
    sum += (a ? a.width : 64) * (a?.defaultScale ?? 1) * footprintScale(a, editor.doc);
  }
  return sum / assets.length;
}

/** World px spacing for these options and assets. */
export function scatterSpacingPx(editor: Editor, assets: readonly string[], o: Pick<ScatterOptions, 'spacing' | 'scale'>): number {
  return Math.max(1, Math.min(1024, paletteFootprint(editor, assets) * o.scale * o.spacing));
}

export function scatterParamsFor(editor: Editor, o: ScatterOptions, assets: readonly string[]): ScatterParams {
  return normalizeScatterParams({ seed: o.seed, spacing: scatterSpacingPx(editor, assets, o), density: o.density, scale: o.scale, scaleJitter: o.scaleJitter, rotJitter: o.rotJitter, flipChance: o.flipChance, assets: [...assets], assetScales: footprintScales(assets, (id) => editor.assets.get(id), editor.doc) });
}

/** The stamps layer to scatter on: explicit, else the active one, else the first. */
export function scatterLayerId(editor: Editor, explicit?: string): string | null {
  if (explicit) return findLayer(editor.doc, explicit)?.kind === 'stamps' ? explicit : null;
  const a = editor.activeLayer;
  if (a?.kind === 'stamps') return a.id;
  return allLayers(editor.doc).find((l) => l.kind === 'stamps')?.id ?? null;
}

/** The land mask's tiles (no copies unless `copy`), or null without a land layer. */
export function scatterLand(editor: Editor, copy: boolean): LandTiles | null {
  const land = allLayers(editor.doc).find((l) => l.kind === 'land');
  if (!land) return null;
  const store = editor.rasterFor(land.id);
  const tiles: Array<[number, Uint8Array]> = [];
  for (const [k, t] of store.entries()) tiles.push([k, copy ? t.slice() : t]);
  return { scale: store.scale, tileSize: store.tileSize, tiles };
}

/** Plan/10 GLB7: a globe (equirect) map, whose x wraps at the canvas width. */
export const scatterWrapsX = (editor: Editor): boolean => editor.doc.canvas.projection === 'equirect';

/** Existing anchors in a world box that block placement. On a globe map a box running past
 * either edge also finds the objects on the other side (real positions; the job wraps them). */
export function scatterBlockers(editor: Editor, layerId: string, avoid: 0 | 1 | 2, box: { minX: number; minY: number; maxX: number; maxY: number }, margin: number): Float64Array {
  if (avoid === 0) return new Float64Array(0);
  const q = { minX: box.minX - margin, minY: box.minY - margin, maxX: box.maxX + margin, maxY: box.maxY + margin };
  const layer = avoid === 1 ? layerId : undefined;
  const hits = editor.objectIndex.search(q, layer);
  if (scatterWrapsX(editor)) {
    const W = editor.doc.canvas.width;
    const seen = new Set(hits.map((e) => e.obj));
    for (const shift of [W, -W]) {
      const s = { ...q, minX: q.minX + shift, maxX: q.maxX + shift };
      if (s.maxX < 0 || s.minX > W) continue;
      for (const e of editor.objectIndex.search(s, layer)) {
        if (seen.has(e.obj)) continue;
        seen.add(e.obj);
        hits.push(e);
      }
    }
  }
  const out = new Float64Array(hits.length * 2);
  let k = 0;
  for (const e of hits) {
    out[k++] = e.obj.x;
    out[k++] = e.obj.y;
  }
  return out;
}

export function cellsToObjects(params: ScatterParams, cells: Int32Array): PlacedObject[] {
  const g = scatterGrid(params);
  const out: PlacedObject[] = new Array(cells.length / 2);
  for (let i = 0, k = 0; i < cells.length; i += 2, k++) out[k] = scatterObject(params, g, cells[i], cells[i + 1]);
  return out;
}

/** "trees" / "mountains" / "objects": the label noun, from the first asset's category. */
export function scatterNoun(editor: Editor, assets: readonly string[]): string {
  const cat = assets.length ? editor.assets.get(assets[0])?.category : null;
  return cat && /^[a-z][a-z -]*$/i.test(cat) ? cat.toLowerCase() : 'objects';
}

// ------------------------------------------------------------------------------ brush

/** One brush dab: the objects to add inside the circle (sync). `limit` caps new ones. `stretchX`
 * (Plan/10 GLB6, the globe) widens the circle into an ellipse rx = radius x stretchX; `sphere`
 * (GLB-S3, the globe dab) makes it the exact spherical cap instead (stretchX ignored) - on a globe
 * map the job wraps, so one call covers a dab across the seam. */
export function scatterDab(editor: Editor, layerId: string, x: number, y: number, radius: number, o: ScatterOptions, assets: readonly string[], limit?: number, stretchX = 1, sphere = false): PlacedObject[] {
  const params = scatterParamsFor(editor, o, assets);
  // Budget: a dab looks at ~16 r^2 / spacing^2 cells; spacing >= r / 32 keeps that under ~16K
  // (a few ms) however big the brush and small the stamps (charter S2: < 4 ms on the main thread).
  params.spacing = Math.max(params.spacing, radius / 32);
  const { width, height } = editor.doc.canvas;
  const hx = sphere ? capHalfWidthMask(y, radius, width, height) : radius * stretchX;
  // The same budget for the cap's box (2 hx x 2 r, and over a pole hx is W / 2): spacing >=
  // sqrt(hx r) / 32. At mid latitudes that is ~r / 32 again.
  if (sphere) params.spacing = Math.max(params.spacing, Math.sqrt(hx * radius) / 32);
  const box = { minX: x - hx, minY: y - radius, maxX: x + hx, maxY: y + radius };
  const input: ScatterJobInput = {
    params,
    canvas: { width, height },
    region: sphere ? { kind: 'circle', x, y, r: radius, sphere: true } : stretchX !== 1 ? { kind: 'circle', x, y, r: radius, rx: radius * stretchX } : { kind: 'circle', x, y, r: radius },
    clip: o.clip,
    land: o.clip === 'all' ? null : scatterLand(editor, false),
    blockers: scatterBlockers(editor, layerId, o.avoid, box, params.spacing),
    limit,
    ...(scatterWrapsX(editor) ? { wrapX: true } : {}),
  };
  return cellsToObjects(params, runScatterJobCpu(input).cells);
}

/** Spray off (Wonderdraft's default): one symbol exactly at the point, unless an existing one is
 * closer than the spacing. Its id and look are hashes of the quantised point and the seed. */
export function scatterSingle(editor: Editor, layerId: string, x: number, y: number, o: ScatterOptions, assets: readonly string[]): PlacedObject | null {
  const params = scatterParamsFor(editor, o, assets);
  if (x < 0 || y < 0 || x >= editor.doc.canvas.width || y >= editor.doc.canvas.height) return null;
  if (o.clip !== 'all') {
    const land = allLayers(editor.doc).find((l) => l.kind === 'land');
    const isLand = land ? editor.rasterFor(land.id).sample(x, y) >= 128 : true;
    if ((o.clip === 'land') !== isLand) return null;
  }
  if (o.avoid !== 0) {
    const s2 = params.spacing * params.spacing;
    const layer = o.avoid === 1 ? layerId : undefined;
    const near = editor.objectIndex.withinRadius(x, y, params.spacing, layer);
    if (near.some((n) => (n.x - x) ** 2 + (n.y - y) ** 2 < s2)) return null;
    // Globe map: a symbol just across the seam is just as near (Plan/10 GLB7).
    if (scatterWrapsX(editor)) {
      const W = editor.doc.canvas.width;
      const shift = x < params.spacing ? W : x > W - params.spacing ? -W : 0;
      if (shift && editor.objectIndex.withinRadius(x + shift, y, params.spacing, layer).some((n) => (n.x - x - shift) ** 2 + (n.y - y) ** 2 < s2)) return null;
    }
  }
  const xu = Math.round(x * UNITS);
  const yu = Math.round(y * UNITS);
  const g = scatterGrid(params);
  const obj = scatterObject(params, g, xu, yu);
  return { ...obj, id: `sp${g.seed.toString(36)}.${xu.toString(36)}.${yu.toString(36)}`, x: xu / UNITS, y: yu / UNITS };
}

// ------------------------------------------------------------------------------ fill

type ScatterRunner = (input: ScatterJobInput, backend: ScatterBackendPref) => Promise<ScatterJobOutput>;
let runner: ScatterRunner | null | undefined;
let probeRunner: (() => Promise<{ ok: boolean; detail: string } | null>) | null = null;

function workerRunner(): ScatterRunner | null {
  if (runner !== undefined) return runner;
  if (typeof Worker === 'undefined') return (runner = null);
  try {
    const worker = new Worker(new URL('../../workers/scatter.worker.ts', import.meta.url), { type: 'module' });
    let seq = 0;
    const pending = new Map<number, { resolve: (o: never) => void; reject: (e: Error) => void }>();
    worker.onmessage = (e: MessageEvent<{ id: number; out?: ScatterJobOutput; probe?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.out) p.resolve(e.data.out as never);
      else if ('probe' in e.data) p.resolve(e.data.probe as never);
      else p.reject(new Error(e.data.error ?? 'scatter worker failed'));
    };
    worker.onerror = () => {
      for (const p of pending.values()) p.reject(new Error('scatter worker crashed'));
      pending.clear();
    };
    const send = <T>(msg: Record<string, unknown>, transfer: Transferable[] = []) =>
      new Promise<T>((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve: resolve as (o: never) => void, reject });
        worker.postMessage({ id, ...msg }, transfer);
      });
    runner = (input, backend) => send<ScatterJobOutput>({ input, backend });
    probeRunner = () => send({ probe: true });
  } catch {
    runner = null;
  }
  return runner;
}

/** Tests: force the sync path (null) or a fake runner. */
export function setScatterRunner(r: ScatterRunner | null): void {
  runner = r;
}

/** The user's backend preference: localStorage['worldwatcher-scatter'] = 'cpu' forces the CPU. */
export function scatterBackendPref(): ScatterBackendPref {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem('worldwatcher-scatter') : null;
    return v === 'cpu' || v === 'gpu' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

/** Whether the worker's GPU self-test passed (null where there is no worker). */
export async function scatterGpuStatus(): Promise<{ ok: boolean; detail: string } | null> {
  if (!workerRunner() || !probeRunner) return null;
  return probeRunner();
}

/** Progress of the running fill (the options panel shows it). */
export const scatterProgress = { active: false, done: 0, total: 0, version: 0 };

export interface FillRequest {
  layerId?: string;
  region: ScatterRegion;
  clip?: ScatterClip;
  options?: Partial<ScatterOptions>;
  assets?: readonly string[];
  backend?: ScatterBackendPref;
  /** Count only - change nothing. */
  preview?: boolean;
}

export interface FillResult {
  changed: boolean;
  placed: number;
  layerId: string | null;
  label: string;
  spacing: number;
  candidates: number;
  eligible: number;
  backend: 'cpu' | 'gpu';
  /** Placement (worker / GPU) ms, and the whole call. */
  computeMs: number;
  ms: number;
  gpuRounds?: number;
  cpuFinished?: number;
}

/** Fill a region with objects: ONE undo step ("Scatter 1,204 trees"). Big fills compute in the
 * worker (GPU when it passes its self-test) and land in chunks of APPLY_CHUNK per frame. */
export async function scatterFill(editor: Editor, req: FillRequest): Promise<FillResult> {
  const t0 = performance.now();
  const o: ScatterOptions = { ...SCATTER_OPTION_DEFAULTS, ...req.options, clip: req.clip ?? req.options?.clip ?? SCATTER_OPTION_DEFAULTS.clip };
  const assets = scatterAssets(editor, req.assets);
  // AU6: a fill on a map with no stamps layer adds "Symbols" first (only when it will place).
  if (!req.preview && !req.layerId && assets.length && !scatterLayerId(editor)) void editor.addLayer('stamps', DEFAULT_STAMPS_LAYER_NAME);
  const layerId = scatterLayerId(editor, req.layerId);
  const params = scatterParamsFor(editor, o, assets);
  const base: FillResult = { changed: false, placed: 0, layerId, label: '', spacing: params.spacing, candidates: 0, eligible: 0, backend: 'cpu', computeMs: 0, ms: 0 };
  if (!assets.length) {
    editor.notify('Pick one or more stamps in the asset browser first.', 'warning');
    return base;
  }
  if (!req.preview) {
    const blocked = editor.objectEditBlocker(layerId);
    if (blocked) {
      editor.notify(blocked, 'warning');
      return base;
    }
  }
  const canvas = { width: editor.doc.canvas.width, height: editor.doc.canvas.height };
  const needsLand = o.clip !== 'all' || req.region.kind === 'connected';
  const run = workerRunner();
  const input: ScatterJobInput = {
    params,
    canvas,
    region: req.region,
    clip: o.clip,
    land: needsLand ? scatterLand(editor, !!run) : null,
    blockers: layerId ? scatterBlockers(editor, layerId, o.avoid, { minX: 0, minY: 0, maxX: canvas.width, maxY: canvas.height }, 0) : new Float64Array(0),
    ...(scatterWrapsX(editor) ? { wrapX: true } : {}),
  };
  const backend = req.backend ?? scatterBackendPref();
  const out = run ? await run(input, backend) : runScatterJobCpu(input);
  const noun = scatterNoun(editor, assets);
  const n = out.cells.length / 2;
  const label = `Scatter ${n.toLocaleString('en-US')} ${noun}`;
  const res: FillResult = { ...base, placed: n, label, candidates: out.candidates, eligible: out.eligible, backend: out.backend, computeMs: out.ms, gpuRounds: out.gpuRounds, cpuFinished: out.cpuFinished };
  if (req.preview || !n || !layerId) return { ...res, ms: performance.now() - t0 };
  if (n > MAX_FILL_OBJECTS) {
    editor.notify(`That fill would place ${n.toLocaleString('en-US')} objects (the limit is ${MAX_FILL_OBJECTS.toLocaleString('en-US')}) - raise the spacing or lower the density.`, 'warning');
    return { ...res, placed: 0, ms: performance.now() - t0 };
  }
  const objects = cellsToObjects(params, out.cells);
  let changed: boolean;
  if (objects.length <= APPLY_CHUNK) changed = await editor.editObjects(layerId, label, { put: objects, remove: [] });
  else {
    // One object stroke, chunked across frames so the page stays responsive; one undo step.
    if (!editor.beginObjectStroke(layerId, label)) return { ...res, placed: 0, ms: performance.now() - t0 };
    scatterProgress.active = true;
    scatterProgress.total = objects.length;
    try {
      for (let i = 0; i < objects.length; i += APPLY_CHUNK) {
        editor.objectStrokeAdd({ put: objects.slice(i, i + APPLY_CHUNK), remove: [] });
        scatterProgress.done = Math.min(objects.length, i + APPLY_CHUNK);
        scatterProgress.version++;
        if (i + APPLY_CHUNK < objects.length) await nextFrame();
      }
    } finally {
      scatterProgress.active = false;
      scatterProgress.version++;
      await editor.endObjectStroke(label);
    }
    changed = true;
  }
  return { ...res, changed, ms: performance.now() - t0 };
}

const nextFrame = () => new Promise<void>((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)));

/** Convenience: a fill region from a selection / polygon. */
export const pathsRegion = (paths: Paths): ScatterRegion => ({ kind: 'paths', paths });
