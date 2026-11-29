/** Phase 7 wall / door / auto-wall commands for the automation bridge: `wall.*`, `door.*`,
 * `autoWalls.*`. Each calls what the wall tool (W), edit walls (Shift+W), the door tool (D), the
 * right-click menu and the options panel call (core/battle/wallActions.ts, autoWalls.ts) - one undo
 * step each, or the batch's step. Everything works on the SHOWN floor. Pure. */
import { findLayer } from '../document/createDocument';
import type { DoorItem, WallItem } from '../document/battle';
import type { Editor } from '../Editor';
import { acceptCandidates, addWall, convertSegmentToDoor, doorAtWall, floorDoors, floorWalls, placeDoor, rejectCandidates, removeWallsAndDoors, setDoor, splitWall } from '../battle/wallActions';
import { autoWallsFromGeometry } from '../battle/autoWalls';
import { detectWallsFromRender, hasWallDetect } from '../battle/wallDetect';
import { isClosedWall } from '../battle/walls';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const pointsArg = S.arr(S.num(), 'Wall corners, FLAT image px [x0, y0, x1, y1, ...]: at least 2 points.', { minItems: 4, maxItems: 100000 });

function battlemap(ed: Editor): void {
  if (ed.doc.mode !== 'battlemap') throw new AutomationError('Walls and doors are battlemap features; this map is an atlas.');
}

function checkLayer(ed: Editor, id: string | undefined): void {
  if (!id) return;
  const l = findLayer(ed.doc, id);
  if (!l) throw new AutomationError(`No layer "${id}".`);
  if (l.kind !== 'walls') throw new AutomationError(`"${l.name}" is a ${l.kind} layer, not a walls layer.`);
}

const wallOut = (w: WallItem) => ({ ...w, closed: isClosedWall(w.points), pointCount: w.points.length >> 1 });

