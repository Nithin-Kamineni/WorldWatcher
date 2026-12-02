/** Plan 12 S10 R8 "Better reveal": reveal (or hide) the Unexplored blackout ALONG A PATH with a
 * soft edge, BY TERRITORY with a soft edge, or BY GRID CELL (square / hex; a hex of `size` px on a
 * map without a grid). The Reveal / Hide tools' "Reveal by" modes, the automation commands
 * (`unexplored.revealPath` / `revealTerritory` / `revealCell`) and the party's trail (the Atlas
 * page's travel: `revealPartyTrail`) all call these.
 *
 * Every call is ONE raster undo step through `Editor.editRaster` on the Unexplored store, writing
 * only with the store's captured primitives (`stampDab` along a path, `writeRegion` for polygon
 * fills), so journal replay and undo are exact. Reveal = lower the mask ('erase' dabs / 'min'
 * writes), hide = raise it ('add' dabs / 'max' writes).
 *
 * Pure apart from the Editor it is handed (no React, no Pixi). */
import type { Editor } from '../Editor';
import { ensureUnexploredLayer, findUnexploredLayer } from '../document/unexplored';
import type { RegionItem } from '../document/vector';
import { cellAt, cellCorners, gridActive, type GridGeom } from '../overlay/grid';
import { maskRectOf, normalizeLasso, rasterizePaths, type Paths, type Pt } from '../raster/polygon';
import { regionGeometry } from '../vector/geometry';
import type { SparseMaskTiles } from '../../../engine/maskTiles';

export interface RevealPathOptions {
  /** Width of the revealed band, image px. */
  widthPx: number;
  /** 0..1: 0 = a crisp edge, 1 = the whole band fades out from its centre line. */
  softness: number;
  /** Paint the blackout back instead. */
  hide?: boolean;
  /** Undo-step label (default "Reveal along path" / "Hide along path"). */
  label?: string;
}

export interface RevealAreaOptions {
  /** 0..1 soft edge (territories; cells are always crisp). */
  softness?: number;
  hide?: boolean;
}

export interface RevealCellOptions {
  hide?: boolean;
  /** Hex size (flat-to-flat, image px) when the map has no grid. Default `defaultRevealCellSize`. */
  size?: number;
}

/** The path band's default width: 2 % of the canvas long edge. */
export function defaultRevealWidth(canvas: { width: number; height: number }): number {
  return Math.max(8, Math.round(Math.max(canvas.width, canvas.height) * 0.02));
}

/** The hex used on a map without a grid: 4 % of the canvas long edge. */
export function defaultRevealCellSize(canvas: { width: number; height: number }): number {
  return Math.max(16, Math.round(Math.max(canvas.width, canvas.height) * 0.04));
}

/** How far a territory's soft edge spreads at softness 1: 1.5 % of the long edge, image px. */
export function territoryFeatherPx(canvas: { width: number; height: number }, softness: number): number {
  return Math.max(0, Math.min(1, softness)) * Math.max(canvas.width, canvas.height) * 0.015;
}

/** Softness 0..1 -> a dab's hardness (as the reveal brush does). */
const hardnessOf = (softness: number) => Math.max(0, Math.min(0.95, 1 - softness));

// ------------------------------------------------------------------------------ guards

/** Null when the edit can go ahead, else the reason (already notified). Reveal needs something
 * hidden; hide makes the layer on first use. */
async function prepare(editor: Editor, hide: boolean): Promise<string | null> {
  if (editor.doc.mode !== 'atlas') {
    editor.notify('The Unexplored layer is for atlas maps - battlemaps use fog of war on the play map.', 'info');
    return null;
  }
  if (!hide) {
    const layer = findUnexploredLayer(editor.doc);
    const store = layer ? editor.raster.get(layer.id) : undefined;
    if (!layer || !store || store.tileCount === 0) {
      editor.notify('Nothing on this map is unexplored yet - hide some of it first (Shift+F, or Map › Hide everything).', 'info');
      return null;
    }
  }
  return ensureUnexploredLayer(editor);
}

