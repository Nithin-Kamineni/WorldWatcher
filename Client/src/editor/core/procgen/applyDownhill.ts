/** The editor side of "click a source and the river runs downhill" (Plan 12 refinement R3):
 * sample the map's land, elevation and freshwater stores onto a coarse grid, run the pure
 * `traceDownhill` (downhill.ts) from the clicked point, and lay the course as a recorded river
 * (`addRecordedRiver`) - ONE "River" undo step, re-drawable like any river.
 *
 * The grid's long side is at most DOWNHILL_GRID_MAX cells; a cell is `step` canvas px. Stores are
 * read tile by tile (one Map lookup per tile run along a row), never through per-pixel `sample`.
 * Pure apart from the Editor it is handed: no React, no Pixi. */
import { ELEVATION_LAYER_ID } from '../document/elevation';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import type { Editor } from '../Editor';
import { tileKey, type SparseMaskTiles } from '../../../engine/maskTiles';
import { landLayerId } from './applyLandmass';
import { simplifyPath, traceDownhill, wrapPoints } from './downhill';
import type { RiverParams, RiverPoint } from './river';
import { riverParamsFor } from './applyRiver';
import { addRecordedRiver } from './riverEdit';

export const DOWNHILL_GRID_MAX = 1024;
/** Freshwater this close to the source (cells) does not count as "reached another river". */
export const DOWNHILL_IGNORE_JOINS_CELLS = 3;

export interface DownhillGrid {
  w: number;
  h: number;
  /** Canvas px per cell. */
  step: number;
  height: Uint8Array;
  sea: Uint8Array;
  joins: Uint8Array | null;
  wrapX: boolean;
  /** The map has any elevation painted / generated. */
  hasHeight: boolean;
}

/** One store sampled at every cell centre (0 where it has no tile). */
export function sampleStore(store: SparseMaskTiles, w: number, h: number, step: number, out: Uint8Array, threshold?: number): void {
  const ts = store.tileSize;
  const ch = store.channels;
  const sc = store.scale;
  const mw = store.maskWidth;
  const mh = store.maskHeight;
  for (let j = 0; j < h; j++) {
    const my = Math.min(mh - 1, Math.floor((j + 0.5) * step * sc));
    const ty = Math.floor(my / ts);
    const rowOff = (my - ty * ts) * ts;
    let lastTx = -1;
    let tile: Uint8Array | undefined;
    for (let i = 0; i < w; i++) {
      const mx = Math.min(mw - 1, Math.floor((i + 0.5) * step * sc));
      const tx = Math.floor(mx / ts);
      if (tx !== lastTx) {
        tile = store.getTileByKey(tileKey(tx, ty));
        lastTx = tx;
      }
      const v = tile ? tile[(rowOff + (mx - tx * ts)) * ch] : 0;
      out[j * w + i] = threshold === undefined ? v : v >= threshold ? 1 : 0;
    }
  }
}

/** The grid a downhill trace runs on, sampled from the editor's stores now. Null without land. */
export function downhillGrid(editor: Editor): DownhillGrid | null {
  const land = landLayerId(editor);
  if (!land) return null;
  const W = editor.doc.canvas.width;
  const H = editor.doc.canvas.height;
  const step = Math.max(1, Math.ceil(Math.max(W, H) / DOWNHILL_GRID_MAX));
  const w = Math.max(1, Math.ceil(W / step));
  const h = Math.max(1, Math.ceil(H / step));
  const n = w * h;
  const landMask = new Uint8Array(n);
  sampleStore(editor.rasterFor(land), w, h, step, landMask, 128);
  const sea = new Uint8Array(n);
  for (let k = 0; k < n; k++) sea[k] = landMask[k] ? 0 : 1;
  const height = new Uint8Array(n);
  // `raster.get`, not `rasterFor`: a map that has never had elevation must not grow a store here.
  const elev = editor.raster.get(ELEVATION_LAYER_ID);
  const hasHeight = !!elev && elev.tileCount > 0;
  if (elev && hasHeight) sampleStore(elev, w, h, step, height);
  const fw = editor.raster.get(FRESHWATER_LAYER_ID);
  let joins: Uint8Array | null = null;
  if (fw && fw.tileCount > 0) {
    joins = new Uint8Array(n);
    sampleStore(fw, w, h, step, joins, 128);
  }
  return { w, h, step, height, sea, joins, wrapX: editor.doc.canvas.projection === 'equirect', hasHeight };
}

