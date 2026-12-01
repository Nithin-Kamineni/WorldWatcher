/** The path tool P (Phase 5, Plan/03 §7, Wonderdraft's Path tool; Plan/06 §2).
 *
 * - Click to add control points; the ghost (vector/drafts.ts, drawn by the PathRenderer exactly
 *   like a real path) runs through them and on to the cursor (U3).
 * - Drag = freehand: the samples are simplified to a handful of control points
 *   (`simplifyPolyline`). A drag that starts a path finishes it on release; a drag after some
 *   clicks continues the draft.
 * - Enter or a double-click finishes (ONE undo step "Draw path"), Esc cancels (nothing
 *   recorded), Backspace removes the last point. Clicking the first point (3+ points) closes the
 *   loop.
 * - Snapping (U11): the first and last point snap to another path's end within a few screen px;
 *   Alt switches it off. When a snapped end meets a path with the same look, the finish extends
 *   that path instead of adding a new one (the ends weld) - still one "Draw path" step.
 * - The new path is selected afterwards, so the options panel edits it (one undo step per change)
 *   until you start the next one or press Esc. With no draft, the edit-points keys work on the
 *   selected path (Del, arrows, X split, J join).
 *
 * The draft lives beside the editor (`pathDraftOf`), never in React: a pointer move bumps its
 * version and the ghost / overlay redraw next frame (S1). No Pixi. */
import type { Editor } from '../Editor';
import type { PathItem } from '../document/vector';
import { setPathDraft } from '../vector/drafts';
import { PATH_HANDLE_PX, PATH_SNAP_PX, PATH_TOOL_ID, commitDrawnPath, findSnapEnd, pathToolLook, screenToWorldPx, type SnapEnd } from '../vector/pathActions';
import { pathSelection, selectPath, setPathHint } from '../vector/pathSelection';
import { simplifyPolyline } from '../vector/spline';
import { ensureVectorLayer, vectorTargetLayer } from '../vector/vectorLayers';
import { pathSelectionKey } from './pathEditTool';
import { battleGridSnap } from '../battle/battleSnap';
import type { PointerSample, Tool } from './types';

export { PATH_TOOL_ID };

export interface PathDraft {
  /** Committed control points, flat world px. */
  points: number[];
  /** Where the pointer is (the ghost's last point), or null. */
  cursor: { x: number; y: number } | null;
  /** Freehand samples of the drag in progress (flat), or null. */
  freehand: number[] | null;
  /** Bumped on every change. */
  version: number;
}

const drafts = new WeakMap<Editor, PathDraft>();

export function pathDraftOf(editor: Editor): PathDraft {
  let d = drafts.get(editor);
  if (!d) drafts.set(editor, (d = { points: [], cursor: null, freehand: null, version: 0 }));
  return d;
}

/** A second click within this many screen px of the last one is a double-click: finish. */
const DOUBLE_PX = 4;
/** Screen px a press must travel before it becomes a freehand drag. */
const DRAG_PX = 4;
/** Freehand: keep a sample every this many screen px; simplify to this tolerance (screen px). */
const FREEHAND_STEP_PX = 2;
const FREEHAND_TOL_PX = 2;

/** The ghost path: the draft's points, the freehand samples and the cursor, in the tool's look. */
function ghostOf(editor: Editor, d: PathDraft): PathItem | null {
  const pts = d.points.concat(d.freehand ? d.freehand.slice(2) : []);
  if (d.cursor && !d.freehand && (d.cursor.x !== pts[pts.length - 2] || d.cursor.y !== pts[pts.length - 1])) pts.push(d.cursor.x, d.cursor.y);
  if (pts.length < 4) return null;
  const look = pathToolLook(editor);
  const g: PathItem = { id: '__path_draft__', layer: vectorTargetLayer(editor, 'paths') ?? '', points: pts, style: look.style, colour: look.colour, width: look.width };
  if (look.roughness > 0) g.roughness = look.roughness;
  if (look.overObjects) g.overObjects = true;
  if (look.sharp) g.sharp = true;
  return g;
}

function refresh(editor: Editor, d: PathDraft): void {
  d.version++;
  setPathDraft(editor, ghostOf(editor, d));
}

