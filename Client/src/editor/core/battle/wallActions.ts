/** What the wall tool (W), edit wall points (Shift+W), the door tool (D), the right-click menu and
 * the `wall.*` / `door.*` automation commands do (Phase 7, Plan/03 §10). Each is ONE undo step:
 * `Editor.editVector` for one collection, a composite of two vector commands when walls AND doors
 * change together (a door that splits the wall it sits on; a segment turned into a door), a vector
 * stroke for live drags. UI state lives in wallUi.ts. No React, no Pixi. */
import type { Editor } from '../Editor';
import { CompositeCommand, VectorCommand } from '../commands/commands';
import { allLayers, findLayer } from '../document/createDocument';
import { layerFloor, type DoorItem, type WallItem } from '../document/battle';
import { newVectorId, type VectorDelta, type VectorItem } from '../document/vector';
import { ensureVectorLayer, vectorTargetLayer } from '../vector/vectorLayers';
import { gridSnaps, type SnapTarget } from './snap';
import {
  WALL_END_SNAP_PX,
  cutDoorFromWalls,
  doorOnWall,
  hitVertex,
  insertVertex,
  isClosedWall,
  joinWalls,
  moveVertex,
  nearestSegment,
  nearestWallEnd,
  removeVertex,
  segmentToDoor,
  snapWallPoint,
  splitAtPoint,
  splitAtVertex,
  translatePoints,
  type WallSnap,
} from './walls';
import { selectWall, wallUi } from './wallUi';

export const WALL_TOOL_ID = 'wall';
export const WALL_EDIT_TOOL_ID = 'wallEdit';
export const DOOR_TOOL_ID = 'door';

/** World px for a screen-px distance at the current zoom. */
export const worldPx = (editor: Editor, screenPx: number) => screenPx / Math.max(1e-6, editor.camera.zoom);

/** One grid square (image px) - a door's width, the Ctrl+arrow nudge. */
export function squarePx(editor: Editor): number {
  const g = editor.doc.canvas.grid;
  return gridSnaps(g) ? g.pxPerSquare : 140;
}

/** Ids of the `walls` layers on the shown floor (visible ones only when `visibleOnly`). */
export function floorWallLayers(editor: Editor, visibleOnly = false): Set<string> {
  const doc = editor.doc;
  const floor = editor.activeFloorId;
  return new Set(allLayers(doc).filter((l) => l.kind === 'walls' && layerFloor(doc, l) === floor && (!visibleOnly || l.visible)).map((l) => l.id));
}

export function floorWalls(editor: Editor, visibleOnly = false): WallItem[] {
  const ids = floorWallLayers(editor, visibleOnly);
  return editor.doc.walls.filter((w) => ids.has(w.layer));
}

export function floorDoors(editor: Editor, visibleOnly = false): DoorItem[] {
  const ids = floorWallLayers(editor, visibleOnly);
  return editor.doc.doors.filter((d) => ids.has(d.layer));
}

// ------------------------------------------------------------------------------ snapping

/** Where a wall point the pointer is at goes (wall ends first, then the grid; Alt = raw). */
export function snapForWall(editor: Editor, x: number, y: number, alt: boolean, opts: { target?: SnapTarget; exclude?: string } = {}): WallSnap {
  const tol = worldPx(editor, WALL_END_SNAP_PX);
  const near = editor.vectorIndex
    .search({ minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol }, 'walls')
    .map((e) => e.item as WallItem)
    .filter((w) => w.id !== opts.exclude);
  const layers = floorWallLayers(editor, true);
  const target = opts.target ?? ((editor.toolOptions(WALL_TOOL_ID).halfSquares ?? 0) >= 0.5 ? 'edge' : 'vertex');
  return snapWallPoint(x, y, { grid: editor.doc.canvas.grid, walls: near.filter((w) => layers.has(w.layer)), endTol: tol, target }, alt);
}

// ------------------------------------------------------------------------------ hits

export interface WallHit {
  coll: 'walls' | 'doors';
  item: WallItem | DoorItem;
  dist: number;
}

/** The wall or door under (x, y) within `tol` on the shown floor's visible walls layers - a door
 * before the wall it sits in. */