export type DownhillTrace =
  | { status: 'ok'; points: RiverPoint[]; outlet: 'sea' | 'join' | 'edge'; hasHeight: boolean }
  | { status: 'sea' | 'no-land' | 'no-outlet'; hasHeight: boolean };

/** Trace the course from (x, y) image px. Points are image px, source first, simplified; x in
 * [0, W) on globe maps (the river rasteriser unwraps across the seam itself). */
export function traceDownhillFrom(editor: Editor, x: number, y: number): DownhillTrace {
  const g = downhillGrid(editor);
  if (!g) return { status: 'no-land', hasHeight: false };
  const r = traceDownhill({
    w: g.w,
    h: g.h,
    height: g.height,
    sea: g.sea,
    joins: g.joins,
    wrapX: g.wrapX,
    sx: x / g.step,
    sy: y / g.step,
    ignoreJoinsRadius: DOWNHILL_IGNORE_JOINS_CELLS,
  });
  if (r.status !== 'ok') return { status: r.status, hasHeight: g.hasHeight };
  const cells = simplifyPath(r.path, 0.75);
  // Cell centres in image px; the source is the clicked point itself.
  const pts = cells.map((c, i) => (i === 0 ? { x, y } : { x: (c.x + 0.5) * g.step, y: (c.y + 0.5) * g.step }));
  return { status: 'ok', points: g.wrapX ? wrapPoints(pts, editor.doc.canvas.width) : pts, outlet: r.outlet, hasHeight: g.hasHeight };
}

const warnedNoHeight = new WeakSet<Editor>();
const busy = new WeakSet<Editor>();

/** A downhill river is being traced / laid on this editor right now. */
export function downhillBusy(editor: Editor): boolean {
  return busy.has(editor);
}

export interface DownhillRiverResult {
  status: DownhillTrace['status'] | 'busy' | 'failed';
  id: string | null;
  points: RiverPoint[];
  params: RiverParams | null;
}

/** Trace from (x, y) and lay the river with `partial` settings (missing ones = defaults; the seed
 * comes from the source point). One "River" step. Tells the DM why when nothing is laid. */
export async function layDownhillRiver(editor: Editor, x: number, y: number, partial: Partial<RiverParams> = {}): Promise<DownhillRiverResult> {
  if (busy.has(editor)) return { status: 'busy', id: null, points: [], params: null };
  busy.add(editor);
  try {
    const t = traceDownhillFrom(editor, x, y);
    if (t.status === 'sea' || t.status === 'no-land') {
      editor.notify('Click on land - a river starts at its source.', 'info');
      return { status: t.status, id: null, points: [], params: null };
    }
    if (t.status === 'no-outlet') {
      editor.notify('Water from there has nowhere to go - no sea, river or lake can be reached. Click the course yourself (Shift+click) instead.', 'warning');
      return { status: t.status, id: null, points: [], params: null };
    }
    if (t.status !== 'ok') return { status: t.status, id: null, points: [], params: null };
    if (t.points.length < 2) {
      editor.notify('That source is right at the water - click further inland.', 'info');
      return { status: 'failed', id: null, points: t.points, params: null };
    }
    const params = riverParamsFor(t.points, partial);
    const res = await addRecordedRiver(editor, t.points, params);
    if (res.changed && !t.hasHeight && !warnedNoHeight.has(editor)) {
      warnedNoHeight.add(editor);
      editor.notify('No height on this map yet - the river took the shortest way to the sea. Paint elevation or generate a world for rivers that follow the land.', 'info');
    }
    return { status: res.changed ? 'ok' : 'failed', id: res.id, points: t.points, params: res.params };
  } finally {
    busy.delete(editor);
  }
}
