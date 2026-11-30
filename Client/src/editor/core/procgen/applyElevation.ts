/** AU5: write generated heights into the elevation layer (one undo step), or clear it. */
import type { Editor } from '../Editor';
import { ensureElevationLayer } from '../document/elevation';
import { landLayerId } from './applyLandmass';
import { generateElevation, type ElevationGenParams } from './elevation';

export interface ElevationOutcome {
  applied: boolean;
  tiles: number;
  ms: number;
}

/** Replace every height with one generated from the land (`procgen/elevation.ts`). Refused, with a
 * notice, when the map has no land yet. */
export async function generateElevationFromLand(editor: Editor, params: Partial<ElevationGenParams> = {}): Promise<ElevationOutcome> {
  const t0 = performance.now();
  const landId = landLayerId(editor);
  const land = landId ? editor.rasterFor(landId) : null;
  if (!land || !land.tileCount) {
    editor.notify('There is no land to raise yet - paint land or generate a landmass first.', 'warning');
    return { applied: false, tiles: 0, ms: 0 };
  }
  const id = ensureElevationLayer(editor);
  if (!id) return { applied: false, tiles: 0, ms: 0 };
  const w = land.maskWidth;
  const h = land.maskHeight;
  const heights = generateElevation(land.readRegion(0, 0, w, h), w, h, land.scale, params);
  const applied = await editor.editRaster(id, 'Generate elevation', (store) => {
    for (const key of [...store.keys()]) store.replaceTile(key, null);
    store.writeRegion(0, 0, w, h, heights, 'set');
  });
  return { applied, tiles: editor.rasterFor(id).tileCount, ms: performance.now() - t0 };
}

/** Flatten the whole map back to sea level (one undo step). */
export async function clearElevation(editor: Editor): Promise<boolean> {
  const id = ensureElevationLayer(editor);
  if (!id) return false;
  const store = editor.rasterFor(id);
  if (!store.tileCount) return false;
  return editor.editRaster(id, 'Flatten elevation', (s) => {
    for (const key of [...s.keys()]) s.replaceTile(key, null);
  });
}
