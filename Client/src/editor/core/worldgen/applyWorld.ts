/** Plan 12 S2: run the world engine against an open editor.
 *
 * `applyWorld` = plates + relief in a worker, then the land and elevation tiles across a worker
 * pool, written as ONE undo step ("Generate world"): the land edit, the elevation edit and the
 * `doc.worldgen` record share a history group (joining an automation batch's group if one is
 * open). `regenerateWorldStage` redoes one stage from the stored settings:
 *
 *   - 'world'    - everything (optionally with a new seed)
 *   - 'relief'   - the heights only, laid over the land AS IT IS NOW (hand-edited coasts are kept;
 *                  land the engine has as sea gets the lowest height)
 *   - 'features' - volcanoes, rock and ores only (nothing on the canvas changes)
 *   - 'water'    - (S3) lakes and rivers only: the freshwater mask, `doc.rivers` and the water
 *                  record are rewritten from the engine; land and heights stay as they are
 *
 * S3: a world run also writes WATER - the lakes into the freshwater mask (rendered beside the
 * land tiles), then every river laid with the river rasteriser (the same bytes the river tool
 * writes) and recorded in `doc.rivers`, so each one can be picked up and re-drawn like a
 * hand-laid river. Generating replaces the map's freshwater and rivers: they belonged to the old
 * land. All of it is inside the same undo step.
 *
 * Where the work runs is a `WorldgenRunner`: synchronous here (node tests), workers in the browser
 * (editor/workers/worldgenPool.ts installs them). Progress goes out through `worldgenProgress.ts`,
 * which the editor's progress card listens to. Pure: no React, no DOM. */
import type { Editor } from '../Editor';
import { ensureElevationLayer } from '../document/elevation';
import { landLayerId } from '../procgen/applyLandmass';
import { buildClimateFields, buildTileInputs, buildWorld, fullGridSize, WORLD_CELLS, worldRecord, type StageListener, type WorldRunSpec } from './pipeline';
import type { ClimateFields } from './climateRecord';
import { ensureFreshwaterLayer } from '../document/freshwater';
import { riverItemParams, riverPoints, type RiverItem } from '../document/rivers';
import { riverGeometry, riverRunner } from '../procgen/applyRiver';
import { normalizeWorldgen, type WorldgenRecord, type WorldStageId } from './record';
import { renderWorldTile, tileInputsOf, type TileInputs, type WorldMaskGrid, type WorldTile } from './raster';

export { tileInputsOf };
import { cosT } from '../props/math';
import { meshDomain } from './mesh';
import { normalizeWorldSettings, type WorldSettings } from './settings';
import { finishProgress, startProgress, stageProgress, type ProgressHandle } from './worldgenProgress';
import { BIOME_MATERIALS } from './biomes';
import { allLayers } from '../document/createDocument';
import { RASTER_SUB_SEPARATOR } from '../document/rasterIds';

export interface WorldBuildResult {
  inputs: TileInputs;
  record: WorldgenRecord;
  /** S3: the rivers to lay (doc.rivers items, source first). */
  rivers: RiverItem[];
}

