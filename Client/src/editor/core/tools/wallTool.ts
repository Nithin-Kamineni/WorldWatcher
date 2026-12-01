/** The battlemap wall tools (Phase 7, Plan/03 §10, Plan/06 battlemap keys - decided 2026-11-29):
 *
 *   Wall W - click-click polyline: Enter or a double-click finishes (ONE undo step "Draw wall"),
 *     Esc cancels (nothing recorded), Backspace removes the last point, clicking the first point
 *     (3+ points) closes a ROOM. A press-drag-release draws one straight segment (a wall of its
 *     own when nothing was being drawn). Points snap to wall ends, then to square corners
 *     (option "Half squares": edge midpoints too); Alt = no snap; Shift = 45 degrees from the
 *     last point. "Rectangle room" mode: drag a box -> a closed four-wall room.
 *   Edit wall points Shift+W - click a wall or door to select it; drag a vertex (snapped), click
 *     the selected wall's line to insert a vertex (keep dragging to place it - one step), drag a
 *     wall or door elsewhere to move it whole (by whole squares; Alt free). Del / X / J / arrows
 *     (Ctrl = a square) through `wallSelectionKey`.
 *   Door D - hover a wall: the ghost door one square wide, centred on the nearest edge midpoint;
 *     click places it and cuts the wall around it (ONE step). Anywhere else, drag a door.
 *     Options: starts open, secret.
 *
 * The wall being drawn and every hint are UI state (battle/wallUi.ts); the WallRenderer draws
 * them. No React, no Pixi. */
import type { Editor } from '../Editor';
import { WALL_HANDLE_PX, WALL_HIT_PX, dedupeConsecutive, hitVertex, insertVertex, moveVertex, nearestSegment, rectRoom, translatePoints } from '../battle/walls';
import { constrain45, snapDelta, snapPoint } from '../battle/snap';
import {
  DOOR_TOOL_ID,
  WALL_EDIT_TOOL_ID,
  WALL_TOOL_ID,
  addWall,
  doorAtWall,
  doorToolOptions,
  hitWallOrDoor,
  placeDoor,
  snapForWall,
  squarePx,
  wallSelectionKey,
  worldPx,
} from '../battle/wallActions';
import { selectWall, setDoorGhost, setWallHint, setWallHover, wallUi } from '../battle/wallUi';
import { ensureVectorLayer, vectorTargetLayer } from '../vector/vectorLayers';
import type { PointerSample, Tool } from './types';

export { DOOR_TOOL_ID, WALL_EDIT_TOOL_ID, WALL_TOOL_ID };

/** A second click within this many screen px of the last one is a double-click: finish. */
const DOUBLE_PX = 4;
/** Screen px a press must travel before it is a drag. */
const DRAG_PX = 4;

const isRectMode = (editor: Editor) => (editor.toolOptions(WALL_TOOL_ID).rect ?? 0) >= 0.5;

/** The snapped point for a wall vertex at the pointer, with Shift's 45 degrees from `from`. */
function wallPoint(editor: Editor, s: PointerSample, from: { x: number; y: number } | null): { x: number; y: number; to: 'wall' | 'grid' | null } {
  if (s.shift && from) {
    const c = constrain45(from.x, from.y, s.x, s.y);
    const sn = snapForWall(editor, c.x, c.y, s.alt);
    // Back onto the 45 degree line (an axis line from a grid point stays on the grid).
    const p = constrain45(from.x, from.y, sn.x, sn.y);
    return { x: p.x, y: p.y, to: sn.to };
  }
  return snapForWall(editor, s.x, s.y, s.alt);
}

function lastOf(d: readonly number[]): { x: number; y: number } | null {
  return d.length >= 2 ? { x: d[d.length - 2], y: d[d.length - 1] } : null;
}

export function clearWallDraft(editor: Editor): void {
  const u = wallUi(editor);
  setWallHint(editor, null);
  if (!u.draft.length && !u.cursor && !u.drag) return;
  u.draft = [];
  u.cursor = null;
  u.drag = null;
  u.touch();
  editor.emit(); // once per commit / cancel (the options panel shows the point count)
}

