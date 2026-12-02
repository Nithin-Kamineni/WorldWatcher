/** Phase 9 "document operations" automation: snapshots, project rename / duplicate, templates,
 * canvas resize / crop and the minimap - the same code paths as the editor's Snapshot button,
 * title, Map menu and New-map dialog (editor/io/docOps.ts implements the host side).
 *
 * The browser half comes in through `DocOpsHost`, an optional extension of `AutomationHost`
 * (Client/src/automation/rendererHost.ts implements it), so this file stays free of fetch and
 * React and is unit-tested in node with a fake host. */
import type { Editor } from '../Editor';
import { applyResize, type ResizeExtras, type ResizeOutcome } from '../canvas/resizeCommand';
import { applyGlobeReady } from '../canvas/globeReadyCommand';
import { ANCHORS, anchorFractions, planCrop, planResize, type Anchor, type ResizePlan } from '../canvas/resize';
import { MAX_CANVAS, MIN_CANVAS } from '../document/createDocument';
import { BUILTIN_TEMPLATES, builtinTemplate } from '../templates/builtins';
import { AutomationError, type AutomationContext, type AutomationHost, type CommandRegistry } from './registry';
import { S } from './schema';

export interface SnapshotRow {
  id: string;
  name: string;
  auto: boolean;
  createdAt: string;
}

export interface TemplateRow {
  id: string;
  name: string;
  mode: 'atlas' | 'battlemap';
  width: number;
  height: number;
  description: string | null;
  builtin: boolean;
  thumbnailAssetId?: string | null;
}

/** What the browser supplies for these commands. Every method is optional on a host; a missing
 * one makes its command fail with a clear message. */
export interface DocOpsHost {
  listSnapshots?(editor: Editor): Promise<SnapshotRow[]>;
  /** Saves first (a snapshot is of what is saved). */
  createSnapshot?(editor: Editor, name: string, auto: boolean): Promise<SnapshotRow>;
  renameSnapshot?(editor: Editor, id: string, name: string): Promise<SnapshotRow>;
  deleteSnapshot?(editor: Editor, id: string): Promise<void>;
  /** Saves first, restores, then reloads the editor; resolves the reopened editor's revision. */
  restoreSnapshot?(editor: Editor, id: string): Promise<{ revision: number }>;
  renameProject?(editor: Editor, name: string): Promise<{ name: string; slug: string | null; revision: number }>;
  duplicateProject?(editor: Editor, name?: string): Promise<{ projectId: string; name: string }>;
  saveAsTemplate?(editor: Editor, name: string, description?: string): Promise<TemplateRow>;
  listTemplates?(mode?: 'atlas' | 'battlemap'): Promise<TemplateRow[]>;
  /** A saved template -> a new project (not opened). */
  instantiateTemplate?(templateId: string, input: { worldId: string; campaignId: string | null; name: string }): Promise<{ projectId: string; worldId: string }>;
  /** Saves, takes the automatic snapshot, then applies the plan as one undo step. */
  resizeCanvas?(editor: Editor, plan: ResizePlan, label: string, extras?: ResizeExtras): Promise<ResizeOutcome>;
  setMinimap?(visible: boolean): void;
  /** The open editor's world / campaign (template.start defaults). */
  editorScope?(): { worldId: string; campaignId: string | null } | null;
}

function host(ctx: AutomationContext): AutomationHost & DocOpsHost {
  return ctx.host as AutomationHost & DocOpsHost;
}

function need<K extends keyof DocOpsHost>(ctx: AutomationContext, key: K): NonNullable<DocOpsHost[K]> {
  const fn = host(ctx)[key];
  if (typeof fn !== 'function') throw new AutomationError(`This host cannot run ${String(key)} (the desktop shell or the editor page provides it).`);
  return (fn as (...a: unknown[]) => unknown).bind(ctx.host) as NonNullable<DocOpsHost[K]>;
}

