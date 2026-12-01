/** Texture-paint layer actions shared by the UI, the tools and the automation bridge: the layer's
 * material list and per-slot weight stats. Every change is one undo step. Pure (Editor only). */
import type { SparseMaskTiles } from '../../../engine/maskTiles';
import { allLayers, findLayer } from '../document/createDocument';
import type { Layer } from '../document/types';
import type { Editor } from '../Editor';
import { MAX_MATERIALS, getMaterial, isMaterialId, layerMaterials, splatRasterId } from './materials';

export function texturePaintLayer(editor: Editor, layerId?: string | null): Layer | undefined {
  const id = layerId ?? editor.activeLayerId;
  const layer = id ? findLayer(editor.doc, id) : undefined;
  if (layer?.kind === 'texturePaint') return layer;
  if (layerId) return undefined;
  return allLayers(editor.doc).find((l) => l.kind === 'texturePaint');
}

/** The material ids of a texture layer's slots. */
export function materialsOf(editor: Editor, layer: Layer): string[] {
  return layerMaterials(layer, editor.doc.mode);
}

/** Replace a texture layer's material list (1..16 known ids, duplicates allowed). Slots past the
 * new length have their weights cleared in the SAME undo step, so a shorter list never leaves
 * invisible paint behind. Resolves false (with a notice) when refused. */
export async function setLayerMaterials(editor: Editor, layerId: string, materials: string[]): Promise<boolean> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'texturePaint') {
    editor.notify('Pick a texture paint layer first.', 'warning');
    return false;
  }
  if (!materials.length || materials.length > MAX_MATERIALS) {
    editor.notify(`A texture layer holds 1 to ${MAX_MATERIALS} materials.`, 'warning');
    return false;
  }
  const bad = materials.find((m) => !isMaterialId(m));
  if (bad) {
    editor.notify(`Unknown material "${bad}".`, 'warning');
    return false;
  }
  const before = materialsOf(editor, layer);
  if (before.length === materials.length && before.every((m, i) => m === materials[i]) && Array.isArray(layer.params.materials)) return true;
  const dropped: string[] = [];
  for (let i = materials.length; i < MAX_MATERIALS; i++) {
    const rid = splatRasterId(layerId, i);
    if (editor.raster.get(rid)?.tileCount) dropped.push(rid);
  }
  const label = `Materials of "${layer.name}"`;
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  try {
    if (dropped.length) {
      await editor.editRasterMulti(layerId, label, (open) => {
        for (const rid of dropped) {
          const store = open(rid);
          for (const key of [...store.keys()]) store.replaceTile(key, null);
        }
      });
    }
    await editor.setLayer(layerId, { params: { ...layer.params, materials: [...materials] } }, label);
  } finally {
    if (own) await editor.history.endGroup();
  }
  return true;
}

/** Make sure the active texture layer's list contains `materialId`; returns its slot (appending
 * when there's room), or -1 when the list is full. */
export async function ensureMaterialSlot(editor: Editor, layerId: string, materialId: string): Promise<number> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'texturePaint' || !getMaterial(materialId)) return -1;
  const list = materialsOf(editor, layer);
  const at = list.indexOf(materialId);
  if (at >= 0) return at;
  if (list.length >= MAX_MATERIALS) return -1;
  const ok = await setLayerMaterials(editor, layerId, [...list, materialId]);
  return ok ? list.length : -1;
}

/** Per-slot summary of a texture layer: material, painted tiles, raster id. */
export function slotSummary(editor: Editor, layer: Layer): Array<{ slot: number; material: string; name: string; tiles: number; rasterId: string }> {
  return materialsOf(editor, layer).map((m, slot) => {
    const rasterId = splatRasterId(layer.id, slot);
    return { slot, material: m, name: getMaterial(m)?.name ?? m, tiles: editor.raster.get(rasterId)?.tileCount ?? 0, rasterId };
  });
}

// ------------------------------------------------------------------ slot renumbering (ED3a 4)
//
// A texture layer owns one R8 weight store per slot (`rasterIds.ts`: slot 0 is the layer id
// itself, slot i is `<layerId>~m<i>`), and the SLOT INDEX is the index in `params.materials`.
// So removing or moving a material in the middle of the list has to move the painted weights
// with it - otherwise every material below the gap would be wearing its neighbour's paint.
//
// Both operations below renumber the stores and patch the list inside ONE history group
// (`multiRaster.ts` gives one `RasterCommand` per store, journaled per store, one undo step).
// Tiles are copied with `replaceTile`, never `putTile` / `setTile`: only `replaceTile` fires the
// store's `beforeWrite`, which is what captures the "before" bytes an undo needs.

