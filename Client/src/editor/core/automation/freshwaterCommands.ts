/** Phase 3 freshwater commands for the automation bridge: the freshwater brush and eraser, the
 * lake tool, and clearing the mask. One `register` per action, each calling exactly what the UI
 * calls - the brushes drive the tools' own pointer handlers (dab spacing, roughness, locks and
 * the undo label match a user stroke), lake.add calls procgen/applyLake `addLake` like a click.
 * Each records one raster step, or joins the batch's one step. Pure. */
import { FRESHWATER_LAYER_ID, ensureFreshwaterLayer, findFreshwaterLayer } from '../document/freshwater';
import { addLake, clearFreshwater } from '../procgen/applyLake';
import { LAKE_DEFAULTS, LAKE_SIZE_MAX, LAKE_SIZE_MIN, lakeBounds, normalizeLakeParams, type LakeParams } from '../procgen/lake';
import type { PointerSample } from '../tools/types';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

const point = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.'), pressure: S.num('0..1, default 0.8 (full strength).', { minimum: 0, maximum: 1 }) }, ['x', 'y']);

interface BrushArgs {
  points: Array<{ x: number; y: number; pressure?: number }>;
  size?: number;
  hardness?: number;
  strength?: number;
  roughness?: number;
}

const brushArgs = (what: string) =>
  S.obj(
    {
      points: S.arr(point, `The ${what} path, world px; consecutive points are joined.`, { minItems: 1, maxItems: 20000 }),
      size: S.num('Diameter in world px, this stroke only (default 64: a river).', { minimum: 1, maximum: 4096 }),
      hardness: S.num('0..1, this stroke only.', { minimum: 0, maximum: 1 }),
      strength: S.num('0..1, this stroke only.', { minimum: 0, maximum: 1 }),
      roughness: S.num('0..1 ragged banks, this stroke only.', { minimum: 0, maximum: 1 }),
    },
    ['points'],
  );

function summary(ctx: AutomationContext) {
  const ed = ctx.editor();
  const store = ed.raster.get(FRESHWATER_LAYER_ID);
  return { layerId: findFreshwaterLayer(ed.doc)?.id ?? null, tiles: store?.tileCount ?? 0, checksum: store?.checksum() ?? 0 };
}

function requireAtlas(ctx: AutomationContext): void {
  if (ctx.editor().doc.mode !== 'atlas') throw new AutomationError('Freshwater is an atlas feature: this map is a battlemap.');
}

/** Refused edits (locked / hidden / busy layer) are errors, so a batch rolls back. */
function refused(ctx: AutomationContext, changed: boolean, what: string): void {
  const ed = ctx.editor();
  if (!changed && ed.notice && /locked|hidden|Still applying/.test(ed.notice.message)) throw new AutomationError(`${what}: ${ed.notice.message}`);
}

async function toolStroke(ctx: AutomationContext, toolId: 'freshwaterBrush' | 'freshwaterEraser', a: BrushArgs) {
  requireAtlas(ctx);
  const ed = ctx.editor();
  if (!ed.tools.has(toolId)) throw new AutomationError(`No "${toolId}" tool in this editor.`);
  await ensureFreshwaterLayer(ed);
  ed.setTool(toolId);
  const prev = ed.toolOptions(toolId);
  const overrides = Object.fromEntries((['size', 'hardness', 'strength', 'roughness'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k] as number]));
  if (Object.keys(overrides).length) ed.setToolOptions(toolId, overrides);
  const sample = (p: { x: number; y: number; pressure?: number }, i: number): PointerSample => {
    const s = ed.camera.worldToScreen(p);
    return { x: p.x, y: p.y, sx: s.x, sy: s.y, pressure: p.pressure ?? 0.8, pointerType: 'pen', time: i * 8, button: 0, shift: false, alt: false, ctrl: false };
  };
  try {
    ed.pointerDown(sample(a.points[0], 0));
    if (!ed.stroking) throw new AutomationError(ed.notice?.message ?? 'The stroke did not start.');
    for (let i = 1; i < a.points.length; i++) ed.pointerMove(sample(a.points[i], i));
    ed.pointerUp(sample(a.points[a.points.length - 1], a.points.length));
  } finally {
    if (ed.stroking) ed.activeTool?.onCancel?.(ed);
    if (Object.keys(overrides).length) ed.setToolOptions(toolId, prev);
  }
  await ed.idle();
  return summary(ctx);
}

export function registerFreshwaterCommands(r: CommandRegistry): void {
  r.register<BrushArgs>({
    name: 'freshwater.paint',
    writes: ['water', 'layers'],
    description:
      'Paint lakes / rivers along a path with the freshwater brush (always the map-wide freshwater mask, whatever layer is active; added on first use). Over the sea it draws nothing, so a river can run into the sea. One undo step. Returns { layerId, tiles, checksum }.',
    args: brushArgs('brush'),
    run: (ctx, a) => toolStroke(ctx, 'freshwaterBrush', a),
  });

  r.register<BrushArgs>({
    name: 'freshwater.erase',
    description: 'Erase freshwater back to land along a path with the freshwater eraser. One undo step.',
    args: brushArgs('eraser'),
    run: (ctx, a) => toolStroke(ctx, 'freshwaterEraser', a),
  });

  r.register<Partial<LakeParams> & { x: number; y: number }>({
    name: 'lake.add',
    writes: ['water', 'layers'],
    description:
      'Place a procedural lake centred at (x, y) world px - the lake tool\'s click. size = diameter in world px; roughness 0..1 = how far the shore wanders from a circle; detail 0..1 = small shore wiggles; seed picks the shape (same args = same bytes on any machine). Big lakes are rasterised in a worker. One undo step. Returns { changed, bounds (world px), layerId, tiles, checksum }.',
    args: S.obj(
      {
        x: S.num('Centre, world px.'),
        y: S.num('Centre, world px.'),
        size: S.num(`Diameter in world px, default ${LAKE_DEFAULTS.size}.`, { minimum: LAKE_SIZE_MIN, maximum: LAKE_SIZE_MAX }),
        roughness: S.num(`0..1, default ${LAKE_DEFAULTS.roughness}.`, { minimum: 0, maximum: 1 }),
        detail: S.num(`0..1, default ${LAKE_DEFAULTS.detail}.`, { minimum: 0, maximum: 1 }),
        seed: S.int('Shape seed (uint32), default 1.', { minimum: 0, maximum: 4294967295 }),
      },
      ['x', 'y'],
    ),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      const params = normalizeLakeParams(a);
      const changed = await addLake(ed, params);
      refused(ctx, changed, 'lake.add');
      const scale = ed.rasterFor(FRESHWATER_LAYER_ID).scale;
      const b = lakeBounds(params, scale);
      return { changed, bounds: { x: b.mx / scale, y: b.my / scale, width: b.w / scale, height: b.h / scale }, ...summary(ctx) };
    },
  });

  r.register<Record<string, never>>({
    name: 'freshwater.clear',
    description: 'Erase every lake and river on the map (the whole freshwater mask). One undo step.',
    args: S.obj({}),
    run: async (ctx) => {
      requireAtlas(ctx);
      const changed = await clearFreshwater(ctx.editor());
      refused(ctx, changed, 'freshwater.clear');
      return { changed, ...summary(ctx) };
    },
  });

  r.register<Record<string, never>>({
    name: 'freshwater.get',
    writes: [],
    description: 'The freshwater mask: its layer id (null until first use on an older map), tile count and an order-independent checksum of its bytes.',
    args: S.obj({}),
    run: (ctx) => summary(ctx),
  });
}
