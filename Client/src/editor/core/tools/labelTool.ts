/** The label tool X (Phase 6, Plan/03 §8, Plan/06 §2: "X label · double-click a label to edit it in
 * place"). Both modes.
 *
 *   - Hover over empty canvas: a ghost of the next label (the active preset, its name as the text)
 *     follows the cursor (U3).
 *   - Click empty canvas: place a label there and type straight into it (no dialog; the page's
 *     LabelTextEditor captures the keys). Enter commits (ONE undo step), Shift+Enter = new line,
 *     Esc cancels, clicking away commits. An empty label is never written.
 *   - Click a label: select it (its style loads into the panel). Drag it: move (ONE undo step,
 *     Esc puts it back). Double-click: edit it in place; while editing, clicks inside the text
 *     move the caret (drag / Shift+click select), clicks outside commit.
 *   - Gizmo (labelToolOverlay): rotate knob above, curve knob below (WD curvature: drag up = ∩,
 *     down = ∪; Shift on the rotate knob = 15° steps), or one handle per spline point.
 *   - Snapping (U11): the anchor snaps to grid cell centres (grid shown) and to path ends /
 *     middles and territory centres. Alt switches it off.
 *   - Keys: arrows nudge 1 px (Shift 10, Ctrl one grid cell), Del deletes, Enter / F2 edits,
 *     Ctrl+C / V / D copy / paste / duplicate, ] / [ order (Shift = to front / back), Esc deselects.
 *   - "Fit to path" pick mode: the next click on a path or territory fits the selected label.
 *
 * Pure (no React or Pixi); `labelTool.test.ts`. */
import type { LabelItem } from '../document/labels';
import type { PathItem, RegionItem } from '../document/vector';
import type { Editor } from '../Editor';
import { caretIndexAt } from '../labels/caret';
import {
  LABEL_CURVE_PX,
  LABEL_HANDLE_PX,
  LABEL_ROTATE_PX,
  LABEL_SNAP_PX,
  LABEL_TOOL_ID,
  activePreset,
  beginLabelEdit,
  beginNewLabel,
  copyLabel,
  curveFromDrag,
  deleteLabels,
  duplicateLabel,
  endLabelEdit,
  fitLabelToPath,
  hitLabel,
  hitLabelHandle,
  labelBlocker,
  labelUi,
  newLabelStyle,
  nudgeLabel,
  orderLabel,
  pasteLabel,
  requestLabelFocus,
  rotationFromPointer,
  selectLabel,
  selectedLabel,
  setLabelEditText,
  setLabelPicking,
  snapLabelPoint,
  worldPx,
  type LabelHandle,
} from '../labels/labelActions';
import { labelLayout, labelHitDistance } from '../labels/layout';
import { setLabelDraft } from '../vector/drafts';
import { vectorTargetLayer } from '../vector/vectorLayers';
import type { PointerSample, Tool } from './types';

export { LABEL_TOOL_ID };

/** Screen px a press may travel and still be a click. */
const CLICK_PX = 3;
/** ms between the two clicks of a double-click. */
const DOUBLE_MS = 400;
const GHOST_ID = 'label-ghost';

type Drag =
  | { t: 'move'; orig: LabelItem; x0: number; y0: number; sx: number; sy: number; started: boolean }
  | { t: 'handle'; h: LabelHandle; orig: LabelItem; x0: number; y0: number; started: boolean }
  | { t: 'caret'; anchor: number }
  | { t: 'empty'; sx: number; sy: number; x: number; y: number };

interface ToolState {
  drag: Drag | null;
  lastDown: { time: number; sx: number; sy: number; id: string | null } | null;
  ghost: boolean;
}

const states = new WeakMap<Editor, ToolState>();
function st(editor: Editor): ToolState {
  let s = states.get(editor);
  if (!s) {
    s = { drag: null, lastDown: null, ghost: false };
    states.set(editor, s);
  }
  return s;
}

function snap(editor: Editor, x: number, y: number, on: boolean): { x: number; y: number } {
  if (!on) return { x, y };
  const r = snapLabelPoint(editor, x, y, worldPx(editor, LABEL_SNAP_PX));
  return { x: r.x, y: r.y };
}

