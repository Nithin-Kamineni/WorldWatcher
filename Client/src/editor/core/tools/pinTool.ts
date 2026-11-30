/** The pin tool N (Phase 8, Plan/03 §9, Plan/06 §2 "N pins"). Atlas maps only.
 *
 *   - Hover over empty canvas: a ghost of the next pin follows the cursor (U3), in the target
 *     group's colour. Hover over a pin: its live name shows above it, and after a moment the hover
 *     card (the linked entity's preview).
 *   - Click empty canvas: place a pin there (ONE undo step, "Place pin"; a "Pins" group first if
 *     the map has none) and open the entity picker beside it. Enter picks - folded into the same
 *     step, "Place and link pin" (ED8a 3); Esc leaves it unlinked - flagged with a dashed, hollow
 *     marker until it is linked.
 *   - Click a pin: select it (the panel edits it). Drag it: move (ONE undo step; Esc puts it back).
 *     Double-click (or Enter / F2 with it selected): change its link.
 *   - Snapping (U11): a new or dragged pin snaps to path ends / middles, territory centres and
 *     grid cells (the label tool's snap points). Alt switches it off.
 *   - Keys: arrows nudge 1 screen px (Shift 10), Del removes, Esc deselects. Right-click: the menu.
 *
 * Never touches Pixi or React; hover and drag moves write only UI state / live vector strokes. */
import type { PinItem } from '../document/pins';
import type { Editor } from '../Editor';
import { LABEL_SNAP_PX, snapLabelPoint } from '../labels/labelActions';
import {
  PIN_TOOL_ID,
  closePinPicker,
  deletePins,
  hitPin,
  nudgePin,
  pinUi,
  placePin,
  requestPinLink,
  selectPin,
  selectedPin,
  setPinGhost,
  setPinHover,
} from '../atlas/pinActions';
import type { Tool } from './types';

export { PIN_TOOL_ID };

/** Screen px a press may travel and still be a click. */
const CLICK_PX = 3;
const DOUBLE_MS = 400;

type Drag =
  | { t: 'move'; orig: PinItem; dx: number; dy: number; sx: number; sy: number; started: boolean }
  | { t: 'empty'; sx: number; sy: number; x: number; y: number; alt: boolean };

interface ToolState {
  drag: Drag | null;
  lastClick: { time: number; id: string } | null;
}

const states = new WeakMap<object, ToolState>();
function st(editor: object): ToolState {
  let s = states.get(editor);
  if (!s) {
    s = { drag: null, lastClick: null };
    states.set(editor, s);
  }
  return s;
}

/** Where a pin dropped at (x, y) lands: snapped (U11) unless `noSnap`. */
export function pinSnap(editor: Editor, x: number, y: number, noSnap: boolean): { x: number; y: number } {
  if (noSnap) return { x, y };
  const s = snapLabelPoint(editor, x, y, LABEL_SNAP_PX / Math.max(1e-6, editor.camera.zoom));
  return { x: s.x, y: s.y };
}

/** Place a pin as a click does: snapped, selected, picker open. Resolves the pin. */
export async function placePinAt(editor: Editor, x: number, y: number, opts: { noSnap?: boolean; openPicker?: boolean } = {}): Promise<PinItem | null> {
  const p = pinSnap(editor, x, y, !!opts.noSnap);
  const placed = await placePin(editor, p);
  if (!placed) return null;
  const { pin, step } = placed;
  selectPin(editor, pin.id);
  if (opts.openPicker !== false) requestPinLink(editor, pin.id, 'place', step);
  return pin;
}

function endDrag(editor: Editor, cancel: boolean): void {
  const s = st(editor);
  const d = s.drag;
  s.drag = null;
  if (d?.t !== 'move' || !d.started) return;
  if (cancel) editor.cancelVectorStroke();
  else void editor.endVectorStroke();
}

