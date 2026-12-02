/** Phase 2 terrain commands for the automation bridge: the land brush and eraser, raise / lower
 * coast, and the lasso. One `register` per action, each calling exactly what the UI calls - a
 * brush command drives the tool's own pointer handlers (so dab spacing, roughness, locks and
 * the undo label match a user stroke), and the lasso commands call tools/lassoActions.
 *
 * The selection is UI state (not journaled, not an undo step); fill / erase / cut / paste /
 * mirror each record one raster step - or join the batch's one step. Pure. */
import { findLayer } from '../document/createDocument';
import { RASTER_KINDS } from '../document/types';
import type { SelectMode } from '../raster/polygon';
import { lassoClear, lassoCopy, lassoCut, lassoErase, lassoFill, lassoMirror, lassoPaste, lassoSelect, selectionInfo } from '../tools/lassoActions';
import type { PointerSample } from '../tools/types';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

const point = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.'), pressure: S.num('0..1, default 0.8 (full strength).', { minimum: 0, maximum: 1 }) }, ['x', 'y']);
const vertex = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.') }, ['x', 'y']);
const layerArg = S.str('Raster layer to act on (default: the active raster layer, else land).');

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
      size: S.num('Diameter in world px, this stroke only.', { minimum: 1, maximum: 4096 }),
      hardness: S.num('0..1, this stroke only.', { minimum: 0, maximum: 1 }),
      strength: S.num('0..1, this stroke only.', { minimum: 0, maximum: 1 }),
      roughness: S.num('0..1 ragged / uneven edge, this stroke only.', { minimum: 0, maximum: 1 }),
    },
    ['points'],
  );

/** A stroke through the tool's own pointer handlers (the same path as `stroke`). */
async function toolStroke(ctx: AutomationContext, toolId: string, a: BrushArgs) {
  const ed = ctx.editor();
  if (!ed.tools.has(toolId)) throw new AutomationError(`No "${toolId}" tool in this editor.`);
  if (!findLayer(ed.doc, 'land') && !ed.doc.groups.some((g) => g.layers.some((l) => l.kind === 'land')))
    throw new AutomationError('This map has no land layer (battlemaps paint their floor with `stroke`).');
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
  return { layerId: ed.activeLayerId, tiles: ed.raster.get('land')?.tileCount ?? 0 };
}

function checkLayer(ctx: AutomationContext, layerId?: string): void {
  if (!layerId) return;
  const layer = findLayer(ctx.editor().doc, layerId);
  if (!layer) throw new AutomationError(`No layer "${layerId}". The document query lists the layers.`);
  if (!RASTER_KINDS.has(layer.kind)) throw new AutomationError(`"${layer.name}" is a ${layer.kind} layer - lasso actions work on land, colourPaint or texturePaint layers.`);
}

function requireSelection(ctx: AutomationContext): void {
  if (!ctx.editor().selection.active) throw new AutomationError('Nothing is selected. Run lasso.select first.');
}

/** Refused edits (locked / hidden / busy layer) are errors, so a batch rolls back. */
function refused(ctx: AutomationContext, r: { changed: boolean }, what: string) {
  const ed = ctx.editor();
  if (!r.changed && ed.notice && /locked|hidden|Still applying/.test(ed.notice.message)) throw new AutomationError(`${what}: ${ed.notice.message}`);
}