/** "Snapshot · 29 Nov 14:32" - the default name (the user's call). */
export function defaultSnapshotName(now = new Date()): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = (n: number) => String(n).padStart(2, '0');
  return `Snapshot · ${now.getDate()} ${months[now.getMonth()]} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

const side = (what: string) => S.int(`${what} in image px (${MIN_CANVAS}..${MAX_CANVAS}).`, { minimum: MIN_CANVAS, maximum: MAX_CANVAS });

export function registerDocopsCommands(r: CommandRegistry): void {
  // ---------------------------------------------------------------------------- snapshots
  r.register<{ name?: string; auto?: boolean }>({
    name: 'snapshot.create',
    description:
      'Save the open map, then keep a named snapshot of it on the server (default name "Snapshot · 29 Nov 14:32"). Manual snapshots are kept until deleted; `auto: true` ones are pruned to the 10 newest. Returns the snapshot { id, name, auto, createdAt }.',
    args: S.obj({ name: S.str('Snapshot name.', { maxLength: 200 }), auto: S.bool('An automatic snapshot (pruned to 10 per map). Default false.') }),
    barrier: true,
    run: async (ctx, a) => need(ctx, 'createSnapshot')(ctx.editor(), a.name?.trim() || defaultSnapshotName(), a.auto === true),
  });

  r.register<Record<string, never>>({
    name: 'snapshot.list',
    description: "The open map's snapshots, newest first: { id, name, auto, createdAt }[].",
    args: S.obj({}),
    run: async (ctx) => need(ctx, 'listSnapshots')(ctx.editor()),
  });

  r.register<{ id: string; name: string }>({
    name: 'snapshot.rename',
    description: 'Rename one of the open map\'s snapshots. Returns the snapshot.',
    args: S.obj({ id: S.str('Snapshot id (snapshot.list).', { minLength: 1 }), name: S.str('New name.', { minLength: 1, maxLength: 200 }) }, ['id', 'name']),
    run: async (ctx, a) => need(ctx, 'renameSnapshot')(ctx.editor(), a.id, a.name.trim()),
  });

  r.register<{ id: string }>({
    name: 'snapshot.delete',
    description: 'Delete one of the open map\'s snapshots for good.',
    args: S.obj({ id: S.str('Snapshot id (snapshot.list).', { minLength: 1 }) }, ['id']),
    run: async (ctx, a) => {
      await need(ctx, 'deleteSnapshot')(ctx.editor(), a.id);
      return { deleted: a.id };
    },
  });

  r.register<{ id: string }>({
    name: 'snapshot.restore',
    description:
      'Restore the open map to a snapshot: saves first, the server keeps the current state as an automatic "Before restoring …" snapshot, then the editor reloads the restored document and tiles. Not an undo step (undo history starts fresh); restore the automatic snapshot to go back. Returns { revision }.',
    args: S.obj({ id: S.str('Snapshot id (snapshot.list).', { minLength: 1 }) }, ['id']),
    barrier: true,
    confirm: () =>
      'Restore this snapshot? The map goes back to it and the undo history starts fresh - an automatic "Before restoring" snapshot keeps the map as it is now.',
    run: async (ctx, a) => need(ctx, 'restoreSnapshot')(ctx.editor(), a.id),
  });

  // ---------------------------------------------------------------------------- project
  r.register<{ name: string }>({
    name: 'project.rename',
    description: 'Rename the open map (its URL slug follows). Returns { name, slug, revision }.',
    args: S.obj({ name: S.str('New name.', { minLength: 1, maxLength: 200 }) }, ['name']),
    barrier: true,
    run: async (ctx, a) => {
      const name = a.name.trim();
      if (!name) throw new AutomationError('The name cannot be empty.');
      return need(ctx, 'renameProject')(ctx.editor(), name);
    },
  });

  r.register<{ name?: string }>({
    name: 'project.duplicate',
    description: 'Save the open map, then copy it (document and tiles) into a new map in the same world / campaign, named "<name> (copy)" by default. Does NOT open it (project.open). Returns { projectId, name }.',
    args: S.obj({ name: S.str('Name of the copy.', { maxLength: 200 }) }),
    barrier: true,
    run: async (ctx, a) => need(ctx, 'duplicateProject')(ctx.editor(), a.name?.trim() || undefined),
  });

  r.register<{ name: string; description?: string }>({
    name: 'project.saveAsTemplate',
    description: 'Save the open map, then keep a copy of it as a template every world can start from (New map > From template). Returns the template.',
    args: S.obj({ name: S.str('Template name.', { minLength: 1, maxLength: 200 }), description: S.str('One line shown in the picker.', { maxLength: 1000 }) }, ['name']),
    barrier: true,
    run: async (ctx, a) => need(ctx, 'saveAsTemplate')(ctx.editor(), a.name.trim(), a.description?.trim() || undefined),
  });

  // ---------------------------------------------------------------------------- templates
  r.register<{ mode?: 'atlas' | 'battlemap' }>({
    name: 'template.list',
    description: `Map templates: the 4 built-ins (${BUILTIN_TEMPLATES.map((t) => `"${t.id}"`).join(', ')} - recipes over a blank map) and your saved ones (global). { id, name, mode, width, height, description, builtin }[].`,
    args: S.obj({ mode: S.oneOf(['atlas', 'battlemap'], 'Only this mode.') }),
    needsEditor: false,
    run: async (ctx, a) => {
      const builtins = BUILTIN_TEMPLATES.filter((t) => !a.mode || t.mode === a.mode).map((t) => ({ id: t.id, name: t.name, mode: t.mode, width: t.create.width, height: t.create.height, description: t.description, builtin: true }));
      const fn = host(ctx).listTemplates;
      const saved = fn ? await fn.call(ctx.host, a.mode) : [];
      return [...builtins, ...saved];
    },
  });

  r.register<{ templateId?: string; builtin?: string; name: string; worldId?: string; campaignId?: string | null }>({
    name: 'template.start',
    description:
      'Start a new map from a template and open it: `builtin` (continent, archipelago, dungeon, tavern - built by running its recipe, one undo step "Template: <name>") or `templateId` (a saved template, copied server-side). worldId / campaignId default to the open map\'s. Returns { projectId, worldId }.',
    args: S.obj(
      {
        templateId: S.str('A saved template id (template.list).'),
        builtin: S.oneOf(BUILTIN_TEMPLATES.map((t) => t.id), 'A built-in template.'),
        name: S.str('Name of the new map.', { minLength: 1, maxLength: 200 }),
        worldId: S.str('World (default: the open map\'s).'),
        campaignId: { type: ['string', 'null'], description: 'Campaign (default: the open map\'s).' },
      },
      ['name'],
    ),
    barrier: true,
    needsEditor: false,
    run: async (ctx, a) => {
      if (!a.templateId === !a.builtin) throw new AutomationError('Give exactly one of templateId or builtin.');
      const scope = host(ctx).editorScope?.() ?? null;
      const worldId = a.worldId ?? scope?.worldId;
      if (!worldId) throw new AutomationError('Pass worldId (no map is open).');
      const campaignId = a.campaignId !== undefined ? a.campaignId : (scope?.campaignId ?? null);
      if (a.templateId) {
        const made = await need(ctx, 'instantiateTemplate')(a.templateId, { worldId, campaignId, name: a.name });
        await ctx.host.openProject(made.projectId, made.worldId);
        return made;
      }
      const t = builtinTemplate(a.builtin!)!;
      const row = await ctx.host.createProject({ worldId, campaignId, name: a.name, mode: t.mode, width: t.create.width, height: t.create.height, ...(t.create.units ? { units: t.create.units } : {}), ...(t.create.pxPerSquare ? { pxPerSquare: t.create.pxPerSquare, feetPerSquare: 5 } : {}) });
      await ctx.host.openProject(row.id, row.worldId);
      const res = await r.runBatch(ctx.host, t.commands, { label: `Template: ${t.name}`, source: 'template' });
      if (!res.ok) throw new AutomationError(`The "${t.name}" recipe failed at step ${res.failedIndex}: ${res.error}`);
      return { projectId: row.id, worldId: row.worldId };
    },
  });

  // ---------------------------------------------------------------------------- canvas
  r.register<{ width: number; height: number; anchor?: Anchor; scaleContent?: boolean }>({
    name: 'canvas.resize',
    description:
      'Change the map size. scaleContent true stretches everything (every raster, stamp, path, label, pin, wall, light; grid and units follow) to the new size; false (default) keeps it 1:1, placed by `anchor` (nw n ne w c e sw s se, default c), cropping or padding. Saves and takes an automatic snapshot first, then ONE undo step. Returns { width, height, stores, moved, removed }.',
    args: S.obj({ width: side('New width'), height: side('New height'), anchor: S.oneOf([...ANCHORS], 'Where the old map sits in the new canvas (keep content). Default c.'), scaleContent: S.bool('Stretch the content to the new size. Default false.') }, ['width', 'height']),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const plan = planResize(ed.doc.canvas, { width: a.width, height: a.height }, a.anchor ?? 'c', a.scaleContent === true);
      return runResize(ctx, ed, plan, a.scaleContent ? 'Scale canvas' : 'Canvas size');
    },
  });

  r.register<{ x: number; y: number; width: number; height: number }>({
    name: 'canvas.crop',
    description: 'Crop the map to a rectangle (image px; clamped, snapped to 8 px, >= 256 a side). What falls outside is removed. Saves and takes an automatic snapshot first, then ONE undo step. Returns { width, height, stores, moved, removed }.',
    args: S.obj({ x: S.num('Left.'), y: S.num('Top.'), width: S.num('Width.', { minimum: 1 }), height: S.num('Height.', { minimum: 1 }) }, ['x', 'y', 'width', 'height']),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      return runResize(ctx, ed, planCrop(ed.doc.canvas, a), 'Crop canvas');
    },
  });

  r.register<{ position?: Anchor; x?: number; y?: number; markUnexplored?: boolean }>({
    name: 'canvas.makeGlobeReady',
    writes: ['canvas'],
    description:
      "Make an atlas map a 2:1 globe map (Plan/10): pads the canvas to 2:1 (nothing is scaled or moved relative to itself; the padding is ocean), sets canvas.projection 'equirect', and by default marks the padding Unexplored. `position` (nw n ne w c e sw s se, default c) or the fractions `x` / `y` (0 = flush left / top, 1 = flush right / bottom) place the old map in the new space. A map that is already 2:1 just becomes a globe map. Saves and takes an automatic snapshot first, then ONE undo step. Returns { action: 'padded' | 'flipped' | 'unchanged', width, height, padding, markedPx }.",
    args: S.obj({
      position: S.oneOf([...ANCHORS], 'Where the old map sits in the new canvas. Default c.'),
      x: S.num('0..1: fraction of the added width left of the old map (overrides position).', { minimum: 0, maximum: 1 }),
      y: S.num('0..1: fraction of the added height above the old map (overrides position).', { minimum: 0, maximum: 1 }),
      markUnexplored: S.bool('Mark the padding Unexplored (the blackout). Default true.'),
    }),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const base = a.position ? { x: anchorFractions(a.position).fx, y: anchorFractions(a.position).fy } : { x: 0.5, y: 0.5 };
      const position = { x: a.x ?? base.x, y: a.y ?? base.y };
      const out = await applyGlobeReady(ed, { position, markUnexplored: a.markUnexplored !== false }, (e, plan, label, extras) => runResize(ctx, e, plan, label, extras));
      if (out.action === 'flipped' && host(ctx).resizeCanvas) await ed.save();
      return { action: out.action, width: out.width, height: out.height, padding: out.padding, markedPx: out.markedPx };
    },
  });

  r.register<{ visible: boolean }>({
    name: 'minimap.set',
    description: 'Show or hide the editor minimap (bottom-right; remembered on this PC).',
    args: S.obj({ visible: S.bool('Show it.') }, ['visible']),
    needsEditor: false,
    run: (ctx, a) => {
      need(ctx, 'setMinimap')(a.visible);
      return { visible: a.visible };
    },
  });
}

async function runResize(ctx: AutomationContext, ed: Editor, plan: ResizePlan, label: string, extras?: ResizeExtras): Promise<ResizeOutcome> {
  const fn = host(ctx).resizeCanvas;
  // Without a host (node tests) the resize still runs, just with no save / snapshot around it.
  return fn ? fn.call(ctx.host, ed, plan, label, extras) : applyResize(ed, plan, label, extras);
}