function clearGhost(editor: Editor): void {
  const s = st(editor);
  if (!s.ghost) return;
  s.ghost = false;
  setLabelDraft(editor, null);
}

/** The ghost label at (x, y): the next label's style, the preset's name as text, half opacity. */
export function ghostLabel(editor: Editor, x: number, y: number): LabelItem {
  const style = newLabelStyle(editor);
  // Before the map has a labels layer there is nothing to draw the ghost in (the first click makes one).
  const layer = vectorTargetLayer(editor, 'labels') ?? '';
  return { ...style, id: GHOST_ID, layer, text: activePreset(editor).name, x, y, opacity: (style.opacity ?? 1) * 0.5 };
}

function editedHit(editor: Editor, x: number, y: number): boolean {
  const e = labelUi(editor).edit;
  if (!e) return false;
  const item = { ...e.base, text: e.text };
  return labelHitDistance(labelLayout(item), x, y, worldPx(editor, LABEL_HANDLE_PX)) !== null;
}

function caretAtPointer(editor: Editor, x: number, y: number): number {
  const e = labelUi(editor).edit!;
  const item = { ...e.base, text: e.text };
  return caretIndexAt(item, labelLayout(item), x, y);
}

/** The label a handle / move drag produces. */
function dragged(editor: Editor, d: Extract<Drag, { t: 'move' | 'handle' }>, s: PointerSample): LabelItem {
  const o = d.orig;
  if (d.t === 'move') {
    const p = snap(editor, o.x + s.x - d.x0, o.y + s.y - d.y0, !s.alt);
    return { ...o, x: p.x, y: p.y };
  }
  const h = d.h;
  if (h.kind === 'rotate') {
    const r = rotationFromPointer(o, s.x, s.y, s.shift);
    const next = { ...o };
    if (r) next.rotation = r;
    else delete next.rotation;
    return next;
  }
  if (h.kind === 'curve') {
    const c = curveFromDrag(o, o.curve ?? 0, d.x0, d.y0, s.x, s.y);
    const next = { ...o };
    if (c) next.curve = c;
    else delete next.curve;
    return next;
  }
  const spline = o.spline!.slice();
  spline[2 * h.index] = s.x - o.x;
  spline[2 * h.index + 1] = s.y - o.y;
  return { ...o, spline };
}

const HANDLE_LABEL: Record<LabelHandle['kind'], string> = { rotate: 'Rotate label', curve: 'Curve label', point: 'Move label curve point' };

function pickFitTarget(editor: Editor, s: PointerSample): boolean {
  const sel = selectedLabel(editor);
  const tol = worldPx(editor, LABEL_HANDLE_PX);
  const hits = editor.vectorIndex.hitTest(s.x, s.y, tol).filter((h) => h.coll === 'paths' || h.coll === 'regions');
  setLabelPicking(editor, false);
  if (!sel || !hits.length) {
    editor.notify(sel ? 'No path or territory there - Fit to path cancelled.' : 'Select a label first.', 'info');
    return true;
  }
  void fitLabelToPath(editor, sel.id, (hits[0].item as PathItem | RegionItem).id);
  return true;
}

