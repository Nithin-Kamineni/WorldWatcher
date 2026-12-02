/** Phase 5 path commands for the automation bridge (`path.*`): add, update, remove, list, and the
 * edit-points operations (insert / delete / move a point, split, join, reverse) plus the path
 * selection. Each calls what the path tools call (vector/pathActions.ts) - one undo step each,
 * or the batch's step - so an AI edit is indistinguishable from the mouse. `path.styles` lives
 * with the renderer's commands. Pure. */
import { findLayer } from '../document/createDocument';
import { PATH_STYLES, type PathItem, type PathStyle } from '../document/vector';
import type { Editor } from '../Editor';
import {
  addPath,
  deletePathPoint,
  insertPathPoint,
  joinPathsAction,
  movePathPoint,
  removePaths,
  reversePathAction,
  splitPathAt,
  updatePath,
} from '../vector/pathActions';
import { pathSelection, selectPath } from '../vector/pathSelection';
import { pointCount } from '../vector/spline';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const idArg = S.str('A path id (path.list).');
const pointsArg = S.arr(S.num(), 'Control points, FLAT world px [x0, y0, x1, y1, ...]: at least 2 points (3 for a closed path).', { minItems: 4, maxItems: 200000 });
const endArg = (what: string) => S.oneOf(['start', 'end'], what);

const lookProps = {
  style: S.oneOf(PATH_STYLES as readonly string[], 'Line style: the Wonderdraft styles (solid, dashed, ...) or a textured one (road, cobble, stream, cliff, wall). Default: the path tool\'s current style for this map mode.'),
  colour: S.str("'#rrggbb'. Textured styles tint by it (white = the texture's own colour).", { minLength: 7, maxLength: 7 }),
  width: S.num('Image px.', { minimum: 0.5, maximum: 4096 }),
  roughness: S.num('0..1 hand-drawn wobble.', { minimum: 0, maximum: 1 }),
  seed: S.int('Wobble seed (integer). Default: from the first point.', { minimum: 0 }),
  opacity: S.num('0..1, default 1.', { minimum: 0, maximum: 1 }),
  overObjects: S.bool('Draw above the stamps instead of under them.'),
  sharp: S.bool('Straight segments between points instead of the spline.'),
  closed: S.bool('A loop (needs 3+ points).'),
};

