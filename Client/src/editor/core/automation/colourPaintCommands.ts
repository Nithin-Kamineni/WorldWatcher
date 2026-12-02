/** Phase 3 colour-painter commands for the automation bridge: colour brush / eraser, bucket fill,
 * eyedropper, the brush colour and palettes, RGBA colour layers and layer blend modes. Each one
 * calls exactly what the UI calls - a brush command drives the colour tool's own pointer
 * handlers (dab spacing, velocity, locks and the undo label match a user stroke), fill / pick go
 * through paint/colourActions. One `register` per action. Pure. */
import { findLayer } from '../document/createDocument';
import { BLEND_MODES, type BlendMode } from '../document/types';
import { COLOUR_BRUSH_ID, COLOUR_ERASER_ID, brushColour, colourFill, colourLayerFor, pickColour, setBrushColour } from '../paint/colourActions';
import { parseHex, toHex } from '../paint/colourBlend';
import { COLOUR_TIPS, type ColourTip } from '../paint/colourBrush';
import { FILL_MODES, type FillMode } from '../paint/colourFill';
import { COLOUR_TARGETS, colourTarget, isRgbaColourLayer, rgbaColourParams, type ColourTarget } from '../paint/colourLayer';
import { recentColours, themePalette } from '../paint/colourPalette';
import type { PointerSample } from '../tools/types';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

const point = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.'), pressure: S.num('0..1 pen pressure, default full.', { minimum: 0, maximum: 1 }) }, ['x', 'y']);
const colourArg = S.str('"#rrggbb". Default: the current brush colour.', { minLength: 6, maxLength: 7 });
const layerArg = S.str('RGBA colour layer id (default: the active colour layer, else the first one).');

interface StrokeArgs {
  points: Array<{ x: number; y: number; pressure?: number }>;
  colour?: string;
  size?: number;
  opacity?: number;
  velocity?: number;
  tip?: ColourTip;
  msPerPoint?: number;
  layerId?: string;
}

const strokeArgs = (what: string, paint: boolean) =>
  S.obj(
    {
      points: S.arr(point, `The ${what} path, world px; consecutive points are joined.`, { minItems: 1, maxItems: 20000 }),
      ...(paint ? { colour: colourArg, tip: S.oneOf(COLOUR_TIPS, 'Brush tip, this stroke only.') } : {}),
      size: S.num('Diameter in world px, this stroke only.', { minimum: 1, maximum: 4096 }),
      opacity: S.num('0..1 cap for the stroke, this stroke only.', { minimum: 0, maximum: 1 }),
      velocity: S.num('0..1 build-up rate (1 = reach the opacity at once), this stroke only.', { minimum: 0, maximum: 1 }),
      msPerPoint: S.num('Simulated time between points (velocity is speed-sensitive). Default 16.', { minimum: 1, maximum: 1000 }),
      layerId: layerArg,
    },
    ['points'],
  );

function colourLayerOrThrow(ctx: AutomationContext, layerId?: string) {
  const ed = ctx.editor();
  if (layerId) {
    const l = findLayer(ed.doc, layerId);
    if (!l) throw new AutomationError(`No layer "${layerId}". The document query lists the layers.`);
    if (!isRgbaColourLayer(l)) throw new AutomationError(`"${l.name}" is not a per-pixel colour layer (params.format "rgba"). Make one with colour.addLayer.`);
    return l;
  }
  const l = colourLayerFor(ed);
  if (!l) throw new AutomationError('This map has no per-pixel colour layer. Run colour.addLayer first.');
  return l;
}

function hexOrThrow(s: string): number {
  const n = parseHex(s);
  if (n === null) throw new AutomationError(`"${s}" is not a #rrggbb colour.`);
  return n;
}

