/** Phase 3 river commands for the automation bridge: `river.add` calls the same lay the river
 * tool's Enter calls, so a river is one "River" undo step either way (inside a batch it joins the
 * batch's step); `river.preview` builds the same stroke without touching the map.
 *
 * Plan/11 UI4 (ED3a 5): a laid river is remembered in `doc.rivers`, so `river.list`,
 * `river.update` (move a point or change the bed - one "Re-draw river" step), `river.remove` and
 * `river.select` can reach it afterwards.
 *
 * Plan 12 R3: `river.downhill` is the river tool's Downhill click - trace from a source on land
 * down to the sea (or the river / lake it meets) and lay it as a recorded river. Pure: no React,
 * no Pixi. */
import { riverParamsFor } from '../procgen/applyRiver';
import { layDownhillRiver } from '../procgen/applyDownhill';
import { addRecordedRiver, findRiver, redrawRiver, removeRiver, riversOf } from '../procgen/riverEdit';
import { riverPoints } from '../document/rivers';
import { selectRiver, selectedRiver } from '../tools/riverPick';
import { buildRiverStroke, RIVER_DEFAULTS, RIVER_LIMITS, type RiverParams } from '../procgen/river';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

interface RiverArgs extends Partial<RiverParams> {
  points: Array<{ x: number; y: number }>;
}

const vertex = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.') }, ['x', 'y']);

const ARGS = S.obj(
  {
    points: S.arr(vertex, 'The course, world px: the SOURCE first, then points down to the MOUTH. A smooth spline passes through them.', { minItems: 2, maxItems: 5000 }),
    width: S.num(`Width at the mouth, world px. Default ${RIVER_DEFAULTS.width}.`, { minimum: RIVER_LIMITS.width.min, maximum: RIVER_LIMITS.width.max }),
    roughness: S.num(`0..1 ragged banks. Default ${RIVER_DEFAULTS.roughness}.`, { minimum: 0, maximum: 1 }),
    meander: S.num(`World px: the most the river wanders off the course between points (0 = follows the spline). Default ${RIVER_DEFAULTS.meander}.`, { minimum: 0, maximum: RIVER_LIMITS.meander.max }),
    fadeIn: S.bool(`Width ramps up from 0 at the source. Default ${RIVER_DEFAULTS.fadeIn}.`),
    taper: S.bool(`Narrow at the source, full width at the mouth. Default ${RIVER_DEFAULTS.taper}.`),
    seed: S.int('0..4294967295: the meander and bank noise. Same points + params + seed = the same river. Omitted = derived from the source point (returned).', { minimum: 0, maximum: 4294967295 }),
  },
  ['points'],
);

function requireAtlas(ctx: AutomationContext): void {
  if (ctx.editor().doc.mode !== 'atlas') throw new AutomationError('Rivers are drawn on atlas maps (this is a battlemap).');
}