export function pinTool(): Tool {
  return {
    id: PIN_TOOL_ID,
    label: 'Pin',
    hotkey: 'N',
    group: 'atlas',
    hint: 'Click to place a pin and link it to an article, NPC, faction, quest, map or note (Esc leaves it unlinked). Drag a pin to move it, double-click to relink, Del removes, Alt turns snapping off',
    cursor: 'crosshair',
    layerKinds: ['pins'],
    modes: ['atlas'],
    globe: true, // Plan/10 §4.6: pins are placed on the globe through its input projector
    onDown(editor, s) {
      if (s.button !== 0) return;
      const state = st(editor);
      if (pinUi(editor).picker) closePinPicker(editor);
      setPinGhost(editor, null);
      const hit = hitPin(editor, s.x, s.y);
      if (hit) {
        const last = state.lastClick;
        if (last && last.id === hit.id && s.time - last.time < DOUBLE_MS) {
          state.lastClick = null;
          selectPin(editor, hit.id);
          requestPinLink(editor, hit.id, 'relink');
          return;
        }
        state.lastClick = { time: s.time, id: hit.id };
        selectPin(editor, hit.id);
        if (hit.layer !== editor.activeLayerId) editor.setActiveLayer(hit.layer);
        state.drag = { t: 'move', orig: hit, dx: hit.x - s.x, dy: hit.y - s.y, sx: s.sx, sy: s.sy, started: false };
        return;
      }
      state.lastClick = null;
      state.drag = { t: 'empty', sx: s.sx, sy: s.sy, x: s.x, y: s.y, alt: s.alt };
    },
    onMove(editor, s) {
      const d = st(editor).drag;
      if (!d || d.t !== 'move') return;
      if (!d.started) {
        if (Math.hypot(s.sx - d.sx, s.sy - d.sy) <= CLICK_PX) return;
        if (!editor.beginVectorStroke('pins', d.orig.layer, 'Move pin')) {
          st(editor).drag = null;
          return;
        }
        d.started = true;
        setPinHover(editor, null);
      }
      const p = pinSnap(editor, s.x + d.dx, s.y + d.dy, s.alt);
      editor.vectorStrokeAdd({ put: [{ ...d.orig, x: p.x, y: p.y }], remove: [] });
    },
    onUp(editor, s) {
      const state = st(editor);
      const d = state.drag;
      if (!d) return;
      if (d.t === 'move') {
        endDrag(editor, false);
        return;
      }
      state.drag = null;
      if (Math.hypot(s.sx - d.sx, s.sy - d.sy) > CLICK_PX) return;
      // A click on empty canvas places (every click, like WA / WD); Esc deselects.
      void placePinAt(editor, d.x, d.y, { noSnap: d.alt });
    },
    onHover(editor, s) {
      const hit = hitPin(editor, s.x, s.y);
      setPinHover(editor, hit?.id ?? null);
      setPinGhost(editor, hit ? null : pinSnap(editor, s.x, s.y, s.alt));
    },
    onLeave(editor) {
      setPinHover(editor, null);
      setPinGhost(editor, null);
    },
    onKey(editor, e) {
      if (e.ctrl) return false;
      const state = st(editor);
      if (state.drag?.t === 'move' && state.drag.started) {
        if (e.key === 'Escape') {
          endDrag(editor, true);
          return true;
        }
        return false;
      }
      const sel = selectedPin(editor);
      if (!sel) return false;
      if (e.key === 'Escape') {
        selectPin(editor, null);
        return true;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        void deletePins(editor, [sel.id]);
        return true;
      }
      if (e.key === 'Enter' || e.key === 'F2') {
        requestPinLink(editor, sel.id, 'relink');
        return true;
      }
      const step = (e.shift ? 10 : 1) / Math.max(1e-6, editor.camera.zoom);
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const a = arrows[e.key];
      if (a) {
        void nudgePin(editor, sel.id, a[0], a[1]);
        return true;
      }
      return false;
    },
    onCancel(editor) {
      endDrag(editor, false);
      st(editor).drag = null;
      setPinGhost(editor, null);
      setPinHover(editor, null);
      // Another tool: no selection halo left on the map.
      if (pinUi(editor).selected) selectPin(editor, null);
    },
  };
}
