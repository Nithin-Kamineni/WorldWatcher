/** The shape tool U (Phase 5, Plan/03 §7, Plan/06 §2): polygon / rectangle / ellipse filled with
 * a material or a flat colour, with an optional border (floors, buildings, ponds). Both modes.
 *
 * Drawing
 *   - Polygon: click points; the ghost (vector/drafts.ts) follows the pointer. Enter, a
 *     double-click or a click on the first point finishes; Esc cancels; Backspace removes the
 *     last point.
 *   - Rectangle / ellipse: drag a box. Shift = square / circle, Alt = from the centre.
 *   - One undo step "Draw shape".
 *
 * Selecting and editing (handles drawn by the ShapeRenderer's overlay)
 *   - A click (no drag) on a shape selects it; on empty space it deselects. To start a new shape
 *     ON an existing one (a pond on a floor), hold Ctrl - or drag a box, which always draws.
 *   - Drag the selected shape to move it; corner / edge handles resize a rect / ellipse (Shift on
 *     a corner keeps the aspect); the knob above rotates (Shift = 15° steps); a polygon's
 *     vertices drag, its edge midpoints insert a point, Ctrl+click a vertex deletes it.
 *   - Every drag is ONE undo step (Editor vector stroke); Esc mid-drag puts it back.
 *
 * Snapping (U11): points snap to the battlemap grid lines and to other shapes' corners. Alt turns
 * it off for polygon points and every handle drag. In a box drag Alt already means "from the
 * centre", so there snapping stays on (Plan/06 U11's rule: Alt is off "where it doesn't mean
 * something else").
 *
 * Keys: Enter / Esc / Backspace as above; Delete or Backspace deletes the selection; Ctrl+D
 * duplicates; ] / [ bring forward / send backward (Shift = to front / back). Pure (no React or
 * Pixi); `shapeTool.test.ts`. */
import type { ShapeItem } from '../document/vector';
import type { Editor } from '../Editor';
import { setHiddenVectors, setShapeDraft } from '../vector/drafts';
import {
  HANDLE_SCREEN_PX,
  SHAPE_TOOL_ID,
  SNAP_SCREEN_PX,
  addShape,
  boxFromDrag,
  deletePolygonPoint,
  deleteShapes,
  duplicateShape,
  hitShape,
  hitShapeHandle,
  insertPolygonPoint,
  movePolygonPoint,
  optionsFromShape,
  orderShape,
  resizeBox,
  rotateShape,
  selectShape,
  selectedShape,
  shapeAnchor,
  shapeCentre,
  shapeModeOf,
  shapeStyleFromOptions,
  shapeUi,
  snapShapePoint,
  translateShape,
  worldTol,
  type ShapeHandle,
} from '../vector/shapeActions';
import type { PointerSample, Tool } from './types';

export { SHAPE_TOOL_ID };

/** Screen px a press may travel and still be a click. */
const CLICK_PX = 3;
/** ms between two clicks of a double-click. */
const DOUBLE_MS = 400;
/** Screen px from the top edge to the rotate knob. */
export const ROTATE_KNOB_PX = 28;

type Drag =
  | { t: 'box'; x0: number; y0: number; sx: number; sy: number; started: boolean; onShape: ShapeItem | null }
  | { t: 'edit'; what: 'move' | ShapeHandle; orig: ShapeItem; x0: number; y0: number; sx: number; sy: number; started: boolean }
  | { t: 'select'; shape: ShapeItem | null; sx: number; sy: number };

interface ToolState {
  drag: Drag | null;
  lastDown: { time: number; sx: number; sy: number } | null;
}

const states = new WeakMap<Editor, ToolState>();
function st(editor: Editor): ToolState {
  let s = states.get(editor);
  if (!s) {
    s = { drag: null, lastDown: null };
    states.set(editor, s);
  }
  return s;
}

const DRAFT_ID = 'shape-draft';

