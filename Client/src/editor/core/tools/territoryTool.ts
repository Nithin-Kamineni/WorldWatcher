/** The territory tool Y (Phase 5, Plan/03 §7, Wonderdraft's Regions tool; Plan/06 §2).
 *
 * Drawing: click to add points - a ghost (the RegionRenderer draws the draft exactly like a real
 * territory) follows the cursor. Hold Shift to snap a point to the coast (the distance field's
 * zero contour, vector/coastSnap.ts); between two consecutive snapped points the edge FOLLOWS the
 * coastline instead of cutting across. Alt switches snapping off (U11). Enter, a double-click or a
 * click on the first point finishes ("Draw territory", one undo step); Esc cancels; Backspace
 * removes the last point.
 *
 * Editing: the new territory is selected (its area shows in the panel). Ctrl+click selects the
 * territory under the cursor (empty space deselects). With one selected: drag a point to move it
 * (Shift snaps; one undo step per drag, Esc puts it back), Alt+click its edge to insert a point
 * (and drag it), Alt+click a point to delete it, Delete removes the point under the cursor or else
 * the whole territory, [ / ] send backward / bring forward. A plain click elsewhere starts a new
 * territory. Options (remembered, U5): colour, border width, border style, inner opacity,
 * smoothing, sort order; changing one with a territory selected changes it (one step each).
 *
 * Never touches Pixi or React; pointer moves write only the draft / overlay (S1). */
import type { Editor } from '../Editor';
import { BORDER_STYLES, type RegionItem } from '../document/vector';
import { coastIfReady, loadCoast } from '../vector/coastProvider';
import { expandCoastEdges, snapToCoast, type CoastSnap } from '../vector/coastSnap';
import { setRegionDraft } from '../vector/drafts';
import { hitControlPoint } from '../vector/pathEdit';
import { polygonArea } from '../vector/polygon';
import {
  TERRITORY_DEFAULTS,
  TERRITORY_TOOL_ID,
  addTerritory,
  deleteTerritory,
  hitTerritory,
  makeTerritory,
  moveTerritory,
  numOf,
  selectTerritory,
  selectedTerritory,
  territoryStyle,
  updateTerritory,
} from '../vector/regionActions';
import { setTerritoryOverlay } from '../vector/territoryOverlay';
import type { PointerSample, Tool } from './types';

export { TERRITORY_TOOL_ID };

/** Screen px within which Shift snaps to the coast. */
export const COAST_SNAP_PX = 24;
/** Screen px for grabbing a handle / closing on the first point. */
const HANDLE_PX = 9;
const DOUBLE_CLICK_MS = 400;
const DOUBLE_CLICK_PX = 6;

interface Click {
  x: number;
  y: number;
  snap: CoastSnap | null;
  /** Placed with Shift before the coastline was ready: snapped when it arrives (within `radius`). */
  wantSnap?: { x: number; y: number; radius: number };
}

interface DragState {
  id: string;
  index: number;
  base: RegionItem;
}

interface State {
  clicks: Click[];
  hover: Click | null;
  lastDown: { time: number; sx: number; sy: number } | null;
  drag: DragState | null;
  /** Handle of the selected territory under the cursor (Delete removes it), or -1. */
  hot: number;
  /** Name for the next territory (the panel's name field with nothing selected). */
  nextName: string;
  lastHover: PointerSample | null;
}

const states = new WeakMap<object, State>();

export function territoryState(editor: object): State {
  let s = states.get(editor);
  if (!s) {
    s = { clicks: [], hover: null, lastDown: null, drag: null, hot: -1, nextName: '', lastHover: null };
    states.set(editor, s);
  }
  return s;
}

export function isDrawingTerritory(editor: object): boolean {
  return territoryState(editor).clicks.length > 0;
}

export function setNextTerritoryName(editor: Editor, name: string): void {
  territoryState(editor).nextName = name;
  editor.emit();
}

const flat = (cs: readonly Click[]) => cs.flatMap((c) => [c.x, c.y]);

/** The polygon the clicks (plus the hover point) make, coast edges expanded. */
export function territoryDraftPoints(editor: Editor, withHover = true): number[] {
  const st = territoryState(editor);
  const list = withHover && st.hover ? [...st.clicks, st.hover] : st.clicks;
  return expandCoastEdges(coastIfReady(editor), flat(list), list.map((c) => c.snap), true);
}

