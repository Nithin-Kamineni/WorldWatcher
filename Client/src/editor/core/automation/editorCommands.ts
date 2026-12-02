/** Phase 1's automation commands: projects, layers, tools, scripted strokes, document patches,
 * undo/redo, camera and navigation. Each is the same Editor call the UI makes - a scripted
 * stroke even goes through the active tool's pointer handlers, so it is exactly a user stroke.
 *
 * A later phase registers its own commands next to these, one `registry.register({...})` each
 * (see registry.ts). Pure: no React, no Pixi. */
import {
  DEFAULT_ATLAS_SIZE,
  DEFAULT_BATTLEMAP_SQUARES,
  DEFAULT_PX_PER_SQUARE,
  MAX_CANVAS,
  MIN_CANVAS,
  findLayer,
} from '../document/createDocument';
import { RASTER_KINDS, type BlendMode, type Layer, type LayerGroup, type LayerKind, type MapMode, type UnitName } from '../document/types';
import { layerItemCount, showAllLayers, showOnlyLayer } from '../document/layerTree';
import { layersOnActiveFloor } from '../battle/floors';
import type { Path } from '../commands/commands';
import type { PointerSample } from '../tools/types';
import { AutomationError, type AutomationContext, type CommandRegistry, type ExportRequest, type NavigateTarget } from './registry';
import { S } from './schema';
import { scopeOfLayerKind } from './writeScopes';

const ADDABLE_KINDS: LayerKind[] = ['colourPaint', 'texturePaint', 'stamps', 'paths', 'regions', 'labels', 'filter', 'lights', 'grid', 'frame', 'trace'];
const BLENDS: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'softLight'];
const UNITS: UnitName[] = ['mi', 'km', 'ft', 'm'];
/** Document keys a doc.patch may not touch: tile refs belong to save, the version to migrate. */
const PROTECTED_ROOTS = new Set(['raster', 'schemaVersion']);

const layerId = S.str('Layer id (from the document query `layers`).', { minLength: 1 });
const point = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.'), pressure: S.num('0..1, default 0.8 (full strength).', { minimum: 0, maximum: 1 }) }, ['x', 'y']);

function layerOrThrow(ctx: AutomationContext, id: string): Layer {
  const layer = findLayer(ctx.editor().doc, id);
  if (!layer) throw new AutomationError(`No layer "${id}". The document query lists the layers.`);
  return layer;
}

