/** The object eraser (Phase 4, Plan/03 §6 "brush-deletes objects of the active layer only",
 * Plan/06 E on a stamps layer - see `brushForKey`). A round brush with a true-size cursor: every
 * object on the ACTIVE stamps layer whose anchor lies inside the brush, or whose rect is under its
 * centre, goes. Other layers are never touched. A drag is one object stroke (live, journaled as it
 * goes) and ONE undo step. Never creates a layer. */
import { StrokeSampler } from '../../../engine/maskTiles';
import type { Editor } from '../Editor';
import { objectContains } from '../objects/geometry';
import { pickStampsLayer } from '../objects/stampsLayer';
import type { Tool } from './types';

export const OBJECT_ERASER_ID = 'objectEraser';

/** Ids on `layerId` the eraser takes at (x, y) with radius r. */
export function objectsUnderEraser(editor: Editor, layerId: string, x: number, y: number, r: number): string[] {
  const ids = new Set<string>();
  for (const o of editor.objectIndex.withinRadius(x, y, r, layerId)) ids.add(o.id);
  for (const e of editor.objectIndex.search({ minX: x, minY: y, maxX: x, maxY: y }, layerId)) {
    if (!ids.has(e.obj.id) && objectContains(e.obj, editor.assets.get(e.obj.asset), x, y)) ids.add(e.obj.id);
  }
  return [...ids];
}

export function objectEraserTool(): Tool {
  let sampler: StrokeSampler | null = null;
  let layerId: string | null = null;
  const erase = (editor: Editor, x: number, y: number) => {
    if (!layerId) return;
    const ids = objectsUnderEraser(editor, layerId, x, y, editor.toolOptions(OBJECT_ERASER_ID).size / 2);
    if (ids.length) editor.objectStrokeAdd({ put: [], remove: ids });
  };
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    layerId = null;
    void editor.endObjectStroke();
  };
  return {
    id: OBJECT_ERASER_ID,
    label: 'Object eraser',
    hotkey: 'E',
    group: 'objects',
    hint: 'Brush away stamps on the active stamps layer only (E on a stamps layer)',
    cursor: 'brush',
    layerKinds: ['stamps'],
    options: { size: { min: 4, max: 2048, step: 4, default: 128 } },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const id = pickStampsLayer(editor);
      if (!id) {
        editor.notify('This map has no stamps layer to erase from.', 'info');
        return;
      }
      const n = editor.objectsOf(id).length;
      if (!editor.beginObjectStroke(id, 'Erase objects')) return;
      layerId = id;
      sampler = new StrokeSampler(editor.toolOptions(OBJECT_ERASER_ID).size / 2, 0.25);
      if (n) for (const p of sampler.begin(s.x, s.y)) erase(editor, p.x, p.y);
      else sampler.begin(s.x, s.y);
    },
    onMove(editor, s) {
      if (!sampler || !editor.objectStroking) return;
      for (const p of sampler.move(s.x, s.y)) erase(editor, p.x, p.y);
    },
    onUp: end,
    onCancel: end,
  };
}