export interface WorldgenRunner {
  build(spec: WorldRunSpec, kmPerPx: number | null, onStage?: StageListener): Promise<WorldBuildResult>;
  tiles(inputs: TileInputs, grid: WorldMaskGrid, opts?: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<WorldTile[]>;
  /** S4: rebuild a world and return only its compact climate fields (data maps, seasons, probe). */
  fields(spec: WorldRunSpec): Promise<ClimateFields>;
}

export function abortError(): Error {
  const e = new Error('World generation was cancelled.');
  e.name = 'AbortError';
  return e;
}

export const syncWorldgenRunner: WorldgenRunner = {
  async fields(spec) {
    return buildClimateFields(buildWorld(spec));
  },
  async build(spec, kmPerPx, onStage) {
    const b = buildWorld(spec, onStage);
    return { inputs: buildTileInputs(b), record: worldRecord(b, { kmPerPx }), rivers: b.water.rivers };
  },
  async tiles(inputs, grid, opts = {}) {
    const out: WorldTile[] = [];
    const total = grid.tilesX * grid.tilesY;
    for (let ty = 0; ty < grid.tilesY; ty++)
      for (let tx = 0; tx < grid.tilesX; tx++) {
        if (opts.signal?.aborted) throw abortError();
        out.push(renderWorldTile(inputs, grid, tx, ty));
        opts.onProgress?.(out.length, total);
      }
    return out;
  },
};


let runner: WorldgenRunner = syncWorldgenRunner;
export const setWorldgenRunner = (r: WorldgenRunner): void => {
  runner = r;
};
export const getWorldgenRunner = (): WorldgenRunner => runner;

export const WORLD_LABEL = 'Generate world';

/** km per canvas px, when the map has real distances (null = none / feet / metres battle units). */
export function kmPerPxOf(editor: Editor): number | null {
  const u = editor.doc.canvas.units;
  if (!u || !(u.perPixel > 0)) return null;
  if (u.name === 'km') return u.perPixel;
  if (u.name === 'mi') return u.perPixel * 1.609344;
  return null;
}

/** The spec a full run on this editor's map uses. */
export function worldSpecFor(editor: Editor, settings: WorldSettings, maskW: number, maskH: number): WorldRunSpec {
  const c = editor.doc.canvas;
  const sphere = c.projection === 'equirect';
  const g = fullGridSize(maskW, maskH);
  return { settings, projection: sphere ? 'sphere' : 'flat', aspect: c.width / c.height, cells: WORLD_CELLS, gridW: g.width, gridH: g.height, canvas: { width: c.width, height: c.height } };
}

export interface WorldOutcome {
  applied: boolean;
  cancelled: boolean;
  record: WorldgenRecord | null;
  ms: number;
}

/** Run `body` as ONE undo step, joining an open group (an automation batch). */
function asOneStep<T>(editor: Editor, label: string, body: () => Promise<T>): Promise<T> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      return await body();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  return done;
}

function weightedShare(tiles: WorldTile[], grid: WorldMaskGrid, sphere: boolean): number {
  let sum = 0;
  for (const t of tiles) sum += t.weighted;
  // total weight of the whole mask
  let total = 0;
  for (let y = 0; y < grid.gridH; y++) total += sphere ? cosT((0.5 - (y + 0.5) / grid.gridH) * 0.5) : 1;
  return total > 0 ? sum / (255 * total * grid.gridW) : 0;
}

const STAGES: WorldStageId[] = ['plates', 'relief', 'climate', 'water', 'biomes', 'raster', 'paint', 'rivers'];

/** S4: the layer the generator paints biomes on - marked `params.worldgenBiomes`. */
export const BIOMES_LAYER_NAME = 'Biomes';
export function biomesLayerId(editor: Editor): string | null {
  for (const l of allLayers(editor.doc)) if (l.kind === 'texturePaint' && l.params.worldgenBiomes === true) return l.id;
  return null;
}

/** S4: write the biome paint (one weight tile per slot per map tile) onto the Biomes texture layer,
 * making the layer on first use. Replaces whatever the layer held: it belongs to the old world.
 * Inside the caller's undo step. */
export async function writeBiomePaint(editor: Editor, label: string, tiles: WorldTile[], progress?: ProgressHandle): Promise<string | null> {
  const t0 = performance.now();
  if (progress) stageProgress(progress, 'paint', 'start', 0);
  let id = biomesLayerId(editor);
  if (!id) id = await editor.addLayer('texturePaint', BIOMES_LAYER_NAME, { materials: [...BIOME_MATERIALS], target: 'land', materialScale: 0.25, worldgenBiomes: true });
  else await editor.setLayer(id, { params: { ...(allLayers(editor.doc).find((l) => l.id === id)?.params ?? {}), materials: [...BIOME_MATERIALS] } }, label);
  const layerId = id;
  await editor.editRasterMulti(layerId, label, (store) => {
    for (let m = 0; m < BIOME_MATERIALS.length; m++) {
      const s = store(m === 0 ? layerId : `${layerId}${RASTER_SUB_SEPARATOR}m${m}`);
      const keep = new Set<number>();
      for (const t of tiles) {
        const b = t.paint?.[m];
        if (!b) continue;
        s.replaceTile(t.key, b);
        keep.add(t.key);
      }
      for (const key of [...s.keys()]) if (!keep.has(key)) s.replaceTile(key, null);
    }
  });
  if (progress) stageProgress(progress, 'paint', 'done', performance.now() - t0);
  return layerId;
}

