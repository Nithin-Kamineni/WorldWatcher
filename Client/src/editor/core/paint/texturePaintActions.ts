/** Texture-paint layer actions shared by the UI, the tools and the automation bridge: the layer's
 * material list and per-slot weight stats. Every change is one undo step. Pure (Editor only). */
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