/** Snap (x, y) to the coast when Shift is held and Alt isn't. Starts loading the coastline (GPU
 * readback, once per land version) if it isn't ready; meanwhile the point stays where it is. */
function place(editor: Editor, s: { x: number; y: number; shift: boolean; alt: boolean }): Click {
  if (!s.shift || s.alt) return { x: s.x, y: s.y, snap: null };
  const radius = COAST_SNAP_PX / editor.camera.zoom;
  const cc = coastIfReady(editor);
  if (!cc) {
    requestCoast(editor);
    return { x: s.x, y: s.y, snap: null, wantSnap: { x: s.x, y: s.y, radius } };
  }
  const sn = snapToCoast(cc, s.x, s.y, radius);
  return sn ? { x: sn.x, y: sn.y, snap: sn } : { x: s.x, y: s.y, snap: null };
}

function requestCoast(editor: Editor): void {
  void loadCoast(editor).then((cc) => {
    if (!cc) return;
    const st = territoryState(editor);
    let changed = false;
    for (const c of st.clicks) {
      if (!c.wantSnap) continue;
      const sn = snapToCoast(cc, c.wantSnap.x, c.wantSnap.y, c.wantSnap.radius);
      if (sn) {
        c.x = sn.x;
        c.y = sn.y;
        c.snap = sn;
        changed = true;
      }
      delete c.wantSnap;
    }
    if (st.lastHover && st.clicks.length) st.hover = place(editor, st.lastHover);
    refresh(editor);
    if (changed) editor.emit();
  });
}

/** Push the draft and the overlay for the current state. */
function refresh(editor: Editor): void {
  const st = territoryState(editor);
  const style = territoryStyle(editor.toolOptions(TERRITORY_TOOL_ID));
  const sel = selectedTerritory(editor);
  if (st.clicks.length) {
    const pts = territoryDraftPoints(editor, true);
    setRegionDraft(editor, pts.length >= 4 ? makeTerritory('__draft', pts, style, undefined, '__draft') : null);
    const committed = territoryDraftPoints(editor, false);
    setTerritoryOverlay(editor, {
      handles: flat(st.clicks),
      snapped: st.clicks.map((c) => (c.snap ? 1 : 0)),
      hot: -1,
      outlineId: null,
      snapAt: st.hover?.snap ? { x: st.hover.x, y: st.hover.y } : null,
      draftArea: committed.length >= 6 ? polygonArea(committed) : 0,
    });
    return;
  }
  setRegionDraft(editor, null);
  setTerritoryOverlay(editor, {
    // The renderer draws the selected territory's handles from its live points (undo, automation).
    handles: [],
    snapped: [],
    hot: sel ? st.hot : -1,
    outlineId: sel?.id ?? null,
    snapAt: st.hover?.snap ? { x: st.hover.x, y: st.hover.y } : null,
    draftArea: 0,
  });
}

/** Drop the draft (Esc). */
export function cancelTerritory(editor: Editor): void {
  const st = territoryState(editor);
  st.clicks = [];
  st.hover = null;
  st.lastDown = null;
  refresh(editor);
  editor.emit();
}

/** Finish the draft as a territory (one undo step) and select it. Null when < 3 points. */
export async function finishTerritory(editor: Editor): Promise<RegionItem | null> {
  const st = territoryState(editor);
  if (st.clicks.length < 3) {
    if (st.clicks.length) editor.notify('A territory needs at least 3 points.', 'warning');
    return null;
  }
  if (st.clicks.some((c) => c.wantSnap)) await loadCoast(editor).then(() => undefined);
  const pts = territoryDraftPoints(editor, false);
  const name = st.nextName.trim();
  st.clicks = [];
  st.hover = null;
  st.lastDown = null;
  st.nextName = '';
  refresh(editor);
  const item = await addTerritory(editor, pts, territoryStyle(editor.toolOptions(TERRITORY_TOOL_ID)), { name: name || undefined });
  if (item) selectTerritory(editor, item.id);
  refresh(editor);
  editor.emit();
  return item;
}

function removeLastPoint(editor: Editor): void {
  const st = territoryState(editor);
  st.clicks.pop();
  if (!st.clicks.length) st.hover = null;
  refresh(editor);
  editor.emit();
}

