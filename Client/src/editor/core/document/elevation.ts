/** The map-wide elevation (height) layer - AU5, 2026-11-30. ONE R8 raster per atlas map, fixed id
 * ELEVATION_LAYER_ID, same scale and tile grid as the land mask (so a height tile and the land tile
 * under it share a key). 0 = sea level / lowland, 255 = the highest peak. It is drawn only on land
 * (ElevationRenderer multiplies by the land edge, like freshwater), as hill shading, optional
 * contour lines and an optional height tint; all three are layer params, so the DM can toggle
 * contours without touching the heights.
 *
 * Like freshwater it lives in the 'water' group - nothing else patches that group, so a layer added
 * outside history by `ensureElevationLayer` can never be dropped by undoing an older layer-list
 * patch. Its draw order comes from its renderer, not the group. No schema bump: a document without
 * the layer is valid, and gets it the first time an elevation tool writes.
 *
 * Pure apart from the `Editor` it is handed; never imports Editor at runtime. */
import type { Editor } from '../Editor';
import type { Layer, MapProjectDoc } from './types';

export const ELEVATION_LAYER_ID = 'elevation';

export interface ElevationParams {
  /** Contour lines on/off. */
  contours: boolean;
  /** Height levels (of 255) between two contour lines. */
  interval: number;
  /** Every Nth contour is drawn heavier (0 = none). */
  indexEvery: number;
  /** Contour ink, CSS colour. */
  contourColour: string;
  /** Contour opacity 0..1. */
  contourOpacity: number;
  /** Hill shading strength 0..1 (0 = off). */
  hillshade: number;
  /** Height tint strength 0..1 (lowland green -> upland tan -> snow); 0 = off. */
  tint: number;
}

export const ELEVATION_DEFAULTS: ElevationParams = {
  contours: true,
  interval: 24,
  indexEvery: 5,
  contourColour: '#5a4632',
  contourOpacity: 0.55,
  hillshade: 0.5,
  tint: 0,
};

export const ELEVATION_INTERVAL_MIN = 6;
export const ELEVATION_INTERVAL_MAX = 64;

const clamp = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** The layer's params with every default filled in and every value clamped (older or hand-written
 * documents may hold anything). */
export function elevationParams(layer: Pick<Layer, 'params'> | undefined | null): ElevationParams {
  const p = (layer?.params ?? {}) as Record<string, unknown>;
  const d = ELEVATION_DEFAULTS;
  return {
    contours: typeof p.contours === 'boolean' ? p.contours : d.contours,
    interval: Math.round(clamp(p.interval, ELEVATION_INTERVAL_MIN, ELEVATION_INTERVAL_MAX, d.interval)),
    indexEvery: Math.round(clamp(p.indexEvery, 0, 10, d.indexEvery)),
    contourColour: typeof p.contourColour === 'string' && p.contourColour ? p.contourColour : d.contourColour,
    contourOpacity: clamp(p.contourOpacity, 0, 1, d.contourOpacity),
    hillshade: clamp(p.hillshade, 0, 1, d.hillshade),
    tint: clamp(p.tint, 0, 1, d.tint),
  };
}

export function makeElevationLayer(): Layer {
  return { id: ELEVATION_LAYER_ID, kind: 'elevation', name: 'Elevation', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} };
}

export function findElevationLayer(doc: MapProjectDoc): Layer | undefined {
  for (const g of doc.groups) for (const l of g.layers) if (l.kind === 'elevation') return l;
  return undefined;
}

/** The elevation layer's id, adding it first when the document has none (a journaled `writeDoc`,
 * NOT an undo step - infrastructure, like `ensureFreshwaterLayer`). Atlas maps only: resolves null
 * on a battlemap. */
export function ensureElevationLayer(editor: Editor): string | null {
  const doc = editor.doc;
  if (doc.mode !== 'atlas') return null;
  const existing = findElevationLayer(doc);
  if (existing) return existing.id;
  let gi = doc.groups.findIndex((g) => g.id === 'water');
  if (gi < 0) {
    editor.writeDoc([{ path: ['groups'], value: [{ id: 'water', layers: [], collapsed: false }, ...doc.groups] }]);
    gi = 0;
  }
  const layers = [...editor.doc.groups[gi].layers, makeElevationLayer()];
  editor.writeDoc([{ path: ['groups', gi, 'layers'], value: layers }]);
  return ELEVATION_LAYER_ID;
}

/** Change the elevation layer's display params (contours, interval, shading, tint) - one undo
 * step, like any layer setting. */
export async function setElevationParams(editor: Editor, patch: Partial<ElevationParams>): Promise<boolean> {
  const id = ensureElevationLayer(editor);
  if (!id) return false;
  const layer = findElevationLayer(editor.doc);
  if (!layer) return false;
  await editor.setLayer(id, { params: { ...layer.params, ...patch } }, 'Elevation display');
  return true;
}
