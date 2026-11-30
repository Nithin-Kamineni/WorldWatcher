/** The cartography tools (Phase 6, Plan/03 §8, Plan/06 §2):
 *
 *   - Box / cartouche (Shift+X): drag a rectangle to make a 9-patch box (Shift = square, Alt =
 *     from the centre). Boxes draw under the labels, so text placed on one sits on it. A click on
 *     a box selects it; drag it to move, corner / edge handles resize (Shift keeps the aspect),
 *     the knob above rotates (Shift = 15° steps). Ctrl draws a new box over an existing one.
 *   - Cartography (rail; sub-modes compass / rhumb lines / scale bar): the ghost of the next item
 *     follows the pointer; a click places it. A click on an item selects it; drag to move;
 *     handles resize / rotate (compass), set the reach / rotate (rhumb lines) or the length (the
 *     scale bar's right end - nice numbers of units unless Alt). The frame is toggled and styled
 *     in the options panel.
 *
 * Every drag is ONE undo step (vector stroke), Esc mid-drag puts it back. Snapping (U11): the
 * item's bounds snap to the canvas edge margins (inside the frame) and its centre to the canvas
 * centre lines; Alt turns it off (in a box drag Alt means "from the centre", so there the box's
 * corner snaps stay off and the box isn't edge-snapped). Keys: Del deletes the selection, Ctrl+D
 * duplicates, ] / [ forward / backward (Shift = front / back), Esc deselects. Pure (no React or
 * Pixi); `overlayTools.test.ts`. */
import { type BoxItem, type OverlayItem, type OverlayKind } from '../document/overlays';
import type { Editor } from '../Editor';
import { setHiddenVectors, setOverlayDraft } from '../vector/drafts';
import { boxFromDrag } from '../vector/shapeActions';
import {
  BOX_TOOL_ID,
  CARTO_TOOL_ID,
  HANDLE_SCREEN_PX,
  ROTATE_KNOB_PX,
  SNAP_SCREEN_PX,
  addOverlay,
  applyOverlayHandle,
  deleteOverlays,
  duplicateOverlay,
  hitOverlay,
  hitOverlayHandle,
  overlayCtx,
  overlayTemplate,
  overlayUi,
  orderOverlay,
  placedItem,
  selectOverlay,
  selectedOverlay,
  snapOverlay,
  translateOverlay,
  worldTol,
  type OverlayHandle,
} from '../overlay/overlayActions';
import { allLayers } from '../document/createDocument';
import type { PointerSample, Tool } from './types';

export { BOX_TOOL_ID, CARTO_TOOL_ID };

const CLICK_PX = 3;
const BOX_KINDS: ReadonlySet<OverlayKind> = new Set<OverlayKind>(['box']);
const CARTO_PICK: ReadonlySet<OverlayKind> = new Set<OverlayKind>(['compass', 'windrose', 'scaleBar', 'frame']);

type Drag =
  | { t: 'draw'; x0: number; y0: number; sx: number; sy: number; started: boolean }
  | { t: 'edit'; what: 'move' | OverlayHandle; orig: OverlayItem; x0: number; y0: number; sx: number; sy: number; started: boolean }
  | { t: 'place'; sx: number; sy: number };

const states = new WeakMap<Editor, { drag: Drag | null }>();
function st(editor: Editor): { drag: Drag | null } {
  let s = states.get(editor);
  if (!s) {
    s = { drag: null };
    states.set(editor, s);
  }
  return s;
}

function draftLayer(editor: Editor): string {
  const a = editor.activeLayer;
  if (a && a.kind === 'overlays') return a.id;
  return allLayers(editor.doc).find((l) => l.kind === 'overlays')?.id ?? '';
}

function editedItem(editor: Editor, d: Extract<Drag, { t: 'edit' }>, s: PointerSample): OverlayItem {
  const ctx = overlayCtx(editor);
  if (d.what === 'move') {
    const moved = translateOverlay(d.orig, s.x - d.x0, s.y - d.y0);
    return s.alt ? moved : snapOverlay(editor, moved, worldTol(editor, SNAP_SCREEN_PX));
  }
  return applyOverlayHandle(d.orig, d.what, { x: s.x, y: s.y, x0: d.x0, y0: d.y0, shift: s.shift, alt: s.alt }, ctx);
}

const EDIT_LABEL: Record<string, string> = { move: 'Move', resize: 'Resize', rotate: 'Rotate', radius: 'Change reach of', length: 'Change length of' };
const NOUN: Record<string, string> = { box: 'box', compass: 'compass', windrose: 'rhumb lines', scaleBar: 'scale bar', frame: 'frame', trace: 'trace image' };

