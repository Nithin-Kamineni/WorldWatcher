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
 * Plan 12 S5 ("Part of my world"): a globe parent's child carries a FRAME (geoFrame.ts) - its
 * size is the frame's, every copied point goes through `frameParentToChild`, its units are true km
 * and its canvas is flat. `mode` (scaleLadder.ts): 'refine' also brings the parent's recorded
 * rivers as records with their ids (`childRivers`); 'context' copies no vectors (siteContext.ts
 * builds the site). Labels naming a feature (`featureId`) come along resized, with their
 * `featureNames` (R9); so do the names of rivers touching the area.
 *
 * Pure: no DOM, no fetch. `detailMap.test.ts`. */
import { newId } from '../document/createDocument';
import type { Layer, LayerGroup, MapProjectDoc, TileRef } from '../document/types';
import type { PathItem, RegionItem } from '../document/vector';
import type { TraceItem } from '../document/overlays';
import type { LabelItem } from '../document/labels';
import type { ParentLink } from '../document/parentLink';
import { pickFeatureNames } from '../document/featureNames';
import { riverItemParams, riverPoints, riverRoughBounds, type RiverItem } from '../document/rivers';
import { rasterOwner } from '../document/rasterIds';
import { rasterStoreFormat } from '../paint/colourLayer';
import { planRiver, type RiverGeometry } from '../procgen/river';
import { mapRiverToChild } from './childDetail';
import { childCanvasSize, childScale, mapPoints, maskResampleSpec, pointsTouchRect, type DetailResolution, type Rect } from './detailRect';
import type { ResampleJob, ResampleSource, RowResampleJob } from './detailResample';
import { frameBounds, frameParentToChild, frameRows, mapFlat, type GlobeFrame, type Pt } from './geoFrame';
import type { ChildMode, RungId } from './scaleLadder';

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

export interface DetailOptions {
  /** Plan 12 S5: a globe parent's re-centred frame (geoFrame.ts). The child is then
   * frame.childWidth x childHeight, every copied point goes through `frameParentToChild`, its
   * units are true km and `rect` is ignored in favour of `frameBounds(frame)`. */
  frame?: GlobeFrame;
  /** How the child is made (scaleLadder.ts). 'context' copies no paths / territories / rivers:
   * the child is a dot on the parent, its site comes from siteContext.ts. */
  mode?: ChildMode;
  kind?: RungId;
}

/** The parent -> child point map and the linear scale (child px per parent px) of a link. */
export function childMapper(rect: Rect, child: { width: number; height: number }, frame?: GlobeFrame): { map: (x: number, y: number) => Pt; s: number } {
  if (frame) {
    // The frame's linear scale at its centre: the geometric mean of the parent's east-west
    // (narrowed by cos latitude) and north-south km per px, over the child's km per px.
    const kEW = (frame.equatorKm / frame.parentWidth) * Math.cos((frame.lat0 * Math.PI) / 180);
    const kNS = frame.equatorKm / 2 / frame.parentHeight;
    return { map: (x, y) => frameParentToChild(frame, x, y), s: Math.sqrt(Math.max(1e-9, kEW) * kNS) / frame.kmPerPx };
  }
  const { sx, sy } = childScale(rect, child);
  return { map: (x, y) => ({ x: (x - rect.x) * sx, y: (y - rect.y) * sy }), s: Math.sqrt(sx * sy) };
}

/** Does a mapped point list reach the child canvas (with a small margin)? */
function mappedTouches(points: readonly number[], child: { width: number; height: number }): boolean {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    x0 = Math.min(x0, points[i]);
    x1 = Math.max(x1, points[i]);
    y0 = Math.min(y0, points[i + 1]);
    y1 = Math.max(y1, points[i + 1]);
  }
  return x1 >= 0 && y1 >= 0 && x0 <= child.width && y0 <= child.height;
}

/** The parent's recorded rivers whose WATER may reach the area (a generous box test; across the
 * date line too on a globe). */
export function riversNearRect(parent: Pick<MapProjectDoc, 'rivers' | 'canvas'>, rect: Rect): RiverItem[] {
  const W = parent.canvas.width;
  const shifts = parent.canvas.projection === 'equirect' ? [0, -W, W] : [0];
  return (parent.rivers ?? []).filter((r) => {
    const b = riverRoughBounds(r);
    return shifts.some((k) => b.x0 + k <= rect.x + rect.width && b.x1 + k >= rect.x && b.y0 <= rect.y + rect.height && b.y1 >= rect.y);
  });
}

/** The parent river geometry (for its strokes and coverage). */
export function parentRiverGeometry(parent: Pick<MapProjectDoc, 'canvas' | 'raster'>): RiverGeometry {
  const g: RiverGeometry = { width: parent.canvas.width, height: parent.canvas.height, scale: parent.raster.scale, tileSize: parent.raster.tileSize };
  if (parent.canvas.projection === 'equirect') g.wrapX = true;
  return g;
}