/** Copy `src`'s tiles onto `dst`, clearing tiles `dst` has and `src` doesn't. */
function copyStore(dst: SparseMaskTiles, src: SparseMaskTiles | null): void {
  const keys = new Set<number>(dst.keys());
  if (src) for (const key of src.keys()) keys.add(key);
  for (const key of keys) {
    const bytes = src?.getTileByKey(key);
    // `replaceTile` keeps the array it is handed, so hand it a copy.
    dst.replaceTile(key, bytes ? bytes.slice() : null);
  }
}

/** Snapshot one store's tiles (the one buffer a rotation needs). */
function snapshotStore(store: SparseMaskTiles): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  for (const [key, tile] of store.entries()) out.set(key, tile.slice());
  return out;
}

function writeSnapshot(dst: SparseMaskTiles, snap: Map<number, Uint8Array>): void {
  const keys = new Set<number>(dst.keys());
  for (const key of snap.keys()) keys.add(key);
  for (const key of keys) dst.replaceTile(key, snap.get(key) ?? null);
}

/** Can the slot stores between `from` and `to` be rewritten right now? (A locked or hidden layer
 * refuses every raster edit, and a half-applied renumber would be worse than none.) */
function renumberBlocked(editor: Editor, layerId: string, lo: number, hi: number): string | null {
  for (let i = lo; i <= hi; i++) if (editor.raster.get(splatRasterId(layerId, i))?.tileCount) return editor.rasterEditBlocker(layerId);
  return null;
}

/** Remove the material in `slot`, moving every slot below it up one (ED3a 4) - weights included,
 * as ONE undo step. A layer keeps at least one material. Resolves false (with a notice) when
 * refused. */
export async function removeMaterialSlot(editor: Editor, layerId: string, slot: number): Promise<boolean> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'texturePaint') {
    editor.notify('Pick a texture paint layer first.', 'warning');
    return false;
  }
  const list = materialsOf(editor, layer);
  if (!Number.isInteger(slot) || slot < 0 || slot >= list.length) return false;
  if (list.length <= 1) {
    editor.notify('A texture layer needs at least one material.', 'warning');
    return false;
  }
  const blocked = renumberBlocked(editor, layerId, slot, list.length - 1);
  if (blocked) {
    editor.notify(blocked, 'warning');
    return false;
  }
  const next = list.filter((_, i) => i !== slot);
  const label = `Remove "${getMaterial(list[slot])?.name ?? list[slot]}" from "${layer.name}"`;
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  try {
    await editor.editRasterMulti(layerId, label, (open) => {
      // Upward: slot i takes slot i+1's weights (i+1 is untouched until the next step), and the
      // old tail store is emptied - save uploads every store a live layer owns, in range or not.
      for (let i = slot; i < list.length; i++) copyStore(open(splatRasterId(layerId, i)), i + 1 < list.length ? open(splatRasterId(layerId, i + 1)) : null);
    });
    await editor.setLayer(layerId, { params: { ...layer.params, materials: next } }, label);
  } finally {
    if (own) await editor.history.endGroup();
  }
  return true;
}

/** Move the material in `from` to index `to`, carrying its painted weights (ED3a 4). One undo
 * step. Resolves false (with a notice) when refused. */
export async function moveMaterialSlot(editor: Editor, layerId: string, from: number, to: number): Promise<boolean> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'texturePaint') {
    editor.notify('Pick a texture paint layer first.', 'warning');
    return false;
  }
  const list = materialsOf(editor, layer);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= list.length || to >= list.length) return false;
  if (from === to) return true;
  const blocked = renumberBlocked(editor, layerId, Math.min(from, to), Math.max(from, to));
  if (blocked) {
    editor.notify(blocked, 'warning');
    return false;
  }
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  const label = `Reorder materials of "${layer.name}"`;
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  try {
    await editor.editRasterMulti(layerId, label, (open) => {
      // A rotation: lift `from`, shift the rest one place towards it, drop it at `to`. Only one
      // store is ever held in memory.
      const lifted = snapshotStore(open(splatRasterId(layerId, from)));
      if (to > from) for (let i = from; i < to; i++) copyStore(open(splatRasterId(layerId, i)), open(splatRasterId(layerId, i + 1)));
      else for (let i = from; i > to; i--) copyStore(open(splatRasterId(layerId, i)), open(splatRasterId(layerId, i - 1)));
      writeSnapshot(open(splatRasterId(layerId, to)), lifted);
    });
    await editor.setLayer(layerId, { params: { ...layer.params, materials: next } }, label);
  } finally {
    if (own) await editor.history.endGroup();
  }
  return true;
}