/** Start a move / handle drag on the selection when the press is on it. */
function startEdit(editor: Editor, s: PointerSample, kinds: ReadonlySet<OverlayKind>): boolean {
  const sel = selectedOverlay(editor);
  if (!sel || !kinds.has(sel.kind) || sel.kind === 'frame' || editor.vectorEditBlocker('overlays', sel.layer)) return false;
  const tol = worldTol(editor, HANDLE_SCREEN_PX);
  const h = hitOverlayHandle(sel, overlayCtx(editor), s.x, s.y, tol, worldTol(editor, ROTATE_KNOB_PX));
  if (h || (!s.ctrl && hitOverlay(editor, s.x, s.y, tol, kinds)?.id === sel.id)) {
    st(editor).drag = { t: 'edit', what: h ?? 'move', orig: sel, x0: s.x, y0: s.y, sx: s.sx, sy: s.sy, started: false };
    return true;
  }
  return false;
}

function moveEdit(editor: Editor, d: Extract<Drag, { t: 'edit' }>, s: PointerSample): void {
  if (!d.started) {
    if (Math.hypot(s.sx - d.sx, s.sy - d.sy) <= CLICK_PX) return;
    const verb = EDIT_LABEL[d.what === 'move' ? 'move' : d.what.kind];
    if (!editor.beginVectorStroke('overlays', d.orig.layer, `${verb} ${NOUN[d.orig.kind]}`)) {
      st(editor).drag = null;
      return;
    }
    d.started = true;
  }
  editor.vectorStrokeAdd({ put: [editedItem(editor, d, s)], remove: [] });
}

function endEdit(editor: Editor, d: Extract<Drag, { t: 'edit' }>, s: PointerSample): void {
  if (!d.started) return;
  editor.vectorStrokeAdd({ put: [editedItem(editor, d, s)], remove: [] });
  void editor.endVectorStroke();
}

function sharedKeys(editor: Editor, e: { key: string; shift: boolean; ctrl: boolean }, kinds: ReadonlySet<OverlayKind>): boolean {
  const state = st(editor);
  if (e.key === 'Escape') {
    const d = state.drag;
    if (d) {
      state.drag = null;
      if (d.t === 'edit' && d.started) editor.cancelVectorStroke();
      setOverlayDraft(editor, null);
      return true;
    }
    if (overlayUi(editor).selected) {
      selectOverlay(editor, null);
      return true;
    }
    return false;
  }
  const sel = selectedOverlay(editor);
  if (!sel || !kinds.has(sel.kind)) return false;
  if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrl) {
    void deleteOverlays(editor, [sel.id]);
    return true;
  }
  if (e.ctrl && e.key.toLowerCase() === 'd') {
    void duplicateOverlay(editor, sel.id);
    return true;
  }
  if (!e.ctrl && (e.key === ']' || e.key === '}' || e.key === '[' || e.key === '{')) {
    const up = e.key === ']' || e.key === '}';
    void orderOverlay(editor, sel.id, e.shift || e.key === '}' || e.key === '{' ? (up ? 'front' : 'back') : up ? 'forward' : 'backward');
    return true;
  }
  return false;
}

/** The pointer left the canvas: drop the hover ghost (not a box being drawn or an item dragged). */
function leaveHover(editor: Editor): void {
  if (st(editor).drag || editor.vectorStroking) return;
  setOverlayDraft(editor, null);
}

function cancel(editor: Editor): void {
  const state = st(editor);
  const d = state.drag;
  state.drag = null;
  if (d?.t === 'edit' && d.started) void editor.endVectorStroke();
  setOverlayDraft(editor, null);
  setHiddenVectors(editor, null);
}

// ------------------------------------------------------------------------------ box tool

function boxDraft(editor: Editor, d: Extract<Drag, { t: 'draw' }>, s: PointerSample): BoxItem | null {
  const box = boxFromDrag(d.x0, d.y0, s.x, s.y, s.shift, s.alt);
  if (!box) return null;
  const t = overlayTemplate(editor, 'box');
  return { ...t, kind: 'box', id: 'box-draft', layer: draftLayer(editor), cx: box.cx, cy: box.cy, rx: box.rx, ry: box.ry, texture: t.texture ?? 'fancy_paper', tint: t.tint ?? '#ffffff' };
}