/** Refine mode: the parent rivers touching the area, re-expressed at the child's scale with the
 * SAME ids (childDetail.mapRiverToChild). Pure; builds each river's parent stroke once. */
export function childRivers(parent: Pick<MapProjectDoc, 'rivers' | 'canvas' | 'raster'>, rect: Rect, child: { width: number; height: number }, frame?: GlobeFrame): Array<{ parent: RiverItem; child: RiverItem }> {
  const { map, s } = childMapper(rect, child, frame);
  const geometry = parentRiverGeometry(parent);
  const out: Array<{ parent: RiverItem; child: RiverItem }> = [];
  for (const r of riversNearRect(parent, rect)) {
    const plan = planRiver(riverPoints(r), riverItemParams(r), geometry);
    if (!plan.stroke) continue;
    const c = mapRiverToChild(r, plan.stroke, map, s, child);
    if (c) out.push({ parent: r, child: c });
  }
  return out;
}

/** R9: parent labels that name a feature (`featureId`) and whose anchor lands on the child, moved
 * and resized (the zoom, clamped to a readable range: 1/200 .. 1/12 of the long edge). Same ids. */
export function childFeatureLabels(labels: readonly LabelItem[], map: (x: number, y: number) => Pt, s: number, child: { width: number; height: number }): LabelItem[] {
  const long = Math.max(child.width, child.height);
  const lo = Math.max(8, long / 200);
  const hi = Math.max(lo, long / 12);
  const out: LabelItem[] = [];
  for (const l of labels) {
    if (!l.featureId) continue;
    const p = map(l.x, l.y);
    if (p.x < 0 || p.y < 0 || p.x > child.width || p.y > child.height) continue;
    const size = Math.min(hi, Math.max(lo, l.size * s));
    const r = size / l.size;
    const next: LabelItem = { ...l, x: p.x, y: p.y, size: Math.round(size * 100) / 100 };
    if (l.outline) next.outline = { ...l.outline, width: l.outline.width * r };
    if (l.glow) next.glow = { ...l.glow, width: l.glow.width * r };
    if (l.shadow) next.shadow = { ...l.shadow, dx: l.shadow.dx * r, dy: l.shadow.dy * r, blur: l.shadow.blur * r };
    if (l.spline) next.spline = l.spline.map((v) => v * r);
    out.push(next);
  }
  return out;
}

