/** Phase 3 texture-paint commands for the automation bridge: the material library, a texture
 * layer's material list, and the multi-material texture brush / eraser. One `register` per action,
 * each calling exactly what the UI calls - a stroke drives the texture tool's own pointer handlers
 * (dab spacing, flow, opacity, locks, the undo label), and the material list goes through
 * paint/texturePaintActions like the picker. Pure. */
import { findLayer } from '../document/createDocument';
import { MATERIALS, MAX_MATERIALS, getMaterial, splatRasterId } from '../paint/materials';
import { MATERIAL_SCALE_MAX, MATERIAL_SCALE_MIN, SPLAT_TARGETS, materialScale, splatTarget, type SplatTarget } from '../paint/splat';
import { ensureMaterialSlot, materialsOf, moveMaterialSlot, removeMaterialSlot, setLayerMaterials, slotSummary, texturePaintLayer } from '../paint/texturePaintActions';
import { TEXTURE_BRUSH_ID, TEXTURE_ERASER_ID } from '../tools/textureTools';
import type { PointerSample } from '../tools/types';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

const point = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.'), pressure: S.num('0..1, default 0.8 (full flow).', { minimum: 0, maximum: 1 }) }, ['x', 'y']);
const layerArg = S.str('Texture-paint layer (default: the active one, else the first texture layer).');

interface StrokeArgs {
  points: Array<{ x: number; y: number; pressure?: number }>;
  layerId?: string;
  size?: number;
  hardness?: number;
  opacity?: number;
  flow?: number;
  spacing?: number;
  jitter?: number;
}

interface PaintArgs extends StrokeArgs {
  material?: string;
  slot?: number;
}

const strokeProps = (what: string) => ({
  points: S.arr(point, `The ${what} path, world px; consecutive points are joined.`, { minItems: 1, maxItems: 20000 }),
  layerId: layerArg,
  size: S.num('Diameter in world px, this stroke only.', { minimum: 1, maximum: 4096 }),
  hardness: S.num('0..1 tip hardness (0.3 soft, 0.95 hard), this stroke only.', { minimum: 0, maximum: 1 }),
  opacity: S.num('0..1 the most this stroke can cover, this stroke only.', { minimum: 0, maximum: 1 }),
  flow: S.num('0..1 how much each dab adds, this stroke only.', { minimum: 0, maximum: 1 }),
  spacing: S.num('Gap between dabs as a fraction of the radius, this stroke only.', { minimum: 0.05, maximum: 1 }),
  jitter: S.num('0..1 scatter each dab by this fraction of the radius, this stroke only.', { minimum: 0, maximum: 1 }),
});

function layerOrThrow(ctx: AutomationContext, layerId?: string) {
  const ed = ctx.editor();
  if (layerId) {
    const l = findLayer(ed.doc, layerId);
    if (!l) throw new AutomationError(`No layer "${layerId}". The document query lists the layers.`);
    if (l.kind !== 'texturePaint') throw new AutomationError(`"${l.name}" is a ${l.kind} layer - splat commands work on texturePaint layers.`);
    return l;
  }
  const l = texturePaintLayer(ed);
  if (!l) throw new AutomationError('This map has no texture paint layer. Add one with layer.add {kind: "texturePaint"}.');
  return l;
}

/** A stroke through the texture tool's own pointer handlers. */
async function toolStroke(ctx: AutomationContext, toolId: string, layerId: string, a: StrokeArgs, slot?: number) {
  const ed = ctx.editor();
  ed.setActiveLayer(layerId);
  ed.setTool(toolId);
  const prev = ed.toolOptions(toolId);
  const keys = ['size', 'hardness', 'opacity', 'flow', 'spacing', 'jitter'] as const;
  const overrides: Record<string, number> = Object.fromEntries(keys.filter((k) => a[k] !== undefined).map((k) => [k, a[k] as number]));
  if (slot !== undefined) overrides.material = slot;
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
  const layer = findLayer(ed.doc, layerId)!;
  return { layerId, slots: slotSummary(ed, layer) };
}

