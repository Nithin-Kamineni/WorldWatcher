/** Phase 8 automation: nested detail maps and the Wonderdraft import - the same code paths as the
 * editor's "Detail map" menu (editor/io/detailMapIo.ts via AutomationHost.createDetailMap /
 * repullTerrain) and the Atlas page's "Import Wonderdraft map" (AutomationHost.importWonderdraft). */
import { clampRect, DETAIL_RESOLUTIONS, type DetailResolution } from '../atlas/detailRect';
import { keepSubstitute, replaceSubstitute, setSubstituteHighlight, substitutedObjects, substitutions } from '../objects/substitutes';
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

  // Plan/11 UI4 (W15): the substituted stamps of an imported map - what the UI's "Highlight
  // substitutes on the map" switch and the selection card's Replace / Keep do.
  r.register<{ highlight?: boolean }>({
    name: 'wonderdraft.substitutes',
    description:
      "The stamps the import put in place of art this install does not have (document.raw.wonderdraft.substituted). `highlight` also turns the map's amber badges on or off (a view toggle, not an undo step). Returns { total, onMap, substitutes: [{ objectId, layer, original, assetId, x, y }] }.",
    args: S.obj({ highlight: S.bool('Show the badges on the map.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.highlight !== undefined) setSubstituteHighlight(ed, a.highlight);
      const onMap = substitutedObjects(ed);
      return {
        total: substitutions(ed).size,
        onMap: onMap.length,
        substitutes: onMap.map(({ obj, sub }) => ({ objectId: sub.objectId, layer: sub.layer, original: sub.original, assetId: obj.asset, x: obj.x, y: obj.y })),
      };
    },
  });

  r.register<{ objectId: string; assetId?: string }>({
    name: 'wonderdraft.resolveSubstitute',
    description:
      "Settle one substituted stamp, as ONE undo step: with `assetId`, put that stamp's art on it ('Replace…'); without, keep what the import chose ('Keep'). Either way it stops being reported. Returns { resolved, remaining }.",
    args: S.obj({ objectId: S.str('The placed object id from wonderdraft.substitutes.', { minLength: 1 }), assetId: S.str('Editor asset to put there instead (omit to keep).') }, ['objectId']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!substitutions(ed).has(a.objectId)) throw new AutomationError(`"${a.objectId}" is not a substituted stamp of this map.`);
      const ok = a.assetId ? await replaceSubstitute(ed, a.objectId, a.assetId) : await keepSubstitute(ed, a.objectId);
      if (!ok) throw new AutomationError(`Could not settle "${a.objectId}".`);
      return { resolved: a.objectId, remaining: substitutions(ed).size };
    },
  });
}
