/** Plan 12 S6 (R2): label layers thin out by zoom. A labels layer's `params.minZoom` (camera zoom =
 * screen px per image px) hides that layer's labels while the editor camera is zoomed out below it,
 * so a world map shows kingdoms first and towns only closer in.
 *
 * View state only: the document, the layer's own `visible` and the undo history are untouched, and
 * exports / publishes / the minimap never apply it (render/zoomHider.ts releases it for a region
 * render). Pure; `labelThinning.test.ts`. */
import { allLayers } from '../document/createDocument';
import type { Layer, MapProjectDoc } from '../document/types';

/** The layer's `params.minZoom`, or null when it has none (or it is not a labels layer). */
export function labelLayerMinZoom(layer: Pick<Layer, 'kind' | 'params'>): number | null {
  if (layer.kind !== 'labels') return null;
  const v = layer.params?.minZoom;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** True while `zoom` is below the layer's `minZoom` (its labels are thinned out). */
export function labelLayerHiddenAtZoom(layer: Pick<Layer, 'kind' | 'params'>, zoom: number): boolean {
  const min = labelLayerMinZoom(layer);
  return min !== null && zoom < min;
}

/** Every labels layer `zoom` thins out. Layers the user hid are left to their own `visible`. */
export function labelLayersHiddenAtZoom(doc: MapProjectDoc, zoom: number): string[] {
  const out: string[] = [];
  for (const l of allLayers(doc)) if (l.visible && labelLayerHiddenAtZoom(l, zoom)) out.push(l.id);
  return out;
}

/** Whether any labels layer has a `minZoom` at all (the per-frame fast path skips everything else). */
export function docHasLabelThinning(doc: MapProjectDoc): boolean {
  for (const l of allLayers(doc)) if (labelLayerMinZoom(l) !== null) return true;
  return false;
}