export function clearPathDraft(editor: Editor): void {
  const d = pathDraftOf(editor);
  setPathHint(editor, null);
  if (!d.points.length && !d.cursor && !d.freehand) return;
  d.points = [];
  d.cursor = null;
  d.freehand = null;
  refresh(editor, d);
  editor.emit(); // once per commit / cancel: the options panel shows the point count
}

/** Snap target for an end point at (x, y): another path's end within PATH_SNAP_PX, unless Alt. */
function snapAt(editor: Editor, x: number, y: number, alt: boolean): { x: number; y: number } | null {
  if (alt) return null;
  const end = findSnapEnd(editor, x, y, screenToWorldPx(editor, PATH_SNAP_PX));
  if (end) return end;
  // Phase 7: on a battlemap, points are drawn to the grid (corners, edge midpoints, centres)
  // within a quarter square.
  const g = battleGridSnap(editor, x, y, false, 'any', editor.doc.canvas.grid.pxPerSquare / 4);
  return g.snapped ? { x: g.x, y: g.y } : null;
}

/** The path ends sitting exactly on the draft's first / last point (they were snapped there). */
function exactSnap(editor: Editor, x: number, y: number): SnapEnd | null {
  return findSnapEnd(editor, x, y, 1e-3);
}

/** Finish the draft: >= 2 points become a path (one undo step), selected afterwards. */
export async function commitPathDraft(editor: Editor, closed = false): Promise<PathItem | null> {
  const d = pathDraftOf(editor);
  const pts = d.points.slice();
  clearPathDraft(editor);
  if (pts.length < 4) {
    if (pts.length) editor.notify('A path needs at least two points.', 'warning');
    return null;
  }
  const n = pts.length;
  const snaps = closed ? {} : { start: exactSnap(editor, pts[0], pts[1]), end: exactSnap(editor, pts[n - 2], pts[n - 1]) };
  const item = await commitDrawnPath(editor, { points: pts, closed: closed || undefined }, snaps);
  if (item) selectPath(editor, item.id, -1);
  return item;
}

