/** Auto-walls (Phase 7, decided 2026-11-29 decision 4): wall CANDIDATES from what the map already
 * shows. Two sources, two buttons, one rule - both only ever APPEND `candidate` walls (highlighted
 * until the DM accepts or deletes them), never doors, never touching an existing wall:
 *
 *  - "Auto-walls from map" (`autoWallsFromGeometry`): the editor's own geometry -
 *      * paths that block sight (`pathBlocksSight`: on by default for the wall and cliff styles),
 *        along their centre line (the spline, simplified);
 *      * shapes that block sight (`shapeBlocksSight`: on by default for a wall / cliff border),
 *        round their outline;
 *      * stamps whose catalogue category, set, name or tags say "wall", along their long axis;
 *      * the edges of painted floor material (floorEdges.ts).
 *    `candidate: 'geometry'`.
 *  - "Detect walls from render" (`appendDetectedWalls`): polylines the server's OpenCV
 *    `wall_detect` traced out of a render of the floor (editor/io/wallDetect.ts does the render
 *    and the request). `candidate: 'opencv'`.
 *
 * Everything new is deduped against the floor's walls and doors (and against itself), so running a
 * button twice adds nothing. ONE undo step each. Only the shown floor's visible layers count. */
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { layerFloor, type WallCandidateSource, type WallItem } from '../document/battle';
import { newVectorId, pathBlocksSight, shapeBlocksSight, type PathItem, type ShapeItem } from '../document/vector';
import type { PlacedObject } from '../document/objects';
import type { EditorAssetInfo } from '../assets/types';
import { objectQuad } from '../objects/geometry';
import { ownsRaster } from '../document/rasterIds';
import { shapeGeometry } from '../vector/geometry';
import { sampleSpline, simplifyPolyline } from '../vector/spline';
import { ensureVectorLayer } from '../vector/vectorLayers';
import type { GridSpec } from '../document/types';
import { floorEdges, type CoverageSampler } from './floorEdges';
import { gridSnaps } from './snap';
import { dedupeConsecutive, dedupeWalls, existingLines } from './walls';

type Grid = Pick<GridSpec, 'kind' | 'pxPerSquare' | 'offsetX' | 'offsetY'>;

/** A stamp is a wall when its category, set, name or a tag says so. */
const WALL_WORD = /\bwalls?\b|wall[_\s-]|palisade|fence/i;

export function isWallAsset(a: Pick<EditorAssetInfo, 'category' | 'set' | 'name' | 'tags'> | undefined): boolean {
  if (!a) return false;
  return [a.category, a.set, a.name, ...(a.tags ?? [])].some((s) => typeof s === 'string' && WALL_WORD.test(s));
}

/** The centre line of a stamp's quad along its longer side. */
export function stampWallLine(o: PlacedObject, asset: EditorAssetInfo | undefined): number[] | null {
  if (!asset) return null;
  const [a, b, c, d] = objectQuad(o, asset);
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  if (Math.max(ab, bc) < 1e-3) return null;
  // Long side ab: from the middle of da to the middle of bc; else from mid ab to mid cd.
  return ab >= bc ? [(a.x + d.x) / 2, (a.y + d.y) / 2, (b.x + c.x) / 2, (b.y + c.y) / 2] : [(a.x + b.x) / 2, (a.y + b.y) / 2, (d.x + c.x) / 2, (d.y + c.y) / 2];
}

/** A path's wall line: its spline (straight segments when `sharp`), simplified; loops close. */
export function pathWallLine(p: PathItem, tol: number): number[] {
  const closed = !!p.closed;
  if (p.sharp) return closed ? [...p.points, p.points[0], p.points[1]] : p.points.slice();
  const xy = sampleSpline(p.points, closed, Math.max(2, tol)).xy.slice();
  if (closed && xy.length >= 4) xy.push(xy[0], xy[1]);
  return simplifyPolyline(xy, tol);
}

/** A shape's outline as a closed wall line. */
export function shapeWallLine(s: ShapeItem, tol: number): number[] {
  const o = shapeGeometry(s).outline;
  if (o.length < 6) return [];
  const xy = [...o, o[0], o[1]];
  return s.kind === 'polygon' ? xy : simplifyPolyline(xy, tol);
}

export interface GeometryWallInput {
  paths: readonly PathItem[];
  shapes: readonly ShapeItem[];
  stamps: ReadonlyArray<{ obj: PlacedObject; asset: EditorAssetInfo | undefined }>;
  /** Per texture-paint layer: its stores' samplers. */
  floors: ReadonlyArray<readonly CoverageSampler[]>;
  width: number;
  height: number;
  grid: Grid;
}

/** Pull each coordinate within `maxDist` of a grid line onto it, x and y separately (the floor
 * contour sits between samples; a painted room's edge belongs on the grid line it was painted
 * against, and an edge point mid-wall is near a line, not near a corner). */
function snapNear(points: number[], grid: Grid, maxDist: number): number[] {
  if (!gridSnaps(grid)) return points;
  const s = grid.pxPerSquare;
  const line = (v: number, off: number) => {
    const g = Math.round((v - off) / s) * s + off;
    return Math.abs(g - v) <= maxDist ? g : v;
  };
  const out = points.slice();
  for (let i = 0; i + 1 < out.length; i += 2) {
    out[i] = line(out[i], grid.offsetX);
    out[i + 1] = line(out[i + 1], grid.offsetY);
  }
  return dedupeConsecutive(out);
}