function snap(editor: Editor, x: number, y: number, on: boolean, exclude?: string | null): { x: number; y: number } {
  if (!on) return { x, y };
  const r = snapShapePoint(editor, x, y, worldTol(editor, SNAP_SCREEN_PX), exclude);
  return { x: r.x, y: r.y };
}

/** The draft polygon: placed points plus the cursor. */
function updatePolygonDraft(editor: Editor): void {
  const ui = shapeUi(editor);
  const pts = ui.drawing;
  if (!pts) {
    setShapeDraft(editor, null);
    return;
  }
  const all = ui.cursor ? [...pts, ui.cursor.x, ui.cursor.y] : pts;
  if (all.length < 6) {
    setShapeDraft(editor, null);
    return;
  }
  const style = shapeStyleFromOptions(editor.toolOptions(SHAPE_TOOL_ID));
  const d: ShapeItem = { id: DRAFT_ID, layer: draftLayer(editor), kind: 'polygon', points: all, fill: style.fill };
  if (style.border) d.border = style.border;
  setShapeDraft(editor, d);
}

function draftLayer(editor: Editor): string {
  const a = editor.activeLayer;
  if (a && a.kind === 'paths') return a.id;
  return editor.doc.shapes[0]?.layer ?? '';
}

function boxDraft(editor: Editor, d: Extract<Drag, { t: 'box' }>, x: number, y: number, s: PointerSample): ShapeItem | null {
  const o = editor.toolOptions(SHAPE_TOOL_ID);
  const kind = shapeModeOf(o);
  const end = snap(editor, x, y, true);
  const box = boxFromDrag(d.x0, d.y0, end.x, end.y, s.shift, s.alt);
  if (!box || kind === 'polygon') return null;
  const style = shapeStyleFromOptions(o);
  const item: ShapeItem = { id: DRAFT_ID, layer: draftLayer(editor), kind, points: [], box, fill: style.fill };
  if (style.border) item.border = style.border;
  return item;
}

function bumpUi(editor: Editor): void {
  shapeUi(editor).version++;
}

/** Finish the polygon being drawn (>= 3 points): ONE undo step. */
export async function finishPolygon(editor: Editor): Promise<ShapeItem | null> {
  const ui = shapeUi(editor);
  const pts = ui.drawing;
  ui.drawing = null;
  ui.cursor = null;
  bumpUi(editor);
  setShapeDraft(editor, null);
  if (!pts || pts.length < 6) return null;
  return addShape(editor, { kind: 'polygon', points: pts });
}

export function cancelPolygon(editor: Editor): boolean {
  const ui = shapeUi(editor);
  if (!ui.drawing) return false;
  ui.drawing = null;
  ui.cursor = null;
  bumpUi(editor);
  setShapeDraft(editor, null);
  editor.emit();
  return true;
}

/** Pick a shape: select it and load its style into the tool's options (U5). */
function pick(editor: Editor, s: ShapeItem | null): void {
  if (s) editor.setToolOptions(SHAPE_TOOL_ID, optionsFromShape(s));
  selectShape(editor, s ? s.id : null);
}

/** The shape a handle drag produces from `orig` with the pointer at (x, y). */
function editedShape(editor: Editor, d: Extract<Drag, { t: 'edit' }>, s: PointerSample): ShapeItem | null {
  const snapOn = !s.alt;
  const o = d.orig;
  if (d.what === 'move') {
    const a = shapeAnchor(o);
    const target = snap(editor, a.x + s.x - d.x0, a.y + s.y - d.y0, snapOn, o.id);
    return translateShape(o, target.x - a.x, target.y - a.y);
  }
  const h = d.what;
  if (h.kind === 'rotate') {
    const c = shapeCentre(o);
    let ang = Math.atan2(s.y - c.y, s.x - c.x) - Math.atan2(d.y0 - c.y, d.x0 - c.x);
    if (s.shift) {
      const base = o.box?.rot ?? 0;
      const step = Math.PI / 12;
      ang = Math.round((base + ang) / step) * step - base;
    }
    return rotateShape(o, ang, c.x, c.y);
  }
  const p = snap(editor, s.x, s.y, snapOn, o.id);
  if (h.kind === 'resize') return resizeBox(o, h.hx, h.hy, p.x, p.y, s.shift);
  if (h.kind === 'vertex') return movePolygonPoint(o, h.index, p.x, p.y);
  return movePolygonPoint(insertPolygonPoint(o, h.after, h.x, h.y), h.after + 1, p.x, p.y);
}

