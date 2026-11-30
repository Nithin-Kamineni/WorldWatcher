/** The select/transform tool (V, Plan/06 §2; Plan/03 §6): click, marquee and lasso selection of
 * placed objects, and a gizmo to move, rotate and scale them.
 *
 * - Click an object: select it (its whole group). Shift adds, Ctrl toggles. Drag it: move the
 *   selection. Drag on empty space: marquee (Shift adds, Ctrl toggles); Alt-drag (or the Lasso
 *   option): freehand lasso. An object counts when its rect's centre is inside.
 * - Gizmo: corner handles scale uniformly about the opposite corner, the top handle rotates about
 *   the box centre. Shift constrains (move: one axis; rotate: 15°; scale: 10% steps); Alt turns
 *   grid snapping off (U11; moves snap to half grid cells when the map has a grid).
 * - Every drag applies LIVE through an object stroke and seals as ONE undo step ("Move 100
 *   objects"). Pointer samples are coalesced to one apply per animation frame, computed from the
 *   drag's starting snapshot (never cumulatively), so 1,000 selected stamps stay smooth.
 * - Keys (onKey, only while this tool is active): Del delete, arrows nudge (Shift 10, Ctrl a grid
 *   cell), Ctrl+A/C/X/V/D, Ctrl+G group / Ctrl+Shift+G ungroup (only with a selection - else the
 *   page's Ctrl+G opens the landmass wizard), ] [ forward/backward, Shift+] / Shift+[ (or PgUp /
 *   PgDn) to front/back, Shift+H / Shift+V flip, , . rotate 15° (Shift 90°), Esc deselect.
 *
 * Selection is per stamps layer (objectSelection.ts). With the "All layers" option a click picks
 * the topmost object of any visible stamps layer and makes that layer active. No React. */
import type { Editor } from '../Editor';
import type { PlacedObject } from '../document/objects';
import type { AABB, Pt } from '../objects/geometry';
import {
  SELECT_TOOL_ID,
  copySelection,
  deleteSelection,
  duplicateSelection,
  gridNudgeDelta,
  groupSelection,
  hitObject,
  nudgeSelection,
  nudgeStep,
  objectClipboard,
  objectsInPolygon,
  objectsInRect,
  orderSelection,
  pasteClipboard,
  pickLayer,
  selectAll,
  selectionBox,
  transformSelection,
  ungroupSelection,
} from '../objects/objectActions';
import { clearObjectSelection, objectSelection, selectedObjects, selectObjects } from '../objects/objectSelection';
import { boxCentre, clampScaleFactor, moveObjects, rotateObjects, scaleObjects, snapAngle } from '../objects/transform';
import { gridActive, snapToGrid } from '../overlay/grid';
import type { PointerSample, Tool } from './types';
import { pickBattleItem } from '../battle/battlePick';
import { LIGHT_TOOL_ID, selectLight, selectedLight } from '../battle/lightActions';
import { wallSelectionKey } from '../battle/wallActions';
import { selectWall, wallUi } from '../battle/wallUi';

export { SELECT_TOOL_ID };

/** Screen px a press must travel before it becomes a drag. */
const DRAG_PX = 3;
/** Handle hit radius / rotate handle stand-off, screen px (the overlay draws them the same). */
export const HANDLE_PX = 7;
export const ROTATE_HANDLE_PX = 26;
/** The box is drawn this far outside the selection, screen px. */
export const GIZMO_PAD_PX = 4;

export type HandleId = 'nw' | 'ne' | 'se' | 'sw' | 'rot';

export interface GizmoLayout {
  /** Screen px. */
  corners: Record<'nw' | 'ne' | 'se' | 'sw', Pt>;
  rot: Pt;
  topMid: Pt;
}

/** Where the gizmo's handles are on screen for a selection box (image px). */
export function gizmoLayout(editor: Editor, box: AABB): GizmoLayout {
  const c = editor.camera;
  const x0 = box.minX * c.zoom + c.x - GIZMO_PAD_PX;
  const y0 = box.minY * c.zoom + c.y - GIZMO_PAD_PX;
  const x1 = box.maxX * c.zoom + c.x + GIZMO_PAD_PX;
  const y1 = box.maxY * c.zoom + c.y + GIZMO_PAD_PX;
  const mx = (x0 + x1) / 2;
  return { corners: { nw: { x: x0, y: y0 }, ne: { x: x1, y: y0 }, se: { x: x1, y: y1 }, sw: { x: x0, y: y1 } }, rot: { x: mx, y: y0 - ROTATE_HANDLE_PX }, topMid: { x: mx, y: y0 } };
}

