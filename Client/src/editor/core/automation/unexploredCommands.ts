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
 *
 * Pure. */
import { findUnexploredLayer, UNEXPLORED_LAYER_ID, UNEXPLORED_STYLES, unexploredFraction, unexploredParams, type UnexploredParams } from '../document/unexplored';
import { editUnexplored, setUnexploredLook, setUnexploredPreview, unexploredUi, type UnexploredArea } from '../unexplored/unexploredActions';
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
}