/** S3: write the lakes (from the world tiles) and lay every river into the freshwater mask - one
 * raster edit, inside the caller's undo step - and record the rivers in `doc.rivers`. Replaces
 * the map's freshwater and rivers. */
async function writeWater(editor: Editor, label: string, tiles: WorldTile[], rivers: RiverItem[], progress: ProgressHandle, signal: AbortSignal): Promise<void> {
  const freshId = await ensureFreshwaterLayer(editor);
  const geometry = riverGeometry(editor);
  const rr = riverRunner();
  const t0 = performance.now();
  stageProgress(progress, 'rivers', 'start', 0);
  await editor.editRasterAsync(freshId, label, async () => {
    const work = new Map<number, Uint8Array>();
    for (const t of tiles) if (t.fresh) work.set(t.key, t.fresh);
    for (let i = 0; i < rivers.length; i++) {
      if (signal.aborted) throw abortError();
      const r = rivers[i];
      const plan = await rr.plan(riverPoints(r), riverItemParams(r), geometry);
      if (plan.stroke) {
        const have: Array<[number, Uint8Array]> = [];
        for (const k of plan.keys) {
          const w = work.get(k);
          if (w) have.push([k, w.slice()]); // copies: the worker transfers what it is handed
        }
        const out = await rr.run({ geometry, stroke: plan.stroke, tiles: have });
        for (const [k, b] of out.tiles) work.set(k, b);
      }
      stageProgress(progress, 'rivers', 'tick', (i + 1) / Math.max(1, rivers.length));
    }
    return (s) => {
      for (const key of [...s.keys()]) if (!work.has(key)) s.replaceTile(key, null);
      for (const [k, b] of work) s.replaceTile(k, b);
    };
  });
  await editor.patch(label, [{ path: ['rivers'], value: rivers.length ? rivers : undefined }]);
  stageProgress(progress, 'rivers', 'done', performance.now() - t0);
}