export function registerTerrainCommands(r: CommandRegistry): void {
  // ---------------------------------------------------------------------------- brushes

  r.register<BrushArgs>({
    name: 'land.paint',
    writes: ['land'],
    description: 'Paint land onto the sea along a path with the land brush (always the land layer, whatever layer is active). One undo step. roughness gives a ragged coast.',
    args: brushArgs('brush'),
    run: (ctx, a) => toolStroke(ctx, 'landBrush', a),
  });

  r.register<BrushArgs>({
    name: 'land.erase',
    writes: ['land'],
    description: 'Erase land back to sea along a path with the land eraser. One undo step.',
    args: brushArgs('eraser'),
    run: (ctx, a) => toolStroke(ctx, 'landEraser', a),
  });

  r.register<BrushArgs>({
    name: 'coast.raise',
    writes: ['land'],
    description: 'Push the existing coastline out to sea along a path (noisy dilation; open sea far from land is unaffected). Repeat for more. One undo step.',
    args: brushArgs('brush'),
    run: (ctx, a) => toolStroke(ctx, 'raiseCoast', a),
  });

  r.register<BrushArgs>({
    name: 'coast.lower',
    writes: ['land'],
    description: 'Pull the existing coastline back inland along a path (noisy erosion). One undo step.',
    args: brushArgs('brush'),
    run: (ctx, a) => toolStroke(ctx, 'lowerCoast', a),
  });

  // ---------------------------------------------------------------------------- lasso

  r.register<{ points: Array<{ x: number; y: number }>; mode?: SelectMode }>({
    name: 'lasso.select',
    description:
      'Select a polygon (world px; closed automatically, self-intersections resolved). mode: replace (default), add (Shift), subtract (Alt). The selection is UI state: not an undo step. Returns the selection summary.',
    args: S.obj({ points: S.arr(vertex, 'Polygon vertices, world px.', { minItems: 3, maxItems: 20000 }), mode: S.oneOf(['replace', 'add', 'subtract'], 'Default replace.') }, ['points']),
    run: (ctx, a) => {
      const ed = ctx.editor();
      lassoSelect(ed, a.points, a.mode ?? 'replace');
      return selectionInfo(ed);
    },
  });

  r.register<Record<string, never>>({
    name: 'lasso.clear',
    description: 'Deselect.',
    args: S.obj({}),
    run: (ctx) => {
      lassoClear(ctx.editor());
      return null;
    },
  });

  r.register<Record<string, never>>({
    name: 'lasso.get',
    description: 'The current selection: path count, area (world px²), bounds, and whether the clipboard holds anything.',
    args: S.obj({}),
    run: (ctx) => selectionInfo(ctx.editor()),
  });

  r.register<{ layerId?: string }>({
    name: 'lasso.fill',
    description: 'Fill the selection on a raster layer (land: raise it out of the sea), anti-aliased. One undo step.',
    args: S.obj({ layerId: layerArg }),
    run: async (ctx, a) => {
      requireSelection(ctx);
      checkLayer(ctx, a.layerId);
      const res = await lassoFill(ctx.editor(), a.layerId);
      refused(ctx, res, 'lasso.fill');
      return res;
    },
  });

  r.register<{ layerId?: string }>({
    name: 'lasso.erase',
    description: 'Erase the selection on a raster layer (land: back to sea). One undo step.',
    args: S.obj({ layerId: layerArg }),
    run: async (ctx, a) => {
      requireSelection(ctx);
      checkLayer(ctx, a.layerId);
      const res = await lassoErase(ctx.editor(), a.layerId);
      refused(ctx, res, 'lasso.erase');
      return res;
    },
  });

  r.register<{ layerId?: string }>({
    name: 'lasso.copy',
    description: 'Copy what is under the selection to the editor clipboard. Not an undo step.',
    args: S.obj({ layerId: layerArg }),
    run: async (ctx, a) => {
      requireSelection(ctx);
      checkLayer(ctx, a.layerId);
      return lassoCopy(ctx.editor(), a.layerId);
    },
  });

  r.register<{ layerId?: string }>({
    name: 'lasso.cut',
    description: 'Copy the selection to the clipboard and remove it from the layer. One undo step.',
    args: S.obj({ layerId: layerArg }),
    run: async (ctx, a) => {
      requireSelection(ctx);
      checkLayer(ctx, a.layerId);
      const res = await lassoCut(ctx.editor(), a.layerId);
      refused(ctx, res, 'lasso.cut');
      return res;
    },
  });

  r.register<{ dx?: number; dy?: number; mode?: 'replace' | 'union'; layerId?: string }>({
    name: 'lasso.paste',
    description:
      'Paste the clipboard shifted by (dx, dy) world px from where it was copied (rounded to the 1:2 mask grid). mode replace (default: sea in the clipboard carves) or union (only adds land). The pasted shape becomes the selection. One undo step.',
    args: S.obj({ dx: S.num('World px, default 0.'), dy: S.num('World px, default 0.'), mode: S.oneOf(['replace', 'union']), layerId: layerArg }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!ed.selection.clipboard) throw new AutomationError('The clipboard is empty. Run lasso.copy or lasso.cut first.');
      checkLayer(ctx, a.layerId);
      const res = await lassoPaste(ed, a.dx ?? 0, a.dy ?? 0, a.mode ?? 'replace', a.layerId);
      refused(ctx, res, 'lasso.paste');
      return { ...res, selection: selectionInfo(ed) };
    },
  });

  r.register<{ axis: 'h' | 'v'; layerId?: string }>({
    name: 'lasso.mirror',
    description: 'Mirror the selection\'s content in place about the centre of its bounds: axis "h" flips left-right, "v" top-bottom. The selection is mirrored too. One undo step.',
    args: S.obj({ axis: S.oneOf(['h', 'v']), layerId: layerArg }, ['axis']),
    run: async (ctx, a) => {
      requireSelection(ctx);
      checkLayer(ctx, a.layerId);
      const ed = ctx.editor();
      const res = await lassoMirror(ed, a.axis, a.layerId);
      refused(ctx, res, 'lasso.mirror');
      return { ...res, selection: selectionInfo(ed) };
    },
  });
}