/** Nearest control-polygon edge of `pts` (closed) to (x, y) within tol: insert after index `seg`. */
function nearestEdge(pts: readonly number[], x: number, y: number, tol: number): { seg: number; x: number; y: number } | null {
  const n = pts.length >> 1;
  let best: { seg: number; x: number; y: number } | null = null;
  let bd = tol;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = pts[2 * i], ay = pts[2 * i + 1];
    const dx = pts[2 * j] - ax, dy = pts[2 * j + 1] - ay;
    const l2 = dx * dx + dy * dy;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    const px = ax + u * dx, py = ay + u * dy;
    const d = Math.hypot(px - x, py - y);
    if (d <= bd) {
      bd = d;
      best = { seg: i, x: px, y: py };
    }
  }
  return best;
}

function withPoint(item: RegionItem, index: number, x: number, y: number): RegionItem {
  const pts = item.points.slice();
  pts[2 * index] = x;
  pts[2 * index + 1] = y;
  return { ...item, points: pts };
}

/** Delete control point `index` of a territory (one undo step); a territory keeps 3 points. */
export async function deleteTerritoryPoint(editor: Editor, id: string, index: number): Promise<boolean> {
  const item = editor.vectorItem('regions', id);
  if (!item) return false;
  if (item.points.length <= 6) {
    editor.notify('A territory keeps at least 3 points - delete the territory instead.', 'warning');
    return false;
  }
  const pts = item.points.slice();
  pts.splice(2 * index, 2);
  return !!(await updateTerritory(editor, id, { points: pts }, 'Delete territory point'));
}

function endDrag(editor: Editor, cancel: boolean): void {
  const st = territoryState(editor);
  if (!st.drag) return;
  st.drag = null;
  if (cancel) editor.cancelVectorStroke();
  else void editor.endVectorStroke();
  refresh(editor);
  editor.emit();
}