export function hitHandle(editor: Editor, box: AABB, sx: number, sy: number): HandleId | null {
  const g = gizmoLayout(editor, box);
  const near = (p: Pt) => Math.hypot(p.x - sx, p.y - sy) <= HANDLE_PX + 2;
  if (near(g.rot)) return 'rot';
  for (const k of ['nw', 'ne', 'se', 'sw'] as const) if (near(g.corners[k])) return k;
  return null;
}

const OPPOSITE: Record<'nw' | 'ne' | 'se' | 'sw', 'nw' | 'ne' | 'se' | 'sw'> = { nw: 'se', ne: 'sw', se: 'nw', sw: 'ne' };
const cornerOf = (b: AABB, k: 'nw' | 'ne' | 'se' | 'sw'): Pt => ({ x: k === 'nw' || k === 'sw' ? b.minX : b.maxX, y: k === 'nw' || k === 'ne' ? b.minY : b.maxY });

type SelectMode = 'replace' | 'add' | 'toggle';

type Drag =
  | { kind: 'press'; start: PointerSample; layerId: string; clicked: PlacedObject; wasSelected: boolean; mod: boolean }
  | { kind: 'move'; start: PointerSample; layerId: string; originals: PlacedObject[]; grabbed: PlacedObject; box: AABB }
  | { kind: 'rotate'; start: PointerSample; layerId: string; originals: PlacedObject[]; box: AABB; pivot: Pt }
  | { kind: 'scale'; start: PointerSample; layerId: string; originals: PlacedObject[]; box: AABB; pivot: Pt; handle: Pt }
  | { kind: 'marquee'; start: PointerSample; layerId: string; mode: SelectMode }
  | { kind: 'lasso'; start: PointerSample; layerId: string; mode: SelectMode; points: Pt[]; last: Pt };

const plural = (n: number) => `${n} object${n === 1 ? '' : 's'}`;

/** Drop a V-picked wall / door / light selection (a click on empty space or a stamp). */
function clearBattleSelection(editor: Editor): void {
  if (editor.doc.mode !== 'battlemap') return;
  if (wallUi(editor).selected) selectWall(editor, null);
  if (selectedLight(editor)) selectLight(editor, null);
}

