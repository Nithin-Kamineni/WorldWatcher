/** Plan 12 S2: the world engine's worker. `build` runs plates + relief (the cell mesh, a second or
 * two at 200k cells) and returns the height grid + the record; `setInputs` / `tiles` render mask
 * tiles from that grid (the pool hands each worker one tile at a time); `preview` is the whole
 * engine at preview size for the New map screen and the Ctrl+G wizard. Results are transferred. */
import { expose, transfer } from 'comlink';
import { buildClimateFields, buildTileInputs, buildWorld, worldRecord, type StageListener, type WorldRunSpec } from '../core/worldgen/pipeline';
import { renderWorldTile, type TileInputs, type WorldMaskGrid, type WorldTile } from '../core/worldgen/raster';
import type { WorldBuildResult } from '../core/worldgen/applyWorld';
import { previewFromBuild, previewTransfer, type WorldPreview } from '../core/worldgen/preview';
import type { ClimateFields } from '../core/worldgen/climateRecord';

const inputs = new Map<number, TileInputs>();

const api = {
  build(spec: WorldRunSpec, kmPerPx: number | null, onStage?: StageListener): WorldBuildResult {
    const b = buildWorld(spec, onStage ? (id, phase, ms) => void onStage(id, phase, ms) : undefined);
    const inputs = buildTileInputs(b);
    const result: WorldBuildResult = { inputs, record: worldRecord(b, { kmPerPx }), rivers: b.water.rivers };
    return transfer(result, inputs.lakes ? [inputs.lakes.d.buffer as ArrayBuffer] : []);
  },
  setInputs(id: number, t: TileInputs): void {
    inputs.clear();
    inputs.set(id, t);
  },
  tiles(id: number, grid: WorldMaskGrid, coords: Array<[number, number]>): WorldTile[] {
    const t = inputs.get(id);
    if (!t) throw new Error('World tiles asked for before their inputs.');
    const out = coords.map(([tx, ty]) => renderWorldTile(t, grid, tx, ty));
    return transfer(
      out,
      out.flatMap((r) => [...(r.land ? [r.land.buffer as ArrayBuffer] : []), ...(r.elev ? [r.elev.buffer as ArrayBuffer] : []), ...(r.fresh ? [r.fresh.buffer as ArrayBuffer] : []), ...(r.paint ?? []).flatMap((p) => (p ? [p.buffer as ArrayBuffer] : []))]),
    );
  },
  fields(spec: WorldRunSpec): ClimateFields {
    return buildClimateFields(buildWorld(spec));
  },
  preview(spec: WorldRunSpec): WorldPreview {
    const t0 = performance.now();
    const p = previewFromBuild(buildWorld(spec), performance.now() - t0);
    return transfer(p, previewTransfer(p));
  },
};

export type WorldgenWorkerApi = typeof api;

expose(api);