export function hitWallOrDoor(editor: Editor, x: number, y: number, tol: number, coll?: 'walls' | 'doors'): WallHit | null {
  const layers = floorWallLayers(editor, true);
  for (const c of coll ? [coll] : (['doors', 'walls'] as const)) {
    const hits = editor.vectorIndex.hitTest(x, y, tol, { coll: c, layers });
    if (hits.length) {
      const best = hits.reduce((a, b) => (b.dist < a.dist ? b : a));
      return { coll: c, item: best.item as WallItem | DoorItem, dist: best.dist };
    }
  }
  return null;
}

// ------------------------------------------------------------------------------ edits

/** Walls and doors in ONE undo step (either delta may be empty). Checks every touched layer like
 * `editVector`. Resolves false (with a notice) when blocked or nothing changes. */
export function editWallsAndDoors(editor: Editor, label: string, walls: VectorDelta<WallItem>, doors: VectorDelta<DoorItem>): Promise<boolean> {
  const hasW = walls.put.length + walls.remove.length > 0;
  const hasD = doors.put.length + doors.remove.length > 0;
  if (!hasW && !hasD) return Promise.resolve(false);
  if (!hasD) return editor.editVector('walls', label, walls as VectorDelta);
  if (!hasW) return editor.editVector('doors', label, doors as VectorDelta);
  if (editor.vectorStroking) void editor.endVectorStroke();
  const touched = new Set<string>();
  for (const it of [...walls.put, ...doors.put]) touched.add(it.layer);
  const idsW = new Set([...walls.remove, ...walls.put.map((w) => w.id)]);
  const idsD = new Set([...doors.remove, ...doors.put.map((d) => d.id)]);
  for (const w of editor.doc.walls) if (idsW.has(w.id)) touched.add(w.layer);
  for (const d of editor.doc.doors) if (idsD.has(d.id)) touched.add(d.layer);
  for (const id of touched) {
    const blocked = editor.vectorEditBlocker('walls', id);
    if (blocked) {
      editor.notify(blocked, 'warning');
      return Promise.resolve(false);
    }
  }
  const cw = VectorCommand.fromState(label, 'walls', editor.doc.walls as readonly VectorItem[], walls as VectorDelta);
  const cd = VectorCommand.fromState(label, 'doors', editor.doc.doors as readonly VectorItem[], doors as VectorDelta);
  return editor.run(new CompositeCommand(label, [cw, cd])).then(() => true);
}

/** A new wall (open polyline or a closed room) on `layer`, else the active / first walls layer of
 * the shown floor, else a new "Walls" layer. One undo step. */
export async function addWall(editor: Editor, points: readonly number[], opts: { layer?: string; candidate?: WallItem['candidate']; label?: string } = {}): Promise<WallItem | null> {
  if (points.length < 4) return null;
  const layer = opts.layer ?? (await ensureVectorLayer(editor, 'walls'));
  const w: WallItem = { id: newVectorId('walls'), layer, points: points.slice() };
  if (opts.candidate) w.candidate = opts.candidate;
  const ok = await editor.editVector('walls', opts.label ?? (isClosedWall(points) ? 'Draw room' : 'Draw wall'), { put: [w], remove: [] });
  return ok ? w : null;
}

export function setWallPoints(editor: Editor, id: string, points: number[], label: string): Promise<boolean> {
  const w = editor.vectorItem('walls', id);
  if (!w) return Promise.resolve(false);
  return editor.editVector('walls', label, { put: [{ ...w, points }], remove: [] });
}

/** Delete walls and doors (one step). */
export function removeWallsAndDoors(editor: Editor, wallIds: readonly string[], doorIds: readonly string[]): Promise<boolean> {
  const w = wallIds.filter((id) => editor.vectorItem('walls', id));
  const d = doorIds.filter((id) => editor.vectorItem('doors', id));
  const label = w.length && d.length ? 'Delete walls and doors' : d.length ? (d.length === 1 ? 'Delete door' : 'Delete doors') : w.length === 1 ? 'Delete wall' : 'Delete walls';
  return editWallsAndDoors(editor, label, { put: [], remove: w }, { put: [], remove: d });
}

export async function deleteWallVertex(editor: Editor, id: string, index: number): Promise<'point' | 'wall' | null> {
  const w = editor.vectorItem('walls', id);
  if (!w) return null;
  const pts = removeVertex(w.points, index);
  if (!pts) return (await editor.editVector('walls', 'Delete wall', { put: [], remove: [id] })) ? 'wall' : null;
  const ok = await setWallPoints(editor, id, pts, 'Delete wall point');
  if (ok) selectWall(editor, { coll: 'walls', id }, Math.min(index, (pts.length >> 1) - 1));
  return ok ? 'point' : null;
}

