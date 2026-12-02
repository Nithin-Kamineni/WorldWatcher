/** Phase 4 placed-object commands for the automation bridge: place a stamp, list, erase, add a
 * stamps layer. Each calls what the UI calls - `Editor.editObjects` (one undo step, or the batch's
 * step), the object tools' layer rule (objects/stampsLayer.ts) and the eraser's hit rule - so an
 * AI edit is indistinguishable from a click. Pure. */
import { findLayer } from '../document/createDocument';
import { newObjectId, type PlacedObject } from '../document/objects';
import type { Editor } from '../Editor';
import { footprintScale } from '../objects/footprint';
import { propAssetId } from '../assets/generatedPropIds';
import { getPropDef, PROP_DEFS } from '../props';
import { ensureStampsLayer, pickStampsLayer } from '../objects/stampsLayer';
import { objectsUnderEraser } from '../tools/objectEraser';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

const DEG = Math.PI / 180;
const layerArg = S.str('A stamps layer id. Default: the active stamps layer, else the first one.');

function stampsLayer(ed: Editor, id: string | undefined, create: true): Promise<string>;
function stampsLayer(ed: Editor, id: string | undefined, create: false): Promise<string | null>;
async function stampsLayer(ed: Editor, id: string | undefined, create: boolean): Promise<string | null> {
  if (id) {
    const l = findLayer(ed.doc, id);
    if (!l) throw new AutomationError(`No layer "${id}".`);
    if (l.kind !== 'stamps') throw new AutomationError(`"${l.name}" is a ${l.kind} layer, not a stamps layer.`);
    return id;
  }
  return create ? ensureStampsLayer(ed) : pickStampsLayer(ed);
}

async function edit(ctx: AutomationContext, layerId: string, label: string, put: PlacedObject[], remove: string[]): Promise<boolean> {
  const ed = ctx.editor();
  const ok = await ed.editObjects(layerId, label, { put, remove });
  if (!ok && ed.objectEditBlocker(layerId)) throw new AutomationError(`${label}: ${ed.objectEditBlocker(layerId)}`);
  return ok;
}

interface PlaceArgs {
  asset: string;
  x: number;
  y: number;
  rotation?: number;
  scale?: number;
  flipX?: boolean;
  flipY?: boolean;
  layer?: string;
}

interface ListArgs {
  layer?: string;
  bbox?: { x: number; y: number; width: number; height: number };
  limit?: number;
}

interface EraseArgs {
  layer?: string;
  ids?: string[];
  circle?: { x: number; y: number; r: number };
}

/** stamp.place / prop.place: one stamp as the stamp tool would put it (grid size on battlemaps,
 * no drop shadow for flat decals). */
async function placeOne(ctx: AutomationContext, a: PlaceArgs) {
  const ed = ctx.editor();
  await ed.assets.ensure([a.asset]);
  const info = ed.assets.get(a.asset);
  if (!info) throw new AutomationError(`Unknown asset "${a.asset}".`);
  const layerId = await stampsLayer(ed, a.layer, true);
  const o: PlacedObject = { id: newObjectId(), asset: a.asset, x: a.x, y: a.y };
  const rot = ((((a.rotation ?? 0) % 360) + 360) % 360) * DEG;
  if (rot > 1e-9) o.rot = rot;
  // Plan/09 ART2b: battlemap art is sized to the grid (scale multiplies that).
  const s = (a.scale ?? 1) * footprintScale(info, ed.doc);
  if (Math.abs(s - 1) > 1e-9) o.scale = s;
  if (a.flipX) o.flipX = true;
  if (a.flipY) o.flipY = true;
  if (ed.doc.mode === 'battlemap' && info.noShadow) o.shadow = null;
  await edit(ctx, layerId, `Place ${info.name}`, [o], []);
  return { id: o.id, layerId, count: ed.objectsOf(layerId).length };
}