/** Finish the wall being drawn: >= 2 points become a wall (one step), selected afterwards. */
export async function commitWallDraft(editor: Editor, closed = false): Promise<void> {
  const u = wallUi(editor);
  let pts = dedupeConsecutive(u.draft);
  const had = u.draft.length > 0;
  clearWallDraft(editor);
  if (pts.length < 4) {
    if (had) editor.notify('A wall needs at least two points.', 'warning');
    return;
  }
  if (closed && pts.length >= 6) pts = [...pts, pts[0], pts[1]];
  const w = await addWall(editor, pts);
  if (w) selectWall(editor, { coll: 'walls', id: w.id });
}

export function wallTool(): Tool {
  let press: { sx: number; sy: number; x: number; y: number; startedEmpty: boolean; dragging: boolean } | null = null;
  let lastClick: { sx: number; sy: number } | null = null;

  const nearFirst = (editor: Editor, s: PointerSample) => {
    const d = wallUi(editor).draft;
    if (d.length < 6) return false;
    return Math.hypot(d[0] - s.x, d[1] - s.y) <= worldPx(editor, WALL_HANDLE_PX + 3);
  };

  return {
    id: WALL_TOOL_ID,
    label: 'Wall',
    hotkey: 'W',
    group: 'battle',
    hint: 'Click wall corners (snapped to the grid); Enter or double-click finishes, click the first point to close a room, drag for one straight wall. Shift: 45 degrees, Alt: no snap.',
    cursor: 'crosshair',
    layerKinds: ['walls'],
    modes: ['battlemap'],
    // Switches (rect, halfSquares) have their own controls (WallToolOptions.tsx); the empty spec
    // makes the page remember them across reloads.
    options: {},
    onDown(editor, s) {
      if (s.button !== 0 || press) return;
      const u = wallUi(editor);
      // The draft draws on a walls layer: make one on the first click if the floor has none.
      if (!u.draft.length && !vectorTargetLayer(editor, 'walls')) void ensureVectorLayer(editor, 'walls');
      if (!u.draft.length && u.selected) selectWall(editor, null);
      if (isRectMode(editor)) {
        const p = snapForWall(editor, s.x, s.y, s.alt);
        u.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, rect: true };
        u.touch();
        press = { sx: s.sx, sy: s.sy, x: p.x, y: p.y, startedEmpty: true, dragging: false };
        return;
      }
      if (nearFirst(editor, s)) {
        lastClick = null;
        void commitWallDraft(editor, true);
        return;
      }
      if (u.draft.length && lastClick && Math.hypot(s.sx - lastClick.sx, s.sy - lastClick.sy) <= DOUBLE_PX) {
        lastClick = null;
        void commitWallDraft(editor);
        return;
      }
      const p = wallPoint(editor, s, lastOf(u.draft));
      const startedEmpty = u.draft.length === 0;
      u.draft.push(p.x, p.y);
      u.cursor = { x: p.x, y: p.y };
      setWallHint(editor, null);
      u.touch();
      press = { sx: s.sx, sy: s.sy, x: p.x, y: p.y, startedEmpty, dragging: false };
      lastClick = { sx: s.sx, sy: s.sy };
      editor.emit(); // per click (point count)
    },
    onMove(editor, s) {
      if (!press) return;
      const u = wallUi(editor);
      if (!press.dragging) {
        if (Math.hypot(s.sx - press.sx, s.sy - press.sy) < DRAG_PX) return;
        press.dragging = true;
        lastClick = null;
      }
      if (u.drag?.rect) {
        const p = snapForWall(editor, s.x, s.y, s.alt);
        u.drag = { ...u.drag, x1: p.x, y1: p.y };
      } else {
        const p = wallPoint(editor, s, { x: press.x, y: press.y });
        u.drag = { x0: press.x, y0: press.y, x1: p.x, y1: p.y, rect: false };
        u.cursor = { x: p.x, y: p.y };
      }
      u.touch();
    },
    onUp(editor, s) {
      const p = press;
      press = null;
      if (!p) return;
      const u = wallUi(editor);
      // The release point is the drag's end (the last move may lag it).
      if (u.drag && p.dragging) {
        const e = u.drag.rect ? snapForWall(editor, s.x, s.y, s.alt) : wallPoint(editor, s, { x: p.x, y: p.y });
        u.drag = { ...u.drag, x1: e.x, y1: e.y };
      }
      const drag = u.drag;
      if (drag?.rect) {
        u.drag = null;
        u.touch();
        const room = rectRoom(drag.x0, drag.y0, drag.x1, drag.y1);
        if (room)
          void addWall(editor, room, { label: 'Draw room' }).then((w) => {
            if (w) selectWall(editor, { coll: 'walls', id: w.id });
          });
        return;
      }
      if (!p.dragging || !drag) return;
      u.drag = null;
      u.draft.push(drag.x1, drag.y1);
      u.cursor = null;
      u.touch();
      if (p.startedEmpty) void commitWallDraft(editor);
      else editor.emit();
    },
    onHover(editor, s) {
      const u = wallUi(editor);
      if (nearFirst(editor, s)) {
        u.cursor = { x: u.draft[0], y: u.draft[1] };
        setWallHint(editor, { kind: 'close', x: u.draft[0], y: u.draft[1] });
        u.touch();
        return;
      }
      const p = wallPoint(editor, s, lastOf(u.draft));
      setWallHint(editor, p.to === 'wall' ? { kind: 'snap-wall', x: p.x, y: p.y } : p.to === 'grid' ? { kind: 'snap-grid', x: p.x, y: p.y } : null);
      const c = u.cursor;
      if (!c || c.x !== p.x || c.y !== p.y) {
        u.cursor = { x: p.x, y: p.y };
        u.touch();
      }
    },
    onKey(editor, e) {
      const u = wallUi(editor);
      if (!u.draft.length) return wallSelectionKey(editor, e);
      if (e.ctrl) return false;
      if (e.key === 'Escape') {
        press = null;
        lastClick = null;
        clearWallDraft(editor);
        return true;
      }
      if (e.key === 'Enter') {
        lastClick = null;
        void commitWallDraft(editor);
        return true;
      }
      if (e.key === 'Backspace') {
        lastClick = null;
        u.draft.splice(-2, 2);
        if (!u.draft.length) clearWallDraft(editor);
        else {
          u.touch();
          editor.emit();
        }
        return true;
      }
      return false;
    },
    onCancel(editor) {
      press = null;
      lastClick = null;
      clearWallDraft(editor);
      const u = wallUi(editor);
      if (u.cursor || u.hint) {
        u.cursor = null;
        setWallHint(editor, null);
        u.touch();
      }
    },
    midDraft: (editor) => wallUi(editor).draft.length > 0,
  };
}

