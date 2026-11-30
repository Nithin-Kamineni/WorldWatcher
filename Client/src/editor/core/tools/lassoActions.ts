/** What the lasso does to pixels (Plan/03 §4: fill, erase, cut, copy, paste, mirror). The UI's
 * buttons and hotkeys and the automation commands (`lasso.*`) both call these, so they are the
 * same action. Each pixel change is ONE RasterCommand through `Editor.editRasterAsync`; the
 * selection and clipboard are UI state on `editor.selection`.
 *
 * Small jobs run right here; past SYNC_MAX_AREA mask px they go to `editor.regionOps` (the
 * raster worker in the browser) - same function, same bytes - so a lasso over half an 8K map
 * never blocks a frame. */
import type { SparseMaskTiles } from '../../../engine/maskTiles';
import { findLayer } from '../document/createDocument';
import { RASTER_KINDS } from '../document/types';
import { colourFill } from '../paint/colourActions';
import { isRgbaColourLayer } from '../paint/colourLayer';
import type { Editor } from '../Editor';
import { combineSelection, normalizeLasso, pathsArea, pathsBounds, type Paths, type Pt, type SelectMode } from '../raster/polygon';
import { jobArea, jobTiles, runRegionJob, type PasteMode, type RegionJob, type RegionJobOutput } from '../raster/regionOps';

/** Up to this many mask px (weighted by JOB_WEIGHT; ~ a 360² mask rect, 720² world px at 1:2)
 * a job runs on the main thread, under the 4 ms budget. Measured in Chromium on an 8K map: a
 * 300 px-radius fill ~1-3 ms on the main thread; a 3000 px-radius one is 44 ms of work, which is
 * why everything bigger goes to the worker (the page keeps drawing meanwhile). */
export const SYNC_MAX_AREA = 128 * 1024;
/** Mirror rasterises, copies, clears and pastes; cut and paste do about half of that. */
const JOB_WEIGHT: Record<RegionJob['op'], number> = { fill: 1, erase: 1, copy: 1, cut: 2, paste: 2, mirror: 3 };

export interface LassoResult {
  /** Pixels changed (and one undo step recorded). */
  changed: boolean;
  /** Tiles the job rewrote. */
  tiles: number;
  /** Job time (worker or main thread). */
  ms: number;
  worker: boolean;
}

/** The raster layer lasso actions apply to: an explicit one, else the active raster layer, else
 * the land layer. */
export function lassoLayer(editor: Editor, layerId?: string): string | null {
  if (layerId) return findLayer(editor.doc, layerId) && RASTER_KINDS.has(findLayer(editor.doc, layerId)!.kind) ? layerId : null;
  const active = editor.activeLayer;
  if (active && RASTER_KINDS.has(active.kind)) return active.id;
  return findLayer(editor.doc, 'land') ? 'land' : null;
}

/** Add a lasso polygon to the selection. Returns the new selection. */
export function lassoSelect(editor: Editor, points: ReadonlyArray<Pt>, mode: SelectMode = 'replace'): Paths {
  const lasso = normalizeLasso(points);
  const next = combineSelection(mode === 'replace' ? [] : editor.selection.paths, lasso, mode === 'replace' ? 'replace' : mode);
  editor.selection.draft = null;
  editor.selection.draftCursor = null;
  editor.selection.set(next);
  editor.emit();
  return next;
}

export function lassoClear(editor: Editor): void {
  editor.selection.clear();
  editor.emit();
}

/** Run a job on copies of the tiles it touches - here, or in the worker when it is big. The
 * tiles are read synchronously, before the first await. */
function computeJob(editor: Editor, store: SparseMaskTiles, job: RegionJob): { worker: boolean; out: Promise<RegionJobOutput> } {
  const input = { geometry: { width: store.width, height: store.height, scale: store.scale, tileSize: store.tileSize }, tiles: jobTiles(store, job), job };
  const worker = jobArea(store, job) * JOB_WEIGHT[job.op] > SYNC_MAX_AREA;
  return { worker, out: worker ? editor.regionOps.run(input) : Promise.resolve(runRegionJob(input)) };
}

/** Exported for Plan/10's Unexplored actions (reveal / hide a polygon = an erase / fill job). */
export async function runJob(editor: Editor, layerId: string, label: string, job: RegionJob): Promise<LassoResult & { out: RegionJobOutput | null }> {
  let out: RegionJobOutput | null = null;
  let worker = false;
  const changed = await editor.editRasterAsync(layerId, label, async (store) => {
    const c = computeJob(editor, store, job);
    worker = c.worker;
    out = await c.out;
    const tiles = out.tiles;
    return tiles.length ? (s) => tiles.forEach(([k, t]) => s.replaceTile(k, t)) : null;
  });
  const o = out as RegionJobOutput | null;
  return { changed, tiles: o?.tiles.length ?? 0, ms: o?.ms ?? 0, worker, out: o };
}

function needSelection(editor: Editor): Paths | null {
  if (editor.selection.active) return editor.selection.paths;
  editor.notify('Nothing is selected - draw a lasso first (L).', 'warning');
  return null;
}

function layerName(editor: Editor, id: string): string {
  return findLayer(editor.doc, id)?.name ?? id;
}

const NONE: LassoResult = { changed: false, tiles: 0, ms: 0, worker: false };

/** Fill / Erase on an RGBA colour layer (Phase 3): the colour bucket fill in selection mode
 * with the brush colour (paint/colourActions.ts) - R8 region jobs can't write RGBA tiles. */
async function rgbaSelectionFill(editor: Editor, id: string, erase: boolean): Promise<LassoResult> {
  const r = await colourFill(editor, { layerId: id, mode: 'selection', erase });
  return { changed: r.changed, tiles: r.tiles, ms: r.ms, worker: r.worker };
}