// ------------------------------------------------------------------------------ path

/** Dab centres along a polyline (flat image px), `spacing` px apart, both ends included. A single
 * point gives one centre. Pure; exported for the tests. */
export function polylineDabCentres(points: readonly number[], spacing: number): number[] {
  const out: number[] = [];
  if (points.length < 2) return out;
  const step = Math.max(0.5, spacing);
  out.push(points[0], points[1]);
  let carry = 0; // distance already walked past the last dab
  for (let i = 2; i + 1 < points.length; i += 2) {
    const ax = points[i - 2];
    const ay = points[i - 1];
    const bx = points[i];
    const by = points[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    if (len <= 0) continue;
    let t = step - carry;
    while (t <= len) {
      out.push(ax + ((bx - ax) * t) / len, ay + ((by - ay) * t) / len);
      t += step;
    }
    carry = len - (t - step);
  }
  const n = points.length;
  const lx = out[out.length - 2];
  const ly = out[out.length - 1];
  if (lx !== points[n - 2] || ly !== points[n - 1]) out.push(points[n - 2], points[n - 1]);
  return out;
}

/** Reveal (or hide) a band along `points` (flat image px [x0, y0, x1, y1, ...]). ONE undo step.
 * Resolves true when the mask changed. Equirect maps: a dab overhanging the left / right edge is
 * stamped again across the seam, so the band continues on the other side. */
export async function revealAlongPath(editor: Editor, points: readonly number[], opts: RevealPathOptions): Promise<boolean> {
  const hide = !!opts.hide;
  if (points.length < 2) return false;
  const id = await prepare(editor, hide);
  if (!id) return false;
  const radius = Math.max(1, opts.widthPx / 2);
  const hardness = hardnessOf(opts.softness);
  const centres = polylineDabCentres(points, radius / 4);
  const W = editor.doc.canvas.width;
  const wrap = editor.doc.canvas.projection === 'equirect';
  const label = opts.label ?? (hide ? 'Hide along path' : 'Reveal along path');
  return editor.editRaster(id, label, (store) => {
    for (let i = 0; i + 1 < centres.length; i += 2) {
      const x = centres[i];
      const y = centres[i + 1];
      const dab = { x, y, radius, hardness, mode: hide ? ('add' as const) : ('erase' as const), strength: 1 };
      store.stampDab(dab);
      if (wrap) {
        if (x - radius < 0) store.stampDab({ ...dab, x: x + W });
        if (x + radius > W) store.stampDab({ ...dab, x: x - W });
      }
    }
  });
}

/** The party's travelled trail (Plan 12 S10): the Atlas page calls this when the party's trail on
 * this map has grown since the editor last revealed it. A soft band, ONE undo step labelled
 * "Reveal the party's trail". Resolves true when the mask changed. */
export function revealPartyTrail(editor: Editor, points: number[], widthPx: number): Promise<boolean> {
  return revealAlongPath(editor, points, { widthPx, softness: 0.5, label: "Reveal the party's trail" });
}

// ------------------------------------------------------------------------------ polygons

/** Separable box blur of an R8 buffer (radius in px, edges clamped). Two passes of this
 * approximate a tent / gaussian. */
function boxBlur(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r < 1) return src;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = Math.round(sum / n);
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = Math.round(sum / n);
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Write `paths` (image px) into the store: coverage, softened by `featherPx` (image px), as a
 * 'min' (reveal) or 'max' (hide) region write. */
function writePolygons(store: SparseMaskTiles, paths: Paths, featherPx: number, hide: boolean): void {
  const r0 = maskRectOf(paths, store.scale);
  if (!r0) return;
  const blurR = Math.round((featherPx * store.scale) / 2);
  const pad = blurR * 2 + 1;
  const x0 = Math.max(0, r0.x - pad);
  const y0 = Math.max(0, r0.y - pad);
  const x1 = Math.min(store.maskWidth, r0.x + r0.w + pad);
  const y1 = Math.min(store.maskHeight, r0.y + r0.h + pad);
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (rect.w <= 0 || rect.h <= 0) return;
  let cov = rasterizePaths(paths, store.scale, rect);
  if (blurR >= 1) cov = boxBlur(boxBlur(cov, rect.w, rect.h, blurR), rect.w, rect.h, blurR);
  if (hide) {
    store.writeRegion(rect.x, rect.y, rect.w, rect.h, cov, 'max');
    return;
  }
  const src = new Uint8Array(cov.length);
  for (let i = 0; i < cov.length; i++) src[i] = 255 - cov[i];
  store.writeRegion(rect.x, rect.y, rect.w, rect.h, src, 'min');
}

function flatToPts(flat: readonly number[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] });
  return out;
}