function onDown(editor: Editor, s: PointerSample): void {
  if (s.button !== 0) return;
  const state = st(editor);
  const ui = labelUi(editor);
  clearGhost(editor);
  const last = state.lastDown;
  const isDouble = !!last && s.time - last.time < DOUBLE_MS && Math.hypot(s.sx - last.sx, s.sy - last.sy) <= CLICK_PX * 2;

  if (ui.picking) {
    state.lastDown = null;
    pickFitTarget(editor, s);
    return;
  }

  // Typing in place: clicks inside place the caret, outside commit.
  if (ui.edit) {
    if (editedHit(editor, s.x, s.y)) {
      const i = caretAtPointer(editor, s.x, s.y);
      const e = ui.edit;
      if (isDouble) {
        // Double-click inside the text: select the word.
        const re = /[^\s]+/g;
        let m: RegExpExecArray | null;
        let a = i;
        let b = i;
        while ((m = re.exec(e.text))) {
          if (m.index <= i && i <= m.index + m[0].length) {
            a = m.index;
            b = m.index + m[0].length;
            break;
          }
        }
        setLabelEditText(editor, e.text, a, b);
      } else {
        const anchor = s.shift ? e.selStart : i;
        setLabelEditText(editor, e.text, anchor, i);
        state.drag = { t: 'caret', anchor };
      }
      state.lastDown = { time: s.time, sx: s.sx, sy: s.sy, id: e.id };
      requestLabelFocus(editor);
      return;
    }
    state.lastDown = null;
    void endLabelEdit(editor, true);
    return;
  }

  const tol = worldPx(editor, LABEL_HANDLE_PX);
  const sel = selectedLabel(editor);
  if (sel && !labelBlocker(editor, sel)) {
    const h = hitLabelHandle(sel, s.x, s.y, tol, worldPx(editor, LABEL_ROTATE_PX), worldPx(editor, LABEL_CURVE_PX));
    if (h) {
      state.drag = { t: 'handle', h, orig: sel, x0: s.x, y0: s.y, started: false };
      state.lastDown = null;
      return;
    }
  }
  const hit = hitLabel(editor, s.x, s.y, tol);
  if (hit) {
    if (isDouble && last?.id === hit.id) {
      state.lastDown = null;
      beginLabelEdit(editor, hit.id);
      return;
    }
    state.lastDown = { time: s.time, sx: s.sx, sy: s.sy, id: hit.id };
    selectLabel(editor, hit.id);
    if (!labelBlocker(editor, hit)) state.drag = { t: 'move', orig: hit, x0: s.x, y0: s.y, sx: s.sx, sy: s.sy, started: false };
    return;
  }
  state.lastDown = { time: s.time, sx: s.sx, sy: s.sy, id: null };
  state.drag = { t: 'empty', sx: s.sx, sy: s.sy, x: s.x, y: s.y };
}

function onMove(editor: Editor, s: PointerSample): void {
  const d = st(editor).drag;
  if (!d) return;
  if (d.t === 'caret') {
    const e = labelUi(editor).edit;
    if (e) setLabelEditText(editor, e.text, d.anchor, caretAtPointer(editor, s.x, s.y));
    return;
  }
  if (d.t === 'empty') return;
  if (!d.started) {
    const moved = d.t === 'move' ? Math.hypot(s.sx - d.sx, s.sy - d.sy) > CLICK_PX : true;
    if (!moved) return;
    const label = d.t === 'move' ? 'Move label' : HANDLE_LABEL[d.h.kind];
    if (!editor.beginVectorStroke('labels', d.orig.layer, label)) {
      st(editor).drag = null;
      return;
    }
    d.started = true;
  }
  editor.vectorStrokeAdd({ put: [dragged(editor, d, s)], remove: [] });
}

function onUp(editor: Editor, s: PointerSample): void {
  const state = st(editor);
  const d = state.drag;
  state.drag = null;
  if (!d) return;
  if (d.t === 'caret') return;
  if (d.t === 'empty') {
    if (Math.hypot(s.sx - d.sx, s.sy - d.sy) > CLICK_PX * 2) return; // a drag on empty space places nothing
    const p = snap(editor, d.x, d.y, !s.alt);
    selectLabel(editor, null);
    void beginNewLabel(editor, p.x, p.y);
    return;
  }
  if (d.started) {
    editor.vectorStrokeAdd({ put: [dragged(editor, d, s)], remove: [] });
    void editor.endVectorStroke();
  }
}

function onHover(editor: Editor, s: PointerSample): void {
  const ui = labelUi(editor);
  const state = st(editor);
  if (ui.edit || ui.picking || ui.preview) {
    clearGhost(editor);
    return;
  }
  const tol = worldPx(editor, LABEL_HANDLE_PX);
  const sel = selectedLabel(editor);
  if (hitLabel(editor, s.x, s.y, tol) || (sel && hitLabelHandle(sel, s.x, s.y, tol, worldPx(editor, LABEL_ROTATE_PX), worldPx(editor, LABEL_CURVE_PX)))) {
    clearGhost(editor);
    return;
  }
  const p = snap(editor, s.x, s.y, !s.alt);
  state.ghost = true;
  setLabelDraft(editor, ghostLabel(editor, p.x, p.y));
}