export function registerWallCommands(r: CommandRegistry): void {
  r.register<{ points: number[]; closed?: boolean; layer?: string; candidate?: 'geometry' | 'opencv' }>({
    name: 'wall.add',
    description:
      'Draw one wall through `points` (straight segments, image px), like finishing the wall tool. `closed` makes a room (the first point is repeated at the end). Points are used as given - snap them yourself (grid: doc.canvas.grid). Goes on `layer`, else the active / first walls layer of the shown floor, else a new "Walls" layer. One undo step. Returns the wall { id, layer, points, closed, pointCount }.',
    args: S.obj({ points: pointsArg, closed: S.bool('A closed room (needs 3+ points).'), layer: S.str('A walls layer id.'), candidate: S.oneOf(['geometry', 'opencv'], 'Add it as an unreviewed auto-wall candidate.') }, ['points']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      battlemap(ed);
      checkLayer(ed, a.layer);
      if (a.points.length % 2) throw new AutomationError('points must be a flat [x, y, ...] list (an even count).');
      let pts = a.points;
      if (a.closed) {
        if (pts.length < 6) throw new AutomationError('A room needs at least 3 points.');
        if (!isClosedWall(pts)) pts = [...pts, pts[0], pts[1]];
      }
      const w = await addWall(ed, pts, { layer: a.layer, candidate: a.candidate });
      if (!w) throw new AutomationError(`Draw wall: ${ed.vectorEditBlocker('walls', a.layer ?? null) ?? 'nothing changed.'}`);
      return wallOut(w);
    },
  });

  r.register<{ candidatesOnly?: boolean; limit?: number }>({
    name: 'wall.list',
    description: 'The walls and doors on the shown floor. Returns { walls: [{ id, layer, points, candidate?, closed, pointCount }], doors: [{ id, layer, points, open?, secret? }], candidates } - at most `limit` (default 1000) of each.',
    args: S.obj({ candidatesOnly: S.bool('Only unreviewed auto-wall candidates.'), limit: S.int('Default 1000.', { minimum: 1, maximum: 100000 }) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const all = floorWalls(ed);
      const walls = (a.candidatesOnly ? all.filter((w) => w.candidate) : all).slice(0, a.limit ?? 1000).map(wallOut);
      return { walls, doors: a.candidatesOnly ? [] : floorDoors(ed).slice(0, a.limit ?? 1000), candidates: all.filter((w) => w.candidate).length };
    },
  });

  r.register<{ ids: string[] }>({
    name: 'wall.remove',
    description: 'Delete walls and/or doors by id (unknown ids are ignored). One undo step. Returns { removed }.',
    args: S.obj({ ids: S.arr(S.str(), 'Wall or door ids.', { minItems: 1, maxItems: 100000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const walls = a.ids.filter((id) => ed.vectorItem('walls', id));
      const doors = a.ids.filter((id) => ed.vectorItem('doors', id));
      if (walls.length + doors.length && !(await removeWallsAndDoors(ed, walls, doors))) throw new AutomationError('Delete: the walls layer is locked or hidden.');
      return { removed: walls.length + doors.length };
    },
  });

  r.register<{ ids?: string[]; reject?: boolean }>({
    name: 'wall.acceptCandidates',
    description: 'Accept auto-wall candidates (they become plain walls): `ids`, or every candidate on the shown floor. With `reject: true` they are deleted instead. One undo step. Returns { count }.',
    args: S.obj({ ids: S.arr(S.str(), 'Wall ids.', { maxItems: 100000 }), reject: S.bool('Delete them instead.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      return { count: a.reject ? await rejectCandidates(ed, a.ids) : await acceptCandidates(ed, a.ids) };
    },
  });

  r.register<{ id: string; index?: number; x?: number; y?: number }>({
    name: 'wall.split',
    description: 'Split a wall at vertex `index`, or where it passes nearest (x, y). A room opens into one wall there. One undo step. Returns { ids } (the first keeps the wall\'s id).',
    args: S.obj({ id: S.str('Wall id.'), index: S.int('Vertex index.', { minimum: 0 }), x: S.num('Image px.'), y: S.num('Image px.') }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!ed.vectorItem('walls', a.id)) throw new AutomationError(`No wall "${a.id}".`);
      const at = a.index !== undefined ? { index: a.index } : a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : null;
      if (!at) throw new AutomationError('Give `index` or both `x` and `y`.');
      const ids = await splitWall(ed, a.id, at);
      if (!ids) throw new AutomationError('Nothing to split there (an open wall splits between its ends).');
      return { ids };
    },
  });

  r.register<{ id: string; segment: number; open?: boolean; secret?: boolean }>({
    name: 'wall.toDoor',
    description: 'Turn segment `segment` (points segment -> segment+1) of a wall into a door; the wall keeps the rest. One undo step. Returns the door.',
    args: S.obj({ id: S.str('Wall id.'), segment: S.int('Segment index.', { minimum: 0 }), open: S.bool(), secret: S.bool() }, ['id', 'segment']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const w = ed.vectorItem('walls', a.id);
      if (!w) throw new AutomationError(`No wall "${a.id}".`);
      if (a.segment >= (w.points.length >> 1) - 1) throw new AutomationError(`Segment ${a.segment} is out of range (the wall has ${(w.points.length >> 1) - 1}).`);
      const d = await convertSegmentToDoor(ed, a.id, a.segment, { open: a.open, secret: a.secret });
      if (!d) throw new AutomationError('Convert: nothing changed (a zero-length segment, or the layer is locked).');
      return d;
    },
  });

  r.register<{ points?: number[]; x?: number; y?: number; open?: boolean; secret?: boolean; snap?: boolean; layer?: string }>({
    name: 'door.add',
    description:
      'Place a door. Either `points` [x1, y1, x2, y2] (image px), or `x`, `y` on a wall: a door one grid square wide along that wall, centred on the nearest edge midpoint (`snap: false` keeps it centred on the point) - like clicking a wall with the door tool. Any wall the door lies on is cut around it, in the same undo step. Returns the door.',
    args: S.obj({ points: S.arr(S.num(), 'Door ends [x1, y1, x2, y2].', { minItems: 4, maxItems: 4 }), x: S.num('Image px, on a wall.'), y: S.num('Image px, on a wall.'), open: S.bool('Starts open.'), secret: S.bool('Players see a wall while closed.'), snap: S.bool('Default true.'), layer: S.str('A walls layer id.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      battlemap(ed);
      checkLayer(ed, a.layer);
      let pts = a.points;
      if (!pts) {
        if (a.x === undefined || a.y === undefined) throw new AutomationError('Give `points`, or `x` and `y` on a wall.');
        const tol = Math.max(2, ed.doc.canvas.grid.pxPerSquare / 10);
        pts = doorAtWall(ed, a.x, a.y, tol, a.snap !== false) ?? undefined;
        if (!pts) throw new AutomationError(`No wall at (${a.x}, ${a.y}) on the shown floor.`);
      }
      const d = await placeDoor(ed, pts, { open: a.open, secret: a.secret, layer: a.layer });
      if (!d) throw new AutomationError('Place door: nothing changed (a zero-length door, or the layer is locked).');
      return d;
    },
  });

  r.register<{ id: string; open?: boolean; secret?: boolean }>({
    name: 'door.set',
    description: 'Change a door: `open` (starts open on the play map), `secret`. One undo step. Returns the door.',
    args: S.obj({ id: S.str('Door id.'), open: S.bool(), secret: S.bool() }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!ed.vectorItem('doors', a.id)) throw new AutomationError(`No door "${a.id}".`);
      await setDoor(ed, a.id, { open: a.open, secret: a.secret });
      return ed.vectorItem('doors', a.id) as DoorItem;
    },
  });

  r.register<Record<string, never>>({
    name: 'autoWalls.fromGeometry',
    description:
      '"Auto-walls from map": wall CANDIDATES along paths and shapes that block sight (stone-wall and cliff styles by default, or blocksSight: true), wall stamps, and the edges of painted floor, on the shown floor. Deduped against existing walls and doors; appended, never replacing. One undo step. Returns { added, candidates }.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      battlemap(ed);
      const added = await autoWallsFromGeometry(ed);
      return { added, candidates: floorWalls(ed).filter((w) => w.candidate).length };
    },
  });

  r.register<{ mode?: 'painted' | 'lineart'; sensitivity?: number }>({
    name: 'autoWalls.fromRender',
    description: '"Detect walls from render": renders the shown floor (no grid) and runs the server\'s OpenCV wall detection on it; the traced walls are APPENDED as candidates (candidate: "opencv"). `mode` painted (default) or lineart; `sensitivity` 5..95 (50). Needs the editor to be drawing. One undo step. Returns { added, candidates }.',
    args: S.obj({ mode: S.oneOf(['painted', 'lineart']), sensitivity: S.int('5..95, default 50.', { minimum: 5, maximum: 95 }) }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      battlemap(ed);
      if (!hasWallDetect(ed)) throw new AutomationError('The map is not drawing yet - wait for the graphics to start.');
      const added = await detectWallsFromRender(ed, a);
      return { added, candidates: floorWalls(ed).filter((w) => w.candidate).length };
    },
  });
}