/** Generate a whole world onto the map: land + elevation + doc.worldgen, one undo step. */
export async function applyWorld(editor: Editor, input: Partial<WorldSettings>, opts: { signal?: AbortSignal; label?: string } = {}): Promise<WorldOutcome> {
  const settings = normalizeWorldSettings(input);
  const t0 = performance.now();
  const out: WorldOutcome = { applied: false, cancelled: false, record: null, ms: 0 };
  if (editor.doc.mode !== 'atlas') {
    editor.notify('The world generator works on atlas maps only.', 'warning');
    return out;
  }
  const landId = landLayerId(editor);
  if (!landId) {
    editor.notify('This map has no land layer to generate into.', 'warning');
    return out;
  }
  const elevId = ensureElevationLayer(editor);
  if (!elevId) return out;
  const abort = new AbortController();
  opts.signal?.addEventListener('abort', () => abort.abort(), { once: true });
  const progress = startProgress(editor, STAGES, abort, sizeLabel(editor));
  try {
    await asOneStep(editor, opts.label ?? WORLD_LABEL, async () => {
      const res: { tiles?: WorldTile[]; record?: WorldgenRecord; rivers?: RiverItem[] } = {};
      const land = editor.rasterFor(landId);
      const grid: WorldMaskGrid = maskGridOf(land);
      const sphere = editor.doc.canvas.projection === 'equirect';
      const okLand = await editor.editRasterAsync(landId, opts.label ?? WORLD_LABEL, async () => {
        const built = await runBuild(editor, settings, grid, progress, abort.signal);
        if (!built) return null;
        const tr0 = performance.now();
        stageProgress(progress, 'raster', 'start', 0);
        const tiles = await runner.tiles(built.inputs, grid, {
          signal: abort.signal,
          onProgress: (done, total) => stageProgress(progress, 'raster', 'tick', done / total),
        });
        const rasterMs = performance.now() - tr0;
        stageProgress(progress, 'raster', 'done', rasterMs);
        res.tiles = tiles;
        res.rivers = built.rivers;
        res.record = { ...built.record, summary: { ...built.record.summary, landPct: Math.round(weightedShare(tiles, grid, sphere) * 1000) / 10 }, stages: [...built.record.stages, { id: 'raster', ms: Math.round(rasterMs) }] };
        return (s) => {
          for (const t of tiles) s.replaceTile(t.key, t.land);
        };
      });
      const { tiles, record } = res;
      if (!tiles || !record) {
        out.cancelled = abort.signal.aborted;
        return;
      }
      await editor.editRaster(elevId, opts.label ?? WORLD_LABEL, (s) => {
        for (const key of [...s.keys()]) s.replaceTile(key, null);
        for (const t of tiles) if (t.elev) s.replaceTile(t.key, t.elev);
      });
      if (settings.paintBiomes && tiles.some((t) => t.paint)) await writeBiomePaint(editor, opts.label ?? WORLD_LABEL, tiles, progress);
      else stageProgress(progress, 'paint', 'done', 0);
      await writeWater(editor, opts.label ?? WORLD_LABEL, tiles, res.rivers ?? [], progress, abort.signal);
      await editor.patch(opts.label ?? WORLD_LABEL, [{ path: ['worldgen'], value: record }]);
      out.applied = okLand;
      out.record = record;
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') out.cancelled = true;
    else {
      finishProgress(progress, e instanceof Error ? e.message : String(e));
      throw e;
    }
  }
  finishProgress(progress, out.cancelled ? 'cancelled' : null);
  out.ms = performance.now() - t0;
  return out;
}

function maskGridOf(store: { maskWidth: number; maskHeight: number; tileSize: number }): WorldMaskGrid {
  return { gridW: store.maskWidth, gridH: store.maskHeight, tileSize: store.tileSize, tilesX: Math.ceil(store.maskWidth / store.tileSize), tilesY: Math.ceil(store.maskHeight / store.tileSize) };
}

function sizeLabel(editor: Editor): string {
  const w = editor.doc.canvas.width;
  return w >= 15000 ? '16K' : w >= 7500 ? '8K' : w >= 3800 ? '4K' : `${w} px`;
}

async function runBuild(editor: Editor, settings: WorldSettings, grid: WorldMaskGrid, progress: ProgressHandle, signal: AbortSignal): Promise<WorldBuildResult | null> {
  const spec = worldSpecFor(editor, settings, grid.gridW, grid.gridH);
  const built = await raceAbort(
    runner.build(spec, kmPerPxOf(editor), (id, phase, ms) => stageProgress(progress, id, phase, ms)),
    signal,
  );
  return signal.aborted ? null : built;
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const on = () => reject(abortError());
    signal.addEventListener('abort', on, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', on);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', on);
        reject(e);
      },
    );
  });
}

export type RegenerateStage = 'world' | 'relief' | 'features' | 'water' | 'climate';