export function boxTool(): Tool {
  return {
    id: BOX_TOOL_ID,
    label: 'Box / cartouche',
    hotkey: 'Shift+X',
    group: 'text',
    hint: 'Drag a 9-patch text box or cartouche (drawn under the labels). Shift = square, Alt = from the centre',
    cursor: 'crosshair',
    layerKinds: ['overlays'],
    options: {},
    onDown(editor, s) {
      if (s.button !== 0) return;
      if (startEdit(editor, s, BOX_KINDS)) return;
      const under = s.ctrl ? null : hitOverlay(editor, s.x, s.y, worldTol(editor, HANDLE_SCREEN_PX), BOX_KINDS);
      if (under) {
        selectOverlay(editor, under.id);
        startEdit(editor, s, BOX_KINDS);
        return;
      }
      st(editor).drag = { t: 'draw', x0: s.x, y0: s.y, sx: s.sx, sy: s.sy, started: false };
    },
    onMove(editor, s) {
      const d = st(editor).drag;
      if (!d) return;
      if (d.t === 'edit') return moveEdit(editor, d, s);
      if (d.t !== 'draw') return;
      if (!d.started && Math.hypot(s.sx - d.sx, s.sy - d.sy) <= CLICK_PX) return;
      d.started = true;
      setOverlayDraft(editor, boxDraft(editor, d, s));
    },
    onUp(editor, s) {
      const state = st(editor);
      const d = state.drag;
      state.drag = null;
      if (!d) return;
      if (d.t === 'edit') return endEdit(editor, d, s);
      if (d.t !== 'draw') return;
      const item = d.started ? boxDraft(editor, d, s) : null;
      setOverlayDraft(editor, null);
      if (item) {
        const { id: _id, layer: _layer, ...rest } = item;
        void addOverlay(editor, { ...rest, kind: 'box' }, 'Add box');
      } else if (!d.started) selectOverlay(editor, null);
    },
    onKey: (editor, e) => sharedKeys(editor, e, BOX_KINDS),
    onCancel: cancel,
    onLeave: leaveHover,
  };
}

// ------------------------------------------------------------------------------ cartography tool

function ghost(editor: Editor, s: PointerSample): OverlayItem | null {
  const mode = overlayUi(editor).mode;
  const item = placedItem(editor, mode, s.x, s.y, draftLayer(editor));
  if (!item) return null;
  return s.alt ? item : snapOverlay(editor, item, worldTol(editor, SNAP_SCREEN_PX));
}

/** Place the current mode's item at (x, y) (snapped unless `noSnap`): ONE undo step. */
export async function placeCartoItem(editor: Editor, x: number, y: number, noSnap = false): Promise<OverlayItem | null> {
  const g = ghost(editor, { x, y, sx: 0, sy: 0, pressure: 0, time: 0, button: 0, shift: false, alt: noSnap, ctrl: false });
  if (!g) return null;
  const { id: _id, layer: _layer, ...rest } = g as OverlayItem & Record<string, unknown>;
  return addOverlay(editor, { ...(rest as Record<string, unknown>), kind: g.kind as 'compass' });
}

export function cartographyTool(): Tool {
  return {
    id: CARTO_TOOL_ID,
    label: 'Cartography',
    hotkey: 'Shift+C',
    group: 'overlay',
    hint: 'Compass rose, rhumb lines and scale bar (click to place, drag to move); the map frame is in the options',
    cursor: 'crosshair',
    layerKinds: ['overlays'],
    options: {},
    onDown(editor, s) {
      if (s.button !== 0) return;
      if (startEdit(editor, s, CARTO_PICK)) return;
      const under = hitOverlay(editor, s.x, s.y, worldTol(editor, HANDLE_SCREEN_PX), CARTO_PICK);
      if (under) {
        setOverlayDraft(editor, null);
        selectOverlay(editor, under.id);
        startEdit(editor, s, CARTO_PICK);
        return;
      }
      st(editor).drag = { t: 'place', sx: s.sx, sy: s.sy };
    },
    onMove(editor, s) {
      const d = st(editor).drag;
      if (d?.t === 'edit') moveEdit(editor, d, s);
    },
    onUp(editor, s) {
      const state = st(editor);
      const d = state.drag;
      state.drag = null;
      if (!d) return;
      if (d.t === 'edit') return endEdit(editor, d, s);
      if (d.t !== 'place') return;
      setOverlayDraft(editor, null);
      if (Math.hypot(s.sx - d.sx, s.sy - d.sy) > CLICK_PX * 2) return;
      // A click on empty map with something selected just deselects; the next click places.
      if (overlayUi(editor).selected) {
        selectOverlay(editor, null);
        return;
      }
      void placeCartoItem(editor, s.x, s.y, s.alt);
    },
    onHover(editor, s) {
      if (overlayUi(editor).selected || editor.vectorStroking) {
        setOverlayDraft(editor, null);
        return;
      }
      setOverlayDraft(editor, ghost(editor, s));
    },
    onKey: (editor, e) => sharedKeys(editor, e, CARTO_PICK),
    onCancel: cancel,
    onLeave: leaveHover,
  };
}

/** Whether a drag is in flight (tests). */
export function overlayToolBusy(editor: Editor): boolean {
  return !!st(editor).drag;
}