// ------------------------------------------------------------------------------ edit points

export function wallEditTool(): Tool {
  type Gesture =
    | { kind: 'vertex'; coll: 'walls' | 'doors'; id: string; index: number; sx: number; sy: number; moved: boolean }
    | { kind: 'move'; coll: 'walls' | 'doors'; id: string; x0: number; y0: number; sx: number; sy: number; points: number[]; moved: boolean };
  let g: Gesture | null = null;

  const end = (editor: Editor, cancel = false) => {
    const was = g;
    g = null;
    if (!was || !editor.vectorStroking) return;
    if (cancel) editor.cancelVectorStroke();
    else void editor.endVectorStroke();
  };

  return {
    id: WALL_EDIT_TOOL_ID,
    label: 'Edit walls',
    hotkey: 'Shift+W',
    group: 'battle',
    hint: 'Click a wall or door to select it; drag its points (snapped), click its line to add a point, drag it to move it. Del, X split, J join, arrows nudge (Ctrl: a square). Right-click for more.',
    cursor: 'default',
    layerKinds: ['walls'],
    modes: ['battlemap'],
    onDown(editor, s) {
      if (s.button !== 0 || g) return;
      const u = wallUi(editor);
      const sel = u.selected;
      const hitTol = worldPx(editor, WALL_HANDLE_PX + 1);
      // 1. A vertex of the selected item.
      if (sel) {
        const it = editor.vectorItem(sel.coll, sel.id);
        const vi = it ? hitVertex(it.points, s.x, s.y, hitTol) : -1;
        if (it && vi >= 0) {
          selectWall(editor, sel, vi);
          if (editor.beginVectorStroke(sel.coll, it.layer, sel.coll === 'doors' ? 'Move door end' : 'Move wall point')) g = { kind: 'vertex', coll: sel.coll, id: sel.id, index: vi, sx: s.sx, sy: s.sy, moved: false };
          return;
        }
      }
      const hit = hitWallOrDoor(editor, s.x, s.y, worldPx(editor, WALL_HIT_PX));
      if (!hit) {
        if (sel) selectWall(editor, null);
        return;
      }
      // 2. The selected wall's line: insert a vertex there and drag it (one step).
      if (sel && hit.coll === 'walls' && sel.coll === 'walls' && hit.item.id === sel.id && !s.alt) {
        const near = nearestSegment(hit.item.points, s.x, s.y);
        if (near && editor.beginVectorStroke('walls', hit.item.layer, 'Insert wall point')) {
          const sn = snapForWall(editor, near.x, near.y, true);
          const pts = insertVertex(hit.item.points, near.seg, sn.x, sn.y);
          editor.vectorStrokeAdd({ put: [{ ...hit.item, points: pts }], remove: [] });
          selectWall(editor, sel, near.seg + 1);
          g = { kind: 'vertex', coll: 'walls', id: sel.id, index: near.seg + 1, sx: s.sx, sy: s.sy, moved: true };
          return;
        }
      }
      // 3. Select it; a drag moves it whole.
      if (hit.item.layer !== editor.activeLayerId) editor.setActiveLayer(hit.item.layer);
      selectWall(editor, { coll: hit.coll, id: hit.item.id });
      g = { kind: 'move', coll: hit.coll, id: hit.item.id, x0: s.x, y0: s.y, sx: s.sx, sy: s.sy, points: hit.item.points.slice(), moved: false };
    },
    onMove(editor, s) {
      if (!g) return;
      if (!g.moved && Math.hypot(s.sx - g.sx, s.sy - g.sy) < 3) return;
      const it = editor.vectorItem(g.coll, g.id);
      if (!it) return;
      if (g.kind === 'vertex') {
        g.moved = true;
        const sn = snapForWall(editor, s.x, s.y, s.alt, { exclude: g.id, target: g.coll === 'doors' ? 'edge' : undefined });
        setWallHint(editor, sn.to === 'wall' ? { kind: 'snap-wall', x: sn.x, y: sn.y } : null);
        editor.vectorStrokeAdd({ put: [{ ...it, points: moveVertex(it.points, g.index, sn.x, sn.y) }], remove: [] });
        return;
      }
      if (!g.moved) {
        if (!editor.beginVectorStroke(g.coll, it.layer, g.coll === 'doors' ? 'Move door' : 'Move wall')) {
          g = null;
          return;
        }
        g.moved = true;
      }
      const raw = { dx: s.x - g.x0, dy: s.y - g.y0 };
      const d = s.alt ? raw : snapDelta(raw.dx, raw.dy, editor.doc.canvas.grid);
      editor.vectorStrokeAdd({ put: [{ ...it, points: translatePoints(g.points, d.dx, d.dy) }], remove: [] });
    },
    onUp(editor) {
      setWallHint(editor, null);
      end(editor);
    },
    onHover(editor, s) {
      const u = wallUi(editor);
      const sel = u.selected;
      if (sel) {
        const it = editor.vectorItem(sel.coll, sel.id);
        const vi = it ? hitVertex(it.points, s.x, s.y, worldPx(editor, WALL_HANDLE_PX + 1)) : -1;
        if (vi >= 0) {
          setWallHover(editor, sel, vi);
          setWallHint(editor, null);
          return;
        }
      }
      const hit = hitWallOrDoor(editor, s.x, s.y, worldPx(editor, WALL_HIT_PX));
      setWallHover(editor, hit ? { coll: hit.coll, id: hit.item.id } : null);
      if (hit && sel && hit.item.id === sel.id && hit.coll === 'walls') {
        const near = nearestSegment(hit.item.points, s.x, s.y);
        setWallHint(editor, near ? { kind: 'insert', x: near.x, y: near.y } : null);
      } else setWallHint(editor, null);
    },
    onKey(editor, e) {
      if (e.key === 'Escape' && g) {
        end(editor, true);
        return true;
      }
      return wallSelectionKey(editor, e);
    },
    onCancel(editor) {
      end(editor);
      setWallHint(editor, null);
      setWallHover(editor, null);
    },
  };
}