interface LookArgs {
  style?: PathStyle;
  colour?: string;
  width?: number;
  roughness?: number;
  seed?: number;
  opacity?: number;
  overObjects?: boolean;
  sharp?: boolean;
  closed?: boolean;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function checkLook(a: LookArgs): void {
  if (a.colour !== undefined && !HEX.test(a.colour)) throw new AutomationError(`colour must be '#rrggbb', got "${a.colour}".`);
}

function checkPoints(points: number[], closed?: boolean): void {
  if (points.length % 2 !== 0) throw new AutomationError('points must be a flat [x, y, ...] list (an even count).');
  if (closed && points.length < 6) throw new AutomationError('A closed path needs at least 3 points.');
}

function getPath(ed: Editor, id: string): PathItem {
  const p = ed.vectorItem('paths', id);
  if (!p) throw new AutomationError(`No path "${id}".`);
  return p;
}

function checkIndex(p: PathItem, index: number): void {
  const n = pointCount(p.points);
  if (index < 0 || index >= n) throw new AutomationError(`Point index ${index} is out of range (the path has ${n} points).`);
}

/** Throw the layer's blocker (locked / hidden) when an action failed because of it. */
function failed(ed: Editor, p: PathItem, what: string): never {
  throw new AutomationError(`${what}: ${ed.vectorEditBlocker('paths', p.layer) ?? 'nothing changed.'}`);
}

const out = (p: PathItem) => ({ ...p, pointCount: pointCount(p.points) });

export function registerPathCommands(r: CommandRegistry): void {
  r.register<LookArgs & { points: number[]; layer?: string }>({
    name: 'path.add',
    writes: ['paths', 'layers'],
    description:
      'Draw one path through `points` (Catmull-Rom spline through every control point), like finishing the path tool. Unset look fields use the path tool\'s current options for this map mode (atlas: dashed dark ink; battlemap: a dirt road one grid square wide). Goes on `layer`, else the active / first paths layer, else a new "Paths" layer. One undo step "Draw path". Returns the path { id, layer, points, style, ... , pointCount }.',
    args: S.obj({ points: pointsArg, ...lookProps, layer: S.str('A paths layer id.') }, ['points']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      checkLook(a);
      checkPoints(a.points, a.closed);
      if (a.layer) {
        const l = findLayer(ed.doc, a.layer);
        if (!l) throw new AutomationError(`No layer "${a.layer}".`);
        if (l.kind !== 'paths') throw new AutomationError(`"${l.name}" is a ${l.kind} layer, not a paths layer.`);
      }
      const p = await addPath(ed, { ...a, closed: a.closed || undefined });
      if (!p) throw new AutomationError(`Draw path: ${a.layer ? (ed.vectorEditBlocker('paths', a.layer) ?? 'nothing changed.') : 'nothing changed.'}`);
      return out(p);
    },
  });

  r.register<LookArgs & { id: string; points?: number[]; z?: number }>({
    name: 'path.update',
    description: 'Change fields of a path: its look (style, colour, width, roughness, seed, opacity, overObjects, sharp), `closed`, `z` (order in its layer) and/or replace all its `points`. One undo step. Returns the updated path.',
    args: S.obj({ id: idArg, points: pointsArg, ...lookProps, z: S.num('Order inside the layer (higher on top).') }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      checkLook(a);
      const { id, ...patch } = a;
      if (patch.points) checkPoints(patch.points, patch.closed ?? p.closed);
      else if (patch.closed && pointCount(p.points) < 3) throw new AutomationError('A closed path needs at least 3 points.');
      const ok = await updatePath(ed, id, patch, 'Edit path');
      const now = getPath(ed, id);
      if (!ok && now === p && Object.keys(patch).length) {
        if (ed.vectorEditBlocker('paths', p.layer)) failed(ed, p, 'Edit path');
      }
      return out(now);
    },
  });

  r.register<{ ids: string[] }>({
    name: 'path.remove',
    description: 'Delete paths by id (unknown ids are ignored). One undo step. Returns { removed, remaining }.',
    args: S.obj({ ids: S.arr(S.str(), 'Path ids.', { minItems: 1, maxItems: 100000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const present = a.ids.filter((id) => ed.vectorItem('paths', id));
      if (present.length && !(await removePaths(ed, present))) failed(ed, getPath(ed, present[0]), 'Delete path');
      return { removed: present.length, remaining: ed.doc.paths.length };
    },
  });

  r.register<{ layer?: string; bbox?: { x: number; y: number; width: number; height: number }; limit?: number }>({
    name: 'path.list',
    writes: [],
    description:
      'The paths on the map (optionally one `layer`, and/or only those whose drawn bounds overlap `bbox`, world px), each as stored plus `pointCount`. Returns { total, returned, selected: { id, point } | null, paths } - at most `limit` (default 500).',
    args: S.obj({
      layer: S.str('A paths layer id.'),
      bbox: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 0 }), height: S.num('', { minimum: 0 }) }, ['x', 'y', 'width', 'height'], 'World px.'),
      limit: S.int('Default 500.', { minimum: 1, maximum: 100000 }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      let all: PathItem[] = a.bbox
        ? ed.vectorIndex.search({ minX: a.bbox.x, minY: a.bbox.y, maxX: a.bbox.x + a.bbox.width, maxY: a.bbox.y + a.bbox.height }, 'paths').map((e) => e.item as PathItem)
        : [...ed.doc.paths];
      if (a.layer) all = all.filter((p) => p.layer === a.layer);
      const paths = all.slice(0, a.limit ?? 500).map(out);
      const sel = pathSelection(ed);
      return { total: all.length, returned: paths.length, selected: sel.id ? { id: sel.id, point: sel.point } : null, paths };
    },
  });

  r.register<{ id: string; x: number; y: number; after?: number }>({
    name: 'path.insertPoint',
    description:
      'Insert a control point into a path: with `after` = after that control index, exactly at (x, y); without it, on the curve where it passes nearest (x, y) (like clicking the curve with Edit points). One undo step "Insert point". Returns { index, pointCount }.',
    args: S.obj({ id: idArg, x: S.num('World px.'), y: S.num('World px.'), after: S.int('Control index to insert after.', { minimum: 0 }) }, ['id', 'x', 'y']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      if (a.after !== undefined) checkIndex(p, a.after);
      const index = await insertPathPoint(ed, a.id, a.x, a.y, a.after);
      if (index < 0) failed(ed, p, 'Insert point');
      return { index, pointCount: pointCount(getPath(ed, a.id).points) };
    },
  });

  r.register<{ id: string; index: number }>({
    name: 'path.deletePoint',
    description: 'Delete control point `index`. When the path would be too short (an open path keeps 2 points, a closed one 3) the whole path is deleted. One undo step. Returns { deleted: "point" | "path", pointCount }.',
    args: S.obj({ id: idArg, index: S.int('Control index.', { minimum: 0 }) }, ['id', 'index']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      checkIndex(p, a.index);
      const res = await deletePathPoint(ed, a.id, a.index);
      if (!res) failed(ed, p, 'Delete point');
      return { deleted: res, pointCount: res === 'path' ? 0 : pointCount(getPath(ed, a.id).points) };
    },
  });

  r.register<{ id: string; index: number; x: number; y: number }>({
    name: 'path.movePoint',
    description: 'Move control point `index` to (x, y) world px. One undo step "Move point". Returns the updated path.',
    args: S.obj({ id: idArg, index: S.int('Control index.', { minimum: 0 }), x: S.num('World px.'), y: S.num('World px.') }, ['id', 'index', 'x', 'y']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      checkIndex(p, a.index);
      const same = p.points[2 * a.index] === a.x && p.points[2 * a.index + 1] === a.y;
      if (!same && !(await movePathPoint(ed, a.id, a.index, a.x, a.y))) failed(ed, p, 'Move point');
      return out(getPath(ed, a.id));
    },
  });

  r.register<{ id: string; index: number }>({
    name: 'path.split',
    description:
      'Split a path at control point `index`: an open path becomes two (the point is shared; the first keeps the id), a closed path opens there into one open path. Not at an open path\'s end point. One undo step "Split path". Returns { ids }.',
    args: S.obj({ id: idArg, index: S.int('Control index.', { minimum: 0 }) }, ['id', 'index']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      checkIndex(p, a.index);
      if (!p.closed && (a.index === 0 || a.index === pointCount(p.points) - 1)) throw new AutomationError("A path can't be split at its end point.");
      const parts = await splitPathAt(ed, a.id, a.index);
      if (!parts) failed(ed, p, 'Split path');
      return { ids: parts.map((x) => x.id) };
    },
  });

  r.register<{ id: string; with?: string; endA?: 'start' | 'end'; endB?: 'start' | 'end'; weld?: number }>({
    name: 'path.join',
    description:
      'Join path `id` end to end with path `with` (default: the open path whose end is nearest one of `id`\'s ends, on a visible paths layer). `endA` / `endB` pick which ends meet (default: the nearest pair). Ends within `weld` px (default max(2, width / 4)) become one point; farther ones are bridged. The result keeps `id` and its look; `with` is removed. Closed paths can\'t be joined. One undo step "Join paths". Returns { id, removed, pointCount }.',
    args: S.obj({ id: idArg, with: S.str('The other path id.'), endA: endArg("Which end of `id`."), endB: endArg('Which end of `with`.'), weld: S.num('px', { minimum: 0 }) }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      const b = a.with ? getPath(ed, a.with) : undefined;
      if (b && b.id === p.id) throw new AutomationError("A path can't be joined with itself.");
      if (p.closed || b?.closed) throw new AutomationError("A closed path can't be joined - split it first.");
      const before = new Set(ed.doc.paths.map((x) => x.id));
      const joined = await joinPathsAction(ed, a.id, { bId: a.with, endA: a.endA, endB: a.endB, weld: a.weld });
      if (!joined) {
        if (!b && ed.doc.paths.filter((x) => x.id !== p.id && !x.closed).length === 0) throw new AutomationError('There is no other open path to join.');
        failed(ed, p, 'Join paths');
      }
      const removed = [...before].filter((id) => !ed.vectorItem('paths', id));
      return { id: joined.id, removed, pointCount: pointCount(joined.points) };
    },
  });

  r.register<{ id: string }>({
    name: 'path.reverse',
    description: 'Reverse a path\'s direction (same shape; arrow styles point the other way). One undo step "Reverse path". Returns the updated path.',
    args: S.obj({ id: idArg }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = getPath(ed, a.id);
      if (!(await reversePathAction(ed, a.id))) failed(ed, p, 'Reverse path');
      return out(getPath(ed, a.id));
    },
  });

  r.register<{ id?: string | null; point?: number }>({
    name: 'path.select',
    description:
      'Select a path (and optionally one of its control points, `point`) the way clicking it with Edit points does - the path tools\' options then edit it. No `id` (or null) deselects. UI state, not an undo step. Returns { selected: { id, point } | null }.',
    args: S.obj({ id: { type: ['string', 'null'], description: 'Path id, or null to deselect.' }, point: S.int('Control index, default none (-1).', { minimum: -1 }) }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!a.id) {
        selectPath(ed, null);
        return { selected: null };
      }
      const p = getPath(ed, a.id);
      const point = a.point ?? -1;
      if (point >= 0) checkIndex(p, point);
      selectPath(ed, p.id, point);
      return { selected: { id: p.id, point } };
    },
  });
}
