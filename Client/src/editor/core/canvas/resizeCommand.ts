/** Canvas resize / crop, the editor half (Phase 9): applies a `ResizePlan` (resize.ts) as ONE
 * undo step through the editor's funnels, so the journal replays it exactly.
 *
 * The step is a history group of, in order:
 *   1. every raster store emptied (old size)            - RasterCommand per store
 *   2. canvas spec + `raster.tiles = []` (+ detail rect) - DocPatchCommand; writeDoc sees the new
 *      size and gives every store a fresh EMPTY store of the new size (Editor.writeDoc)
 *   3. every store's remapped tiles written (new size)  - RasterCommand per store
 *   4. stamps and 5. vector items moved / dropped       - ObjectCommand / VectorCommand
 * Undo runs it backwards: 3 empties the new stores, 2 restores the old size (fresh empty stores
 * again) and the old tile refs, 1 writes the old tiles back. Redo replays it forwards.
 *
 * Locked and hidden layers move too (a resize is the whole map, not an edit of a layer), so the
 * commands are run directly rather than through the tools' blocker checks.
 *
 * Pure TS (no DOM, no Pixi): unit-tested in node with the real Editor. The caller takes the
 * automatic snapshot first (editor/io/docOps.ts). */
import { runResample } from '../atlas/detailResample';
import { ObjectCommand, VectorCommand } from '../commands/commands';
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { rasterOwner } from '../document/rasterIds';
import type { CanvasSpec } from '../document/types';
import { VECTOR_COLLECTIONS, type VectorCollection, type VectorItem } from '../document/vector';
import { isIdentity, mapCanvasSpec, mapObject, mapParentRect, mapRiver, mapVectorItem, shiftTiles, type ResizePlan } from './resize';

export interface ResizeOutcome {
  width: number;
  height: number;
  /** Raster stores rewritten / items moved / items dropped (off the canvas). */
  stores: number;
  moved: number;
  removed: number;
}

/** The remapped tiles of every live store, computed before anything is written. Big scale jobs run
 * in the resample worker (detailResample's runner). */
async function remapStores(editor: Editor, plan: ResizePlan): Promise<Map<string, Map<number, Uint8Array>>> {
  const live = new Set(allLayers(editor.doc).map((l) => l.id));
  const out = new Map<string, Map<number, Uint8Array>>();
  for (const [id, store] of editor.raster) {
    if (!live.has(rasterOwner(id)) || !store.tileCount) continue;
    const tiles = new Map(store.entries());
    const srcW = store.maskWidth;
    const srcH = store.maskHeight;
    const dstW = Math.ceil(plan.to.width * store.scale);
    const dstH = Math.ceil(plan.to.height * store.scale);
    if (plan.scaleContent) {
      const res = await runResample({
        source: { tileSize: store.tileSize, channels: store.channels, maskWidth: srcW, maskHeight: srcH, tiles },
        target: { src: { x: 0, y: 0, width: srcW, height: srcH }, dstWidth: dstW, dstHeight: dstH },
      });
      out.set(id, new Map(res));
    } else {
      out.set(id, shiftTiles(store, tiles, srcW, srcH, dstW, dstH, Math.round(plan.ox * store.scale), Math.round(plan.oy * store.scale)));
    }
  }
  return out;
}

/** Extra work that belongs to the SAME undo step as a resize ("Make globe-ready", Plan/10 GLB3). */
export interface ResizeExtras {
  /** Merged into the new canvas spec in step 2 (e.g. `{ projection: 'equirect' }`). */
  canvas?: Partial<CanvasSpec>;
  /** Runs inside the history group after step 5, on the new-size stores (e.g. mark the padding
   * Unexplored). Write through the editor's funnels (editRasterUnchecked, patch, run). */
  inGroup?: (editor: Editor) => Promise<void>;
}

/** Apply `plan` to the open editor as one undo step labelled `label`. */
export async function applyResize(editor: Editor, plan: ResizePlan, label: string, extras: ResizeExtras = {}): Promise<ResizeOutcome> {
  const res: ResizeOutcome = { width: plan.to.width, height: plan.to.height, stores: 0, moved: 0, removed: 0 };
  if (isIdentity(plan)) return res;
  if (editor.history.grouping) throw new Error('Finish the current batch before resizing the canvas.');
  if (editor.objectStroking) await editor.endObjectStroke();
  if (editor.vectorStroking) await editor.endVectorStroke();
  if (editor.stroking) await editor.endStroke();
  await editor.idle();

  const next = await remapStores(editor, plan);
  // Every store that holds anything now, plus every store that will.
  const ids = new Set<string>([...next.keys()]);
  for (const [id, store] of editor.raster) if (store.tileCount) ids.add(id);

  editor.history.beginGroup({ label });
  try {
    // 1. Empty every store at the old size.
    for (const id of ids) {
      await editor.editRasterUnchecked(id, label, (store) => {
        for (const key of [...store.keys()]) store.replaceTile(key, null);
      });
    }
    // 2. The new canvas: writeDoc swaps in fresh stores of the new size.
    const changes: Array<{ path: Array<string | number>; value: unknown }> = [
      { path: ['canvas'], value: { ...mapCanvasSpec(plan, editor.doc.canvas), ...extras.canvas } },
      { path: ['raster', 'tiles'], value: [] },
    ];
    if (editor.doc.parent) changes.push({ path: ['parent'], value: mapParentRect(plan, editor.doc.parent) });
    await editor.patch(label, changes);
    // 3. The remapped tiles.
    for (const [id, tiles] of next) {
      if (!tiles.size) continue;
      const changed = await editor.editRasterUnchecked(id, label, (store) => {
        for (const [key, tile] of tiles) store.replaceTile(key, tile);
      });
      if (changed) res.stores++;
    }
    // 4. Stamps.
    for (const [layerId, objects] of Object.entries(editor.doc.objects)) {
      if (!objects.length) continue;
      const put = [];
      const remove: string[] = [];
      for (const o of objects) {
        const m = mapObject(plan, o);
        if (m) put.push(m);
        else remove.push(o.id);
      }
      res.moved += put.length;
      res.removed += remove.length;
      await editor.run(ObjectCommand.fromState(label, layerId, objects, { put, remove }));
    }
    // 5. Paths, territories, shapes, labels, overlays, pins, walls, doors, lights.
    for (const coll of VECTOR_COLLECTIONS) {
      const items = (editor.doc[coll] ?? []) as readonly VectorItem[];
      if (!items.length) continue;
      const put: VectorItem[] = [];
      const remove: string[] = [];
      for (const it of items) {
        const m = mapVectorItem(plan, coll as VectorCollection, it as never) as VectorItem | null;
        if (m) put.push(m);
        else remove.push(it.id);
      }
      res.moved += put.length;
      res.removed += remove.length;
      await editor.run(VectorCommand.fromState(label, coll, items, { put, remove }));
    }
    // 5b. Recorded rivers (Plan/11 UI4): their water moved with the freshwater tiles in step 3,
    // so the record has to move with it or a later re-draw would erase the wrong place.
    const rivers = editor.doc.rivers ?? [];
    if (rivers.length) {
      const kept = rivers.map((r) => mapRiver(plan, r)).filter((r) => !!r);
      res.moved += kept.length;
      res.removed += rivers.length - kept.length;
      await editor.patch(label, [{ path: ['rivers'], value: kept.length ? kept : undefined }]);
    }
    // 6. The caller's extras (same step).
    if (extras.inGroup) await extras.inGroup(editor);
  } finally {
    await editor.history.endGroup();
  }
  await editor.idle();
  editor.emit();
  return res;
}
