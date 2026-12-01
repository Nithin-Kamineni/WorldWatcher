/** Trace image tool (Phase 6, WD trace tool; no hotkey - opened from the "Trace image..." menu or
 * the rail). Click a trace image to select it (its options show in the tool panel), drag to move
 * it: a vector stroke, so the whole drag is ONE undo step and React hears once, at the end. A
 * locked trace selects but doesn't move. Esc mid-drag puts it back. Arrow keys nudge the selected
 * trace (Shift 10 px, Ctrl one grid cell).
 *
 * Plan/11 UI4 (W13): a selected trace also shows the cartography chrome - 8 scale handles and a
 * rotate knob above it (OverlayRenderer.drawChrome), the same handles a box has. Dragging one
 * scales it EVENLY (a trace has one uniform `scale`, so it can never be squashed) or turns it;
 * Shift turns in 15 degree steps. The handles are the only thing the tool adds: everything else
 * (opacity, blend, above, lock, remove) is on the floating mini-bar and in the options panel. */
import type { Editor } from '../Editor';
import { gridNudge } from '../overlay/grid';
import { HANDLE_SCREEN_PX, ROTATE_KNOB_PX, applyOverlayHandle, hitOverlayHandle, worldTol, type OverlayHandle } from '../overlay/overlayActions';
import { overlayContextOf } from '../overlay/geometry';
import { activeTrace, patchTrace, selectTrace, traceAt, traceItem, traceItems, traceSelection, updateTrace } from '../overlay/traceActions';
import type { TraceItem } from '../document/overlays';
import type { Tool } from './types';

export const TRACE_TOOL_ID = 'trace';

const HANDLE_LABEL: Record<OverlayHandle['kind'], string> = { resize: 'Scale', rotate: 'Rotate', radius: 'Scale', length: 'Scale' };

/** The handle of the SELECTED trace under (x, y), or null (locked traces have none). */
function traceHandleAt(editor: Editor, x: number, y: number): { trace: TraceItem; handle: OverlayHandle } | null {
  const t = traceItem(editor, traceSelection(editor).id);
  if (!t || t.locked) return null;
  const ctx = overlayContextOf(editor.doc);
  const h = hitOverlayHandle(t, ctx, x, y, worldTol(editor, HANDLE_SCREEN_PX), worldTol(editor, ROTATE_KNOB_PX));
  return h ? { trace: t, handle: h } : null;
}

export function traceTool(): Tool {
  let drag: { id: string; startX: number; startY: number; cx: number; cy: number; moved: boolean } | null = null;
  let handleDrag: { id: string; handle: OverlayHandle; orig: TraceItem; x0: number; y0: number } | null = null;
  return {
    id: TRACE_TOOL_ID,
    label: 'Trace image',
    hotkey: '',
    group: 'overlay',
    hint: 'Click a trace image to pick it; drag it to move it, or its handles to scale and turn it (Shift: 15° steps, Esc puts it back). Add one from the Map menu: Trace image…',
    cursor: 'default',
    layerKinds: ['overlays'],
    onDown(editor, s) {
      if (s.button !== 0) return;
      // W13: a handle of the already-selected trace wins over picking another one.
      const grabbed = traceHandleAt(editor, s.x, s.y);
      if (grabbed) {
        if (!editor.beginVectorStroke('overlays', grabbed.trace.layer, `${HANDLE_LABEL[grabbed.handle.kind]} trace image`)) return;
        handleDrag = { id: grabbed.trace.id, handle: grabbed.handle, orig: grabbed.trace, x0: s.x, y0: s.y };
        return;
      }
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
      if (handleDrag && editor.vectorStroking) {
        const ctx = overlayContextOf(editor.doc);
        const next = applyOverlayHandle(handleDrag.orig, handleDrag.handle, { x: s.x, y: s.y, x0: handleDrag.x0, y0: handleDrag.y0, shift: s.shift, alt: s.alt }, ctx);
        editor.vectorStrokeAdd({ put: [next], remove: [] });
        return;
      }
      if (!drag || !editor.vectorStroking) return;
      const t = traceItem(editor, drag.id);
      if (!t) return;
      drag.moved = true;
      editor.vectorStrokeAdd({ put: [patchTrace(t, { cx: drag.cx + s.x - drag.startX, cy: drag.cy + s.y - drag.startY })], remove: [] });
    },
    onUp(editor) {
      if (handleDrag) {
        handleDrag = null;
        void editor.endVectorStroke();
        return;
      }
      if (!drag) return;
      drag = null;
      void editor.endVectorStroke();
    },
    onKey(editor, e) {
      if (e.key === 'Escape' && (drag || handleDrag)) {
        drag = null;
        handleDrag = null;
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
      if (!drag && !handleDrag) return;
      drag = null;
      handleDrag = null;
      void editor.endVectorStroke();
    },
  };
}