const EDIT_LABEL: Record<string, string> = { move: 'Move shape', resize: 'Resize shape', rotate: 'Rotate shape', vertex: 'Move shape point', insert: 'Insert shape point' };

function onDown(editor: Editor, s: PointerSample): void {
  if (s.button !== 0) return;
  const state = st(editor);
  const ui = shapeUi(editor);
  const tol = worldTol(editor, HANDLE_SCREEN_PX);
  const last = state.lastDown;
  const isDouble = !!last && s.time - last.time < DOUBLE_MS && Math.hypot(s.sx - last.sx, s.sy - last.sy) <= CLICK_PX * 2;
  state.lastDown = { time: s.time, sx: s.sx, sy: s.sy };

  // A polygon in progress takes every click.
  if (ui.drawing) {
    const pts = ui.drawing;
    const n = pts.length >> 1;
    if (isDouble || (n >= 3 && Math.hypot(pts[0] - s.x, pts[1] - s.y) <= tol)) {
      void finishPolygon(editor);
      return;
    }
    const p = snap(editor, s.x, s.y, !s.alt);
    ui.drawing = [...pts, p.x, p.y];
    ui.cursor = p;
    bumpUi(editor);
    updatePolygonDraft(editor);
    return;
  }

  // Handles / body of the selection.
  const sel = selectedShape(editor);
  if (sel && !editor.vectorEditBlocker('shapes', sel.layer)) {
    const h = hitShapeHandle(sel, s.x, s.y, tol, worldTol(editor, ROTATE_KNOB_PX));
    if (h && h.kind === 'vertex' && s.ctrl) {
      const next = deletePolygonPoint(sel, h.index);
      if (next) void editor.editVector('shapes', 'Delete shape point', { put: [next], remove: [] });
      else editor.notify('A polygon needs at least 3 points.', 'warning');
      return;
    }
    if (h || (!s.ctrl && hitShape(editor, s.x, s.y, tol)?.id === sel.id)) {
      state.drag = { t: 'edit', what: h ?? 'move', orig: sel, x0: s.x, y0: s.y, sx: s.sx, sy: s.sy, started: false };
      return;
    }
  }

  const mode = shapeModeOf(editor.toolOptions(SHAPE_TOOL_ID));
  const under = s.ctrl ? null : hitShape(editor, s.x, s.y, tol);
  if (mode === 'polygon') {
    if (under) {
      state.drag = { t: 'select', shape: under, sx: s.sx, sy: s.sy };
      return;
    }
    if (sel) selectShape(editor, null);
    const p = snap(editor, s.x, s.y, !s.alt);
    ui.drawing = [p.x, p.y];
    ui.cursor = p;
    bumpUi(editor);
    updatePolygonDraft(editor);
    editor.emit();
    return;
  }
  const p = snap(editor, s.x, s.y, true);
  state.drag = { t: 'box', x0: p.x, y0: p.y, sx: s.sx, sy: s.sy, started: false, onShape: under };
}

function onMove(editor: Editor, s: PointerSample): void {
  const d = st(editor).drag;
  if (!d) return;
  const moved = Math.hypot(s.sx - d.sx, s.sy - d.sy) > CLICK_PX;
  if (d.t === 'select') return;
  if (d.t === 'box') {
    if (!d.started && !moved) return;
    d.started = true;
    setShapeDraft(editor, boxDraft(editor, d, s.x, s.y, s));
    return;
  }
  if (!d.started) {
    if (!moved) return;
    const label = EDIT_LABEL[d.what === 'move' ? 'move' : d.what.kind];
    if (!editor.beginVectorStroke('shapes', d.orig.layer, label)) {
      st(editor).drag = null;
      return;
    }
    d.started = true;
  }
  const next = editedShape(editor, d, s);
  if (next) editor.vectorStrokeAdd({ put: [next], remove: [] });
}