export function registerTexturePaintCommands(r: CommandRegistry): void {
  r.register<{ source?: 'generated' | 'wonderdraft' | 'bank' }>({
    name: 'material.list',
    writes: [],
    description:
      'The material library: 12 generated procedural floor materials (grass, dry-grass, dirt, mud, sand, rock, cobble, snow, ice, forest-floor, swamp, lava), the Wonderdraft parchment grounds ("wd:Paper", ...) and 22 CC0 photo textures from the asset bank ("bank:lush-grass", "bank:cobbles", ...). Use the ids with splat.paint / splat.setLayerMaterials.',
    args: S.obj({ source: S.oneOf(['generated', 'wonderdraft', 'bank'], 'Only this source (bank = the asset bank CC0 photo textures, "bank:<name>").') }),
    run: (_ctx, a) => MATERIALS.filter((m) => !a.source || m.source === a.source).map((m) => ({ id: m.id, name: m.name, source: m.source, group: m.group, flat: m.flat, repeatPx: m.repeatPx })),
  });

  r.register<{ layerId?: string }>({
    name: 'splat.getLayer',
    writes: [],
    description: 'A texture layer\'s material slots: slot index, material id and name, painted tile count, and the raster id of its weight store (slot 0 = the layer id, slot i = "<layerId>~m<i>").',
    args: S.obj({ layerId: layerArg }),
    run: (ctx, a) => {
      const layer = layerOrThrow(ctx, a.layerId);
      return { layerId: layer.id, name: layer.name, maxMaterials: MAX_MATERIALS, slots: slotSummary(ctx.editor(), layer) };
    },
  });

  r.register<{ layerId?: string; materials: string[] }>({
    name: 'splat.setLayerMaterials',
    writes: ['ground', 'layers'],
    description:
      'Replace a texture layer\'s material list (1-16 ids from material.list; list index = slot). Changing an id re-skins what is already painted in that slot; slots past a shorter list are cleared in the same undo step. One undo step.',
    args: S.obj({ layerId: layerArg, materials: S.arr(S.str('Material id.'), 'Material ids, slot order.', { minItems: 1, maxItems: MAX_MATERIALS }) }, ['materials']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = layerOrThrow(ctx, a.layerId);
      const bad = a.materials.find((m) => !getMaterial(m));
      if (bad) throw new AutomationError(`Unknown material "${bad}". material.list has the ids.`);
      if (!(await setLayerMaterials(ed, layer.id, a.materials))) throw new AutomationError(ed.notice?.message ?? 'The material list was not changed.');
      return { layerId: layer.id, slots: slotSummary(ed, findLayer(ed.doc, layer.id)!) };
    },
  });

  // ED3a 4 (Plan/11 UI3): removing or moving a material in the MIDDLE of the list has to carry
  // the painted weights with it - the slot index is both the list index and the `~m<i>` store.
  r.register<{ layerId?: string; slot: number }>({
    name: 'splat.removeMaterial',
    description:
      'Remove one material from a texture layer, moving every slot below it up one - painted weights included - as ONE undo step. The layer keeps at least one material.',
    args: S.obj({ layerId: layerArg, slot: S.int(`Slot to remove, 0..${MAX_MATERIALS - 1}.`, { minimum: 0, maximum: MAX_MATERIALS - 1 }) }, ['slot']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = layerOrThrow(ctx, a.layerId);
      if (a.slot >= materialsOf(ed, layer).length) throw new AutomationError(`Slot ${a.slot} is past the end of the list (splat.getLayer has the slots).`);
      if (!(await removeMaterialSlot(ed, layer.id, a.slot))) throw new AutomationError(ed.notice?.message ?? 'The material was not removed.');
      return { layerId: layer.id, slots: slotSummary(ed, findLayer(ed.doc, layer.id)!) };
    },
  });

  r.register<{ layerId?: string; from: number; to: number }>({
    name: 'splat.moveMaterial',
    description: 'Move a material to another slot, carrying its painted weights. One undo step.',
    args: S.obj(
      {
        layerId: layerArg,
        from: S.int(`Slot to move, 0..${MAX_MATERIALS - 1}.`, { minimum: 0, maximum: MAX_MATERIALS - 1 }),
        to: S.int(`Where it ends up, 0..${MAX_MATERIALS - 1}.`, { minimum: 0, maximum: MAX_MATERIALS - 1 }),
      },
      ['from', 'to'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = layerOrThrow(ctx, a.layerId);
      const n = materialsOf(ed, layer).length;
      if (a.from >= n || a.to >= n) throw new AutomationError(`This layer has ${n} slots (0..${n - 1}).`);
      if (!(await moveMaterialSlot(ed, layer.id, a.from, a.to))) throw new AutomationError(ed.notice?.message ?? 'The material was not moved.');
      return { layerId: layer.id, slots: slotSummary(ed, findLayer(ed.doc, layer.id)!) };
    },
  });

  r.register<{ layerId?: string; target?: SplatTarget; materialScale?: number }>({
    name: 'splat.setLayer',
    description:
      'Set a texture layer\'s draw settings. `target`: what the materials may cover on an atlas map - "land" (default there), "water" or "all"; clipped at draw time on the drawn coastline, never baked into the weights (battlemaps have no land: always "all"). `materialScale`: multiplier on every material\'s own repeat size (material.list repeatPx) - 1 = native battlemap size (rock flagstones ~100 px across), 0.25 = 4x smaller (the atlas default); battlemap default 1. One undo step.',
    args: S.obj({
      layerId: layerArg,
      target: S.oneOf([...SPLAT_TARGETS], 'What the layer may cover (atlas maps only).'),
      materialScale: S.num(`Multiplier on each material's repeat size, ${MATERIAL_SCALE_MIN}..${MATERIAL_SCALE_MAX}.`, { minimum: MATERIAL_SCALE_MIN, maximum: MATERIAL_SCALE_MAX }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = layerOrThrow(ctx, a.layerId);
      if (a.target === undefined && a.materialScale === undefined) throw new AutomationError('Pass target and/or materialScale.');
      if (a.target !== undefined && a.target !== 'all' && ed.doc.mode !== 'atlas') throw new AutomationError('A battlemap has no land: texture layers there always cover everything (target "all").');
      const params = { ...layer.params };
      if (a.target !== undefined) params.target = a.target;
      if (a.materialScale !== undefined) params.materialScale = a.materialScale;
      await ed.setLayer(layer.id, { params }, `"${layer.name}" texture settings`);
      const next = findLayer(ed.doc, layer.id)!;
      return { layerId: layer.id, target: splatTarget(next, ed.doc), materialScale: materialScale(next, ed.doc) };
    },
  });

  r.register<PaintArgs>({
    name: 'splat.paint',
    writes: ['ground', 'layers'],
    description:
      'Paint a material along a path with the multi-material texture brush: raises that material and lowers the others under the brush, so materials blend softly (grass -> sand -> mud). Pick it by `material` id (added to the layer\'s list if missing - its own undo step outside a batch) or by `slot`. One undo step for the stroke however many materials it touched.',
    args: S.obj({ ...strokeProps('brush'), material: S.str('Material id (material.list).'), slot: S.int('Slot index in the layer\'s list (splat.getLayer).', { minimum: 0, maximum: MAX_MATERIALS - 1 }) }, ['points']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = layerOrThrow(ctx, a.layerId);
      let slot = a.slot;
      if (a.material !== undefined) {
        if (!getMaterial(a.material)) throw new AutomationError(`Unknown material "${a.material}". material.list has the ids.`);
        slot = await ensureMaterialSlot(ed, layer.id, a.material);
        if (slot < 0) throw new AutomationError(`"${layer.name}" already holds ${MAX_MATERIALS} materials; swap one with splat.setLayerMaterials.`);
      }
      const list = materialsOf(ed, findLayer(ed.doc, layer.id)!);
      if (slot === undefined) slot = 0;
      if (slot >= list.length) throw new AutomationError(`"${layer.name}" has ${list.length} material slots (0-${list.length - 1}).`);
      return { ...(await toolStroke(ctx, TEXTURE_BRUSH_ID, layer.id, a, slot)), slot, material: list[slot], rasterId: splatRasterId(layer.id, slot) };
    },
  });

  r.register<StrokeArgs>({
    name: 'splat.erase',
    description: 'Erase every material along a path with the texture eraser (all weights scale down together). One undo step.',
    args: S.obj(strokeProps('eraser'), ['points']),
    run: async (ctx, a) => {
      const layer = layerOrThrow(ctx, a.layerId);
      return toolStroke(ctx, TEXTURE_ERASER_ID, layer.id, a);
    },
  });
}
