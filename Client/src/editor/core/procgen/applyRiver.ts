/** Lay a river into the map-wide freshwater mask as ONE undo step ("River") through the editor's
 * raster funnel - shared by the river tool (Shift+K) and the automation command `river.add`.
 *
 * Small rivers are built and rasterised right here with `editRaster`. Past SYNC_MAX_AREA mask px
 * of estimated work (or a long course, whose stroke alone takes a few ms) everything - building
 * the stroke too - goes to a `RiverRunner` (the river worker in the browser, installed by
 * editor/workers/riverWorker.ts) through `editRasterAsync`, so a map-long river never blocks a
 * frame (charter S2). Both paths run `buildRiverStroke` + `runRiverJob`, so the bytes are the
 * same either way. Tiles are written with `replaceTile` (captured), never putTile/setTile.
 *
 * This file lays the WATER and nothing else. Since Plan/11 UI4 a river also records what it was
 * in `doc.rivers`, so it can be selected and re-drawn - that is procgen/riverEdit.ts, which wraps
 * this in the same history group. Pure: no React, no Pixi, no DOM. */
import { ensureFreshwaterLayer } from '../document/freshwater';
import type { Editor } from '../Editor';
import { SYNC_MAX_AREA } from '../tools/lassoActions';
import {
  dedupePoints,
  normalizeRiverParams,
  planRiver,
  riverSeedFor,
  runRiverJob,
  unwrapRiverPoints,
  RIVER_DEFAULTS,
  type RiverGeometry,
  type RiverJobInput,
  type RiverJobOutput,
  type RiverParams,
  type RiverPlan,
  type RiverPoint,
  type RiverStroke,
} from './river';

export { planRiver, type RiverPlan };

export const RIVER_UNDO_LABEL = 'River';

/** Courses longer than this (world px) build their stroke off the main thread (~1 ms per 2000 px). */
export const SYNC_MAX_COURSE = 4000;

/** Where big rivers are built and rasterised. Both steps are pure functions of their input. */
export interface RiverRunner {
  plan(points: RiverPoint[], params: RiverParams, geometry: RiverGeometry): Promise<RiverPlan>;
  run(input: RiverJobInput): Promise<RiverJobOutput>;
}

export const syncRiverRunner: RiverRunner = {
  async plan(points, params, geometry) {
    return planRiver(points, params, geometry);
  },
  async run(input) {
    return runRiverJob(input);
  },
};

let runner: RiverRunner | null = null;

/** Install where big rivers are laid (the browser's river worker). null = main thread. */
export function setRiverRunner(r: RiverRunner | null): void {
  runner = r;
}

/** Where to build and rasterise rivers right now: the worker in the browser, else right here. */
export function riverRunner(): RiverRunner {
  return runner ?? syncRiverRunner;
}

export interface RiverResult {
  /** Pixels changed and one undo step was recorded. */
  changed: boolean;
  params: RiverParams;
  /** World px along the final (meandering) centreline. */
  length: number;
  samples: number;
  /** Tiles the river rewrote. */
  tiles: number;
  worker: boolean;
  ms: number;
}

/** Fill defaults (Wonderdraft's) and derive the seed from the source point when none is given. */
export function riverParamsFor(points: ReadonlyArray<RiverPoint>, p: Partial<RiverParams>): RiverParams {
  return normalizeRiverParams({ ...RIVER_DEFAULTS, ...p, seed: p.seed ?? riverSeedFor(points) });
}

export function riverGeometry(editor: Editor): RiverGeometry {
  const g: RiverGeometry = { width: editor.doc.canvas.width, height: editor.doc.canvas.height, scale: editor.doc.raster.scale, tileSize: editor.doc.raster.tileSize };
  // Plan/10 GLB7: on a globe map a river may cross the left-right seam (river.ts "GLOBE MAPS").
  if (editor.doc.canvas.projection === 'equirect') g.wrapX = true;
  return g;
}

/** The tool options (`editor.toolOptions('river')`) as river params; fadeIn/taper are 0/1. */
export function riverParamsFromOptions(o: Record<string, number | undefined>): Partial<RiverParams> {
  return {
    width: o.width,
    roughness: o.roughness,
    meander: o.meander,
    fadeIn: o.fadeIn === undefined ? undefined : o.fadeIn >= 0.5,
    taper: o.taper === undefined ? undefined : o.taper >= 0.5,
  };
}

