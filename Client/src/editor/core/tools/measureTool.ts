/** Measure tool, M (Phase 6, Plan/03 §8, WD's measure tool). View-only: the points live in UI
 * state (one per editor, WeakMap - like vector/drafts.ts), never in the document, never exported.
 *
 * Click, click, ... lays a polyline (the rubber band follows the pointer); a drag measures one
 * straight leg; Enter or a double-click finishes (the result stays until the next click starts a
 * new one). Backspace drops the last point, Esc / the panel's Clear clears. Points snap to the
 * grid (cell centres and corners) unless Alt is held. Options (numbers, remembered per tool):
 * `area` (1 = close the polygon and show its area) and `interval` (map units between ticks, 0 off).
 *
 * The MeasureRenderer (render/MeasureRenderer.ts) draws the line in `overlaySlots.measure`; the
 * readout is a DOM label over the canvas (components/editor/MeasureReadout.tsx). Both compare
 * `measureState(editor).version` once per frame: nothing here wakes React per pointer move. */
import type { Editor } from '../Editor';
import { snapToGrid } from '../overlay/grid';
import { formatAreaResult, formatDistance, intervalTicks, measureArea, measureDistance } from '../overlay/measure';
import type { PointerSample, Tool } from './types';

export const MEASURE_TOOL_ID = 'measure';
/** A press that moves less than this (screen px) is a click, not a drag. */
const DRAG_PX = 5;
const DOUBLE_CLICK_MS = 350;

export interface MeasureState {
  /** Committed points, flat image px. */
  points: number[];
  /** The rubber band's end (pointer), or null. */
  hover: { x: number; y: number } | null;
  /** True once Enter / double-click finished the measurement. */
  done: boolean;
  /** Bumped on every change (hover included). */
  version: number;
  /** Bumped when the committed points change (the options panel listens to this one). */
  pointsVersion: number;
}

const states = new WeakMap<object, MeasureState>();
const listeners = new WeakMap<object, Set<() => void>>();

export function measureState(editor: object): MeasureState {
  let s = states.get(editor);
  if (!s) {
    s = { points: [], hover: null, done: false, version: 0, pointsVersion: 0 };
    states.set(editor, s);
  }
  return s;
}

/** Subscribe to committed-point changes (not hover). For the options panel (React). */
export function onMeasurePoints(editor: object, fn: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) {
    set = new Set();
    listeners.set(editor, set);
  }
  set.add(fn);
  return () => set.delete(fn);
}

function changedPoints(editor: object): void {
  const s = measureState(editor);
  s.version++;
  s.pointsVersion++;
  for (const fn of listeners.get(editor) ?? []) fn();
}

export function setMeasurePoints(editor: object, points: number[], done = false): void {
  const s = measureState(editor);
  s.points = points;
  s.done = done;
  changedPoints(editor);
}

export function clearMeasure(editor: object): void {
  const s = measureState(editor);
  if (!s.points.length && !s.hover) return;
  s.points = [];
  s.hover = null;
  s.done = false;
  changedPoints(editor);
}

function setHover(editor: object, p: { x: number; y: number } | null): void {
  const s = measureState(editor);
  if (s.hover === p || (s.hover && p && s.hover.x === p.x && s.hover.y === p.y)) return;
  s.hover = p;
  s.version++;
}

export interface MeasureOptions {
  area: boolean;
  /** Map units between ticks; 0 = none. */
  interval: number;
}

export function measureOptions(editor: Editor): MeasureOptions {
  const o = editor.toolOptions(MEASURE_TOOL_ID);
  return { area: (o.area ?? 0) >= 0.5, interval: Math.max(0, o.interval ?? 0) };
}

/** The points the measurement shows now: committed + the rubber band (unless finished). */
export function livePoints(editor: object): number[] {
  const s = measureState(editor);
  return s.hover && !s.done && s.points.length ? [...s.points, s.hover.x, s.hover.y] : s.points;
}

export interface MeasureReadout {
  /** Where the label sits (image px): the last point. */
  at: { x: number; y: number };
  distance: string;
  area: string | null;
  /** Raw numbers (automation / tests). */
  units: number;
  area2: number | null;
}