/** A stroke through the colour tool's own pointer handlers. */
async function colourStroke(ctx: AutomationContext, toolId: string, a: StrokeArgs) {
  const ed = ctx.editor();
  const layer = colourLayerOrThrow(ctx, a.layerId);
  ed.setTool(toolId);
  ed.setActiveLayer(layer.id);
  const prevTool = ed.toolOptions(toolId);
  const prevBrush = ed.toolOptions(COLOUR_BRUSH_ID);
  const over: Record<string, number> = {};
  if (a.size !== undefined) over.size = a.size;
  if (a.opacity !== undefined) over.strength = a.opacity;
  if (a.velocity !== undefined) over.velocity = a.velocity;
  const brushOver: Record<string, number> = {};
  if (a.colour !== undefined) brushOver.colour = hexOrThrow(a.colour);
  if (a.tip !== undefined) brushOver.tip = COLOUR_TIPS.indexOf(a.tip);
  if (Object.keys(over).length) ed.setToolOptions(toolId, over);
  if (Object.keys(brushOver).length) ed.setToolOptions(COLOUR_BRUSH_ID, brushOver);
  const dt = a.msPerPoint ?? 16;
  const sample = (p: { x: number; y: number; pressure?: number }, i: number): PointerSample => {
    const s = ed.camera.worldToScreen(p);
    return { x: p.x, y: p.y, sx: s.x, sy: s.y, pressure: p.pressure ?? 0, pointerType: 'pen', time: i * dt, button: 0, shift: false, alt: false, ctrl: false };
  };
  try {
    ed.pointerDown(sample(a.points[0], 0));
    if (!ed.stroking) throw new AutomationError(ed.notice?.message ?? 'The stroke did not start.');
    for (let i = 1; i < a.points.length; i++) ed.pointerMove(sample(a.points[i], i));
    ed.pointerUp(sample(a.points[a.points.length - 1], a.points.length));
  } finally {
    if (ed.stroking) ed.activeTool?.onCancel?.(ed);
    if (Object.keys(over).length) ed.setToolOptions(toolId, prevTool);
    if (Object.keys(brushOver).length) ed.setToolOptions(COLOUR_BRUSH_ID, { colour: prevBrush.colour, tip: prevBrush.tip });
  }
  await ed.idle();
  return { layerId: layer.id, tiles: ed.raster.get(layer.id)?.tileCount ?? 0 };
}

