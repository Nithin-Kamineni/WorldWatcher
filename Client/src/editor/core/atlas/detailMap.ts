/** Detail maps (Phase 8, decided 10R + b): what a child project made from a crop of its parent
 * contains, as pure functions over documents and tile sources.
 *
 *   - the layer structure is copied WITH THE SAME LAYER IDS (so "Re-pull terrain from parent" can
 *     match raster ids one to one); every item collection starts empty except:
 *   - land, freshwater, colour / texture paint and Unexplored masks: resampled from the parent's tiles
 *     (detailResample.ts) - the caller runs the jobs `rasterJobs` returns;
 *   - paths and territories whose bounds touch the crop: copied whole, points mapped into child px
 *     and widths scaled (clipped at draw time by the canvas edge; clipper2-js Difference is not
 *     trusted); faction links kept, the territory's own detail-map link dropped;
 *   - pin GROUPS (the `pins` layers), never the pins;
 *   - theme, overrides, background, label presets; units and grid rescaled;
 *   - stamps and labels are NOT copied: the parent's render of the crop goes in as a locked trace
 *     image on its own "Parent map" overlays layer (toggle the layer to hide it; never exported).
 *
 * One-shot: later parent edits don't flow down, except through `repullJobs` (terrain only).
 * Pure: no DOM, no fetch. `detailMap.test.ts`. */
import { newId } from '../document/createDocument';
import type { Layer, LayerGroup, MapProjectDoc, TileRef } from '../document/types';
import type { PathItem, RegionItem } from '../document/vector';
import type { TraceItem } from '../document/overlays';
import { rasterOwner } from '../document/rasterIds';
import { rasterStoreFormat } from '../paint/colourLayer';
import { childCanvasSize, childScale, mapPoints, maskResampleSpec, pointsTouchRect, type DetailResolution, type Rect } from './detailRect';
import type { ResampleJob, ResampleSource, RowResampleJob } from './detailResample';
import { frameRows, type GlobeFrame } from './geoFrame';

/** Raster layer kinds whose masks are resampled into a child. */
// Plan/10 GLB2: the Unexplored mask too - a detail map of an unexplored corner starts unexplored,
// and "Re-pull terrain from parent" re-pulls it.
export const RESAMPLED_KINDS = new Set<Layer['kind']>(['land', 'freshwater', 'colourPaint', 'texturePaint', 'unexplored', 'elevation']);

/** Name of the overlays layer holding the parent's render. */
export const PARENT_TRACE_LAYER_NAME = 'Parent map (trace)';

export interface DetailPlan {
  doc: MapProjectDoc;
  child: { width: number; height: number };
  /** The overlays layer id the trace goes on (`withTrace` fills it). */
  traceLayerId: string;
}

function cloneLayer(l: Layer): Layer {
  return { ...l, params: JSON.parse(JSON.stringify(l.params ?? {})) as Record<string, unknown> };
}

