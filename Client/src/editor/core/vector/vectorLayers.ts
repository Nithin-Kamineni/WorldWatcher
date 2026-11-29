/** Which layer a new path / territory / shape goes on (Phase 5). New maps have no paths or
 * regions layer; the first path, territory or shape makes one (its own undo step, "Add layer
 * Paths"), the same way a stamps layer appears on first use. */
import type { Editor } from '../Editor';
import { allLayers, findLayer } from '../document/createDocument';
import { layerFloor } from '../document/battle';
import { COLLECTION_LAYER_KIND, VECTOR_LAYER_NAME, type VectorCollection } from '../document/vector';

/** The active layer when it fits `coll`, else the first visible unlocked one that does, else null. */
export function vectorTargetLayer(editor: Editor, coll: VectorCollection): string | null {
  const kind = COLLECTION_LAYER_KIND[coll];
  const active = editor.activeLayerId ? findLayer(editor.doc, editor.activeLayerId) : undefined;
  const floor = editor.activeFloorId;
  if (active && active.kind === kind && layerFloor(editor.doc, active) === floor) return active.id;
  // Phase 7: only layers on the shown floor.
  const fit = allLayers(editor.doc).find((l) => l.kind === kind && l.visible && !l.locked && layerFloor(editor.doc, l) === floor);
  return fit?.id ?? null;
}

/** `vectorTargetLayer`, creating a layer ("Paths" / "Regions") when the map has none. */
export async function ensureVectorLayer(editor: Editor, coll: VectorCollection): Promise<string> {
  const id = vectorTargetLayer(editor, coll);
  if (id) return id;
  const kind = COLLECTION_LAYER_KIND[coll];
  return editor.addLayer(kind, VECTOR_LAYER_NAME[kind]);
}