export async function insertWallVertex(editor: Editor, id: string, x: number, y: number): Promise<number> {
  const w = editor.vectorItem('walls', id);
  if (!w) return -1;
  const hit = nearestSegment(w.points, x, y);
  if (!hit) return -1;
  const ok = await setWallPoints(editor, id, insertVertex(w.points, hit.seg, x, y), 'Insert wall point');
  return ok ? hit.seg + 1 : -1;
}

export function moveWallVertex(editor: Editor, id: string, index: number, x: number, y: number): Promise<boolean> {
  const w = editor.vectorItem('walls', id);
  if (!w) return Promise.resolve(false);
  return setWallPoints(editor, id, moveVertex(w.points, index, x, y), 'Move wall point');
}

/** Split a wall at vertex `index` (X), or where it passes nearest `at`. One step. Resolves the
 * new pieces' ids (the first keeps the wall's id), or null. */
export async function splitWall(editor: Editor, id: string, at: { index: number } | { x: number; y: number }): Promise<string[] | null> {
  const w = editor.vectorItem('walls', id);
  if (!w) return null;
  const pieces = 'index' in at ? splitAtVertex(w.points, at.index) : splitAtPoint(w.points, at.x, at.y);
  if (!pieces) {
    editor.notify('Split a wall at a point between its ends (or anywhere on a room).', 'info');
    return null;
  }
  const put = pieces.map((points, i) => ({ ...w, id: i === 0 ? w.id : newVectorId('walls'), points }));
  const ok = await editor.editVector('walls', 'Split wall', { put, remove: [] });
  return ok ? put.map((p) => p.id) : null;
}

/** Join the wall's nearest open end to the nearest other open wall end within a square (J). */
export async function joinWallAction(editor: Editor, id: string, near?: { x: number; y: number }): Promise<string | null> {
  const w = editor.vectorItem('walls', id);
  if (!w || isClosedWall(w.points)) return null;
  const n = w.points.length;
  const ends = [
    { end: 'start' as const, x: w.points[0], y: w.points[1] },
    { end: 'end' as const, x: w.points[n - 2], y: w.points[n - 1] },
  ];
  if (near) ends.sort((a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y));
  const tol = squarePx(editor);
  const layers = floorWallLayers(editor, true);
  const others = editor.doc.walls.filter((o) => layers.has(o.layer));
  let best: { end: 'start' | 'end'; other: ReturnType<typeof nearestWallEnd> } | null = null;
  for (const e of ends) {
    const o = nearestWallEnd(others, e.x, e.y, tol, id);
    if (o && (!best || o.dist < best.other!.dist)) best = { end: e.end, other: o };
    if (best && near) break;
  }
  // Its own other end: close the wall into a room.
  if (!best) {
    if (n >= 6 && Math.hypot(w.points[0] - w.points[n - 2], w.points[1] - w.points[n - 1]) <= tol) {
      const pts = w.points.slice();
      pts.push(pts[0], pts[1]);
      return (await setWallPoints(editor, id, pts, 'Close wall into a room')) ? id : null;
    }
    editor.notify('No other wall end within a square to join.', 'info');
    return null;
  }
  const other = editor.vectorItem('walls', best.other!.id)!;
  const pts = joinWalls(w.points, best.end, other.points, best.other!.end);
  const merged: WallItem = { ...w, points: pts };
  if (w.candidate && other.candidate) merged.candidate = w.candidate;
  else delete merged.candidate;
  const ok = await editor.editVector('walls', 'Join walls', { put: [merged], remove: [other.id] });
  return ok ? id : null;
}

/** Move a whole wall or door (arrows; Ctrl = one square). */
export function nudgeItem(editor: Editor, ref: { coll: 'walls' | 'doors'; id: string }, dx: number, dy: number): Promise<boolean> {
  const it = editor.vectorItem(ref.coll, ref.id);
  if (!it) return Promise.resolve(false);
  return editor.editVector(ref.coll, ref.coll === 'doors' ? 'Move door' : 'Move wall', { put: [{ ...it, points: translatePoints(it.points, dx, dy) }], remove: [] });
}

