/** Plan/10 GLB1 automation: the Unexplored ("terra incognita") blackout of an atlas map. One entry
 * per action, each calling exactly what the UI calls (core/unexplored/unexploredActions.ts):
 *
 *   unexplored.reveal / unexplored.hide  - an area: `all`, a `rect`, a `polygon` ({x, y}[] image
 *                                          px), a `territory` id, or the lasso `selection`. ONE
 *                                          undo step each (or the batch's one step).
 *   unexplored.hideAll / revealAll       - the whole map (the palette's "Hide everything").
 *   unexplored.setStyle                  - parchment / black / mist, edge softness, GM veil, label.
 *   unexplored.preview                   - "Preview as players" on / off (view state, not saved).
 *   unexplored.get                       - the layer's state: tiles, checksum, % hidden, look.
 *   unexplored.revealPath / revealTerritory / revealCell
 *                                        - Plan 12 S10 R8: a band along a polyline, a territory
 *                                          with a soft edge, one grid cell (core/unexplored/
 *                                          revealShapes.ts, what the tools' "Reveal by" calls).
 *
 * Pure. */
import { findUnexploredLayer, UNEXPLORED_LAYER_ID, UNEXPLORED_STYLES, unexploredFraction, unexploredParams, type UnexploredParams } from '../document/unexplored';
import { editUnexplored, setUnexploredLook, setUnexploredPreview, unexploredUi, type UnexploredArea } from '../unexplored/unexploredActions';
import { defaultRevealWidth, revealAlongPath, revealCell, revealTerritory } from '../unexplored/revealShapes';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

interface AreaArgs {
  all?: boolean;
  rect?: { x: number; y: number; width: number; height: number };
  polygon?: Array<{ x: number; y: number }>;
  territory?: string;
  selection?: boolean;
}

const areaSchema = (verb: string) =>
  S.obj({
    all: S.bool(`true: ${verb} the whole map.`),
    rect: S.obj({ x: S.num('Image px.'), y: S.num('Image px.'), width: S.num('Image px.'), height: S.num('Image px.') }, ['x', 'y', 'width', 'height'], `A rectangle to ${verb}.`),
    polygon: S.arr(S.obj({ x: S.num('Image px.'), y: S.num('Image px.') }, ['x', 'y']), `A closed polygon to ${verb} (image px).`, { minItems: 3, maxItems: 20000 }),
    territory: S.str(`A territory (regions item) id: ${verb} its smoothed outline.`),
    selection: S.bool(`true: ${verb} the current lasso selection.`),
  });

function toArea(a: AreaArgs, editorHasSelection: boolean): UnexploredArea {
  // No area at all (the command palette's direct run): the lasso selection.
  if (!a.all && !a.rect && !a.polygon && !a.territory && !a.selection) {
    if (editorHasSelection) return { kind: 'selection' };
    throw new AutomationError('Give exactly one of: all, rect, polygon, territory, selection (or draw a lasso selection first).');
  }
  const given = [a.all ? 'all' : null, a.rect ? 'rect' : null, a.polygon ? 'polygon' : null, a.territory ? 'territory' : null, a.selection ? 'selection' : null].filter(Boolean);
  if (given.length !== 1) throw new AutomationError('Give exactly one of: all, rect, polygon, territory, selection.');
  if (a.all) return { kind: 'all' };
  if (a.rect) return { kind: 'rect', ...a.rect };
  if (a.polygon) return { kind: 'polygon', points: a.polygon };
  if (a.territory) return { kind: 'territory', id: a.territory };
  return { kind: 'selection' };
}

function requireAtlas(ctx: AutomationContext): void {
  if (ctx.editor().doc.mode !== 'atlas') throw new AutomationError('The Unexplored layer is an atlas feature: this map is a battlemap.');
}

function summary(ctx: AutomationContext) {
  const ed = ctx.editor();
  const layer = findUnexploredLayer(ed.doc);
  const store = layer ? ed.raster.get(layer.id) : undefined;
  return {
    layerId: layer?.id ?? null,
    tiles: store?.tileCount ?? 0,
    checksum: store?.checksum() ?? 0,
    fraction: store ? Math.round(unexploredFraction(store) * 10000) / 10000 : 0,
    look: layer ? unexploredParams(layer) : null,
    preview: unexploredUi(ed).preview,
  };
}

async function runArea(ctx: AutomationContext, reveal: boolean, a: AreaArgs) {
  requireAtlas(ctx);
  const ed = ctx.editor();
  const res = await editUnexplored(ed, reveal, toArea(a, ed.selection.active));
  // A refused edit (locked / hidden / busy layer, a missing territory) is an error, so a batch rolls back.
  if (!res.changed && res.reason && /locked|hidden|Still applying|No territory|Nothing is selected|empty/.test(res.reason)) throw new AutomationError(`unexplored.${reveal ? 'reveal' : 'hide'}: ${res.reason}`);
  await ed.idle();
  return { changed: res.changed, ...(res.reason && !res.changed ? { reason: res.reason } : {}), ...summary(ctx) };
}