export function selectTool(): Tool {
  let drag: Drag | null = null;
  /** ED7a 1: the light / wall-edit tool handling the current press (picked by pickBattleItem). */
  let delegate: Tool | null = null;
  let pending: PointerSample | null = null;
  let frame: number | null = null;

  const raf = (cb: () => void): number | null => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), null));

  const options = (editor: Editor) => {
    const o = editor.toolOptions(SELECT_TOOL_ID);
    return { lasso: (o.lasso ?? 0) >= 0.5, allLayers: (o.allLayers ?? 0) >= 0.5 };
  };

  /** Apply the latest pointer sample to the drag (once per frame). */
  const apply = (editor: Editor) => {
    frame = null;
    const s = pending;
    pending = null;
    if (!s || !drag) return;
    const sel = objectSelection(editor);
    if (drag.kind === 'move') {
      let dx = s.x - drag.start.x;
      let dy = s.y - drag.start.y;
      if (s.shift) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const grid = editor.doc.canvas.grid;
      if (!s.alt && gridActive(grid)) {
        // Snap the grabbed object's anchor to the grid: half cells on squares (centres and
        // lines), centres and corners on hexes (overlay/grid.ts).
        const g = drag.grabbed;
        const p = snapToGrid(grid, g.x + dx, g.y + dy, 'any');
        if (!s.shift || dx !== 0) dx = p.x - g.x;
        if (!s.shift || dy !== 0) dy = p.y - g.y;
      }
      editor.objectStrokeAdd({ put: moveObjects(drag.originals, dx, dy), remove: [] });
      sel.gizmo = { kind: 'move', box: drag.box, pivot: boxCentre(drag.box), angle: 0, scale: 1, dx, dy };
    } else if (drag.kind === 'rotate') {
      const p = drag.pivot;
      let a = Math.atan2(s.y - p.y, s.x - p.x) - Math.atan2(drag.start.y - p.y, drag.start.x - p.x);
      if (s.shift) a = snapAngle(a, 15);
      editor.objectStrokeAdd({ put: rotateObjects(drag.originals, a, p), remove: [] });
      sel.gizmo = { kind: 'rotate', box: drag.box, pivot: p, angle: a, scale: 1, dx: 0, dy: 0 };
    } else if (drag.kind === 'scale') {
      const p = drag.pivot;
      const hx = drag.handle.x - p.x;
      const hy = drag.handle.y - p.y;
      const len2 = hx * hx + hy * hy || 1;
      let k = ((s.x - p.x) * hx + (s.y - p.y) * hy) / len2;
      if (s.shift) k = Math.max(0.1, Math.round(k * 10) / 10);
      k = clampScaleFactor(drag.originals, k);
      editor.objectStrokeAdd({ put: scaleObjects(drag.originals, k, p), remove: [] });
      sel.gizmo = { kind: 'scale', box: drag.box, pivot: p, angle: 0, scale: k, dx: 0, dy: 0 };
    } else if (drag.kind === 'marquee') {
      sel.marquee = { x0: drag.start.x, y0: drag.start.y, x1: s.x, y1: s.y };
    } else if (drag.kind === 'lasso') {
      const z = editor.camera.zoom || 1;
      if (Math.hypot(s.x - drag.last.x, s.y - drag.last.y) * z >= 2) {
        drag.points.push({ x: s.x, y: s.y });
        drag.last = { x: s.x, y: s.y };
      }
      sel.lasso = drag.points;
    }
    sel.touch();
  };

  const flush = (editor: Editor) => {
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = null;
    if (pending) apply(editor);
  };

  const startTransform = (editor: Editor, kind: 'move' | 'rotate' | 'scale', s: PointerSample, extra: { handle?: 'nw' | 'ne' | 'se' | 'sw'; grabbed?: PlacedObject }): boolean => {
    const sel = objectSelection(editor);
    const originals = selectedObjects(editor);
    const box = selectionBox(editor);
    if (!sel.layerId || !originals.length || !box) return false;
    const verb = kind === 'move' ? 'Move' : kind === 'rotate' ? 'Rotate' : 'Scale';
    if (!editor.beginObjectStroke(sel.layerId, `${verb} ${plural(originals.length)}`)) return false;
    if (kind === 'move') drag = { kind, start: s, layerId: sel.layerId, originals, grabbed: extra.grabbed ?? originals[0], box };
    else if (kind === 'rotate') drag = { kind, start: s, layerId: sel.layerId, originals, box, pivot: boxCentre(box) };
    else {
      const h = extra.handle ?? 'se';
      drag = { kind, start: s, layerId: sel.layerId, originals, box, pivot: cornerOf(box, OPPOSITE[h]), handle: cornerOf(box, h) };
    }
    return true;
  };

  const finish = (editor: Editor, s: PointerSample | null) => {
    flush(editor);
    const d = drag;
    drag = null;
    if (!d) return;
    const sel = objectSelection(editor);
    if (d.kind === 'move' || d.kind === 'rotate' || d.kind === 'scale') {
      sel.gizmo = null;
      sel.touch();
      void editor.endObjectStroke();
      return;
    }
    if (d.kind === 'press') {
      // A plain click on an already-selected object narrows the selection to it.
      if (s && d.wasSelected && !d.mod) selectObjects(editor, d.layerId, [d.clicked.id]);
      return;
    }
    if (d.kind === 'marquee') {
      sel.marquee = null;
      sel.touch();
      const z = editor.camera.zoom || 1;
      const end = s ?? d.start;
      if (!s || Math.hypot(end.x - d.start.x, end.y - d.start.y) * z < DRAG_PX) {
        // A click on empty space.
        if (s && d.mode === 'replace') clearObjectSelection(editor);
        return;
      }
      const box = { minX: Math.min(d.start.x, end.x), minY: Math.min(d.start.y, end.y), maxX: Math.max(d.start.x, end.x), maxY: Math.max(d.start.y, end.y) };
      selectObjects(editor, d.layerId, objectsInRect(editor, d.layerId, box), d.mode);
      return;
    }
    sel.lasso = null;
    sel.touch();
    if (!s || d.points.length < 3) {
      if (s && d.mode === 'replace') clearObjectSelection(editor);
      return;
    }
    selectObjects(editor, d.layerId, objectsInPolygon(editor, d.layerId, d.points), d.mode);
  };

  return {
    id: SELECT_TOOL_ID,
    label: 'Select',
    hotkey: 'V',
    group: 'navigate',
    hint: 'Click a stamp to select it (Shift adds, Ctrl toggles) - on battlemaps walls, doors and lights too · drag a box, or Alt+drag a lasso · drag to move (Esc cancels), corners scale, top handle rotates · right-click for more',
    cursor: 'default',
    layerKinds: ['stamps'],
    globe: true, // Plan/10 §4.6: select works on the globe (image px via the input projector)
    onDown(editor, s) {
      if (s.button !== 0 || drag || delegate) return;
      const sel = objectSelection(editor);
      const opts = options(editor);
      // 0. ED7a 1: a light, a wall / door, or a point of the selected wall (battlemaps): the light /
      // wall-edit tool takes the press - its selection, its drags (one undo step), its keys.
      const battle = pickBattleItem(editor, s.x, s.y);
      if (battle) {
        const tool = editor.tools.get(battle.tool);
        if (tool?.onDown) {
          if (sel.active) clearObjectSelection(editor);
          if (battle.tool === LIGHT_TOOL_ID) selectWall(editor, null);
          else selectLight(editor, null);
          delegate = tool;
          tool.onDown(editor, s);
          return;
        }
      }
      clearBattleSelection(editor);
      // 1. A gizmo handle.
      if (sel.active) {
        const box = selectionBox(editor);
        const h = box ? hitHandle(editor, box, s.sx, s.sy) : null;
        if (h) {
          startTransform(editor, h === 'rot' ? 'rotate' : 'scale', s, { handle: h === 'rot' ? undefined : h });
          return;
        }
      }
      // 2. An object.
      const hit = hitObject(editor, s.x, s.y, { allLayers: opts.allLayers });
      if (hit) {
        if (hit.layerId !== editor.activeLayerId) editor.setActiveLayer(hit.layerId);
        if (s.ctrl) {
          selectObjects(editor, hit.layerId, [hit.obj.id], 'toggle');
          return;
        }
        const wasSelected = sel.layerId === hit.layerId && sel.has(hit.obj.id);
        if (s.shift) selectObjects(editor, hit.layerId, [hit.obj.id], 'add');
        else if (!wasSelected) selectObjects(editor, hit.layerId, [hit.obj.id]);
        drag = { kind: 'press', start: s, layerId: hit.layerId, clicked: hit.obj, wasSelected, mod: s.shift };
        return;
      }
      // 3. Empty space: marquee or lasso.
      const layerId = pickLayer(editor);
      if (!layerId) {
        if (editor.doc.mode !== 'battlemap') editor.notify('There are no stamps on this map yet - add a stamps layer and place some.', 'info');
        return;
      }
      const mode: SelectMode = s.shift ? 'add' : s.ctrl ? 'toggle' : 'replace';
      if (s.alt || opts.lasso) drag = { kind: 'lasso', start: s, layerId, mode, points: [{ x: s.x, y: s.y }], last: { x: s.x, y: s.y } };
      else drag = { kind: 'marquee', start: s, layerId, mode };
    },
    onMove(editor, s) {
      if (delegate) {
        delegate.onMove?.(editor, s);
        return;
      }
      if (!drag) return;
      if (drag.kind === 'press') {
        if (Math.hypot(s.sx - drag.start.sx, s.sy - drag.start.sy) < DRAG_PX) return;
        const start = drag.start;
        const grabbed = editor.objectIndex.get(drag.layerId, drag.clicked.id) ?? drag.clicked;
        drag = null;
        if (!startTransform(editor, 'move', start, { grabbed })) return;
      }
      pending = s;
      if (frame === null) frame = raf(() => apply(editor));
    },
    onUp(editor, s) {
      if (delegate) {
        const d = delegate;
        delegate = null;
        d.onUp?.(editor, s);
        return;
      }
      if (drag && drag.kind !== 'press') pending = s;
      finish(editor, s);
    },
    onCancel(editor) {
      if (delegate) {
        const d = delegate;
        delegate = null;
        d.onCancel?.(editor);
      }
      finish(editor, null);
    },
    onKey(editor, e) {
      // A wall / door / light picked with V: its tool's keys (Esc, Del, arrows, X / J, Ctrl+D).
      if (delegate) return delegate.onKey?.(editor, e) ?? false;
      if (!drag && !objectSelection(editor).active && editor.doc.mode === 'battlemap') {
        if (wallUi(editor).selected) return wallSelectionKey(editor, e);
        if (selectedLight(editor)) return editor.tools.get(LIGHT_TOOL_ID)?.onKey?.(editor, e) ?? false;
      }
      if (drag) {
        if (e.key !== 'Escape') return false;
        // Esc mid-drag: put the objects back, record nothing (ED4a 7). A marquee / lasso just
        // stops; the pointer-up that follows finds no drag.
        if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        frame = null;
        pending = null;
        const d = drag;
        drag = null;
        const sel = objectSelection(editor);
        sel.gizmo = null;
        sel.marquee = null;
        sel.lasso = null;
        sel.touch();
        if (d.kind === 'move' || d.kind === 'rotate' || d.kind === 'scale') editor.cancelObjectStroke();
        return true;
      }
      const sel = objectSelection(editor);
      const k = e.key;
      const lower = k.toLowerCase();
      const has = sel.active;
      if (e.ctrl) {
        if (lower === 'a') {
          selectAll(editor);
          return true;
        }
        if (lower === 'v' && objectClipboard(editor)) {
          void pasteClipboard(editor);
          return true;
        }
        if (!has) return false;
        if (lower === 'c') {
          copySelection(editor);
          return true;
        }
        if (lower === 'x') {
          if (copySelection(editor)) void deleteSelection(editor);
          return true;
        }
        if (lower === 'd') {
          void duplicateSelection(editor);
          return true;
        }
        if (lower === 'g') {
          void (e.shift ? ungroupSelection(editor) : groupSelection(editor));
          return true;
        }
        if (k.startsWith('Arrow')) {
          // Ctrl: one grid cell, the grid's way (hexes step to the neighbouring hex).
          const d = gridNudgeDelta(editor, k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0, k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0);
          void nudgeSelection(editor, d.x, d.y);
          return true;
        }
        return false;
      }
      if (k === 'Escape') {
        if (!has) return false;
        clearObjectSelection(editor);
        return true;
      }
      if (!has) return false;
      if (k === 'Delete' || k === 'Backspace') {
        void deleteSelection(editor);
        return true;
      }
      if (k.startsWith('Arrow')) {
        const step = nudgeStep(editor, e.shift, false);
        void nudgeSelection(editor, k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0, k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0);
        return true;
      }
      if (k === ']' || k === '}' || k === 'PageUp') {
        void orderSelection(editor, e.shift || k === '}' ? 'front' : 'forward');
        return true;
      }
      if (k === '[' || k === '{' || k === 'PageDown') {
        void orderSelection(editor, e.shift || k === '{' ? 'back' : 'backward');
        return true;
      }
      if (e.shift && (lower === 'h' || lower === 'v')) {
        void transformSelection(editor, lower === 'h' ? { flipX: true } : { flipY: true }, `Flip ${plural(sel.size)} ${lower === 'h' ? 'left-right' : 'top-bottom'}`);
        return true;
      }
      if (k === ',' || k === '.' || k === '<' || k === '>') {
        const big = e.shift || k === '<' || k === '>';
        const sign = k === ',' || k === '<' ? -1 : 1;
        void transformSelection(editor, { rotate: sign * (big ? 90 : 15) });
        return true;
      }
      return false;
    },
  };
}

export function registerSelectTool(editor: Editor): void {
  editor.registerTool(selectTool());
}
