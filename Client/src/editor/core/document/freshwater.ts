/** The map-wide freshwater mask (Phase 3, Plan/03 §4): ONE R8 raster per document (the user's
 * call, 2026-11-28), drawn at render order 7. The freshwater brush/eraser, the lake tool and the
 * river tool all write into it through `Editor.editRaster` / strokes on this layer id.
 *
 * The layer is kind 'freshwater', lives in the 'water' group, has the fixed id below and cannot
 * be deleted (like 'land'). New atlas maps get it from createDocument; documents saved before
 * Phase 3 get it from `ensureFreshwaterLayer` the first time a freshwater tool writes. No schema
 * bump: migrate() simply accepts the kind, and a document without the layer is still valid.
 *
 * Pure apart from the `Editor` it is handed; never imports Editor at runtime (Editor -> migrate
 * -> here). */
import type { Editor } from '../Editor';
import type { Layer, MapProjectDoc } from './types';

export const FRESHWATER_LAYER_ID = 'freshwater';

/** The freshwater layer as createDocument / ensureFreshwaterLayer make it. */
export function makeFreshwaterLayer(): Layer {
  return { id: FRESHWATER_LAYER_ID, kind: 'freshwater', name: 'Freshwater', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} };
}

/** The document's freshwater layer, if it has one. */
export function findFreshwaterLayer(doc: MapProjectDoc): Layer | undefined {
  for (const g of doc.groups) for (const l of g.layers) if (l.kind === 'freshwater') return l;
  return undefined;
}

/**
 * `ensureFreshwaterLayer(editor: Editor): Promise<string>` - resolves to the freshwater layer's
 * id (always FRESHWATER_LAYER_ID), adding the layer first when the document has none.
 *
 *   const id = await ensureFreshwaterLayer(editor);
 *   await editor.editRaster(id, 'Add river', (store) => store.writeRegion(...));
 *
 * Adding it is a plain `editor.writeDoc` (journaled and saved, NOT an undo step): it is
 * infrastructure, like migrate filling a default, so undoing the first lake leaves an empty layer
 * rather than undoing the layer out from under the next redo. It goes into the 'water' group,
 * which no other edit patches, so undoing an older layer-list patch can never drop it.
 *
 * Synchronous in effect (the layer and its raster store exist when this returns); the Promise is
 * there so callers can await it uniformly.
 */
export function ensureFreshwaterLayer(editor: Editor): Promise<string> {
  const doc = editor.doc;
  const existing = findFreshwaterLayer(doc);
  if (existing) return Promise.resolve(existing.id);
  let gi = doc.groups.findIndex((g) => g.id === 'water');
  if (gi < 0) {
    // migrate() always produces every group; this only guards hand-built documents.
    editor.writeDoc([{ path: ['groups'], value: [{ id: 'water', layers: [], collapsed: false }, ...doc.groups] }]);
    gi = 0;
  }
  const layers = [...editor.doc.groups[gi].layers, makeFreshwaterLayer()];
  editor.writeDoc([{ path: ['groups', gi, 'layers'], value: layers }]);
  return Promise.resolve(FRESHWATER_LAYER_ID);
}