/** Accept candidates (drop the flag): `ids`, or every candidate on the shown floor. */
export async function acceptCandidates(editor: Editor, ids?: readonly string[]): Promise<number> {
  const pool = ids ? ids.map((id) => editor.vectorItem('walls', id)).filter((w): w is WallItem => !!w) : floorWalls(editor);
  const put = pool.filter((w) => w.candidate).map((w) => {
    const { candidate: _c, ...rest } = w;
    return rest as WallItem;
  });
  if (!put.length) return 0;
  const ok = await editor.editVector('walls', put.length === 1 ? 'Accept wall' : `Accept ${put.length} walls`, { put, remove: [] });
  return ok ? put.length : 0;
}

/** Delete every candidate on the shown floor (or `ids`). */
export async function rejectCandidates(editor: Editor, ids?: readonly string[]): Promise<number> {
  const pool = ids ? ids.map((id) => editor.vectorItem('walls', id)).filter((w): w is WallItem => !!w) : floorWalls(editor);
  const remove = pool.filter((w) => w.candidate).map((w) => w.id);
  if (!remove.length) return 0;
  const ok = await editor.editVector('walls', remove.length === 1 ? 'Delete candidate' : `Delete ${remove.length} candidates`, { put: [], remove });
  return ok ? remove.length : 0;
}

// ------------------------------------------------------------------------------ doors

export interface DoorOptions {
  open?: boolean;
  secret?: boolean;
  layer?: string;
}

/** The door options the door tool would place with. */
export function doorToolOptions(editor: Editor): { open: boolean; secret: boolean } {
  const o = editor.toolOptions(DOOR_TOOL_ID);
  return { open: (o.open ?? 0) >= 0.5, secret: (o.secret ?? 0) >= 0.5 };
}

/** Place a door; every wall it lies on (on its layer's floor) loses that span - ONE undo step.
 * The door goes on the layer of the wall it cuts, else `opts.layer` / the walls layer. */
export async function placeDoor(editor: Editor, points: readonly number[], opts: DoorOptions = {}): Promise<DoorItem | null> {
  if (points.length !== 4 || Math.hypot(points[2] - points[0], points[3] - points[1]) < 1) return null;
  const walls = floorWalls(editor, true);
  const tol = Math.max(0.5, squarePx(editor) / 200);
  const cut = cutDoorFromWalls(walls, points, tol, () => newVectorId('walls'));
  const hostLayer = cut.put[0]?.layer ?? (cut.remove.length ? editor.vectorItem('walls', cut.remove[0])?.layer : undefined);
  const layer = opts.layer ?? hostLayer ?? vectorTargetLayer(editor, 'doors') ?? (await ensureVectorLayer(editor, 'doors'));
  const door: DoorItem = { id: newVectorId('doors'), layer, points: points.map((v) => Math.round(v * 100) / 100) };
  if (opts.open) door.open = true;
  if (opts.secret) door.secret = true;
  const label = opts.secret ? 'Place secret door' : 'Place door';
  const ok = await editWallsAndDoors(editor, label, cut, { put: [door], remove: [] });
  return ok ? door : null;
}

/** The door the door tool drops for a click at (x, y): on a wall within `tol` -> one square along
 * it, centred on the grid; null when no wall is there. */
export function doorAtWall(editor: Editor, x: number, y: number, tol: number, snap = true): number[] | null {
  const hit = hitWallOrDoor(editor, x, y, tol, 'walls');
  if (!hit) return null;
  return doorOnWall(hit.item.points, x, y, editor.doc.canvas.grid, squarePx(editor), snap);
}

/** Turn segment `seg` of a wall into a door (the right-click "convert to door"), one step. */
export async function convertSegmentToDoor(editor: Editor, wallId: string, seg: number, opts: DoorOptions = {}): Promise<DoorItem | null> {
  const w = editor.vectorItem('walls', wallId);
  if (!w) return null;
  const r = segmentToDoor(w.points, seg);
  if (!r) return null;
  const put = r.pieces.map((points, i) => ({ ...w, id: i === 0 ? w.id : newVectorId('walls'), points }));
  const door: DoorItem = { id: newVectorId('doors'), layer: w.layer, points: r.door };
  if (opts.open) door.open = true;
  if (opts.secret) door.secret = true;
  const ok = await editWallsAndDoors(editor, 'Convert wall to door', { put, remove: put.length ? [] : [w.id] }, { put: [door], remove: [] });
  if (ok) selectWall(editor, { coll: 'doors', id: door.id });
  return ok ? door : null;
}

