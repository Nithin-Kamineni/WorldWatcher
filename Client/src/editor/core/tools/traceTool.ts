/** Trace image tool (Phase 6, WD trace tool; no hotkey - opened from the "Trace image..." menu or
 * the rail). Click a trace image to select it (its options show in the tool panel), drag to move
 * it: a vector stroke, so the whole drag is ONE undo step and React hears once, at the end. A
 * locked trace selects but doesn't move. Esc mid-drag puts it back. Arrow keys nudge the selected
 * trace (Shift 10 px, Ctrl one grid cell). */
import type { Editor } from '../Editor';
import { gridNudge } from '../overlay/grid';
import { activeTrace, patchTrace, selectTrace, traceAt, traceItem, traceItems, updateTrace } from '../overlay/traceActions';
import type { Tool } from './types';

export const TRACE_TOOL_ID = 'trace';

export function traceTool(): Tool {
  let drag: { id: string; startX: number; startY: number; cx: number; cy: number; moved: boolean } | null = null;
  return {
    id: TRACE_TOOL_ID,
    label: 'Trace image',
    hotkey: '',
    group: 'overlay',
    hint: 'Click a trace image to pick it, drag to move it (Esc puts it back). Add one from the Map menu: Trace image…',
    cursor: 'default',
    layerKinds: ['overlays'],
    onDown(editor, s) {
      if (s.button !== 0) return;
      const t = traceAt(editor, s.x, s.y);
      // AU6: with no trace image at all, a click used to do nothing and say nothing.
      if (!t && !traceItems(editor).length) editor.notify('No trace image yet - add one from Map › Trace image… (it shows only in the editor, never in exports).', 'info');
      selectTrace(editor, t?.id ?? null);
      editor.emit(); // the options panel follows the selection (once per click, not per move)
      if (!t || t.locked) return;
      if (!editor.beginVectorStroke('overlays', t.layer, 'Move trace image')) return;
      drag = { id: t.id, startX: s.x, startY: s.y, cx: t.cx, cy: t.cy, moved: false };
    },
    onMove(editor, s) {
      if (!drag || !editor.vectorStroking) return;
      const t = traceItem(editor, drag.id);
      if (!t) return;
      drag.moved = true;
      editor.vectorStrokeAdd({ put: [patchTrace(t, { cx: drag.cx + s.x - drag.startX, cy: drag.cy + s.y - drag.startY })], remove: [] });
    },
    onUp(editor) {
      if (!drag) return;
      drag = null;
      void editor.endVectorStroke();
    },
    onKey(editor, e) {
      if (e.key === 'Escape' && drag) {
        drag = null;
        editor.cancelVectorStroke();
        return true;
      }
      const t = activeTrace(editor);
      if (!t || !e.key.startsWith('Arrow') || t.locked) return false;
      const dirX = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      const dirY = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      const step = e.ctrl ? gridNudge(editor.doc.canvas.grid, t.cx, t.cy, dirX, dirY) : null;
      const d = step ?? { x: dirX * (e.shift ? 10 : 1), y: dirY * (e.shift ? 10 : 1) };
      void updateTrace(editor, t.id, { cx: t.cx + d.x, cy: t.cy + d.y }, 'Nudge trace image');
      return true;
    },
    onCancel(editor: Editor) {
      if (!drag) return;
      drag = null;
      void editor.endVectorStroke();
    },
  };
}
