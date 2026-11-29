/** Phase 8 automation: nested detail maps and the Wonderdraft import - the same code paths as the
 * editor's "Detail map" menu (editor/io/detailMapIo.ts via AutomationHost.createDetailMap /
 * repullTerrain) and the Atlas page's "Import Wonderdraft map" (AutomationHost.importWonderdraft). */
import { clampRect, DETAIL_RESOLUTIONS, type DetailResolution } from '../atlas/detailRect';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const RES = DETAIL_RESOLUTIONS.map((r) => r.id);

export function registerDetailCommands(r: CommandRegistry): void {
  r.register<{ rect: { x: number; y: number; width: number; height: number }; name?: string; resolution?: DetailResolution }>({
    name: 'detail.create',
    description:
      'Crop the open ATLAS map into a new child project (a detail map) at higher resolution: land, freshwater and paint resampled; paths and territories touching the crop copied and scaled; pin groups copied (not pins); stamps and labels become a locked trace of the parent render. Does NOT open it (use project.open). Returns { projectId, width, height }.',
    args: S.obj(
      {
        rect: S.obj({ x: S.num('Left, parent image px.'), y: S.num('Top.'), width: S.num('Width.', { minimum: 1 }), height: S.num('Height.', { minimum: 1 }) }, ['x', 'y', 'width', 'height'], 'The crop, parent image px (clamped to the canvas, >= 64 px a side).'),
        name: S.str('Name of the new map (default "<parent> detail").'),
        resolution: S.oneOf(RES, "Child size: '8k' long edge (default), '2x' or '4x' the crop."),
      },
      ['rect'],
    ),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'atlas') throw new AutomationError('Detail maps are made from atlas maps.');
      if (!ctx.host.createDetailMap) throw new AutomationError('This host cannot create detail maps.');
      const rect = clampRect(a.rect, ed.doc.canvas);
      return ctx.host.createDetailMap(ed, { rect, name: a.name ?? `${ed.name} detail`, resolution: a.resolution ?? '8k' });
    },
  });

  r.register<Record<string, never>>({
    name: 'detail.repullTerrain',
    description:
      "Re-pull the open detail map's land, freshwater and paint from its parent's SAVED tiles (resampled again), as ONE undo step. Paths, territories, stamps and labels are left alone. Returns { changedLayers }.",
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      if (!ed.doc.parent) throw new AutomationError('The open map is not a detail map (no parent).');
      if (!ctx.host.repullTerrain) throw new AutomationError('This host cannot re-pull terrain.');
      return { changedLayers: await ctx.host.repullTerrain(ed) };
    },
  });

  r.register<{ path: string; worldId?: string; campaignId?: string | null; name?: string; onMissing?: string }>({
    name: 'project.importWonderdraft',
    description:
      "Import a .wonderdraft_map from the PC's Wonderdraft maps folder (GET /api/wonderdraft/maps lists them; pass its `path`) as a new atlas project of the world. Missing symbols / fonts / textures follow `onMissing` (default 'substitute'). Does NOT open it. Returns { projectId, report } - the full report is also kept in the project's document.raw.wonderdraft.",
    args: S.obj(
      {
        path: S.str('Full path of a listed .wonderdraft_map file.', { minLength: 1 }),
        worldId: S.str("World id (default: the open map's world)."),
        campaignId: { type: ['string', 'null'], description: 'Optional campaign id.' },
        name: S.str('Project name (default: the file name).'),
        onMissing: S.oneOf(['substitute', 'placeholder', 'skip'], "Missing assets: 'substitute' (closest match, default), 'placeholder' or 'skip' (always reported)."),
      },
      ['path'],
    ),
    needsEditor: false,
    barrier: true,
    run: async (ctx, a) => {
      if (!ctx.host.importWonderdraft) throw new AutomationError('This host cannot import Wonderdraft maps.');
      return ctx.host.importWonderdraft({ path: a.path, worldId: a.worldId, campaignId: a.campaignId ?? null, name: a.name, onMissing: a.onMissing });
    },
  });
}
