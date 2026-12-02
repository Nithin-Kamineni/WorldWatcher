/** Phase 8 automation: nested detail maps and the Wonderdraft import - the same code paths as the
 * editor's "Detail map" menu (editor/io/detailMapIo.ts via AutomationHost.createDetailMap /
 * repullTerrain) and the Atlas page's "Import Wonderdraft map" (AutomationHost.importWonderdraft). */
import { clampRect, DETAIL_RESOLUTIONS, type DetailResolution } from '../atlas/detailRect';
import { listFeatures, renameFeature } from '../atlas/featureActions';
import { frameBounds, isGlobe, makeGlobeFrame, parentKmPerPx, unitsKmPerPx } from '../atlas/geoFrame';
import { bestRung, LADDER, modeForZoom, rung, type ChildMode, type RungId } from '../atlas/scaleLadder';
import { FEATURE_KINDS, type FeatureKind } from '../document/featureNames';
import { keepSubstitute, replaceSubstitute, setSubstituteHighlight, substitutedObjects, substitutions } from '../objects/substitutes';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const RES = DETAIL_RESOLUTIONS.map((r) => r.id);
const KINDS = LADDER.filter((r) => r.id !== 'world').map((r) => r.id);
const MODES: ChildMode[] = ['resample', 'refine', 'context'];

export function registerDetailCommands(r: CommandRegistry): void {
  r.register<{
    rect?: { x: number; y: number; width: number; height: number };
    centre?: { x: number; y: number };
    widthKm?: number;
    heightKm?: number;
    kind?: RungId;
    mode?: ChildMode;
    name?: string;
    resolution?: DetailResolution;
  }>({
    name: 'detail.create',
    description:
      "Make a new child project (a detail map, Plan 12 S5 'Part of my world') of part of the open ATLAS map. Give EITHER `rect` (parent image px, the classic crop) OR `centre` (parent image px) + `widthKm` + `heightKm` (true km: on a globe map the child is reprojected around its centre so it is true size at any latitude; on a flat map the map's km units turn it into a rect). `mode`: 'resample' (<= 8x finer: land, water, paint resampled + finer coast and hills), 'refine' (8-64x: the same plus the parent's rivers laid again at the child's scale, keeping their ids and names) or 'context' (> 64x, a city on a world: nothing resampled - the coast / river / height / biome / kingdom at the spot are read and a matching site is built); default from the zoom when km are given, else 'resample'. `kind` (continent / kingdom / province / city / town) picks the child size for km boxes (its long edge). Paths and territories touching the area are copied and mapped; pin groups copied (not pins); labels that name a feature (featureId) come along with their names; stamps and other labels become a locked trace of the parent render. Does NOT open it (use project.open). Returns { projectId, width, height }.",
    args: S.obj({
      rect: S.obj({ x: S.num('Left, parent image px.'), y: S.num('Top.'), width: S.num('Width.', { minimum: 1 }), height: S.num('Height.', { minimum: 1 }) }, ['x', 'y', 'width', 'height'], 'The crop, parent image px (clamped to the canvas, >= 64 px a side).'),
      centre: S.obj({ x: S.num('Parent image px.'), y: S.num('Parent image px.') }, ['x', 'y'], 'Centre of the child, parent image px (with widthKm / heightKm).'),
      widthKm: S.num('East-west size, km.', { minimum: 0.001 }),
      heightKm: S.num('North-south size, km.', { minimum: 0.001 }),
      kind: S.oneOf(KINDS, 'What the child is (the scale ladder rung); default: the rung the size best fits.'),
      mode: S.oneOf(MODES, 'How the child is made; default from the zoom (km boxes) or resample.'),
      name: S.str('Name of the new map (default "<parent> detail").'),
      resolution: S.oneOf(RES, "Child size for a `rect`: '8k' long edge (default), '2x' or '4x' the crop."),
    }),
    writes: [],
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'atlas') throw new AutomationError('Detail maps are made from atlas maps.');
      if (!ctx.host.createDetailMap) throw new AutomationError('This host cannot create detail maps.');
      const name = a.name ?? `${ed.name} detail`;
      const resolution = a.resolution ?? '8k';
      if (a.centre && a.widthKm && a.heightKm) {
        const canvas = ed.doc.canvas;
        const longKm = Math.max(a.widthKm, a.heightKm);
        const kind = a.kind ?? bestRung(longKm).id;
        const longPx = rung(kind).longEdgePx;
        const size = a.widthKm >= a.heightKm ? { width: longPx, height: Math.max(64, Math.round((longPx * a.heightKm) / a.widthKm)) } : { width: Math.max(64, Math.round((longPx * a.widthKm) / a.heightKm)), height: longPx };
        const parentK = parentKmPerPx(canvas);
        if (isGlobe(canvas)) {
          const frame = makeGlobeFrame(canvas, a.centre, a.widthKm, a.heightKm, size);
          const mode = a.mode ?? modeForZoom((parentK ?? frame.kmPerPx) / frame.kmPerPx, kind);
          return ctx.host.createDetailMap(ed, { rect: frameBounds(frame), frame, mode, kind, name, resolution });
        }
        const k = unitsKmPerPx(canvas);
        if (!k) throw new AutomationError('This map has no km / mi units: give `rect` instead of km.');
        const w = a.widthKm / k;
        const h = a.heightKm / k;
        const rect = clampRect({ x: a.centre.x - w / 2, y: a.centre.y - h / 2, width: w, height: h }, canvas);
        const mode = a.mode ?? modeForZoom((k * longPx) / longKm, kind);
        return ctx.host.createDetailMap(ed, { rect, name, resolution, mode, kind });
      }
      if (!a.rect) throw new AutomationError('Give `rect`, or `centre` + `widthKm` + `heightKm`.');
      const rect = clampRect(a.rect, ed.doc.canvas);
      return ctx.host.createDetailMap(ed, { rect, name, resolution, ...(a.mode ? { mode: a.mode } : {}), ...(a.kind ? { kind: a.kind } : {}) });
    },
  });

  // R9 (Plan 12 S5): one name per river / range / sea / lake across the whole map chain.
  r.register<Record<string, never>>({
    name: 'feature.list',
    description:
      "The open map's named features (doc.featureNames: rivers keyed by their river id, ranges, seas, lakes) with the labels that name each and whether a recorded river carries the id. Returns { features: [{ id, kind, name, at, labels, river }] }.",
    args: S.obj({}),
    writes: [],
    run: async (ctx) => ({ features: listFeatures(ctx.editor()) }),
  });

  r.register<{ id: string; name: string; kind?: FeatureKind }>({
    name: 'feature.rename',
    description:
      'Name or rename one feature (a river id from river.list, or a featureId from feature.list) and relabel every label naming it, as ONE undo step. The name then flows up and down the parent / child chain on sync. Returns { id, name, kind }.',
    args: S.obj({ id: S.str('Feature id.', { minLength: 1 }), name: S.str('The new name.', { minLength: 1 }), kind: S.oneOf(FEATURE_KINDS, "Kind (default: the feature's own, else 'river' for a river id, else 'region').") }, ['id', 'name']),
    writes: ['labels', 'water'],
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const kind: FeatureKind = a.kind ?? ed.doc.featureNames?.[a.id]?.kind ?? ((ed.doc.rivers ?? []).some((r) => r.id === a.id) ? 'river' : 'region');
      await renameFeature(ed, a.id, kind, a.name);
      const n = ed.doc.featureNames?.[a.id];
      if (!n) throw new AutomationError(`Could not name "${a.id}".`);
      return { id: a.id, name: n.name, kind: n.kind };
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