export function registerRiverCommands(r: CommandRegistry): void {
  r.register<RiverArgs>({
    name: 'river.add',
    writes: ['water', 'layers'],
    description:
      "River tool: lay a river through the points (source first, mouth last) into the map's freshwater mask, as one undo step (\"River\"). A smooth spline through the points, wandering up to `meander` px off it, tapering and fading in from the source by default (Wonderdraft's river). Returns its id (river.update re-draws it later), the params and seed used, the river's length and the tiles it changed.",
    args: ARGS,
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      const { points, ...p } = a;
      const res = await addRecordedRiver(ed, points, p);
      if (!res.changed && ed.notice && /locked|hidden|Still applying|two points|too short/.test(ed.notice.message)) throw new AutomationError(`river.add: ${ed.notice.message}`);
      return { changed: res.changed, id: res.id, params: res.params, length: Math.round(res.length), samples: res.samples, tiles: res.tiles, worker: res.worker, ms: Math.round(res.ms) };
    },
  });

  r.register<{ x: number; y: number } & Partial<Pick<RiverParams, 'width' | 'meander' | 'roughness' | 'fadeIn' | 'taper'>>>({
    name: 'river.downhill',
    writes: ['water', 'layers'],
    description:
      'River tool, Downhill: start a river at (x, y) on land and let it run downhill on its own (over the elevation layer; with no elevation, the shortest way) until it reaches the sea, another river or a lake, or the edge of a flat map - laid as one recorded "River" undo step, re-drawable with river.update. Returns its id and how many course points the trace kept.',
    args: S.obj(
      {
        x: S.num('Source, world (image) px. Must be on land.'),
        y: S.num('Source, world (image) px.'),
        width: S.num(`Width at the mouth, world px. Default ${RIVER_DEFAULTS.width}.`, { minimum: RIVER_LIMITS.width.min, maximum: RIVER_LIMITS.width.max }),
        meander: S.num(`World px the river wanders off the traced course. Default ${RIVER_DEFAULTS.meander}.`, { minimum: 0, maximum: RIVER_LIMITS.meander.max }),
        roughness: S.num(`0..1 ragged banks. Default ${RIVER_DEFAULTS.roughness}.`, { minimum: 0, maximum: 1 }),
        fadeIn: S.bool('Width ramps up from 0 at the source.'),
        taper: S.bool('Narrow at the source, full width at the mouth.'),
      },
      ['x', 'y'],
    ),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const { x, y, ...p } = a;
      const res = await layDownhillRiver(ctx.editor(), x, y, p);
      if (res.status === 'sea' || res.status === 'no-land') throw new AutomationError('river.downhill: (x, y) is not on land - a river starts at its source.');
      if (res.status === 'no-outlet') throw new AutomationError('river.downhill: water from there cannot reach the sea, a river or a lake.');
      if (res.status === 'busy') throw new AutomationError('river.downhill: another downhill river is still being laid.');
      return { changed: res.status === 'ok', id: res.id, points: res.points.length, params: res.params };
    },
  });

  r.register<RiverArgs>({
    name: 'river.preview',
    writes: [],
    description:
      'Build a river without changing the map: returns its length, its bounds (world px, banks included), the widths at the source and the mouth, and the params + seed it would use. Same arguments as river.add.',
    args: ARGS,
    needsEditor: false,
    run: (_ctx, a) => {
      const { points, ...p } = a;
      const params = riverParamsFor(points, p);
      const st = buildRiverStroke(points, params);
      if (!st) throw new AutomationError('A river needs at least two distinct points.');
      const n = st.hw.length;
      const b = st.bounds;
      return {
        params,
        length: Math.round(st.length),
        samples: n,
        bounds: { x: Math.round(b.x0), y: Math.round(b.y0), width: Math.round(b.x1 - b.x0), height: Math.round(b.y1 - b.y0) },
        widthAtSource: Math.round(st.hw[0] * 2 * 100) / 100,
        widthAtMouth: Math.round(st.hw[n - 1] * 2 * 100) / 100,
      };
    },
  });

  const item = (id: string, ctx: AutomationContext) => {
    const r = findRiver(ctx.editor(), id);
    if (!r) throw new AutomationError(`No placed river "${id}". river.list gives the ids.`);
    return r;
  };
  const described = (r: { id: string; points: number[]; width: number; roughness: number; meander: number; fadeIn: boolean; taper: boolean; seed: number }) => ({
    id: r.id,
    points: riverPoints(r),
    width: r.width,
    roughness: r.roughness,
    meander: r.meander,
    fadeIn: r.fadeIn,
    taper: r.taper,
    seed: r.seed,
  });

  r.register<Record<string, never>>({
    name: 'river.list',
    writes: [],
    description: 'Every river laid on this map since they became re-editable, oldest first: { id, points, width, roughness, meander, fadeIn, taper, seed }. A map drawn before that has none, and its water is raster-only.',
    args: S.obj({}),
    run: (ctx) => ({ rivers: riversOf(ctx.editor()).map(described), selected: selectedRiver(ctx.editor())?.id ?? null }),
  });

  r.register<{ id: string } & Partial<RiverParams> & { points?: Array<{ x: number; y: number }> }>({
    name: 'river.update',
    description:
      'Re-draw a placed river: move its course and / or change its bed. Its old water is taken back out of the freshwater mask, the new river laid, and any other river through the same tiles put back - ONE "Re-draw river" undo step. Freshwater painted by hand (or a lake) under the old course cannot come back; undo if that matters.',
    args: S.obj(
      {
        id: S.str('From river.list, or river.add.'),
        points: S.arr(vertex, 'A new course, source first. Omitted = keep it.', { minItems: 2, maxItems: 5000 }),
        width: S.num('Width at the mouth, world px.', { minimum: RIVER_LIMITS.width.min, maximum: RIVER_LIMITS.width.max }),
        roughness: S.num('0..1 ragged banks.', { minimum: 0, maximum: 1 }),
        meander: S.num('World px off the course.', { minimum: 0, maximum: RIVER_LIMITS.meander.max }),
        fadeIn: S.bool('Width ramps up from 0 at the source.'),
        taper: S.bool('Narrow at the source, full width at the mouth.'),
        seed: S.int('0..4294967295.', { minimum: 0, maximum: 4294967295 }),
      },
      ['id'],
    ),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      const was = item(a.id, ctx);
      const { id, points, ...p } = a;
      const patch: Record<string, unknown> = { ...p };
      if (points) patch.points = points.flatMap((q) => [q.x, q.y]);
      const changed = await redrawRiver(ed, id, patch);
      if (!changed && ed.notice && /locked|hidden|Still applying|two points|too short|no longer/.test(ed.notice.message)) throw new AutomationError(`river.update: ${ed.notice.message}`);
      return { changed, was: described(was), river: described(findRiver(ed, id) ?? was) };
    },
  });

  r.register<{ id: string }>({
    name: 'river.remove',
    description: 'Erase a placed river: its water comes out of the freshwater mask and its record goes, in ONE "Erase river" undo step. Other rivers through the same tiles are put back.',
    args: S.obj({ id: S.str('From river.list.') }, ['id']),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      item(a.id, ctx);
      const changed = await removeRiver(ed, a.id);
      if (!changed && ed.notice && /locked|hidden|Still applying/.test(ed.notice.message)) throw new AutomationError(`river.remove: ${ed.notice.message}`);
      return { changed, remaining: riversOf(ed).length };
    },
  });

  r.register<{ id?: string | null }>({
    name: 'river.select',
    description: 'Show a placed river with its handles (as clicking it does), or deselect with no id. UI state, not an undo step.',
    args: S.obj({ id: { type: ['string', 'null'], description: 'From river.list; null deselects.' } }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      if (a.id) item(a.id, ctx);
      selectRiver(ed, a.id ?? null);
      return { selected: selectedRiver(ed)?.id ?? null };
    },
  });
}
