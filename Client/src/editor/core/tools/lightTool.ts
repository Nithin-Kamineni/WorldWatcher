/** The light tool O (Phase 7, Plan/03 §10, Plan/06 battlemap keys). Battlemaps only.
 *
 *   - Hover over empty canvas: a ghost of the next light (U3) with its bright / dim rings follows
 *     the cursor, snapped to square centres (U11, Alt off).
 *   - Click empty canvas: place a light with the options panel's settings (ONE undo step; a
 *     "Lights" layer first if the floor has none) and select it.
 *   - Click a light: select it (the options panel edits it). Drag it: move (ONE undo step through a
 *     vector stroke; Esc puts it back), snapped to centres unless Alt.
 *   - Keys: arrows nudge one square (Shift: 1/5 square; Alt: 1 screen px), Del removes, Ctrl+D
 *     duplicates, Esc deselects. Right-click: the light menu (components/editor/LightContextMenu).
 *
 * Never touches Pixi or React; hover and drag moves write only UI state / live vector strokes. */
import type { LightItem } from '../document/battle';
import type { Editor } from '../Editor';
import {
  LIGHT_TOOL_ID,
  addLightFromDraft,
  deleteLights,
  duplicateLight,
  hitLight,
  lightSnap,
  lightUi,
  nudgeLight,
  selectLight,
  selectedLight,
  setLightGhost,
  setLightHover,
} from '../battle/lightActions';
import type { Tool } from './types';

export { LIGHT_TOOL_ID };

/** Screen px a press may travel and still be a click. */
const CLICK_PX = 3;

type Drag = { t: 'move'; orig: LightItem; dx: number; dy: number; sx: number; sy: number; started: boolean } | { t: 'empty'; sx: number; sy: number; x: number; y: number; alt: boolean };

const drags = new WeakMap<object, Drag | null>();

function endDrag(editor: Editor, cancel: boolean): void {
  const d = drags.get(editor);
  drags.set(editor, null);
  if (d?.t !== 'move' || !d.started) return;
  if (cancel) editor.cancelVectorStroke();
  else void editor.endVectorStroke();
}

export function lightTool(): Tool {
  return {
    id: LIGHT_TOOL_ID,
    label: 'Light',
    hotkey: 'O',
    group: 'battle',
    hint: 'Click to place a light (snapped to square centres, Alt: free). Drag a light to move it, right-click for presets, Del removes. Walls and closed doors block it.',
    cursor: 'crosshair',
    layerKinds: ['lights'],
    modes: ['battlemap'],
    onDown(editor, s) {
      if (s.button !== 0) return;
      setLightGhost(editor, null);
      const hit = hitLight(editor, s.x, s.y);
      if (hit) {
        selectLight(editor, hit.id);
        if (hit.layer !== editor.activeLayerId) editor.setActiveLayer(hit.layer);
        drags.set(editor, { t: 'move', orig: hit, dx: hit.x - s.x, dy: hit.y - s.y, sx: s.sx, sy: s.sy, started: false });
        return;
      }
      drags.set(editor, { t: 'empty', sx: s.sx, sy: s.sy, x: s.x, y: s.y, alt: s.alt });
    },
    onMove(editor, s) {
      const d = drags.get(editor);
      if (!d || d.t !== 'move') return;
      if (!d.started) {
        if (Math.hypot(s.sx - d.sx, s.sy - d.sy) <= CLICK_PX) return;
        if (!editor.beginVectorStroke('lights', d.orig.layer, 'Move light')) {
          drags.set(editor, null);
          return;
        }
        d.started = true;
        setLightHover(editor, null);
      }
      const p = lightSnap(editor, s.x + d.dx, s.y + d.dy, s.alt);
      const cur = editor.vectorItem('lights', d.orig.id) ?? d.orig;
      if (cur.x === p.x && cur.y === p.y) return;
      editor.vectorStrokeAdd({ put: [{ ...cur, x: p.x, y: p.y }], remove: [] });
    },
    onUp(editor, s) {
      const d = drags.get(editor);
      if (!d) return;
      if (d.t === 'move') {
        endDrag(editor, false);
        return;
      }
      drags.set(editor, null);
      if (Math.hypot(s.sx - d.sx, s.sy - d.sy) > CLICK_PX) return;
      const p = lightSnap(editor, d.x, d.y, d.alt);
      void addLightFromDraft(editor, p.x, p.y).then((l) => {
        if (l) selectLight(editor, l.id);
      });
    },
    onHover(editor, s) {
      const hit = hitLight(editor, s.x, s.y);
      setLightHover(editor, hit?.id ?? null);
      setLightGhost(editor, hit ? null : lightSnap(editor, s.x, s.y, s.alt));
    },
    onLeave(editor) {
      setLightGhost(editor, null);
      setLightHover(editor, null);
    },
    onKey(editor, e) {
      const d = drags.get(editor);
      if (d?.t === 'move' && d.started) {
        if (e.key === 'Escape') {
          endDrag(editor, true);
          return true;
        }
        return false;
      }
      const sel = selectedLight(editor);
      if (!sel) return false;
      if (e.ctrl) {
        if (e.key.toLowerCase() === 'd') {
          void duplicateLight(editor, sel.id);
          return true;
        }
        return false;
      }
      if (e.key === 'Escape') {
        selectLight(editor, null);
        return true;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        void deleteLights(editor, [sel.id]);
        return true;
      }
      const sq = editor.doc.canvas.grid.pxPerSquare > 0 ? editor.doc.canvas.grid.pxPerSquare : 70;
      const step = e.alt ? 1 / Math.max(1e-6, editor.camera.zoom) : e.shift ? sq / 5 : sq;
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const a = arrows[e.key];
      if (a) {
        void nudgeLight(editor, sel.id, a[0], a[1]);
        return true;
      }
      return false;
    },
    onCancel(editor) {
      endDrag(editor, false);
      setLightGhost(editor, null);
      setLightHover(editor, null);
      if (lightUi(editor).selected) selectLight(editor, null);
    },
  };
}