export function pathTool(): Tool {
  let press: { start: PointerSample; startedEmpty: boolean } | null = null;
  let lastClick: { sx: number; sy: number } | null = null;

  const nearFirst = (editor: Editor, d: PathDraft, s: PointerSample) => {
    if (d.points.length < 6) return false;
    const z = editor.camera.zoom || 1;
    return Math.hypot(d.points[0] - s.x, d.points[1] - s.y) * z <= PATH_HANDLE_PX + 2;
  };

  return {
    id: PATH_TOOL_ID,
    label: 'Path',
    hotkey: 'P',
    group: 'paths',
    hint: 'Click points (or drag freehand) to draw a road, river or wall. Enter or double-click finishes, Backspace removes a point, Esc cancels; ends snap to other paths (Alt: no snap).',
    cursor: 'crosshair',
    layerKinds: ['paths'],
    // Every option has its own control (PathToolOptions.tsx: they also edit the selected path);
    // an (empty) spec still makes the page remember them across reloads.
    options: {},
    onDown(editor, s) {
      if (s.button !== 0 || press) return;
      const d = pathDraftOf(editor);
      if (nearFirst(editor, d, s)) {
        lastClick = null;
        void commitPathDraft(editor, true);
        return;
      }
      if (d.points.length && lastClick && Math.hypot(s.sx - lastClick.sx, s.sy - lastClick.sy) <= DOUBLE_PX) {
        lastClick = null;
        void commitPathDraft(editor);
        return;
      }
      const startedEmpty = d.points.length === 0;
      if (startedEmpty && pathSelection(editor).active) selectPath(editor, null);
      // The ghost draws on its layer, so a map without a paths layer gets one on the first click
      // (its own "Add layer" step - the stamp tool's rule).
      if (startedEmpty && !vectorTargetLayer(editor, 'paths')) void ensureVectorLayer(editor, 'paths').then(() => refresh(editor, pathDraftOf(editor)));
      const snap = snapAt(editor, s.x, s.y, s.alt);
      const x = snap ? snap.x : s.x;
      const y = snap ? snap.y : s.y;
      d.points.push(x, y);
      d.cursor = { x, y };
      setPathHint(editor, null);
      refresh(editor, d);
      press = { start: { ...s, x, y }, startedEmpty };
      lastClick = { sx: s.sx, sy: s.sy };
      editor.emit(); // per click, not per move: the options panel shows the point count
    },
    onMove(editor, s) {
      if (!press) return;
      const d = pathDraftOf(editor);
      if (!d.freehand) {
        if (Math.hypot(s.sx - press.start.sx, s.sy - press.start.sy) < DRAG_PX) return;
        d.freehand = [press.start.x, press.start.y];
        lastClick = null;
      }
      const fh = d.freehand;
      const z = editor.camera.zoom || 1;
      if (Math.hypot(s.x - fh[fh.length - 2], s.y - fh[fh.length - 1]) * z >= FREEHAND_STEP_PX) fh.push(s.x, s.y);
      d.cursor = { x: s.x, y: s.y };
      refresh(editor, d);
    },
    onUp(editor, s) {
      const p = press;
      press = null;
      if (!p) return;
      const d = pathDraftOf(editor);
      if (!d.freehand) return;
      const fh = d.freehand;
      if (Math.hypot(s.x - fh[fh.length - 2], s.y - fh[fh.length - 1]) > 0) fh.push(s.x, s.y);
      // The release end snaps like a click (U11).
      const snap = snapAt(editor, fh[fh.length - 2], fh[fh.length - 1], s.alt);
      if (snap) {
        fh[fh.length - 2] = snap.x;
        fh[fh.length - 1] = snap.y;
      }
      const simple = simplifyPolyline(fh, screenToWorldPx(editor, FREEHAND_TOL_PX));
      d.freehand = null;
      d.points.push(...simple.slice(2));
      d.cursor = null;
      refresh(editor, d);
      if (p.startedEmpty) void commitPathDraft(editor);
      else editor.emit();
    },
    onHover(editor, s) {
      const d = pathDraftOf(editor);
      if (nearFirst(editor, d, s)) {
        d.cursor = { x: d.points[0], y: d.points[1] };
        setPathHint(editor, { kind: 'close', x: d.points[0], y: d.points[1] });
        refresh(editor, d);
        return;
      }
      const snap = snapAt(editor, s.x, s.y, s.alt);
      setPathHint(editor, snap ? { kind: 'snap', x: snap.x, y: snap.y } : null);
      if (!d.points.length) return;
      d.cursor = snap ? { x: snap.x, y: snap.y } : { x: s.x, y: s.y };
      refresh(editor, d);
    },
    onKey(editor, e) {
      const d = pathDraftOf(editor);
      if (!d.points.length) return pathSelectionKey(editor, e);
      if (e.ctrl) return false;
      if (e.key === 'Escape') {
        lastClick = null;
        press = null;
        clearPathDraft(editor);
        return true;
      }
      if (e.key === 'Enter') {
        lastClick = null;
        void commitPathDraft(editor);
        return true;
      }
      if (e.key === 'Backspace') {
        lastClick = null;
        d.points.splice(-2, 2);
        if (!d.points.length) clearPathDraft(editor);
        else {
          refresh(editor, d);
          editor.emit();
        }
        return true;
      }
      return false;
    },
    onCancel(editor) {
      // Switching tools drops a half-drawn path (nothing was written yet).
      press = null;
      lastClick = null;
      clearPathDraft(editor);
    },
    midDraft: (editor) => pathDraftOf(editor).points.length > 0,
  };
}

/** The non-slider options (0/1 switches, per-mode style/colour/width: -1 = the mode's default)
 * are options too; registerTool seeds only the sliders. */
export function registerPathTool(editor: Editor): void {
  editor.registerTool(pathTool());
  const o = editor.toolOptions(PATH_TOOL_ID);
  const seed: Record<string, number> = {};
  for (const k of ['styleA', 'styleB', 'colourA', 'colourB', 'widthA', 'widthB']) if (o[k] === undefined) seed[k] = -1;
  for (const k of ['overObjects', 'sharp', 'roughness']) if (o[k] === undefined) seed[k] = 0;
  if (Object.keys(seed).length) editor.setToolOptions(PATH_TOOL_ID, seed);
}
