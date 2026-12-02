/** AU5 elevation commands for the automation bridge: generate heights from the land, raise / lower
 * along a path (the tools' own pointer handlers), flatten, and the display settings (contours,
 * spacing, shading, tint). Each records one undo step, or joins the batch's one step. Pure. */
import { ELEVATION_INTERVAL_MAX, ELEVATION_INTERVAL_MIN, ELEVATION_LAYER_ID, elevationParams, ensureElevationLayer, findElevationLayer, setElevationParams, type ElevationParams } from '../document/elevation';
import { clearElevation, generateElevationFromLand } from '../procgen/applyElevation';
import { ELEVATION_LOWER_ID, ELEVATION_RAISE_ID } from '../tools/elevationTools';
import type { PointerSample } from '../tools/types';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

function requireAtlas(ctx: AutomationContext): void {
  if (ctx.editor().doc.mode !== 'atlas') throw new AutomationError('Elevation is an atlas feature: this map is a battlemap.');
}

function summary(ctx: AutomationContext) {
  const ed = ctx.editor();
  const layer = findElevationLayer(ed.doc);
  const store = ed.raster.get(ELEVATION_LAYER_ID);
  return { layerId: layer?.id ?? null, tiles: store?.tileCount ?? 0, checksum: store?.checksum() ?? 0, display: elevationParams(layer) };
}

interface StrokeArgs {
  points: Array<{ x: number; y: number }>;
  size?: number;
  strength?: number;
}

async function stroke(ctx: AutomationContext, toolId: string, a: StrokeArgs) {
  requireAtlas(ctx);
  const ed = ctx.editor();
  ensureElevationLayer(ed);
  ed.setTool(toolId);
  const prev = ed.toolOptions(toolId);
  const over = Object.fromEntries((['size', 'strength'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k] as number]));
  if (Object.keys(over).length) ed.setToolOptions(toolId, over);
  const sample = (p: { x: number; y: number }, i: number): PointerSample => {
    const s = ed.camera.worldToScreen(p);
    return { x: p.x, y: p.y, sx: s.x, sy: s.y, pressure: 1, pointerType: 'mouse', time: i * 8, button: 0, shift: false, alt: false, ctrl: false };
  };
  try {
    ed.pointerDown(sample(a.points[0], 0));
    if (!ed.stroking) throw new AutomationError(ed.notice?.message ?? 'The stroke did not start.');
    for (let i = 1; i < a.points.length; i++) ed.pointerMove(sample(a.points[i], i));
    ed.pointerUp(sample(a.points[a.points.length - 1], a.points.length));
  } finally {
    if (ed.stroking) ed.activeTool?.onCancel?.(ed);
    if (Object.keys(over).length) ed.setToolOptions(toolId, prev);
  }
  await ed.idle();
  return summary(ctx);
}

const strokeArgs = S.obj(
  {
    points: S.arr(S.obj({ x: S.num('World px.'), y: S.num('World px.') }, ['x', 'y']), 'The brush path, world px.', { minItems: 1, maxItems: 20000 }),
    size: S.num('Diameter in world px, this stroke only.', { minimum: 16, maximum: 2048 }),
    strength: S.num('0..1 rate, this stroke only.', { minimum: 0, maximum: 1 }),
  },
  ['points'],
);

export function registerElevationCommands(r: CommandRegistry): void {
  r.register<{ seed?: number; ruggedness?: number; steepness?: number; rangePx?: number }>({
    name: 'elevation.generate',
    writes: ['elevation', 'layers'],
    description: 'Replace every height with one generated from the land: ground climbs inland from the coast, with seeded mountain ridges. Needs land. One undo step. Returns { applied, tiles, ms, ...summary }.',
    args: S.obj({
      seed: S.int('Shape seed, default 1.', { minimum: 0, maximum: 4294967295 }),
      ruggedness: S.num('0..1 how much is mountain ridges, default 0.65.', { minimum: 0, maximum: 1 }),
      steepness: S.num('0..1 how fast ground climbs from the coast, default 0.5.', { minimum: 0, maximum: 1 }),
      rangePx: S.num('World px between mountain ranges, default 900.', { minimum: 64, maximum: 8192 }),
    }),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const out = await generateElevationFromLand(ctx.editor(), a);
      if (!out.applied) throw new AutomationError(ctx.editor().notice?.message ?? 'elevation.generate changed nothing.');
      return { ...out, ...summary(ctx) };
    },
  });
  r.register<StrokeArgs>({ name: 'elevation.raise', description: 'Raise terrain along a path (the Raise terrain brush; passes accumulate). One undo step.', args: strokeArgs, run: (ctx, a) => stroke(ctx, ELEVATION_RAISE_ID, a) });
  r.register<StrokeArgs>({ name: 'elevation.lower', description: 'Lower terrain along a path (the Lower terrain brush). One undo step.', args: strokeArgs, run: (ctx, a) => stroke(ctx, ELEVATION_LOWER_ID, a) });
  r.register<Record<string, never>>({
    name: 'elevation.clear',
    description: 'Flatten the whole map to sea level. One undo step.',
    args: S.obj({}),
    run: async (ctx) => {
      requireAtlas(ctx);
      return { changed: await clearElevation(ctx.editor()), ...summary(ctx) };
    },
  });
  r.register<Partial<ElevationParams>>({
    name: 'elevation.display',
    writes: ['look', 'layers'],
    description: 'Set how elevation is drawn: contours on/off, interval (height levels of 255 between lines), indexEvery (every Nth line heavier, 0 none), contourColour, contourOpacity, hillshade 0..1, tint 0..1. One undo step.',
    args: S.obj({
      contours: S.bool('Contour lines on/off.'),
      interval: S.int('Levels between contour lines.', { minimum: ELEVATION_INTERVAL_MIN, maximum: ELEVATION_INTERVAL_MAX }),
      indexEvery: S.int('Every Nth contour heavier (0 = none).', { minimum: 0, maximum: 10 }),
      contourColour: S.str('CSS colour.'),
      contourOpacity: S.num('0..1.', { minimum: 0, maximum: 1 }),
      hillshade: S.num('0..1 (0 = off).', { minimum: 0, maximum: 1 }),
      tint: S.num('0..1 (0 = off).', { minimum: 0, maximum: 1 }),
    }),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      await setElevationParams(ctx.editor(), a);
      return summary(ctx);
    },
  });
  r.register<Record<string, never>>({ name: 'elevation.get', description: 'The elevation layer: id (null until first use), tile count, checksum and display settings.', args: S.obj({}), run: (ctx) => summary(ctx) });
}
