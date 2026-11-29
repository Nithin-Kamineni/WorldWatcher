/** Phase 3 river commands for the automation bridge: `river.add` calls the same `addRiver` the
 * river tool's Enter calls, so a river is one "River" undo step either way (inside a batch it
 * joins the batch's step); `river.preview` builds the same stroke without touching the map.
 * Pure: no React, no Pixi. */
import { addRiver, riverParamsFor } from '../procgen/applyRiver';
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
    description:
      "River tool: lay a river through the points (source first, mouth last) into the map's freshwater mask, as one undo step (\"River\"). A smooth spline through the points, wandering up to `meander` px off it, tapering and fading in from the source by default (Wonderdraft's river). Returns the params and seed used, the river's length and the tiles it changed.",
    args: ARGS,
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      const { points, ...p } = a;
      const res = await addRiver(ed, points, p);
      if (!res.changed && ed.notice && /locked|hidden|Still applying|two points|too short/.test(ed.notice.message)) throw new AutomationError(`river.add: ${ed.notice.message}`);
      return { changed: res.changed, params: res.params, length: Math.round(res.length), samples: res.samples, tiles: res.tiles, worker: res.worker, ms: Math.round(res.ms) };
    },
  });

  r.register<RiverArgs>({
    name: 'river.preview',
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
}