export function territoryTool(): Tool {
  return {
    id: TERRITORY_TOOL_ID,
    label: 'Territory',
    hotkey: 'Y',
    group: 'regions',
    hint: 'Click points to outline a territory (Shift snaps to the coast, Alt turns snapping off); Enter, double-click or the first point finishes, Backspace removes a point, Esc cancels. Ctrl+click selects one',
    cursor: 'crosshair',
    layerKinds: ['regions'],
    options: {
      extra: [
        { key: 'colour', label: 'Colour', min: 0, max: 0xffffff, step: 1, default: numOf(TERRITORY_DEFAULTS.colour) },
        { key: 'borderWidth', label: 'Border width', min: 0, max: 64, step: 1, default: TERRITORY_DEFAULTS.borderWidth },
        { key: 'borderStyle', label: 'Border style', min: 0, max: BORDER_STYLES.length - 1, step: 1, default: BORDER_STYLES.indexOf(TERRITORY_DEFAULTS.borderStyle) },
        { key: 'innerOpacity', label: 'Inner opacity', min: 0, max: 1, step: 0.05, default: TERRITORY_DEFAULTS.innerOpacity },
        { key: 'smoothing', label: 'Smoothing', min: 0, max: 1, step: 0.05, default: TERRITORY_DEFAULTS.smoothing },
        { key: 'sort', label: 'Sort order', min: -50, max: 50, step: 1, default: TERRITORY_DEFAULTS.sort },
      ],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const st = territoryState(editor);
      const zoom = editor.camera.zoom;
      const tol = HANDLE_PX / zoom;
      if (st.clicks.length) {
        const last = st.lastDown;
        st.lastDown = { time: s.time, sx: s.sx, sy: s.sy };
        if (last && s.time - last.time < DOUBLE_CLICK_MS && Math.hypot(s.sx - last.sx, s.sy - last.sy) < DOUBLE_CLICK_PX) {
          void finishTerritory(editor);
          return;
        }
        const first = st.clicks[0];
        if (st.clicks.length >= 3 && Math.hypot(first.x - s.x, first.y - s.y) <= tol) {
          void finishTerritory(editor);
          return;
        }
        st.clicks.push(place(editor, s));
        st.hover = null;
        refresh(editor);
        editor.emit();
        return;
      }
      if (s.ctrl) {
        const hit = hitTerritory(editor, s.x, s.y, tol);
        selectTerritory(editor, hit?.id ?? null);
        st.hot = -1;
        if (hit && hit.layer !== editor.activeLayerId) editor.setActiveLayer(hit.layer);
        refresh(editor);
        return;
      }
      const sel = selectedTerritory(editor);
      if (sel) {
        const hi = hitControlPoint(sel.points, s.x, s.y, tol);
        if (hi >= 0 && s.alt) {
          void deleteTerritoryPoint(editor, sel.id, hi).then(() => refresh(editor));
          return;
        }
        let drag: DragState | null = null;
        if (hi >= 0) drag = { id: sel.id, index: hi, base: sel };
        else if (s.alt) {
          const e = nearestEdge(sel.points, s.x, s.y, tol);
          if (e) {
            const pts = sel.points.slice();
            pts.splice(2 * (e.seg + 1), 0, e.x, e.y);
            drag = { id: sel.id, index: e.seg + 1, base: { ...sel, points: pts } };
          }
        }
        if (drag) {
          if (!editor.beginVectorStroke('regions', sel.layer, drag.base === sel ? 'Move territory point' : 'Add territory point')) return;
          st.drag = drag;
          st.hot = drag.index;
          editor.vectorStrokeAdd({ put: [drag.base], remove: [] });
          refresh(editor);
          return;
        }
        selectTerritory(editor, null);
        st.hot = -1;
      }
      st.lastDown = { time: s.time, sx: s.sx, sy: s.sy };
      st.clicks = [place(editor, s)];
      st.hover = null;
      refresh(editor);
      editor.emit();
    },
    onMove(editor, s) {
      const st = territoryState(editor);
      if (!st.drag) return;
      const p = place(editor, s);
      editor.vectorStrokeAdd({ put: [withPoint(st.drag.base, st.drag.index, p.x, p.y)], remove: [] });
      st.hover = p;
      refresh(editor);
    },
    onUp(editor) {
      if (territoryState(editor).drag) endDrag(editor, false);
    },
    onHover(editor, s) {
      const st = territoryState(editor);
      st.lastHover = s;
      if (st.clicks.length) {
        st.hover = place(editor, s);
        refresh(editor);
        return;
      }
      const sel = selectedTerritory(editor);
      const hot = sel ? hitControlPoint(sel.points, s.x, s.y, HANDLE_PX / editor.camera.zoom) : -1;
      const p = s.shift && !s.alt ? place(editor, s) : null;
      const snapChanged = !!p?.snap !== !!st.hover?.snap || (p?.snap && st.hover && (p.x !== st.hover.x || p.y !== st.hover.y));
      st.hover = p;
      if (hot !== st.hot || snapChanged) {
        st.hot = hot;
        refresh(editor);
      }
    },
    onKey(editor, e) {
      if (e.ctrl) return false;
      const st = territoryState(editor);
      if (st.drag) {
        if (e.key === 'Escape') {
          endDrag(editor, true);
          return true;
        }
        return false;
      }
      if (st.clicks.length) {
        if (e.key === 'Enter') {
          void finishTerritory(editor);
          return true;
        }
        if (e.key === 'Escape') {
          cancelTerritory(editor);
          return true;
        }
        if (e.key === 'Backspace') {
          removeLastPoint(editor);
          return true;
        }
        return false;
      }
      const sel = selectedTerritory(editor);
      if (!sel) return false;
      if (e.key === 'Escape') {
        selectTerritory(editor, null);
        st.hot = -1;
        refresh(editor);
        return true;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (st.hot >= 0) void deleteTerritoryPoint(editor, sel.id, st.hot).then(() => refresh(editor));
        else void deleteTerritory(editor, sel.id).then(() => refresh(editor));
        st.hot = -1;
        return true;
      }
      if (e.key === ']' || e.key === '[') {
        void moveTerritory(editor, sel.id, e.key === ']' ? 'forward' : 'backward');
        return true;
      }
      return false;
    },
    onCancel(editor) {
      const st = territoryState(editor);
      if (st.drag) endDrag(editor, false);
      st.clicks = [];
      st.hover = null;
      st.lastDown = null;
      st.hot = -1;
      setRegionDraft(editor, null);
      setTerritoryOverlay(editor, { handles: [], snapped: [], hot: -1, outlineId: null, snapAt: null, draftArea: 0 });
    },
  };
}

/** Re-show the selection overlay (after a selection change from the menu / panel / automation). */
export function refreshTerritoryOverlay(editor: Editor): void {
  if (editor.activeToolId === TERRITORY_TOOL_ID) refresh(editor);
  else setTerritoryOverlay(editor, { handles: [], snapped: [], hot: -1, outlineId: selectedTerritory(editor)?.id ?? null, snapAt: null, draftArea: 0 });
}