/** Cut / copy / paste / mirror move R8 masks; per-pixel colour layers refuse them for now. */
function refuseRgba(editor: Editor, id: string): boolean {
  if (!isRgbaColourLayer(findLayer(editor.doc, id))) return false;
  editor.notify('Cut, copy, paste and mirror do not work on colour layers yet - Fill and Erase do.', 'warning');
  return true;
}

/** Fill the selection on the layer (land: raise it out of the sea). */
export async function lassoFill(editor: Editor, layerId?: string): Promise<LassoResult> {
  const paths = needSelection(editor);
  const id = lassoLayer(editor, layerId);
  if (!paths || !id) return NONE;
  if (isRgbaColourLayer(findLayer(editor.doc, id))) return rgbaSelectionFill(editor, id, false);
  const { out: _o, ...r } = await runJob(editor, id, `Fill selection on ${layerName(editor, id)}`, { op: 'fill', paths });
  void _o;
  return r;
}

export async function lassoErase(editor: Editor, layerId?: string): Promise<LassoResult> {
  const paths = needSelection(editor);
  const id = lassoLayer(editor, layerId);
  if (!paths || !id) return NONE;
  if (isRgbaColourLayer(findLayer(editor.doc, id))) return rgbaSelectionFill(editor, id, true);
  const { out: _o, ...r } = await runJob(editor, id, `Erase selection on ${layerName(editor, id)}`, { op: 'erase', paths });
  void _o;
  return r;
}

/** Copy what's under the selection to the clipboard. Not an undo step (nothing changes). */
export async function lassoCopy(editor: Editor, layerId?: string): Promise<{ copied: boolean; width: number; height: number }> {
  const paths = needSelection(editor);
  const id = lassoLayer(editor, layerId);
  if (!paths || !id || refuseRgba(editor, id)) return { copied: false, width: 0, height: 0 };
  // A read: allowed on a locked or hidden layer, and never an undo step.
  const out = await computeJob(editor, editor.rasterFor(id), { op: 'copy', paths }).out;
  const clip = out.clipboard ?? null;
  if (clip) editor.selection.clipboard = clip;
  editor.emit();
  return { copied: !!clip, width: clip ? Math.round(clip.rect.w / clip.scale) : 0, height: clip ? Math.round(clip.rect.h / clip.scale) : 0 };
}

/** Copy, then remove what was copied - one undo step. */
export async function lassoCut(editor: Editor, layerId?: string): Promise<LassoResult> {
  const paths = needSelection(editor);
  const id = lassoLayer(editor, layerId);
  if (!paths || !id || refuseRgba(editor, id)) return NONE;
  const { out, ...r } = await runJob(editor, id, `Cut from ${layerName(editor, id)}`, { op: 'cut', paths });
  if (out?.clipboard) editor.selection.clipboard = out.clipboard;
  editor.emit();
  return r;
}

/** Paste the clipboard shifted by (dx, dy) world px (rounded to whole mask px, so it is a byte
 * copy). The pasted shape becomes the selection. */
export async function lassoPaste(editor: Editor, dx = 0, dy = 0, mode: PasteMode = 'replace', layerId?: string): Promise<LassoResult> {
  const clip = editor.selection.clipboard;
  const id = lassoLayer(editor, layerId);
  if (!clip) {
    editor.notify('The clipboard is empty - copy or cut a selection first.', 'warning');
    return NONE;
  }
  if (!id || refuseRgba(editor, id)) return NONE;
  const job: RegionJob = { op: 'paste', clip, dx: Math.round(dx * clip.scale), dy: Math.round(dy * clip.scale), mode };
  const { out, ...r } = await runJob(editor, id, `Paste on ${layerName(editor, id)}`, job);
  editor.selection.ghost = null;
  if (out?.paths) editor.selection.set(out.paths);
  else editor.selection.touch();
  editor.emit();
  return r;
}

/** Start placing a paste (Ctrl+V, the Paste button): a ghost of the clipboard that follows the
 * pointer over the canvas; a click or Enter puts it down, Esc cancels. */
export function beginPastePlacement(editor: Editor): boolean {
  if (!editor.selection.clipboard) {
    editor.notify('The clipboard is empty - copy or cut a selection first.', 'warning');
    return false;
  }
  if (editor.activeToolId !== 'lasso' && editor.tools.has('lasso')) editor.setTool('lasso');
  editor.selection.ghost = { dx: 0, dy: 0, anchor: null };
  editor.selection.touch();
  editor.emit();
  return true;
}

/** Mirror the selection's content in place ('h' = left-right, 'v' = top-bottom). */
export async function lassoMirror(editor: Editor, axis: 'h' | 'v', layerId?: string): Promise<LassoResult> {
  const paths = needSelection(editor);
  const id = lassoLayer(editor, layerId);
  if (!paths || !id || refuseRgba(editor, id)) return NONE;
  const { out, ...r } = await runJob(editor, id, `Mirror selection ${axis === 'h' ? 'horizontally' : 'vertically'}`, { op: 'mirror', paths, axis });
  if (out?.paths) editor.selection.set(out.paths);
  editor.emit();
  return r;
}

/** Selection summary for the automation document query and the options panel. */
export function selectionInfo(editor: Editor): { paths: number; points: number; area: number; bounds: { x: number; y: number; width: number; height: number } | null; clipboard: boolean } {
  const s = editor.selection;
  const b = pathsBounds(s.paths);
  return {
    paths: s.paths.length,
    points: s.paths.reduce((n, p) => n + p.length, 0),
    area: Math.round(pathsArea(s.paths)),
    bounds: b ? { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY } : null,
    clipboard: !!s.clipboard,
  };
}