/** The readout for the current measurement, or null with fewer than 2 points. */
export function measureReadout(editor: Editor, points = livePoints(editor)): MeasureReadout | null {
  if (points.length < 4) return null;
  const doc = editor.doc;
  const opts = measureOptions(editor);
  const closed = opts.area && points.length >= 6;
  const d = measureDistance(points, doc.canvas.units, doc.canvas.grid, closed);
  const a = closed ? measureArea(points, doc.canvas.units, doc.canvas.grid) : null;
  return {
    at: { x: points[points.length - 2], y: points[points.length - 1] },
    distance: formatDistance(d, doc.mode === 'battlemap'),
    area: a ? formatAreaResult(a) : null,
    units: d.units,
    area2: a ? a.units2 : null,
  };
}

/** Interval ticks along the current measurement (flat image px). */
export function measureTicks(editor: Editor, points = livePoints(editor)): number[] {
  const o = measureOptions(editor);
  return intervalTicks(points, o.interval, editor.doc.canvas.units.perPixel, o.area);
}

function snap(editor: Editor, s: PointerSample): { x: number; y: number } {
  const g = editor.doc.canvas.grid;
  if (s.alt || g.kind === 'none' || !g.visible) return { x: s.x, y: s.y };
  // Snap within ~12 screen px only, so free points between grid features stay possible.
  const r = snapToGrid(g, s.x, s.y, 'any', 12 / Math.max(1e-6, editor.camera.zoom));
  return { x: r.x, y: r.y };
}

export function measureTool(): Tool {
  let down: { sx: number; sy: number; p: { x: number; y: number }; dragging: boolean; startIndex: number } | null = null;
  let lastClick: { time: number; sx: number; sy: number } | null = null;

  const finish = (editor: Editor) => {
    const s = measureState(editor);
    if (s.points.length < 4) return false;
    s.hover = null;
    setMeasurePoints(editor, s.points, true);
    return true;
  };

  return {
    id: MEASURE_TOOL_ID,
    label: 'Measure',
    hotkey: 'M',
    group: 'overlay',
    hint: 'Click points to measure a distance (drag for one leg); Enter or double-click finishes, Esc clears, Alt turns grid snapping off',
    cursor: 'crosshair',
    onDown(editor, s) {
      if (s.button !== 0) return;
      const st = measureState(editor);
      const p = snap(editor, s);
      // Double-click: finish (the first click of the pair already added this point).
      if (lastClick && s.time - lastClick.time < DOUBLE_CLICK_MS && Math.hypot(s.sx - lastClick.sx, s.sy - lastClick.sy) < DRAG_PX && st.points.length >= 4 && !st.done) {
        lastClick = null;
        finish(editor);
        return;
      }
      if (st.done) setMeasurePoints(editor, [], false);
      const pts = measureState(editor).points;
      down = { sx: s.sx, sy: s.sy, p, dragging: false, startIndex: pts.length };
      setMeasurePoints(editor, [...pts, p.x, p.y]);
    },
    onMove(editor, s) {
      if (!down) return;
      const p = snap(editor, s);
      if (!down.dragging && Math.hypot(s.sx - down.sx, s.sy - down.sy) >= DRAG_PX) down.dragging = true;
      if (down.dragging) setHover(editor, p);
    },
    onUp(editor, s) {
      if (!down) return;
      const d = down;
      down = null;
      if (d.dragging) {
        // A drag = one straight leg from the press to the release; it finishes the measurement
        // when it was the first leg (a quick ruler), else it just adds the leg.
        const p = snap(editor, s);
        const st = measureState(editor);
        st.hover = null;
        const pts = [...st.points, p.x, p.y];
        setMeasurePoints(editor, pts, d.startIndex === 0);
        lastClick = null;
        return;
      }
      lastClick = { time: s.time, sx: s.sx, sy: s.sy };
    },
    onHover(editor, s) {
      const st = measureState(editor);
      if (!st.points.length || st.done) return;
      setHover(editor, snap(editor, s));
    },
    onKey(editor, e) {
      const st = measureState(editor);
      if (e.key === 'Escape') {
        if (!st.points.length) return false;
        clearMeasure(editor);
        return true;
      }
      if (e.key === 'Enter') return finish(editor);
      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (!st.points.length) return false;
        setMeasurePoints(editor, st.points.slice(0, -2), false);
        return true;
      }
      return false;
    },
    onCancel(editor) {
      down = null;
      setHover(editor, null);
    },
    midDraft: (editor) => {
      const st = measureState(editor);
      return st.points.length >= 4 && !st.done;
    },
  };
}
