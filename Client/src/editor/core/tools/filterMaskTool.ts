/** The filter-mask brush Shift+O (Phase 7): paints where the active (or top) filter layer of the
 * shown floor is REMOVED - a lit tavern inside a night map, a clear pocket in the mist. Alt (held)
 * or the "Restore" option paints the filter back; E toggles that option while the tool is active.
 * One stroke = one undo step, like every raster brush (Editor.beginStroke / strokeDab). */
import { StrokeSampler } from '../../../engine/maskTiles';
import type { Editor } from '../Editor';
import { FILTER_MASK_TOOL_ID, targetFilterLayer } from '../battle/filterActions';
import { brushPressure } from './pressure';
import type { Tool } from './types';

export { FILTER_MASK_TOOL_ID };

export function filterMaskTool(): Tool {
  let sampler: StrokeSampler | null = null;
  let erase = false;
  const dab = (editor: Editor, x: number, y: number, pressure: number) => {
    const o = editor.toolOptions(FILTER_MASK_TOOL_ID);
    editor.strokeDab({ x, y, radius: o.size / 2, hardness: o.hardness, mode: erase ? 'erase' : 'add', strength: o.strength * pressure });
  };
  return {
    id: FILTER_MASK_TOOL_ID,
    label: 'Filter mask',
    hotkey: 'Shift+O',
    group: 'battle',
    hint: 'Paint where the filter (night, mist, ...) is removed. Alt or E: paint it back.',
    cursor: 'brush',
    layerKinds: ['filter'],
    modes: ['battlemap'],
    options: {
      size: { min: 16, max: 4096, step: 16, default: 420 },
      hardness: { default: 0.35 },
      strength: { default: 1 },
      extra: [{ key: 'restore', label: 'Restore (paint the filter back)', min: 0, max: 1, step: 1, default: 0, hint: 'Alt while painting does the same; E toggles' }],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const layer = targetFilterLayer(editor);
      if (!layer) {
        editor.notify('Add a filter layer first (Layers panel > Add filter).', 'warning');
        return;
      }
      if (layer.id !== editor.activeLayerId) editor.setActiveLayer(layer.id);
      erase = s.alt !== (editor.toolOptions(FILTER_MASK_TOOL_ID).restore === 1);
      if (!editor.beginStroke(layer.id, `${erase ? 'Restore' : 'Remove'} ${layer.name.toLowerCase()}`)) return;
      sampler = new StrokeSampler(editor.toolOptions(FILTER_MASK_TOOL_ID).size / 2, 0.25);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, brushPressure(s));
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, brushPressure(s));
    },
    onUp(editor) {
      if (!sampler) return;
      sampler = null;
      void editor.endStroke();
    },
    onKey(editor, e) {
      if (e.ctrl || e.shift || e.key.toLowerCase() !== 'e') return false;
      const cur = editor.toolOptions(FILTER_MASK_TOOL_ID).restore === 1;
      editor.setToolOptions(FILTER_MASK_TOOL_ID, { restore: cur ? 0 : 1 });
      return true;
    },
    onCancel(editor) {
      if (!sampler) return;
      sampler = null;
      void editor.endStroke();
    },
  };
}