/** Every candidate wall polyline the geometry gives (before dedupe). Pure. */
export function geometryWallLines(input: GeometryWallInput): number[][] {
  const sq = gridSnaps(input.grid) ? input.grid.pxPerSquare : 140;
  const tol = Math.max(1, sq / 40);
  const out: number[][] = [];
  for (const p of input.paths) if (pathBlocksSight(p)) out.push(pathWallLine(p, tol));
  for (const s of input.shapes) if (shapeBlocksSight(s)) out.push(shapeWallLine(s, tol));
  for (const { obj, asset } of input.stamps) {
    if (!isWallAsset(asset)) continue;
    const l = stampWallLine(obj, asset);
    if (l) out.push(l);
  }
  const step = Math.max(8, Math.round(sq / 8));
  for (const samplers of input.floors) for (const e of floorEdges(samplers, input.width, input.height, { step, tolerance: step * 0.6, minLength: sq })) out.push(snapNear(e, input.grid, step));
  return out.filter((l) => l.length >= 4);
}

/** Dedupe `lines` against the floor's walls and doors and append them as candidates on the walls
 * layer (one undo step `label`). Resolves how many walls were added. */
export async function appendCandidateWalls(editor: Editor, lines: ReadonlyArray<readonly number[]>, source: WallCandidateSource, label: string): Promise<number> {
  const floor = editor.activeFloorId;
  const doc = editor.doc;
  const onFloor = new Set(allLayers(doc).filter((l) => l.kind === 'walls' && layerFloor(doc, l) === floor).map((l) => l.id));
  const existing = existingLines(
    doc.walls.filter((w) => onFloor.has(w.layer)),
    doc.doors.filter((d) => onFloor.has(d.layer)),
  );
  const g = doc.canvas.grid;
  const sq = gridSnaps(g) ? g.pxPerSquare : 140;
  const fresh = dedupeWalls(lines, existing, Math.max(2, sq / 20), sq / 4);
  if (!fresh.length) return 0;
  const layer = await ensureVectorLayer(editor, 'walls');
  const put: WallItem[] = fresh.map((points) => ({ id: newVectorId('walls'), layer, points: points.map((v) => Math.round(v * 100) / 100), candidate: source }));
  const ok = await editor.editVector('walls', label, { put, remove: [] });
  return ok ? put.length : 0;
}

/** What the shown floor's geometry says the walls are (visible, non-locked state doesn't matter:
 * hidden layers are skipped, locked ones still count - they are still on the map). */
export function geometryInput(editor: Editor): GeometryWallInput {
  const doc = editor.doc;
  const floor = editor.activeFloorId;
  const layers = allLayers(doc).filter((l) => l.visible && layerFloor(doc, l) === floor);
  const ids = new Set(layers.map((l) => l.id));
  const stamps: Array<{ obj: PlacedObject; asset: EditorAssetInfo | undefined }> = [];
  for (const l of layers) {
    if (l.kind !== 'stamps') continue;
    for (const obj of doc.objects[l.id] ?? []) stamps.push({ obj, asset: editor.assets.get(obj.asset) });
  }
  const floors: CoverageSampler[][] = [];
  for (const l of layers) {
    if (l.kind !== 'texturePaint') continue;
    const samplers: CoverageSampler[] = [];
    for (const [rid, store] of editor.raster) if (ownsRaster(l.id, rid) && store.tileCount) samplers.push((x, y) => store.sample(x, y));
    if (samplers.length) floors.push(samplers);
  }
  return {
    paths: doc.paths.filter((p) => ids.has(p.layer)),
    shapes: doc.shapes.filter((s) => ids.has(s.layer)),
    stamps,
    floors,
    width: doc.canvas.width,
    height: doc.canvas.height,
    grid: doc.canvas.grid,
  };
}

/** "Auto-walls from map": append the geometry's walls as candidates. Resolves the count added. */
export async function autoWallsFromGeometry(editor: Editor): Promise<number> {
  const n = await appendCandidateWalls(editor, geometryWallLines(geometryInput(editor)), 'geometry', 'Auto-walls from map');
  editor.notify(n ? `Added ${n} wall candidate${n === 1 ? '' : 's'} - accept or delete them (right-click).` : 'No new walls found in the map (paths and shapes marked "blocks sight", wall stamps, floor edges).', n ? 'success' : 'info');
  return n;
}

/** "Detect walls from render": the server traced `polylines` (image px of a render that was
 * `scale` x the map) - append them as `opencv` candidates. */
export async function appendDetectedWalls(editor: Editor, polylines: ReadonlyArray<readonly number[]>, scale: number): Promise<number> {
  const inv = scale > 0 ? 1 / scale : 1;
  const lines = polylines.filter((p) => p.length >= 4).map((p) => p.map((v) => v * inv));
  const n = await appendCandidateWalls(editor, lines, 'opencv', 'Detect walls from render');
  editor.notify(n ? `Detected ${n} wall candidate${n === 1 ? '' : 's'} - check them, then accept or delete (right-click).` : 'Nothing new detected in the render.', n ? 'success' : 'info');
  return n;
}

/** Turn "blocks sight" on / off for a path or a shape (the options panels' switch; one step). */
export function setBlocksSight(editor: Editor, coll: 'paths' | 'shapes', id: string, on: boolean): Promise<boolean> {
  const it = editor.vectorItem(coll, id);
  if (!it) return Promise.resolve(false);
  const now = coll === 'paths' ? pathBlocksSight(it as PathItem) : shapeBlocksSight(it as ShapeItem);
  if (now === on) return Promise.resolve(false);
  const next = { ...it, blocksSight: on } as PathItem | ShapeItem;
  // Stored only when it differs from the style's default (the normalisers' rule).
  const dflt = coll === 'paths' ? pathBlocksSight({ ...(next as PathItem), blocksSight: undefined }) : shapeBlocksSight({ ...(next as ShapeItem), blocksSight: undefined });
  if (dflt === on) delete next.blocksSight;
  return editor.editVector(coll, on ? 'Blocks sight' : 'Does not block sight', { put: [next], remove: [] });
}