export function registerEditorCommands(r: CommandRegistry): void {
  // ---------------------------------------------------------------------------- projects

  r.register<{ worldId?: string; campaignId?: string }>({
    name: 'project.list',
    description: 'List map projects, optionally only one world or campaign.',
    args: S.obj({ worldId: S.str('World id.'), campaignId: S.str('Campaign id.') }),
    needsEditor: false,
    run: (ctx, a) => ctx.host.listProjects(a),
  });

  r.register<{
    worldId: string;
    campaignId?: string;
    name: string;
    mode?: MapMode;
    width?: number;
    height?: number;
    squaresX?: number;
    squaresY?: number;
    pxPerSquare?: number;
    units?: UnitName;
    perPixel?: number;
    projection?: 'flat' | 'equirect';
    open?: boolean;
  }>({
    name: 'project.create',
    description:
      'Create a map project with the New-map dialog defaults (atlas 8192x4096 px, 0.5 mi/px; battlemap 58x58 squares at 140 px) and open it in the editor (resolves once it is drawing).',
    args: S.obj(
      {
        worldId: S.str('World the map belongs to.', { minLength: 1 }),
        campaignId: S.str('Campaign (battlemaps usually have one).'),
        name: S.str('Map name.', { minLength: 1, maxLength: 200 }),
        mode: S.oneOf(['atlas', 'battlemap'], 'Default atlas.'),
        width: S.int('Atlas width in px.', { minimum: MIN_CANVAS, maximum: MAX_CANVAS }),
        height: S.int('Atlas height in px.', { minimum: MIN_CANVAS, maximum: MAX_CANVAS }),
        squaresX: S.int('Battlemap squares across.', { minimum: 1, maximum: 200 }),
        squaresY: S.int('Battlemap squares down.', { minimum: 1, maximum: 200 }),
        pxPerSquare: S.int('Battlemap px per 5 ft square (VTT norm 140).', { minimum: 8, maximum: 1024 }),
        units: S.oneOf(UNITS, 'Atlas distance unit.'),
        perPixel: S.num('Atlas units per px.', { minimum: 0.0001 }),
        projection: S.oneOf(['flat', 'equirect'], "Atlas shape: 'equirect' = a 2:1 world (globe) map that wraps left-right (Plan/10). Default flat."),
        open: S.bool('Open it in the editor (default true).'),
      },
      ['worldId', 'name'],
    ),
    barrier: true,
    needsEditor: false,
    run: async (ctx, a) => {
      const mode = a.mode ?? 'atlas';
      const px = a.pxPerSquare ?? DEFAULT_PX_PER_SQUARE;
      const width = mode === 'atlas' ? (a.width ?? DEFAULT_ATLAS_SIZE.width) : (a.squaresX ?? DEFAULT_BATTLEMAP_SQUARES) * px;
      const height = mode === 'atlas' ? (a.height ?? DEFAULT_ATLAS_SIZE.height) : (a.squaresY ?? DEFAULT_BATTLEMAP_SQUARES) * px;
      if (width > MAX_CANVAS || height > MAX_CANVAS || width < MIN_CANVAS || height < MIN_CANVAS)
        throw new AutomationError(`The canvas must be ${MIN_CANVAS}..${MAX_CANVAS} px on each side (got ${width}x${height}).`);
      const row = await ctx.host.createProject({
        worldId: a.worldId,
        campaignId: a.campaignId ?? null,
        name: a.name,
        mode,
        width,
        height,
        ...(mode === 'atlas' ? { units: { name: a.units ?? 'mi', perPixel: a.perPixel ?? 0.5 } } : { pxPerSquare: px, feetPerSquare: 5 }),
        ...(mode === 'atlas' && a.projection === 'equirect' ? { projection: 'equirect' as const } : {}),
      });
      if (a.open !== false) await ctx.host.openProject(row.id, row.worldId);
      return { projectId: row.id, slug: row.slug, worldId: row.worldId, width: row.width, height: row.height, opened: a.open !== false };
    },
  });

  r.register<{ projectId: string; worldId?: string }>({
    name: 'project.open',
    description: 'Open a map project in the editor. Resolves once it is loaded and drawing.',
    args: S.obj({ projectId: S.str('Project id.', { minLength: 1 }), worldId: S.str('Its world (looked up when omitted).') }, ['projectId']),
    barrier: true,
    needsEditor: false,
    run: async (ctx, a) => {
      const ed = await ctx.host.openProject(a.projectId, a.worldId);
      return { projectId: ed.projectId, name: ed.name, revision: ed.revision };
    },
  });

  r.register<Record<string, never>>({
    name: 'project.save',
    description: 'Save now (tiles, then the document). Returns the new revision.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      await ed.idle();
      const saved = await ed.save();
      if (!saved) throw new AutomationError(`Save failed (${ed.status}): ${ed.lastError ?? 'unknown error'}`);
      return { saved, revision: ed.revision, status: ed.status };
    },
  });

  r.register<ExportRequest>({
    name: 'project.export',
    title: 'Export image',
    description:
      'Save, then export the map (backend export job; progress arrives as `export.progress` events). No options = the full-size PNG that also updates the play-map tiles. Options (Phase 9): size preset or scale, region (image px), layers to include, includeGrid, floorId (battlemaps), format png/jpeg/webp, experimental16k (an 8K map at 2x; refused below 3 GB free disk or while another export runs). Returns the asset id and its URL.',
    args: S.obj({
      scale: S.num('Output px per image px.', { minimum: 0.05, maximum: 2 }),
      size: S.oneOf(['native', '1k', '2k', '4k', '8k', '16k'], 'Long-edge preset (instead of scale).'),
      region: S.obj({ x: S.num(), y: S.num(), width: S.num(undefined, { minimum: 1 }), height: S.num(undefined, { minimum: 1 }) }, ['x', 'y', 'width', 'height'], 'Crop, image px.'),
      layers: S.arr(S.str(), 'Layer ids to include (default every layer).', { maxItems: 500 }),
      includeGrid: S.bool('Default: the map setting "include grid in exports".'),
      experimental16k: S.bool('Allow > 8K per side (16K: an 8K map at 2x).'),
      format: S.oneOf(['png', 'jpeg', 'webp']),
      quality: S.int('JPEG / WebP quality.', { minimum: 1, maximum: 100 }),
      floorId: S.str('Battlemaps: the floor to export.'),
      pyramid: S.bool('Build play-map tiles (default: only for a whole-map native PNG).'),
      attribution: S.bool('Draw the CC BY credit line when the map uses credited icons (default true).'),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      await ed.idle();
      return ctx.host.exportProject(ed, (p) => ctx.host.emit?.('export.progress', { projectId: ed.projectId, ...p }), Object.keys(a ?? {}).length ? a : undefined);
    },
  });

  // ---------------------------------------------------------------------------- layers

  r.register<{ kind: LayerKind; name?: string; params?: Record<string, unknown> }>({
    name: 'layer.add',
    writes: ['layers'],
    writesFor: (a) => {
      const s = scopeOfLayerKind(a?.kind ?? '');
      return s ? [s, 'layers'] : ['layers'];
    },
    description: 'Add a layer at the top of its group and make it active. Paint layers take params.colour ("#336633"). The atlas land layer already exists (one per map).',
    args: S.obj(
      {
        kind: S.oneOf(ADDABLE_KINDS, 'colourPaint and texturePaint are drawable today; the rest are placeholders for later phases.'),
        name: S.str('Default "Colour 1", "Texture 1", ...', { maxLength: 200 }),
        params: { type: 'object', description: 'Kind-specific settings, e.g. { "colour": "#336633" }.' },
      },
      ['kind'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const id = await ed.addLayer(a.kind, a.name, a.params ?? (a.kind === 'colourPaint' || a.kind === 'texturePaint' ? { colour: '#7a9a52' } : {}));
      return { layerId: id, name: findLayer(ed.doc, id)?.name };
    },
  });

  r.register<{ layerId: string; name?: string; visible?: boolean; locked?: boolean; opacity?: number; blend?: BlendMode; gmOnly?: boolean; params?: Record<string, unknown> }>({
    name: 'layer.set',
    description: 'Change a layer: name, visibility, lock, opacity, blend, GM-only, params (replaced whole).',
    args: S.obj(
      {
        layerId,
        name: S.str(undefined, { minLength: 1, maxLength: 200 }),
        visible: S.bool(),
        locked: S.bool(),
        opacity: S.num('0..1', { minimum: 0, maximum: 1 }),
        blend: S.oneOf(BLENDS),
        gmOnly: S.bool('Hidden from players.'),
        params: { type: 'object' },
      },
      ['layerId'],
    ),
    run: async (ctx, a) => {
      layerOrThrow(ctx, a.layerId);
      const { layerId: id, ...changes } = a;
      await ctx.editor().setLayer(id, changes);
      return { layer: findLayer(ctx.editor().doc, id) };
    },
  });

  r.register<{ layerId: string; toIndex: number }>({
    name: 'layer.move',
    description: 'Reorder a layer within its group (groups are fixed). 0 = bottom of the group.',
    args: S.obj({ layerId, toIndex: S.int('Target index in the group.', { minimum: 0 }) }, ['layerId', 'toIndex']),
    run: async (ctx, a) => {
      layerOrThrow(ctx, a.layerId);
      await ctx.editor().moveLayer(a.layerId, a.toIndex);
      return null;
    },
  });

  r.register<{ layerId: string }>({
    name: 'layer.delete',
    description: 'Delete a layer and its pixels (undoable). The land layer cannot be deleted.',
    args: S.obj({ layerId }, ['layerId']),
    // Plan/11 UI6: the palette asks first, like the Layers tab's Del does.
    confirm: (a, ed) => {
      const layer = ed ? findLayer(ed.doc, a.layerId) : undefined;
      if (!layer || !ed) return null;
      const n = layerItemCount(ed.doc, layer);
      return `Delete the layer "${layer.name}"${n ? ` and the ${n} item${n === 1 ? '' : 's'} on it` : ' and everything painted on it'}? Ctrl+Z brings it back.`;
    },
    run: async (ctx, a) => {
      const layer = layerOrThrow(ctx, a.layerId);
      if (layer.kind === 'land') throw new AutomationError('The land layer cannot be deleted - erase it instead.');
      if (layer.kind === 'freshwater') throw new AutomationError('The freshwater layer cannot be deleted - use freshwater.clear instead.');
      await ctx.editor().deleteLayer(a.layerId);
      return null;
    },
  });

  r.register<{ layerId: string }>({
    name: 'layer.select',
    description: 'Make a layer the active one (what the brush paints).',
    args: S.obj({ layerId }, ['layerId']),
    run: (ctx, a) => {
      layerOrThrow(ctx, a.layerId);
      ctx.editor().setActiveLayer(a.layerId);
      return { activeLayerId: ctx.editor().activeLayerId };
    },
  });

  // UI3 (Plan/11 §3.11): the Layers tab's "show only this layer" / "show all layers", which are
  // also Alt+click on a row's eye. Scoped to the shown floor, like the panel, and ONE undo step.
  r.register<{ layerId: string }>({
    name: 'layer.showOnly',
    description: 'Show this layer and hide every other one on the shown floor (one undo step).',
    args: S.obj({ layerId }, ['layerId']),
    run: async (ctx, a) => {
      const layer = layerOrThrow(ctx, a.layerId);
      const ed = ctx.editor();
      const changed = await showOnlyLayer(ed, a.layerId, (g: LayerGroup) => layersOnActiveFloor(ed, g.layers), layer.name);
      return { changed };
    },
  });

  r.register({
    name: 'layer.showAll',
    description: 'Show every layer on the shown floor (one undo step).',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      return { changed: await showAllLayers(ed, (g: LayerGroup) => layersOnActiveFloor(ed, g.layers)) };
    },
  });

  // ---------------------------------------------------------------------------- tools

  r.register<{ toolId: string }>({
    name: 'tool.set',
    description: 'Switch tool (pan, zoom, brush, eraser, ...; the document query lists them). A painting tool selects a layer it can paint if the active one does not fit.',
    args: S.obj({ toolId: S.str('Tool id.', { minLength: 1 }) }, ['toolId']),
    run: (ctx, a) => {
      const ed = ctx.editor();
      if (!ed.tools.has(a.toolId)) throw new AutomationError(`No tool "${a.toolId}". Tools: ${[...ed.tools.keys()].join(', ')}`);
      ed.setTool(a.toolId);
      return { activeTool: ed.activeToolId, activeLayerId: ed.activeLayerId };
    },
  });

  r.register<{ toolId?: string; size?: number; hardness?: number; strength?: number }>({
    name: 'tool.setOptions',
    description: 'Set brush options for a tool (default: the active one). size is the diameter in world px.',
    args: S.obj({
      toolId: S.str('Default: the active tool.'),
      size: S.num('Diameter in world px.', { minimum: 1, maximum: 4096 }),
      hardness: S.num('0..1', { minimum: 0, maximum: 1 }),
      strength: S.num('0..1', { minimum: 0, maximum: 1 }),
    }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const id = a.toolId ?? ed.activeToolId;
      const tool = ed.tools.get(id);
      if (!tool?.options) throw new AutomationError(`Tool "${id}" has no brush options.`);
      const { toolId: _t, ...values } = a;
      void _t;
      ed.setToolOptions(id, values);
      return { toolId: id, options: ed.toolOptions(id) };
    },
  });

  r.register<{ points: Array<{ x: number; y: number; pressure?: number }>; layerId?: string; tool?: string; size?: number; hardness?: number; strength?: number }>({
    name: 'stroke',
    description:
      'A scripted brush stroke through the tool\'s own pointer path - exactly what a user stroke does (dab spacing, pressure, locks, one undo step). Points are world px; consecutive points are joined. size/hardness/strength apply to this stroke only.',
    args: S.obj(
      {
        points: S.arr(point, 'The path, in world (image) px.', { minItems: 1, maxItems: 20000 }),
        layerId: S.str('Layer to paint (default: the active layer).'),
        tool: S.str('Default "brush"; "eraser" erases.'),
        size: S.num('Diameter in world px, this stroke only.', { minimum: 1, maximum: 4096 }),
        hardness: S.num('0..1, this stroke only.', { minimum: 0, maximum: 1 }),
        strength: S.num('0..1, this stroke only.', { minimum: 0, maximum: 1 }),
      },
      ['points'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const toolId = a.tool ?? 'brush';
      const tool = ed.tools.get(toolId);
      if (!tool?.layerKinds) throw new AutomationError(`"${toolId}" is not a painting tool.`);
      ed.setTool(toolId);
      if (a.layerId) {
        const layer = layerOrThrow(ctx, a.layerId);
        if (!RASTER_KINDS.has(layer.kind)) throw new AutomationError(`"${layer.name}" is a ${layer.kind} layer - strokes paint land, colourPaint or texturePaint layers.`);
        ed.setActiveLayer(layer.id);
      }
      const prev = ed.toolOptions(toolId);
      const overrides = Object.fromEntries((['size', 'hardness', 'strength'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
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
      const id = ed.activeLayerId;
      return { layerId: id, tiles: id ? (ed.raster.get(id)?.tileCount ?? 0) : 0 };
    },
  });

  // ---------------------------------------------------------------------------- document

  r.register<{ label?: string; changes: Array<{ path: Path; value: unknown }> }>({
    name: 'doc.patch',
    description:
      'Low-level document edit as one undo step: each change sets the value at a path, e.g. {"path":["background","colour"],"value":"#88aacc"} or ["canvas","grid","visible"]. raster and schemaVersion are off limits.',
    args: S.obj(
      {
        label: S.str('Undo label (default "Edit document").', { maxLength: 200 }),
        changes: S.arr(S.obj({ path: S.arr({ type: ['string', 'integer'] }, 'Keys / array indexes from the document root.', { minItems: 1 }), value: S.any('New value (omit or null to clear).') }, ['path']), undefined, {
          minItems: 1,
        }),
      },
      ['changes'],
    ),
    run: async (ctx, a) => {
      for (const c of a.changes) if (PROTECTED_ROOTS.has(String(c.path[0]))) throw new AutomationError(`doc.patch may not change "${String(c.path[0])}".`);
      const ed = ctx.editor();
      await ed.patch(a.label ?? 'Edit document', a.changes.map((c) => ({ path: c.path, value: c.value })));
      return null;
    },
  });

  r.register<{ steps?: number }>({
    name: 'history.undo',
    description: 'Undo (default one step). Closes the batch\'s current undo step first.',
    args: S.obj({ steps: S.int('How many steps.', { minimum: 1, maximum: 1000 }) }),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      for (let i = 0; i < (a.steps ?? 1); i++) await ed.undo();
      const h = ed.history.snapshot();
      return { cursor: h.cursor, next: h.labels[h.cursor] ?? null };
    },
  });

  r.register<{ steps?: number }>({
    name: 'history.redo',
    description: 'Redo (default one step).',
    args: S.obj({ steps: S.int('How many steps.', { minimum: 1, maximum: 1000 }) }),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      for (let i = 0; i < (a.steps ?? 1); i++) await ed.redo();
      const h = ed.history.snapshot();
      return { cursor: h.cursor, last: h.labels[h.cursor - 1] ?? null };
    },
  });

  // ---------------------------------------------------------------------------- camera

  r.register<{ centerX?: number; centerY?: number; zoom?: number }>({
    name: 'camera.set',
    description: 'Point the view: centre on a world point and/or set the zoom (screen px per world px). Omitted values keep the current ones.',
    args: S.obj({ centerX: S.num('World px.'), centerY: S.num('World px.'), zoom: S.num('Screen px per world px.', { minimum: 0.001, maximum: 64 }) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const view = ctx.host.viewSize();
      if (!view) throw new AutomationError('The canvas is not on screen yet.');
      const c = ed.camera;
      const cur = c.screenToWorld({ x: view.width / 2, y: view.height / 2 });
      const zoom = a.zoom ?? c.zoom;
      const cx = a.centerX ?? cur.x;
      const cy = a.centerY ?? cur.y;
      c.set(view.width / 2 - cx * zoom, view.height / 2 - cy * zoom, zoom);
      // Clamped zoom: re-centre with what the camera accepted.
      c.set(view.width / 2 - cx * c.zoom, view.height / 2 - cy * c.zoom, c.zoom);
      return { zoom: c.zoom, center: { x: cx, y: cy } };
    },
  });

  r.register<{ x?: number; y?: number; width?: number; height?: number; padding?: number }>({
    name: 'camera.fit',
    writes: [],
    description: 'Fit a world rect in the view (default: the whole map).',
    args: S.obj({ x: S.num(), y: S.num(), width: S.num(undefined, { minimum: 1 }), height: S.num(undefined, { minimum: 1 }), padding: S.num('Screen px, default 32.', { minimum: 0 }) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const view = ctx.host.viewSize();
      if (!view) throw new AutomationError('The canvas is not on screen yet.');
      const rect = { x: a.x ?? 0, y: a.y ?? 0, width: a.width ?? ed.doc.canvas.width, height: a.height ?? ed.doc.canvas.height };
      ed.camera.fit(rect, view.width, view.height, a.padding ?? 32);
      return { zoom: ed.camera.zoom };
    },
  });

  // ---------------------------------------------------------------------------- app

  r.register<{ to: NavigateTarget['to']; worldId?: string; campaignId?: string; projectId?: string; rest?: string }>({
    name: 'app.navigate',
    description:
      'Go to a page: home, world / atlas (worldId), campaign / maps / play (worldId + campaignId), editor (projectId; waits until the map is open). `rest` appends a sub-path or query, e.g. "?tab=plots".',
    args: S.obj(
      {
        to: S.oneOf(['home', 'world', 'atlas', 'campaign', 'maps', 'play', 'editor']),
        worldId: S.str(),
        campaignId: S.str(),
        projectId: S.str(),
        rest: S.str('Appended to the path.', { maxLength: 500 }),
      },
      ['to'],
    ),
    barrier: true,
    needsEditor: false,
    run: (ctx, a) => {
      const need = (k: 'worldId' | 'campaignId' | 'projectId') => {
        const v = a[k];
        if (!v) throw new AutomationError(`app.navigate to "${a.to}" needs ${k}.`);
        return v;
      };
      switch (a.to) {
        case 'home':
          return ctx.host.navigate({ to: 'home' });
        case 'world':
        case 'atlas':
          return ctx.host.navigate({ to: a.to, worldId: need('worldId'), rest: a.rest });
        case 'campaign':
        case 'maps':
        case 'play':
          return ctx.host.navigate({ to: a.to, worldId: need('worldId'), campaignId: need('campaignId'), rest: a.rest });
        case 'editor':
          return ctx.host.navigate({ to: 'editor', worldId: a.worldId, projectId: need('projectId') });
      }
    },
  });

  r.register<Record<string, never>>({
    name: 'app.location',
    description:
      'Where the app is: { path, playMap: { mounted, backgroundReady } } - check it after app.navigate (a page may redirect, e.g. a map it cannot find goes back to the map list).',
    args: S.obj({}),
    needsEditor: false,
    run: (ctx) => {
      if (!ctx.host.location) throw new AutomationError('This host cannot report its location.');
      return ctx.host.location();
    },
  });
}