export function registerObjectCommands(r: CommandRegistry): void {
  r.register<PlaceArgs>({
    name: 'stamp.place',
    writes: ['symbols', 'layers'],
    description:
      'Place one stamp (an editor_assets id - see the asset browser / catalogue) with its anchor at (x, y) world px, like a click of the stamp tool. rotation = degrees clockwise; scale multiplies the asset\'s default scale. Goes on `layer`, else the active / first stamps layer, else a new "Symbols" layer. One undo step. Returns { id, layerId, count }.',
    args: S.obj(
      {
        asset: S.str('editor_assets id.'),
        x: S.num('Anchor, world px.'),
        y: S.num('Anchor, world px.'),
        rotation: S.num('Degrees clockwise, default 0.'),
        scale: S.num('Default 1.', { minimum: 0.01, maximum: 64 }),
        flipX: S.bool('Mirror left-right.'),
        flipY: S.bool('Mirror top-bottom.'),
        layer: layerArg,
      },
      ['asset', 'x', 'y'],
    ),
    run: (ctx, a) => placeOne(ctx, a),
  });

  // Plan/09 ART5: the procedural props (core/props) - client-side catalogue rows `gen:<id>:<seed>`.
  r.register<{ mode?: 'atlas' | 'battlemap'; category?: string }>({
    name: 'prop.list',
    writes: [],
    description:
      'The procedural props (generated painted battlemap props and ink atlas symbols): { id, name, mode, style, category, sub, shadow, pxPerSquare, seeds, assetIds }. Place one with prop.place, or pick its assetIds with asset.pick - they are ordinary stamps ("gen:<id>:<seed>").',
    args: S.obj({ mode: S.oneOf(['atlas', 'battlemap']), category: S.str('Only this category.') }),
    run: (_ctx, a) => ({
      props: PROP_DEFS.filter((d) => (!a.mode || d.mode === a.mode) && (!a.category || d.category === a.category)).map((d) => ({
        id: d.id,
        name: d.name,
        mode: d.mode,
        style: d.style,
        category: d.category,
        sub: d.sub,
        shadow: d.shadow,
        pxPerSquare: d.pxPerSquare ?? null,
        seeds: d.seeds,
        assetIds: d.seeds.map((seed) => propAssetId(d.id, seed)),
      })),
    }),
  });

  r.register<Omit<PlaceArgs, 'asset'> & { prop: string; seed?: number }>({
    name: 'prop.place',
    writes: ['symbols', 'layers'],
    description: 'Place one procedural prop (see prop.list) like stamp.place: `seed` picks the variant (default the first). On a battlemap it lands at grid size; flat decals get no drop shadow. One undo step. Returns { id, layerId, count, asset }.',
    args: S.obj(
      {
        prop: S.str('A prop id from prop.list, e.g. "rock-cluster" or "ink-volcano".'),
        seed: S.int('Variant seed (prop.list `seeds`).'),
        x: S.num('Anchor, world px.'),
        y: S.num('Anchor, world px.'),
        rotation: S.num('Degrees clockwise, default 0.'),
        scale: S.num('Default 1.', { minimum: 0.01, maximum: 64 }),
        flipX: S.bool('Mirror left-right.'),
        flipY: S.bool('Mirror top-bottom.'),
        layer: layerArg,
      },
      ['prop', 'x', 'y'],
    ),
    run: async (ctx, a) => {
      const def = getPropDef(a.prop);
      if (!def) throw new AutomationError(`No procedural prop "${a.prop}" (see prop.list).`);
      const asset = propAssetId(def.id, a.seed ?? def.seeds[0]);
      const { prop: _p, seed: _s, ...rest } = a;
      return { ...(await placeOne(ctx, { ...rest, asset })), asset };
    },
  });

  r.register<ListArgs>({
    name: 'objects.list',
    writes: [],
    description:
      'The objects on a stamps layer (default: the active / first one), optionally only those whose box overlaps `bbox` (world px). Each is { id, asset, x, y, rotation (degrees), scale, flipX, flipY, z, ... } as stored. Returns { layerId, total, returned, objects } - at most `limit` (default 1000).',
    args: S.obj({
      layer: layerArg,
      bbox: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 0 }), height: S.num('', { minimum: 0 }) }, ['x', 'y', 'width', 'height'], 'World px.'),
      limit: S.int('Default 1000.', { minimum: 1, maximum: 100000 }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layerId = await stampsLayer(ed, a.layer, false);
      if (!layerId) return { layerId: null, total: 0, returned: 0, objects: [] };
      const all = a.bbox ? ed.objectIndex.search({ minX: a.bbox.x, minY: a.bbox.y, maxX: a.bbox.x + a.bbox.width, maxY: a.bbox.y + a.bbox.height }, layerId).map((e) => e.obj) : ed.objectsOf(layerId);
      const limit = a.limit ?? 1000;
      const objects = all.slice(0, limit).map(({ rot, ...o }) => ({ ...o, rotation: rot ? Math.round((rot / DEG) * 1000) / 1000 : 0 }));
      return { layerId, total: all.length, returned: objects.length, objects };
    },
  });

  r.register<EraseArgs>({
    name: 'objects.erase',
    description:
      'Erase objects from ONE stamps layer (default: the active / first one): the given `ids`, and/or everything the object eraser would take with a brush of radius r at (x, y) - anchors inside the circle, or a rect under its centre. One undo step. Returns { erased, remaining }.',
    args: S.obj({
      layer: layerArg,
      ids: S.arr(S.str(), 'Object ids (unknown ids are ignored).', { maxItems: 100000 }),
      circle: S.obj({ x: S.num(), y: S.num(), r: S.num('', { minimum: 0 }) }, ['x', 'y', 'r'], 'World px.'),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!a.ids?.length && !a.circle) throw new AutomationError('Give `ids` and/or `circle`.');
      const layerId = await stampsLayer(ed, a.layer, false);
      if (!layerId) return { erased: 0, remaining: 0 };
      const present = new Set(ed.objectsOf(layerId).map((o) => o.id));
      const ids = new Set((a.ids ?? []).filter((id) => present.has(id)));
      if (a.circle) for (const id of objectsUnderEraser(ed, layerId, a.circle.x, a.circle.y, a.circle.r)) ids.add(id);
      if (ids.size) await edit(ctx, layerId, 'Erase objects', [], [...ids]);
      return { erased: ids.size, remaining: ed.objectsOf(layerId).length };
    },
  });

  r.register<{ name?: string }>({
    name: 'objects.layer.add',
    writes: ['layers'],
    description: 'Add a stamps layer (Objects group; Y-sorted, drop shadow on for battlemaps) and make it active. One undo step. Returns { layerId }.',
    args: S.obj({ name: S.str('Default "Symbols".') }),
    run: async (ctx, a) => ({ layerId: await ctx.editor().addLayer('stamps', a.name ?? 'Symbols') }),
  });
}