/** Reveal (or hide) everything inside a territory's drawn (smoothed) outline, with a soft edge.
 * ONE undo step ("Reveal <name>"). Resolves true when the mask changed; false (with a notice) for
 * a missing territory. */
export async function revealTerritory(editor: Editor, regionId: string, opts: RevealAreaOptions = {}): Promise<boolean> {
  const hide = !!opts.hide;
  const region = editor.vectorItem('regions', regionId) as RegionItem | undefined;
  if (!region) {
    editor.notify(`No territory "${regionId}".`, 'warning');
    return false;
  }
  const paths = normalizeLasso(flatToPts(regionGeometry(region).outline));
  if (!paths.length) {
    editor.notify('That territory has no area.', 'warning');
    return false;
  }
  const id = await prepare(editor, hide);
  if (!id) return false;
  const feather = territoryFeatherPx(editor.doc.canvas, opts.softness ?? 0.5);
  const name = region.name?.trim() || 'territory';
  return editor.editRaster(id, `${hide ? 'Hide' : 'Reveal'} ${name}`, (store) => writePolygons(store, paths, feather, hide));
}

/** The grid the cell modes use: the map's own when it has one, else flat-top hexes of `size`. */
export function revealGrid(editor: Editor, size?: number): GridGeom {
  const g = editor.doc.canvas.grid;
  if (gridActive(g)) return g;
  return { kind: 'hex', pxPerSquare: size && size > 0 ? size : defaultRevealCellSize(editor.doc.canvas), hexOrientation: 'flat', offsetX: 0, offsetY: 0 };
}

/** The outlines (flat image px) of the distinct cells under `points` (image px). Pure-ish. */
export function cellOutlinesAt(grid: GridGeom, points: ReadonlyArray<{ x: number; y: number }>): number[][] {
  const seen = new Set<string>();
  const out: number[][] = [];
  for (const p of points) {
    const c = cellAt(grid, p.x, p.y);
    if (!c) continue;
    const k = `${c.col},${c.row}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(cellCorners(grid, c));
  }
  return out;
}

/** Reveal (or hide) every grid cell under `points` (a click, or a drag across cells) as ONE undo
 * step. Crisp-edged. */
export async function revealCells(editor: Editor, points: ReadonlyArray<{ x: number; y: number }>, opts: RevealCellOptions = {}): Promise<boolean> {
  const hide = !!opts.hide;
  const outlines = cellOutlinesAt(revealGrid(editor, opts.size), points);
  if (!outlines.length) return false;
  const id = await prepare(editor, hide);
  if (!id) return false;
  const paths: Paths = [];
  for (const o of outlines) paths.push(...normalizeLasso(flatToPts(o)));
  const verb = hide ? 'Hide' : 'Reveal';
  return editor.editRaster(id, outlines.length === 1 ? `${verb} cell` : `${verb} ${outlines.length} cells`, (store) => writePolygons(store, paths, 0, hide));
}

/** Reveal (or hide) the one grid cell under (x, y). ONE undo step. */
export function revealCell(editor: Editor, x: number, y: number, opts: RevealCellOptions = {}): Promise<boolean> {
  return revealCells(editor, [{ x, y }], opts);
}