/** Course length (world px) along the clicked points. */
export function courseLength(points: ReadonlyArray<RiverPoint>): number {
  let L = 0;
  for (let i = 1; i < points.length; i++) L += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return L;
}

/** Cheap estimate of the rasteriser's work in mask px, from the course alone (no stroke): the
 * band the banks sweep, times the overlap of neighbouring capsules. */
export function estimateRiverWork(points: ReadonlyArray<RiverPoint>, p: RiverParams, g: RiverGeometry): number {
  const r = (p.width / 2) * (1 + 0.45 * p.roughness) + p.roughness + 3 / g.scale;
  const L = courseLength(points) * (1 + Math.min(1, p.meander / 40) * 0.4);
  return (L * 2 * r + Math.PI * r * r) * g.scale * g.scale * 3;
}

/** Rasterise a river into the freshwater mask: one "River" undo step. */
export async function addRiver(editor: Editor, points: ReadonlyArray<RiverPoint>, partial: Partial<RiverParams> = {}): Promise<RiverResult> {
  const pts = dedupePoints(points);
  const params = riverParamsFor(pts, partial);
  const none: RiverResult = { changed: false, params, length: 0, samples: 0, tiles: 0, worker: false, ms: 0 };
  if (pts.length < 2) {
    editor.notify('A river needs at least two points - click its source, then its course to the mouth.', 'warning');
    return none;
  }
  const geometry = riverGeometry(editor);
  const course = geometry.wrapX ? unwrapRiverPoints(pts, geometry.width) : pts; // for the size estimate
  const big = !!runner && (courseLength(course) > SYNC_MAX_COURSE || estimateRiverWork(course, params, geometry) > SYNC_MAX_AREA);
  const layerId = await ensureFreshwaterLayer(editor);
  let out: RiverJobOutput | null = null;
  let stroke: RiverStroke | null = null;
  const install = (o: RiverJobOutput) => (s: { replaceTile(k: number, t: Uint8Array | null): void }) => o.tiles.forEach(([k, t]) => s.replaceTile(k, t));
  let changed: boolean;
  if (!big) {
    const plan = planRiver(pts, params, geometry);
    stroke = plan.stroke;
    if (!stroke) return tooShort(editor, none);
    const st = stroke;
    changed = await editor.editRaster(layerId, RIVER_UNDO_LABEL, (store) => {
      // Read-only views of the existing tiles are enough: the job writes fresh arrays.
      const tiles = existing(plan.keys, (k) => store.getTileByKey(k), false);
      out = runRiverJob({ geometry, stroke: st, tiles });
      install(out)(store);
    });
  } else {
    const r = runner!;
    let planned = false;
    changed = await editor.editRasterAsync(layerId, RIVER_UNDO_LABEL, async (store) => {
      const plan = await r.plan(pts, params, geometry);
      planned = true;
      stroke = plan.stroke;
      if (!stroke) return null;
      // The layer is busy (strokes and other edits refused) until this edit lands, so reading
      // its tiles after the await still reads what the writer will replace. Copies: transferred.
      const tiles = existing(plan.keys, (k) => store.getTileByKey(k), true);
      out = await r.run({ geometry, stroke, tiles });
      return out.tiles.length ? install(out) : null;
    });
    if (planned && !stroke) return tooShort(editor, none);
  }
  const o = out as RiverJobOutput | null;
  const st = stroke as RiverStroke | null;
  return { changed, params, length: st?.length ?? 0, samples: st?.hw.length ?? 0, tiles: o?.tiles.length ?? 0, worker: big, ms: o?.ms ?? 0 };
}

function tooShort(editor: Editor, none: RiverResult): RiverResult {
  editor.notify('That river is too short to draw - spread its points out.', 'warning');
  return none;
}

function existing(keys: number[], get: (k: number) => Uint8Array | undefined, copy: boolean): Array<[number, Uint8Array]> {
  const out: Array<[number, Uint8Array]> = [];
  for (const k of keys) {
    const t = get(k);
    if (t) out.push([k, copy ? t.slice() : t]);
  }
  return out;
}