function gridStep(editor: Editor): number {
  const g = editor.doc.canvas.grid;
  return g.kind !== 'none' && g.pxPerSquare > 0 ? g.pxPerSquare : 64;
}

function onKey(editor: Editor, e: { key: string; shift: boolean; alt: boolean; ctrl: boolean }): boolean {
  const state = st(editor);
  const ui = labelUi(editor);
  const k = e.key;
  if (k === 'Escape') {
    const d = state.drag;
    if (d) {
      state.drag = null;
      if ((d.t === 'move' || d.t === 'handle') && d.started) editor.cancelVectorStroke();
      return true;
    }
    if (ui.picking) {
      setLabelPicking(editor, false);
      return true;
    }
    if (ui.edit) {
      void endLabelEdit(editor, false);
      return true;
    }
    if (ui.selected) {
      selectLabel(editor, null);
      return true;
    }
    clearGhost(editor);
    return false;
  }
  if (ui.edit) return false; // the textarea has the keys
  if (e.ctrl && k.toLowerCase() === 'v') {
    if (!ui.clipboard) return false;
    void pasteLabel(editor);
    return true;
  }
  const sel = selectedLabel(editor);
  if (!sel) return false;
  if (e.ctrl && k.toLowerCase() === 'c') return copyLabel(editor, sel.id);
  if (e.ctrl && k.toLowerCase() === 'd') {
    void duplicateLabel(editor, sel.id);
    return true;
  }
  if (e.ctrl && !k.startsWith('Arrow')) return false;
  if ((k === 'Delete' || k === 'Backspace') && !e.ctrl) {
    void deleteLabels(editor, [sel.id]);
    return true;
  }
  if (k === 'Enter' || k === 'F2') {
    beginLabelEdit(editor, sel.id);
    return true;
  }
  if (k.startsWith('Arrow')) {
    const step = e.ctrl ? gridStep(editor) : e.shift ? 10 : 1;
    const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0;
    const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0;
    if (!dx && !dy) return false;
    void nudgeLabel(editor, sel.id, dx, dy);
    return true;
  }
  if (k === ']' || k === '}' || k === '[' || k === '{') {
    const up = k === ']' || k === '}';
    void orderLabel(editor, sel.id, e.shift || k === '}' || k === '{' ? (up ? 'front' : 'back') : up ? 'forward' : 'backward');
    return true;
  }
  return false;
}

function onCancel(editor: Editor): void {
  const state = st(editor);
  const d = state.drag;
  state.drag = null;
  if ((d?.t === 'move' || d?.t === 'handle') && d.started) void editor.endVectorStroke();
  clearGhost(editor);
  setLabelPicking(editor, false);
  // Switching tools mid-typing keeps what was typed (click-away semantics).
  if (labelUi(editor).edit) void endLabelEdit(editor, true);
}

export function labelTool(): Tool {
  return {
    id: LABEL_TOOL_ID,
    label: 'Label',
    hotkey: 'X',
    group: 'text',
    hint: 'Click to place a label and type; double-click a label to edit it in place. Drag to move, Alt: no snapping',
    cursor: 'crosshair',
    layerKinds: ['labels'],
    globe: true, // Plan/10 §4.6: labels are placed on the globe through its input projector
    // Every value is set by LabelToolOptions (UI state); an empty spec keeps the panel custom.
    options: {},
    onDown,
    onMove,
    onUp,
    onHover,
    onKey,
    onCancel,
    // ED4a 4: the ghost label leaves with the pointer (an in-place edit is a draft too - kept).
    onLeave: (editor) => clearGhost(editor),
  };
}

/** Clear the hover ghost (the pointer left the canvas). */
export function clearLabelGhost(editor: Editor): void {
  clearGhost(editor);
}

/** Whether a drag is in flight (tests). */
export function labelToolBusy(editor: Editor): boolean {
  return !!st(editor).drag;
}