/** Redo one stage from `doc.worldgen`'s settings (see the header). */
export async function regenerateWorldStage(editor: Editor, stage: RegenerateStage, opts: { newSeed?: number; signal?: AbortSignal } = {}): Promise<WorldOutcome> {
  const rec = normalizeWorldgen(editor.doc.worldgen);
  const out: WorldOutcome = { applied: false, cancelled: false, record: null, ms: 0 };
  if (!rec) {
    editor.notify('This map was not made by the world generator - use Generate world first.', 'warning');
    return out;
  }
  const settings = { ...rec.settings, ...(opts.newSeed != null ? { seed: opts.newSeed >>> 0 } : {}) };
  if (stage === 'world') return applyWorld(editor, settings, { signal: opts.signal, label: 'Regenerate world' });
  const t0 = performance.now();
  const landId = landLayerId(editor);
  const elevId = ensureElevationLayer(editor);
  if (!landId || !elevId) return out;
  const land = editor.rasterFor(landId);
  const grid = maskGridOf(land);
  const abort = new AbortController();
  opts.signal?.addEventListener('abort', () => abort.abort(), { once: true });
  const stages: WorldStageId[] =
    stage === 'relief'
      ? ['plates', 'relief', 'climate', 'water', 'raster']
      : stage === 'water'
        ? ['plates', 'relief', 'climate', 'water', 'raster', 'rivers']
        : stage === 'climate'
          ? ['plates', 'relief', 'climate', 'water', 'biomes', 'raster', 'paint']
          : ['plates', 'relief', 'climate', 'water'];
  const progress = startProgress(editor, stages, abort, sizeLabel(editor));
  const label = stage === 'relief' ? 'Regenerate relief' : stage === 'water' ? 'Regenerate rivers and lakes' : stage === 'climate' ? 'Regenerate climate and biomes' : 'Regenerate volcanoes, rock and ores';
  try {
    await asOneStep(editor, label, async () => {
      const built = await runBuild(editor, settings, grid, progress, abort.signal);
      if (!built) {
        out.cancelled = true;
        return;
      }
      let record: WorldgenRecord = { ...rec, ...built.record, summary: rec.summary, stages: built.record.stages };
      if (stage === 'relief') {
        const tr0 = performance.now();
        stageProgress(progress, 'raster', 'start', 0);
        const tiles = await runner.tiles(built.inputs, grid, { signal: abort.signal, onProgress: (d, t) => stageProgress(progress, 'raster', 'tick', d / t) });
        stageProgress(progress, 'raster', 'done', performance.now() - tr0);
        // Heights over the land as it is now: keep the DM's coast, never the engine's.
        await editor.editRaster(elevId, label, (s) => {
          for (const key of [...s.keys()]) s.replaceTile(key, null);
          for (const t of tiles) {
            const landTile = land.getTileByKey(t.key);
            if (!landTile) continue;
            const e = new Uint8Array(landTile.length);
            let any = false;
            for (let i = 0; i < e.length; i++) {
              if (landTile[i] < 128) continue;
              const v = t.elev ? t.elev[i] : 0;
              e[i] = v > 0 ? v : 1;
              any = true;
            }
            if (any) s.replaceTile(t.key, e);
          }
        });
        record = { ...record, summary: { ...rec.summary, highestM: built.record.summary.highestM }, elevationPeakM: built.record.elevationPeakM };
      }
      if (stage === 'climate') {
        const tr0 = performance.now();
        stageProgress(progress, 'raster', 'start', 0);
        // only the biome paint is used; it is clipped to the land as it is NOW when drawn
        const tiles = await runner.tiles(built.inputs, grid, { signal: abort.signal, onProgress: (d, t) => stageProgress(progress, 'raster', 'tick', d / t) });
        stageProgress(progress, 'raster', 'done', performance.now() - tr0);
        if (settings.paintBiomes) await writeBiomePaint(editor, label, tiles, progress);
        else stageProgress(progress, 'paint', 'done', 0);
      }
      if (stage === 'water') {
        const tr0 = performance.now();
        stageProgress(progress, 'raster', 'start', 0);
        // only the lake raster is used; this pass's land / height tiles are thrown away
        const tiles = await runner.tiles(built.inputs, grid, { signal: abort.signal, onProgress: (d, t) => stageProgress(progress, 'raster', 'tick', d / t) });
        stageProgress(progress, 'raster', 'done', performance.now() - tr0);
        await writeWater(editor, label, tiles, built.rivers, progress, abort.signal);
      } else {
        // only the water stage rewrites the water record (the rivers on the map are the old ones)
        const { water: _fresh, ...rest } = record;
        void _fresh;
        record = rec.water ? { ...rest, water: rec.water } : rest;
      }
      if (stage !== 'climate') {
        // only the climate stage rewrites the climate record (the paint on the map is the old one)
        const { climate: _c, ...rest } = record;
        void _c;
        record = rec.climate ? { ...rest, climate: rec.climate } : rest;
      }
      await editor.patch(label, [{ path: ['worldgen'], value: record }]);
      out.applied = true;
      out.record = record;
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') out.cancelled = true;
    else {
      finishProgress(progress, e instanceof Error ? e.message : String(e));
      throw e;
    }
  }
  finishProgress(progress, out.cancelled ? 'cancelled' : null);
  out.ms = performance.now() - t0;
  return out;
}

/** The domain a map's engine runs on (queries). */
export function editorDomain(editor: Editor) {
  const c = editor.doc.canvas;
  return meshDomain(c.projection === 'equirect' ? 'sphere' : 'flat', c.width / c.height);
}