// ------------------------------------------------------------------------------ door

export function doorTool(): Tool {
  let press: { sx: number; sy: number; x: number; y: number; onWall: number[] | null; dragging: boolean } | null = null;

  const freePoint = (editor: Editor, s: PointerSample, from: { x: number; y: number } | null) => {
    let x = s.x;
    let y = s.y;
    if (s.shift && from) ({ x, y } = constrain45(from.x, from.y, x, y));
    if (!s.alt) {
      const r = snapPoint(x, y, editor.doc.canvas.grid, 'edge');
      x = r.x;
      y = r.y;
    }
    return { x, y };
  };

  return {
    id: DOOR_TOOL_ID,
    label: 'Door',
    hotkey: 'D',
    group: 'battle',
    hint: 'Click a wall to put a door one square wide in it (the wall opens around it); drag anywhere for a door of any size. Alt: no snap.',
    cursor: 'crosshair',
    layerKinds: ['walls'],
    modes: ['battlemap'],
    // open / secret switches: WallToolOptions.tsx.
    options: {},
    onDown(editor, s) {
      if (s.button !== 0 || press) return;
      const onWall = doorAtWall(editor, s.x, s.y, worldPx(editor, WALL_HIT_PX + 4), !s.alt);
      const p = freePoint(editor, s, null);
      press = { sx: s.sx, sy: s.sy, x: p.x, y: p.y, onWall, dragging: false };
    },
    onMove(editor, s) {
      if (!press) return;
      if (!press.dragging) {
        if (Math.hypot(s.sx - press.sx, s.sy - press.sy) < DRAG_PX) return;
        press.dragging = true;
      }
      const p = freePoint(editor, s, press);
      setDoorGhost(editor, [press.x, press.y, p.x, p.y]);
    },
    onUp(editor) {
      const p = press;
      press = null;
      if (!p) return;
      const u = wallUi(editor);
      const pts = p.dragging ? u.doorGhost : p.onWall;
      setDoorGhost(editor, null);
      if (!pts) {
        if (!p.dragging) editor.notify('Click on a wall to put a door in it, or drag to draw one.', 'info');
        return;
      }
      if (Math.hypot(pts[2] - pts[0], pts[3] - pts[1]) < squarePx(editor) / 8) return;
      void placeDoor(editor, pts, doorToolOptions(editor)).then((d) => {
        if (d) selectWall(editor, { coll: 'doors', id: d.id });
      });
    },
    onHover(editor, s) {
      const ghost = doorAtWall(editor, s.x, s.y, worldPx(editor, WALL_HIT_PX + 4), !s.alt);
      setDoorGhost(editor, ghost);
      const hit = ghost ? null : hitWallOrDoor(editor, s.x, s.y, worldPx(editor, WALL_HIT_PX), 'doors');
      setWallHover(editor, hit ? { coll: 'doors', id: hit.item.id } : null);
    },
    onLeave(editor) {
      if (press) return;
      setDoorGhost(editor, null);
      setWallHover(editor, null);
    },
    onKey(editor, e) {
      return wallSelectionKey(editor, e);
    },
    onCancel(editor) {
      press = null;
      setDoorGhost(editor, null);
      setWallHover(editor, null);
    },
  };
}

export function registerWallTools(editor: Editor): void {
  editor.registerTool(wallTool());
  editor.registerTool(wallEditTool());
  editor.registerTool(doorTool());
  // The switches are options too (0/1); registerTool seeds only sliders.
  for (const [id, keys] of [
    [WALL_TOOL_ID, ['rect', 'halfSquares']],
    [DOOR_TOOL_ID, ['open', 'secret']],
  ] as const) {
    const o = editor.toolOptions(id);
    const seed: Record<string, number> = {};
    for (const k of keys) if (o[k] === undefined) seed[k] = 0;
    if (Object.keys(seed).length) editor.setToolOptions(id, seed);
  }
}

/** The battlemap tools on the rail (Phase 7). */
export const WALL_TOOL_ORDER: string[] = [WALL_TOOL_ID, WALL_EDIT_TOOL_ID, DOOR_TOOL_ID];