/** The child document (no raster tiles yet, no trace yet). */
export function buildDetailDocument(parent: MapProjectDoc, parentProjectId: string, rect: Rect, res: DetailResolution): DetailPlan {
  const child = childCanvasSize(rect, res);
  const { sx, sy } = childScale(rect, child);
  const s = Math.sqrt(sx * sy);
  const traceLayer: Layer = { id: newId('overlays'), kind: 'overlays', name: PARENT_TRACE_LAYER_NAME, visible: true, locked: true, opacity: 1, blend: 'normal', gmOnly: false, params: {} };
  const groups: LayerGroup[] = parent.groups.map((g) => ({ id: g.id, collapsed: g.collapsed, layers: g.layers.map(cloneLayer) }));
  const overlay = groups.find((g) => g.id === 'overlay');
  if (overlay) overlay.layers.unshift(traceLayer);
  else groups.push({ id: 'overlay', collapsed: false, layers: [traceLayer] });

  const paths: PathItem[] = [];
  for (const p of parent.paths) {
    if (!pointsTouchRect(p.points, rect)) continue;
    paths.push({ ...p, points: mapPoints(p.points, rect, child), width: p.width * s });
  }
  const regions: RegionItem[] = [];
  for (const r of parent.regions) {
    if (!pointsTouchRect(r.points, rect)) continue;
    const { detailProjectId: _drop, ...rest } = r;
    void _drop;
    regions.push({ ...rest, points: mapPoints(r.points, rect, child), borderWidth: r.borderWidth * s });
  }

  const grid = parent.canvas.grid;
  const doc: MapProjectDoc = {
    ...parent,
    canvas: {
      width: child.width,
      height: child.height,
      units: { name: parent.canvas.units.name, perPixel: parent.canvas.units.perPixel / s },
      grid: { ...grid, pxPerSquare: grid.pxPerSquare * s, lineWidth: grid.lineWidth * s, offsetX: 0, offsetY: 0 },
    },
    themeOverrides: JSON.parse(JSON.stringify(parent.themeOverrides ?? {})) as Record<string, unknown>,
    background: { ...parent.background },
    groups,
    objects: {},
    paths,
    regions,
    labels: [],
    shapes: [],
    overlays: [],
    pins: [],
    walls: [],
    doors: [],
    lights: [],
    // Plan/11 UI4: the parent's river RECORDS do not come along. A detail map's freshwater is a
    // bilinear resample of the parent's mask, not a re-run of the generator, so a "re-draw" here
    // would subtract coverage that is not quite what is on the map. The water is all there; it is
    // simply raster-only on a detail map, as on any map made before rivers were recorded.
    rivers: undefined,
    raster: { tileSize: parent.raster.tileSize, scale: parent.raster.scale, tiles: [] },
    parent: { projectId: parentProjectId, rect: { ...rect } },
  };
  if (parent.labelPresets) doc.labelPresets = JSON.parse(JSON.stringify(parent.labelPresets)) as typeof parent.labelPresets;
  delete doc.raw;
  return { doc, child, traceLayerId: traceLayer.id };
}

/** Add the parent's render (an uploaded image `w` x `h` covering exactly the crop) as a locked
 * trace on the plan's trace layer. Returns a new document. */
export function withTrace(plan: DetailPlan, assetId: string, w: number, h: number): MapProjectDoc {
  const trace: TraceItem = {
    kind: 'trace',
    id: newId('trace'),
    layer: plan.traceLayerId,
    assetId,
    cx: plan.child.width / 2,
    cy: plan.child.height / 2,
    scale: plan.child.width / w,
    opacity: 0.5,
    locked: true,
  };
  void h;
  return { ...plan.doc, overlays: [trace] };
}

/** Every raster id of `doc` that a detail map resamples (layers of RESAMPLED_KINDS), with the
 * store geometry of its layer. */
export function resampledRasterIds(doc: MapProjectDoc, rasterIds: Iterable<string>): Array<{ rasterId: string; layer: Layer }> {
  const byId = new Map<string, Layer>();
  for (const g of doc.groups) for (const l of g.layers) if (RESAMPLED_KINDS.has(l.kind)) byId.set(l.id, l);
  const out: Array<{ rasterId: string; layer: Layer }> = [];
  for (const rid of rasterIds) {
    const layer = byId.get(rasterOwner(rid));
    if (layer) out.push({ rasterId: rid, layer });
  }
  return out;
}

/** The resample job for one raster id: parent store geometry -> child store geometry. */
export function resampleJobFor(
  parentDoc: Pick<MapProjectDoc, 'raster' | 'canvas'>,
  layer: Layer,
  rect: Rect,
  child: { width: number; height: number },
  tiles: Map<number, Uint8Array>,
): ResampleJob {
  const fmt = rasterStoreFormat(layer, parentDoc.raster);
  const spec = maskResampleSpec(rect, child, fmt.scale!);
  const source: ResampleSource = {
    tileSize: fmt.tileSize!,
    channels: (fmt.channels ?? 1) as 1 | 4,
    maskWidth: Math.ceil(parentDoc.canvas.width * fmt.scale!),
    maskHeight: Math.ceil(parentDoc.canvas.height * fmt.scale!),
    tiles,
  };
  return { source, target: { src: spec.src, dstWidth: spec.dstWidth, dstHeight: spec.dstHeight } };
}

