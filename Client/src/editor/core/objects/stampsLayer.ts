/** Which stamps layer an object tool works on (Phase 4). One rule for every object tool and the
 * automation commands, so they behave alike:
 *   the active layer when it is a stamps layer; else the first stamps layer (made active);
 *   else - only for tools that ADD objects - a new "Symbols" layer (its own undo step, then the
 *   placement is another). Tools that only remove/select never create a layer. Pure. */
import { allLayers } from '../document/createDocument';
import type { Editor } from '../Editor';

export const DEFAULT_STAMPS_LAYER_NAME = 'Symbols';

/** The stamps layer the rule picks, with no side effects (hover / ghost code). */
export function findStampsLayer(editor: Editor): string | null {
  const active = editor.activeLayer;
  if (active?.kind === 'stamps') return active.id;
  return allLayers(editor.doc).find((l) => l.kind === 'stamps')?.id ?? null;
}

/** The stamps layer to use, made active, without creating one (null when the map has none). */
export function pickStampsLayer(editor: Editor): string | null {
  const id = findStampsLayer(editor);
  if (id && editor.activeLayerId !== id) editor.setActiveLayer(id);
  return id;
}

/** The stamps layer to place on, adding "Symbols" when the map has none. */
export async function ensureStampsLayer(editor: Editor): Promise<string> {
  return pickStampsLayer(editor) ?? (await editor.addLayer('stamps', DEFAULT_STAMPS_LAYER_NAME));
}