export function registerColourPaintCommands(r: CommandRegistry): void {
  r.register<{ target?: ColourTarget; name?: string; colour?: string }>({
    name: 'colour.addLayer',
    writes: ['ground', 'layers'],
    description:
      'Add a per-pixel colour layer (Wonderdraft colour painter; RGBA at 1:4) and make it active. target: land (default - tints only the land, like the ground colour painter), water (only the sea), or all. One undo step. Returns its id.',
    args: S.obj({ target: S.oneOf(COLOUR_TARGETS, 'Default land.'), name: S.str('Layer name.'), colour: S.str('Swatch colour for the layer row, "#rrggbb".', { minLength: 6, maxLength: 7 }) }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const id = await ed.addLayer('colourPaint', a.name ?? (a.target === 'water' ? 'Water colour' : undefined), rgbaColourParams(a.target ?? 'land', a.colour ? toHex(hexOrThrow(a.colour)) : undefined));
      return { layerId: id };
    },
  });

  r.register<StrokeArgs>({
    name: 'colour.paint',
    writes: ['ground', 'layers'],
    description:
      'Paint colour along a path with the colour brush on a per-pixel colour layer: tip soft / hard / cloud, size, opacity (a cap - crossing the stroke never exceeds it), velocity (build-up; slower = more). One undo step. Overrides apply to this stroke only.',
    args: strokeArgs('brush', true),
    run: (ctx, a) => colourStroke(ctx, COLOUR_BRUSH_ID, a),
  });

  r.register<StrokeArgs>({
    name: 'colour.erase',
    description: 'Erase colour paint along a path (colour eraser). One undo step.',
    args: strokeArgs('eraser', false),
    run: (ctx, a) => colourStroke(ctx, COLOUR_ERASER_ID, a),
  });

  r.register<{ mode: FillMode; x?: number; y?: number; colour?: string; opacity?: number; tolerance?: number; layerId?: string; erase?: boolean }>({
    name: 'colour.fill',
    writes: ['ground', 'layers'],
    description:
      'Bucket fill on a per-pixel colour layer. mode: land (all land), water (all sea), region (the connected area of similar colour on this layer, same side of the coast, from point x,y - needs x and y), selection (the lasso selection). opacity 0..1 (default 1 = replace), tolerance 0..1 for region (default 0.1). erase: remove paint instead. One undo step; big fills run in a worker.',
    args: S.obj(
      {
        mode: S.oneOf(FILL_MODES),
        x: S.num('World px (region seed).'),
        y: S.num('World px (region seed).'),
        colour: colourArg,
        opacity: S.num('0..1, default 1.', { minimum: 0, maximum: 1 }),
        tolerance: S.num('0..1, region mode. Default 0.1.', { minimum: 0, maximum: 1 }),
        erase: S.bool('Remove paint over the area instead.'),
        layerId: layerArg,
      },
      ['mode'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = colourLayerOrThrow(ctx, a.layerId);
      if (a.mode === 'region' && (a.x === undefined || a.y === undefined)) throw new AutomationError('Region fill needs x and y (the point to fill from).');
      if (a.mode === 'selection' && !ed.selection.active) throw new AutomationError('Nothing is selected. Run lasso.select first.');
      const res = await colourFill(ed, { layerId: layer.id, mode: a.mode, x: a.x, y: a.y, colour: a.colour ? hexOrThrow(a.colour) : undefined, opacity: a.opacity, tolerance: a.tolerance, erase: a.erase });
      if (!res.changed && ed.notice && /locked|hidden|Still applying/.test(ed.notice.message)) throw new AutomationError(`colour.fill: ${ed.notice.message}`);
      await ed.idle();
      return { layerId: layer.id, ...res };
    },
  });

  r.register<{ x: number; y: number; setBrush?: boolean }>({
    name: 'colour.pick',
    description:
      'Eyedropper: the composited colour at a world point. source "scene" = read from the rendered map (theme textures, coast and grading included); "cpu" = an estimate from the base colours and colour layers (no canvas attached). setBrush: also make it the brush colour.',
    args: S.obj({ x: S.num('World px.'), y: S.num('World px.'), setBrush: S.bool('Also set the brush colour. Default false.') }, ['x', 'y']),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const p = pickColour(ed, a.x, a.y);
      if (a.setBrush) setBrushColour(ed, p.colour);
      return { colour: p.hex, source: p.source };
    },
  });

  r.register<{ colour?: string; tip?: ColourTip }>({
    name: 'colour.setBrush',
    description: 'Set the colour brush / fill colour and/or tip (remembered like the tool options; not an undo step).',
    args: S.obj({ colour: S.str('"#rrggbb".', { minLength: 6, maxLength: 7 }), tip: S.oneOf(COLOUR_TIPS) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      if (a.colour !== undefined) setBrushColour(ed, hexOrThrow(a.colour));
      if (a.tip !== undefined) ed.setToolOptions(COLOUR_BRUSH_ID, { tip: COLOUR_TIPS.indexOf(a.tip) });
      return { colour: toHex(brushColour(ed)), tip: COLOUR_TIPS[Math.round(ed.toolOptions(COLOUR_BRUSH_ID).tip ?? 0)] ?? 'soft' };
    },
  });

  r.register<Record<string, never>>({
    name: 'palette.get',
    writes: [],
    description: "The colour painter's palettes: the active theme's ground and water colours (Wonderdraft's own), recent colours, the brush colour, and each colour layer's target.",
    args: S.obj({}),
    run: (ctx) => {
      const ed = ctx.editor();
      const p = themePalette(ed.doc);
      const layers = ed.doc.groups.flatMap((g) => g.layers).filter(isRgbaColourLayer);
      return { theme: p.themeName, ground: p.ground, water: p.water, recent: [...recentColours()], brush: toHex(brushColour(ed)), layers: layers.map((l) => ({ id: l.id, name: l.name, target: colourTarget(l, ed.doc) })) };
    },
  });

  r.register<{ layerId: string; blend: BlendMode }>({
    name: 'layer.setBlend',
    description: 'Set a layer blend mode: normal, multiply, screen, overlay or softLight (drawn by paint layers). One undo step. (layer.set also takes blend.)',
    args: S.obj({ layerId: S.str('Layer id.'), blend: S.oneOf(BLEND_MODES) }, ['layerId', 'blend']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const layer = findLayer(ed.doc, a.layerId);
      if (!layer) throw new AutomationError(`No layer "${a.layerId}". The document query lists the layers.`);
      await ed.setLayer(a.layerId, { blend: a.blend }, `Blend of "${layer.name}"`);
      return { layerId: a.layerId, blend: a.blend };
    },
  });
}