function onUp(editor: Editor, s: PointerSample): void {
  const state = st(editor);
  const d = state.drag;
  state.drag = null;
  if (!d) return;
  if (d.t === 'select') {
    pick(editor, d.shape);
    return;
  }
  if (d.t === 'box') {
    const item = d.started ? boxDraft(editor, d, s.x, s.y, s) : null;
    setShapeDraft(editor, null);
    if (item && item.box) void addShape(editor, { kind: item.kind, box: item.box });
    else if (!d.started) pick(editor, d.onShape);
    return;
  }
  if (d.started) {
    const next = editedShape(editor, d, s);
    if (next) editor.vectorStrokeAdd({ put: [next], remove: [] });
    void editor.endVectorStroke();
  }
}

function onHover(editor: Editor, s: PointerSample): void {
  const ui = shapeUi(editor);
  if (!ui.drawing) return;
  ui.cursor = snap(editor, s.x, s.y, !s.alt);
  bumpUi(editor);
  updatePolygonDraft(editor);
}

function onKey(editor: Editor, e: { key: string; shift: boolean; alt: boolean; ctrl: boolean }): boolean {
  const state = st(editor);
  const ui = shapeUi(editor);
  const k = e.key;
  if (k === 'Escape') {
    const d = state.drag;
    if (d) {
      state.drag = null;
      if (d.t === 'edit' && d.started) editor.cancelVectorStroke();
      setShapeDraft(editor, null);
      return true;
    }
    if (cancelPolygon(editor)) return true;
    if (ui.selected) {
      selectShape(editor, null);
      return true;
    }
    return false;
  }
  if (ui.drawing) {
    if (k === 'Enter') {
      void finishPolygon(editor);
      return true;
    }
    if (k === 'Backspace') {
      const pts = ui.drawing.slice(0, -2);
      if (pts.length) {
        ui.drawing = pts;
        bumpUi(editor);
        updatePolygonDraft(editor);
      } else cancelPolygon(editor);
      return true;
    }
    return false;
  }
  const sel = selectedShape(editor);
  if (!sel) return false;
  if ((k === 'Delete' || k === 'Backspace') && !e.ctrl) {
    void deleteShapes(editor, [sel.id]);
    return true;
  }
  if (e.ctrl && k.toLowerCase() === 'd') {
    void duplicateShape(editor, sel.id);
    return true;
  }
  if (!e.ctrl && (e.key === ']' || e.key === '}' || e.key === '[' || e.key === '{')) {
    const up = e.key === ']' || e.key === '}';
    void orderShape(editor, sel.id, e.shift || e.key === '}' || e.key === '{' ? (up ? 'front' : 'back') : up ? 'forward' : 'backward');
    return true;
  }
  return false;
}

function onCancel(editor: Editor): void {
  const state = st(editor);
  const d = state.drag;
  state.drag = null;
  if (d?.t === 'edit' && d.started) void editor.endVectorStroke();
  cancelPolygon(editor);
  setShapeDraft(editor, null);
  setHiddenVectors(editor, null);
}

export function shapeTool(): Tool {
  return {
    id: SHAPE_TOOL_ID,
    label: 'Shape',
    hotkey: 'U',
    group: 'paths',
    hint: 'Polygon, rectangle or ellipse filled with a material (floors, buildings, ponds). Shift = square, Alt = from the centre / no snapping',
    cursor: 'crosshair',
    layerKinds: ['paths'],
    // Every value is set by ShapeToolOptions; an empty spec keeps them remembered (U5).
    options: {},
    onDown,
    onMove,
    onUp,
    onHover,
    onKey,
    onCancel,
    midDraft: (editor) => shapeUi(editor).drawing !== null,
  };
}

/** Whether a drag is in flight (tests). */
export function shapeToolBusy(editor: Editor): boolean {
  return !!st(editor).drag || !!shapeUi(editor).drawing;
}
