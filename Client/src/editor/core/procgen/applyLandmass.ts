/** Run the landmass generator against an open editor and record the result as ONE undo step
 * ("Generate landmass") through `Editor.editRasterAsync` - the same funnel as a stroke, so it
 * is journaled (exact replay) and undoable. Shared by the wizard dialog and the automation
 * command `landmass.generate`.
 *
 * Where the work runs is a `LandmassRunner`: synchronous here (node tests, a fallback), a worker
 * pool in the browser (editor/workers/procgenPool.ts installs it with `setLandmassRunner`).
 * Pure: no React, no Pixi, no DOM. */
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { generateTile, gridProjection, landFraction, maskGrid, normalizeLandmassParams, prepare, type GeneratedTile, type LandmassGrid, type LandmassParams } from './landmass';

export type LandmassMode = 'replace' | 'add';

export interface LandmassRunOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface LandmassRunner {
  /** Every tile of `grid`. `existing` (add mode) holds COPIES of the current tiles by key. */
  generate(params: LandmassParams, grid: LandmassGrid, existing: Map<number, Uint8Array> | null, opts?: LandmassRunOptions): Promise<GeneratedTile[]>;
}

/** Main-thread fallback (node). Yields between tiles so progress and abort still work. */
export const syncLandmassRunner: LandmassRunner = {
  async generate(params, grid, existing, opts = {}) {
    const q = prepare(params, grid.gridW, grid.gridH, gridProjection(grid));
    const out: GeneratedTile[] = [];
    const total = grid.tilesX * grid.tilesY;
    for (let ty = 0; ty < grid.tilesY; ty++) {
      for (let tx = 0; tx < grid.tilesX; tx++) {
        if (opts.signal?.aborted) throw abortError();
        out.push(generateTile(q, grid, tx, ty, existing?.get(ty * 65536 + tx) ?? null));
        opts.onProgress?.(out.length, total);
      }
    }
    return out;
  },
};

let runner: LandmassRunner = syncLandmassRunner;
export const setLandmassRunner = (r: LandmassRunner): void => {
  runner = r;
};
export const getLandmassRunner = (): LandmassRunner => runner;

export function abortError(): Error {
  const e = new Error('Landmass generation was cancelled.');
  e.name = 'AbortError';
  return e;
}

export interface LandmassOutcome {
  /** False when nothing was recorded (cancelled, refused, or the land was already exactly that). */
  applied: boolean;
  cancelled: boolean;
  params: LandmassParams;
  mode: LandmassMode;
  /** Land fraction 0..1 of the whole layer after the edit. */
  land: number;
  /** Non-empty land tiles after the edit. */
  tiles: number;
  /** Generation time (workers). */
  generateMs: number;
  /** Until the undo step is recorded. */
  totalMs: number;
  /** The layer's id, or null when the map has no land layer. */
  layerId: string | null;
}

export const LANDMASS_LABEL = 'Generate landmass';

/** The map's land layer (atlas maps have exactly one). */
export function landLayerId(editor: Editor): string | null {
  return allLayers(editor.doc).find((l) => l.kind === 'land')?.id ?? null;
}

export async function applyLandmass(editor: Editor, input: Partial<LandmassParams>, mode: LandmassMode = 'replace', opts: LandmassRunOptions = {}): Promise<LandmassOutcome> {
  const params = normalizeLandmassParams(input);
  const t0 = performance.now();
  const layerId = landLayerId(editor);
  const outcome: LandmassOutcome = { applied: false, cancelled: false, params, mode, land: 0, tiles: 0, generateMs: 0, totalMs: 0, layerId };
  if (!layerId) {
    editor.notify('This map has no land layer to generate into.', 'warning');
    return outcome;
  }
  let sum = 0;
  outcome.applied = await editor.editRasterAsync(layerId, LANDMASS_LABEL, async (store) => {
    // Read synchronously, before the first await: the layer is busy from here on.
    // A globe map (canvas.projection 'equirect') generates on the sphere (Plan/10 GLB4).
    const grid = maskGrid(store.width, store.height, store.scale, store.tileSize, editor.doc.canvas.projection === 'equirect' ? 'equirect' : 'flat');
    let existing: Map<number, Uint8Array> | null = null;
    if (mode === 'add') {
      existing = new Map();
      for (const [key, tile] of store.entries()) existing.set(key, tile.slice());
    }
    let tiles: GeneratedTile[];
    try {
      tiles = await runner.generate(params, grid, existing, opts);
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        outcome.cancelled = true;
        return null;
      }
      throw e;
    }
    if (opts.signal?.aborted) {
      outcome.cancelled = true;
      return null;
    }
    outcome.generateMs = performance.now() - t0;
    for (const t of tiles) sum += t.sum;
    return (s) => {
      for (const t of tiles) {
        // Add mode: an all-water result over no land changes nothing - leave it.
        if (mode === 'add' && !t.data) continue;
        s.replaceTile(t.key, t.data);
      }
    };
  });
  const store = editor.raster.get(layerId);
  if (outcome.applied || (!outcome.cancelled && sum > 0)) {
    outcome.land = landFraction(sum, Math.ceil((store?.width ?? 0) * (store?.scale ?? 0)), Math.ceil((store?.height ?? 0) * (store?.scale ?? 0)));
  }
  outcome.tiles = store?.tileCount ?? 0;
  outcome.totalMs = performance.now() - t0;
  return outcome;
}