export function registerUnexploredCommands(r: CommandRegistry): void {
  r.register<AreaArgs>({
    name: 'unexplored.reveal',
    writes: ['unexplored', 'layers'],
    title: 'Reveal selection (unexplored)',
    description:
      'Reveal part of an ATLAS map to players (erase the Unexplored blackout): exactly one of all / rect / polygon ({x, y}[] image px) / territory (id) / selection (the lasso; also what no arguments mean). One undo step. Returns { changed, layerId, tiles, checksum, fraction (0..1 of the map still unexplored), look, preview }.',
    args: areaSchema('reveal'),
    run: (ctx, a) => runArea(ctx, true, a),
  });

  r.register<AreaArgs>({
    name: 'unexplored.hide',
    title: 'Hide selection (unexplored)',
    description:
      'Hide part of an ATLAS map from players (paint the Unexplored blackout; the layer is added on first use): exactly one of all / rect / polygon / territory / selection. Players never see what is under it: the player render draws it opaque and the player filter drops pins, labels and territories under it. One undo step. Same result as unexplored.reveal.',
    args: areaSchema('hide'),
    run: (ctx, a) => runArea(ctx, false, a),
  });

  r.register<Record<string, never>>({
    name: 'unexplored.hideAll',
    writes: ['unexplored', 'layers'],
    title: 'Hide everything (unexplored)',
    description: 'Put the whole ATLAS map under the Unexplored blackout (players see only what is revealed later). One undo step. = unexplored.hide {all: true}.',
    args: S.obj({}),
    run: (ctx) => runArea(ctx, false, { all: true }),
  });

  r.register<Record<string, never>>({
    name: 'unexplored.revealAll',
    title: 'Reveal everything (unexplored)',
    description: 'Clear the Unexplored blackout from the whole map. One undo step. = unexplored.reveal {all: true}.',
    args: S.obj({}),
    run: (ctx) => runArea(ctx, true, { all: true }),
  });

  r.register<Partial<UnexploredParams> & { label?: string }>({
    name: 'unexplored.setStyle',
    writes: ['unexplored', 'layers'],
    title: 'Unexplored style…',
    description:
      'The blackout\'s look: style (parchment "terra incognita" - the default -, black or mist; what players see), edge 0..1 (softness of the torn edge), gmOpacity 0..1 (the GM\'s veil, default 0.55), label (words drawn faintly across it, e.g. "Terra incognita"; "" = none). One undo step. Returns the state like unexplored.get.',
    args: S.obj({
      style: S.oneOf(UNEXPLORED_STYLES, 'parchment | black | mist.'),
      edge: S.num('0..1 edge softness.', { minimum: 0, maximum: 1 }),
      gmOpacity: S.num('0..1 GM veil opacity.', { minimum: 0, maximum: 1 }),
      label: S.str('Text drawn across the blackout ("" = none).', { maxLength: 64 }),
    }, ['style']),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      const patch: Partial<UnexploredParams> = {};
      if (a.style !== undefined) patch.style = a.style;
      if (a.edge !== undefined) patch.edge = a.edge;
      if (a.gmOpacity !== undefined) patch.gmOpacity = a.gmOpacity;
      if (a.label !== undefined) patch.label = a.label;
      const res = await setUnexploredLook(ed, patch);
      await ed.idle();
      return { changed: res.changed, ...summary(ctx) };
    },
  });

  r.register<{ on: boolean }>({
    name: 'unexplored.preview',
    title: 'Preview as players (unexplored)…',
    description: '"Preview as players": on draws the blackout opaque in its style (exactly what the player render shows); off is the GM\'s veil with a dashed edge. View state only (not saved, not an undo step). Returns the state like unexplored.get.',
    args: S.obj({ on: S.bool('true = preview as players.') }, ['on']),
    run: (ctx, a) => {
      setUnexploredPreview(ctx.editor(), !!a.on);
      return summary(ctx);
    },
  });

  r.register<Record<string, never>>({
    name: 'unexplored.get',
    writes: [],
    description: `The Unexplored layer: its id (null until first use; it is always "${UNEXPLORED_LAYER_ID}"), mask tile count, an order-independent checksum, the fraction of the map still unexplored (0..1), its look and whether "Preview as players" is on.`,
    args: S.obj({}),
    run: (ctx) => summary(ctx),
  });

  registerRevealShapeCommands(r); // Plan 12 S10 R8: revealPath / revealTerritory / revealCell
}

// ------------------------------------------------------------------------------ Plan 12 S10 R8