/** The child document (no raster tiles yet, no trace yet). */
export function buildDetailDocument(parent: MapProjectDoc, parentProjectId: string, rect: Rect, res: DetailResolution, opts: DetailOptions = {}): DetailPlan {
  const frame = opts.frame;
  const mode = opts.mode;
  if (frame) rect = frameBounds(frame);
  const child = frame ? { width: frame.childWidth, height: frame.childHeight } : childCanvasSize(rect, res);
  const { map, s } = childMapper(rect, child, frame);
  const mapPts = (pts: readonly number[]) => (frame ? mapFlat(pts, map) : mapPoints(pts, rect, child));
  const touches = (pts: readonly number[]) => (frame ? mappedTouches(mapFlat(pts, map), child) : pointsTouchRect(pts, rect));
  const traceLayer: Layer = { id: newId('overlays'), kind: 'overlays', name: PARENT_TRACE_LAYER_NAME, visible: true, locked: true, opacity: 1, blend: 'normal', gmOnly: false, params: {} };
  const groups: LayerGroup[] = parent.groups.map((g) => ({ id: g.id, collapsed: g.collapsed, layers: g.layers.map(cloneLayer) }));
  const overlay = groups.find((g) => g.id === 'overlay');
  if (overlay) overlay.layers.unshift(traceLayer);
  else groups.push({ id: 'overlay', collapsed: false, layers: [traceLayer] });

  // A From-context child is a dot on its parent: borders and roads there would be the size of
  // the whole map, so only the setting comes down (siteContext.ts).
  const copyVectors = mode !== 'context';
  const paths: PathItem[] = [];
  for (const p of copyVectors ? parent.paths : []) {
    if (!touches(p.points)) continue;
    paths.push({ ...p, points: mapPts(p.points), width: p.width * s });
  }
  const regions: RegionItem[] = [];
  for (const r of copyVectors ? parent.regions : []) {
    if (!touches(r.points)) continue;
    const { detailProjectId: _drop, ...rest } = r;
    void _drop;
    regions.push({ ...rest, points: mapPts(r.points), borderWidth: r.borderWidth * s });
  }

  // Refine: the rivers come along as recorded rivers with their ids (laid by detailMapIo).
  const rivers = mode === 'refine' ? childRivers(parent, rect, child, frame).map((r) => r.child) : [];
  const labels = childFeatureLabels(parent.labels, map, s, child);
  const featureIds = new Set<string>(labels.map((l) => l.featureId!));
  // Rivers touching the area keep their names whatever the mode (a resampled river is raster-only
  // here, but a label of it may still name it).
  for (const r of riversNearRect(parent, rect)) featureIds.add(r.id);
  const featureNames = pickFeatureNames(parent.featureNames, featureIds);

  const link: ParentLink = { projectId: parentProjectId, rect: { ...rect } };
  if (frame) link.frame = { ...frame };
  if (mode) link.mode = mode;
  if (opts.kind) link.kind = opts.kind;

  const grid = parent.canvas.grid;
  const doc: MapProjectDoc = {
    ...parent,
    canvas: {
      width: child.width,
      height: child.height,
      // A framed child is measured in true km (the frame's scale); a crop keeps the parent's unit.
      units: frame ? { name: 'km', perPixel: frame.kmPerPx } : { name: parent.canvas.units.name, perPixel: parent.canvas.units.perPixel / s },
      grid: { ...grid, pxPerSquare: grid.pxPerSquare * s, lineWidth: grid.lineWidth * s, offsetX: 0, offsetY: 0 },
    },
    themeOverrides: JSON.parse(JSON.stringify(parent.themeOverrides ?? {})) as Record<string, unknown>,
    background: { ...parent.background },
    groups,
    objects: {},
    paths,
    regions,
    labels,
    shapes: [],
    overlays: [],
    pins: [],
    walls: [],
    doors: [],
    lights: [],
    // Plan/11 UI4: in resample mode the parent's river RECORDS do not come along. That freshwater
    // is a bilinear resample of the parent's mask, not a re-run of the generator, so a "re-draw"
    // here would subtract coverage that is not quite what is on the map. The water is all there;
    // it is simply raster-only, as on any map made before rivers were recorded. Plan 12 S5's
    // refine mode lays them again at the child's scale (same ids), so there they ARE records.
    rivers: rivers.length ? rivers : undefined,
    raster: { tileSize: parent.raster.tileSize, scale: parent.raster.scale, tiles: [] },
    parent: link,
  };
  if (featureNames) doc.featureNames = featureNames;
  else delete doc.featureNames;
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

/** Plan 12 S5: the trace of a FRAMED child. `src` is the parent's render of `rect` (=
 * frameBounds) box-downsampled by the integer factor `f` (srcW x srcH, RGBA). The result is the
 * same picture reprojected into the child's own shape (`outW` x `outH`, the child's aspect) with
 * the very row maths the terrain resample uses (geoFrame.frameRows), so the trace lines up with
 * the resampled land. Bilinear, edges clamped. Pure. */
export function reprojectTrace(src: Uint8Array | Uint8ClampedArray, srcW: number, srcH: number, rect: Rect, f: number, frame: GlobeFrame, outW: number): { data: Uint8ClampedArray; width: number; height: number } {
  const scaleC = outW / frame.childWidth;
  const width = Math.max(1, Math.round(frame.childWidth * scaleC));
  const height = Math.max(1, Math.round(frame.childHeight * scaleC));
  const scaleP = 1 / f;
  const rows = frameRows(frame, scaleP, scaleC, height);
  const ox = rect.x * scaleP;
  const oy = rect.y * scaleP;
  const out = new Uint8ClampedArray(width * height * 4);
  const cx = (x: number) => (x < 0 ? 0 : x >= srcW ? srcW - 1 : x);
  for (let r = 0; r < height; r++) {
    const sy = rows[r * 3] - oy;
    const y0 = Math.floor(sy);
    const wy = sy - y0;
    const ya = (y0 < 0 ? 0 : y0 >= srcH ? srcH - 1 : y0) * srcW;
    const yb = (y0 + 1 < 0 ? 0 : y0 + 1 >= srcH ? srcH - 1 : y0 + 1) * srcW;
    const a = rows[r * 3 + 1] - ox;
    const b = rows[r * 3 + 2];
    for (let c = 0; c < width; c++) {
      const sx = a + b * (c + 0.5) - 0.5;
      const x0 = Math.floor(sx);
      const wx = sx - x0;
      const i00 = (ya + cx(x0)) * 4;
      const i01 = (ya + cx(x0 + 1)) * 4;
      const i10 = (yb + cx(x0)) * 4;
      const i11 = (yb + cx(x0 + 1)) * 4;
      const o = (r * width + c) * 4;
      for (let k = 0; k < 4; k++) {
        const top = src[i00 + k] + (src[i01 + k] - src[i00 + k]) * wx;
        const bot = src[i10 + k] + (src[i11 + k] - src[i10 + k]) * wx;
        out[o + k] = top + (bot - top) * wy;
      }
    }
  }
  return { data: out, width, height };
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