export function setDoor(editor: Editor, id: string, patch: { open?: boolean; secret?: boolean }): Promise<boolean> {
  const d = editor.vectorItem('doors', id);
  if (!d) return Promise.resolve(false);
  const next: DoorItem = { ...d };
  if (patch.open !== undefined) {
    if (patch.open) next.open = true;
    else delete next.open;
  }
  if (patch.secret !== undefined) {
    if (patch.secret) next.secret = true;
    else delete next.secret;
  }
  if (!!next.open === !!d.open && !!next.secret === !!d.secret) return Promise.resolve(false);
  const label = patch.secret !== undefined ? (patch.secret ? 'Make door secret' : 'Make door not secret') : patch.open ? 'Door starts open' : 'Door starts closed';
  return editor.editVector('doors', label, { put: [next], remove: [] });
}

/** The selected wall vertex / item, from wallUi. */
export function selectedWallItem(editor: Editor): WallItem | DoorItem | null {
  const s = wallUi(editor).selected;
  return s ? (editor.vectorItem(s.coll, s.id) ?? null) : null;
}

/** Keys on the selected wall / door (edit points, the wall tool with no draft, V). Returns true
 * when handled. Del removes the selected vertex (or the whole item), X splits, J joins, arrows
 * nudge the vertex - or the whole item with no vertex selected - by 1 px (Shift 10, Ctrl one
 * square), Esc deselects. (O stays the light tool's key.) */
export function wallSelectionKey(editor: Editor, e: { key: string; shift: boolean; alt: boolean; ctrl: boolean }): boolean {
  if (e.alt) return false;
  const ui = wallUi(editor);
  const sel = ui.selected;
  if (!sel) return false;
  const it = editor.vectorItem(sel.coll, sel.id);
  if (!it) return false;
  const k = e.key;
  if (k.startsWith('Arrow')) {
    const step = e.ctrl ? squarePx(editor) : e.shift ? 10 : 1;
    const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0;
    const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0;
    if (sel.coll === 'walls' && ui.point >= 0) {
      const i = ui.point;
      void moveWallVertex(editor, sel.id, i, it.points[2 * i] + dx, it.points[2 * i + 1] + dy);
    } else void nudgeItem(editor, sel, dx, dy);
    return true;
  }
  if (e.ctrl) return false;
  if (k === 'Escape') {
    if (sel.coll === 'walls' && ui.point >= 0) selectWall(editor, sel, -1);
    else selectWall(editor, null);
    return true;
  }
  if (k === 'Delete' || k === 'Backspace') {
    if (sel.coll === 'walls' && ui.point >= 0) void deleteWallVertex(editor, sel.id, ui.point);
    else void removeWallsAndDoors(editor, sel.coll === 'walls' ? [sel.id] : [], sel.coll === 'doors' ? [sel.id] : []);
    return true;
  }
  if (sel.coll === 'walls' && (k === 'x' || k === 'X') && !e.shift) {
    if (ui.point >= 0) void splitWall(editor, sel.id, { index: ui.point });
    else editor.notify('Pick a wall point to split at (or right-click the wall: "Split here").', 'info');
    return true;
  }
  if (sel.coll === 'walls' && (k === 'j' || k === 'J') && !e.shift) {
    const i = ui.point;
    void joinWallAction(editor, sel.id, i >= 0 ? { x: it.points[2 * i], y: it.points[2 * i + 1] } : undefined);
    return true;
  }
  return false;
}

/** The vertex of the selected wall under the pointer, or -1. */
export function hitSelectedVertex(editor: Editor, x: number, y: number, tolScreenPx: number): number {
  const s = wallUi(editor).selected;
  if (!s || s.coll !== 'walls') return -1;
  const w = editor.vectorItem('walls', s.id);
  return w ? hitVertex(w.points, x, y, worldPx(editor, tolScreenPx)) : -1;
}

/** A walls layer on the shown floor the tool can draw on now (for the "pick a layer" notice). */
export function wallLayerName(editor: Editor, id: string | null): string {
  return (id && findLayer(editor.doc, id)?.name) || 'Walls';
}