/** Group a stored document's tile refs by raster id (for re-pull from the server copy). */
export function tileRefsByRaster(tiles: readonly TileRef[]): Map<string, TileRef[]> {
  const out = new Map<string, TileRef[]>();
  for (const t of tiles) {
    let list = out.get(t.layer);
    if (!list) out.set(t.layer, (list = []));
    list.push(t);
  }
  return out;
}

/** Raster ids to re-pull: those the PARENT has for a resampled layer that the CHILD also has (same
 * layer id, same kind), plus the child's own stores of such layers (cleared when the parent has
 * no tiles for them any more). */
export function repullTargets(parent: MapProjectDoc, child: MapProjectDoc, parentRasterIds: Iterable<string>, childRasterIds: Iterable<string>): Array<{ rasterId: string; parentLayer: Layer | null; childLayer: Layer }> {
  const childLayers = new Map<string, Layer>();
  for (const g of child.groups) for (const l of g.layers) if (RESAMPLED_KINDS.has(l.kind)) childLayers.set(l.id, l);
  const parentLayers = new Map<string, Layer>();
  for (const g of parent.groups) for (const l of g.layers) if (RESAMPLED_KINDS.has(l.kind)) parentLayers.set(l.id, l);
  const out = new Map<string, { rasterId: string; parentLayer: Layer | null; childLayer: Layer }>();
  for (const rid of parentRasterIds) {
    const cl = childLayers.get(rasterOwner(rid));
    const pl = parentLayers.get(rasterOwner(rid));
    if (!cl || !pl || cl.kind !== pl.kind || cl.params.format !== pl.params.format) continue;
    out.set(rid, { rasterId: rid, parentLayer: pl, childLayer: cl });
  }
  for (const rid of childRasterIds) {
    if (out.has(rid)) continue;
    // Only layers the parent still has: a layer made in the child is the child's own.
    const cl = childLayers.get(rasterOwner(rid));
    const pl = parentLayers.get(rasterOwner(rid));
    if (cl && pl && cl.kind === pl.kind) out.set(rid, { rasterId: rid, parentLayer: pl, childLayer: cl });
  }
  return [...out.values()];
}

/** Plan 12 S5: the resample job for one store of a child, whatever its link - a framed child (a
 * globe parent, geoFrame.ts) gets a reprojected row job that wraps across the date line; an
 * unframed one the classic axis-aligned crop. Used by create, re-pull and flow-down alike. */
export function childResampleJob(
  parentDoc: Pick<MapProjectDoc, 'raster' | 'canvas'>,
  layer: Layer,
  link: { rect: Rect; frame?: GlobeFrame },
  child: { width: number; height: number },
  tiles: Map<number, Uint8Array>,
): ResampleJob | RowResampleJob {
  if (!link.frame) return resampleJobFor(parentDoc, layer, link.rect, child, tiles);
  const fmt = rasterStoreFormat(layer, parentDoc.raster);
  const scale = fmt.scale!;
  const dstWidth = Math.ceil(child.width * scale);
  const dstHeight = Math.ceil(child.height * scale);
  const source: ResampleSource = {
    tileSize: fmt.tileSize!,
    channels: (fmt.channels ?? 1) as 1 | 4,
    maskWidth: Math.ceil(parentDoc.canvas.width * scale),
    maskHeight: Math.ceil(parentDoc.canvas.height * scale),
    tiles,
  };
  // Parent and child stores share the layer's scale (same layer, same raster spec).
  return { source, dstWidth, dstHeight, rows: frameRows(link.frame, scale, scale, dstHeight), wrapX: true };
}