/** `points` as given: {x, y}[] or a flat [x0, y0, x1, y1, ...] number list -> flat image px. */
export function flatRevealPoints(points: unknown): number[] {
  if (!Array.isArray(points)) throw new AutomationError('points must be an array of {x, y} or a flat [x0, y0, x1, y1, ...] list (image px).');
  const out: number[] = [];
  if (points.every((p) => typeof p === 'number')) {
    if (points.length % 2) throw new AutomationError('A flat points list needs an even count (x, y pairs).');
    for (const n of points as number[]) {
      if (!Number.isFinite(n)) throw new AutomationError('points must be finite numbers.');
      out.push(n);
    }
  } else {
    for (const p of points) {
      const x = (p as { x?: unknown } | null)?.x;
      const y = (p as { y?: unknown } | null)?.y;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) throw new AutomationError('Each point must be {x, y} in image px.');
      out.push(x, y);
    }
  }
  if (out.length < 2) throw new AutomationError('points needs at least one point.');
  return out;
}

/** Shapes the revealShapes calls refuse with a notice (no blackout, battlemap, locked layer) come
 * back as `changed: false`; the commands turn the "nothing to reveal" ones into errors only when
 * the layer itself refused (so a batch rolls back), like unexplored.reveal. */
async function shapeResult(ctx: AutomationContext, name: string, changed: boolean) {
  const ed = ctx.editor();
  const layer = findUnexploredLayer(ed.doc);
  const blocked = layer ? ed.raster.get(layer.id) && ed.rasterEditBlocker(layer.id) : null;
  if (!changed && blocked) throw new AutomationError(`${name}: ${blocked}`);
  await ed.idle();
  return { changed, ...summary(ctx) };
}

export function registerRevealShapeCommands(r: CommandRegistry): void {
  r.register<{ points: unknown; width?: number; softness?: number; hide?: boolean }>({
    name: 'unexplored.revealPath',
    writes: ['unexplored', 'layers'],
    title: 'Reveal along a path (unexplored)…',
    description:
      'Reveal (or with hide: true, hide) a band along a polyline on an ATLAS map: points = {x, y}[] or a flat [x0, y0, x1, y1, ...] list (image px), width = band width in image px (default 2% of the long edge), softness 0..1 (default 0.5). Seam-aware on globe maps. One undo step. Returns { changed, ...unexplored.get }.',
    args: S.obj(
      {
        points: S.arr(S.any('{x, y} or a number.'), 'The path: {x, y}[] or flat numbers, image px.', { minItems: 1, maxItems: 40000 }),
        width: S.num('Band width, image px.', { minimum: 1 }),
        softness: S.num('0..1 edge softness.', { minimum: 0, maximum: 1 }),
        hide: S.bool('true = paint the blackout back along the path.'),
      },
      ['points'],
    ),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      const pts = flatRevealPoints(a.points);
      const changed = await revealAlongPath(ed, pts, { widthPx: a.width ?? defaultRevealWidth(ed.doc.canvas), softness: a.softness ?? 0.5, hide: !!a.hide });
      return shapeResult(ctx, 'unexplored.revealPath', changed);
    },
  });

  r.register<{ id: string; softness?: number; hide?: boolean }>({
    name: 'unexplored.revealTerritory',
    writes: ['unexplored', 'layers'],
    title: 'Reveal a territory (unexplored)…',
    description: 'Reveal (or with hide: true, hide) everything inside a territory\'s smoothed outline with a soft edge (softness 0..1, default 0.5) on an ATLAS map. One undo step. Returns { changed, ...unexplored.get }.',
    args: S.obj({ id: S.str('Territory (regions item) id.'), softness: S.num('0..1 edge softness.', { minimum: 0, maximum: 1 }), hide: S.bool('true = hide it instead.') }, ['id']),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const ed = ctx.editor();
      if (!ed.vectorItem('regions', a.id)) throw new AutomationError(`No territory "${a.id}".`);
      const changed = await revealTerritory(ed, a.id, { softness: a.softness ?? 0.5, hide: !!a.hide });
      return shapeResult(ctx, 'unexplored.revealTerritory', changed);
    },
  });

  r.register<{ x: number; y: number; hide?: boolean; size?: number }>({
    name: 'unexplored.revealCell',
    writes: ['unexplored', 'layers'],
    title: 'Reveal a grid cell (unexplored)…',
    description:
      'Reveal (or with hide: true, hide) the grid cell under (x, y) image px on an ATLAS map - the map\'s grid when it has one, else a flat-top hex of `size` px (default 4% of the long edge). Crisp-edged. One undo step. Returns { changed, ...unexplored.get }.',
    args: S.obj({ x: S.num('Image px.'), y: S.num('Image px.'), hide: S.bool('true = hide the cell instead.'), size: S.num('Hex size (flat-to-flat px) on a map without a grid.', { minimum: 4 }) }, ['x', 'y']),
    run: async (ctx, a) => {
      requireAtlas(ctx);
      const changed = await revealCell(ctx.editor(), a.x, a.y, { hide: !!a.hide, size: a.size });
      return shapeResult(ctx, 'unexplored.revealCell', changed);
    },
  });
}
