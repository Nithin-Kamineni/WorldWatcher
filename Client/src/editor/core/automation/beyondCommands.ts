/** Plan 12 S13: the "beyond the world" generators as commands - `underdark.generate` (caverns and
 * tunnels carved as land, lakes as freshwater, fungus forests, sites by rule; ONE undo step) and
 * `planar.generate` (a cosmology diagram: planes, links, rings, portals, names; ONE undo step),
 * plus the read-only `underdark.info` / `planar.info`. Both refuse battlemaps. Pure. */
import { generatePlanar, planarRecordOf } from '../worldgen/kinds/applyPlanar';
import { generateUnderdark, underdarkRecordOf } from '../worldgen/kinds/applyUnderdark';
import { PLANAR_LAYOUTS, planarSummary, type PlanarSettings } from '../worldgen/kinds/planar';
import { UNDERDARK_SITE_LABELS, underdarkSummary, type UnderdarkSettings } from '../worldgen/kinds/underdark';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const SEED = () => S.int('0..2147483647. Default: the last run, else 1.', { minimum: 0, maximum: 2147483647 });
const UNIT = (d: string) => S.num(d, { minimum: 0, maximum: 1 });

export function registerBeyondCommands(r: CommandRegistry): void {
  r.register<Partial<UnderdarkSettings>>({
    name: 'underdark.generate',
    title: 'Generate Underdark',
    writes: ['land', 'water', 'territories', 'pins', 'labels', 'layers'],
    description:
      'Carve a region-scale Underdark on the open ATLAS map: cavern chambers and long winding tunnels (written as LAND - one connected network, replacing the land), underground lakes (freshwater), fungus forests (territories) and sites placed by rule with a why each (drow city, duergar hold, myconid colony, aboleth lake, surface passages and sinkholes, ruined dwarven gate, beholder lair; lairs GM-only). Replaces the previous run; hand-made items stay. Omitted args keep the last run (else defaults).',
    args: S.obj({
      seed: SEED(),
      caverns: UNIT('0..1 openness: how many and how big the caverns are.'),
      tunnels: UNIT('0..1 how winding the tunnels are and how many extra loops.'),
      lakes: UNIT('0..1 underground lakes (0 none .. up to four).'),
      fungus: UNIT('0..1 fungus forests (0 none .. up to five).'),
      sites: UNIT('0..1 how many sites (0 none).'),
    }),
    run: async (ctx, a) => {
      const out = await generateUnderdark(ctx.editor(), { settings: a });
      if (!out.applied) throw new AutomationError(out.message);
      return { applied: true, message: out.message, ...out.counts };
    },
  });

  r.register<Record<string, never>>({
    name: 'underdark.info',
    title: 'Underdark: info',
    writes: [],
    description: 'What the Underdark generator made: settings, stats, sites with kind, name, position and why, chamber names. Read-only; {underdark:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = underdarkRecordOf(ctx.editor());
      if (!rec) return { underdark: false };
      return {
        underdark: true,
        summary: underdarkSummary(rec),
        settings: rec.settings,
        stats: rec.stats,
        sites: rec.sites.map((s) => ({ ...s, kindLabel: UNDERDARK_SITE_LABELS[s.kind] ?? s.kind })),
        chambers: rec.chambers ?? [],
      };
    },
  });

  r.register<Partial<PlanarSettings>>({
    name: 'planar.generate',
    title: 'Generate planar diagram',
    writes: ['paths', 'pins', 'labels', 'layers'],
    description:
      "Draw a cosmology diagram on the open ATLAS map (no distances; placed relative to the canvas): 'great-wheel' (Material Plane, Feywild and Shadowfell at the centre, the Ethereal ring, the Inner Planes, the Astral Sea ring, the 16 Outer Planes, the Outlands with Sigil), 'world-tree' (realms on branches and roots), 'astral-sea' (dominions linked by currents) or 'custom' (N seeded homebrew planes linked by a connected graph). Planes are coloured by theme (good, evil, law, chaos, neutral, elemental). Replaces the previous diagram; hand-made items stay.",
    args: S.obj({
      seed: SEED(),
      layout: S.oneOf(PLANAR_LAYOUTS, 'The cosmology.'),
      planes: S.int('Custom layout: how many planes (3..20).', { minimum: 3, maximum: 20 }),
      links: UNIT('0..1 extra links / currents beyond the ones that hold it together.'),
      portals: UNIT('0..1 how many links get a portal pin.'),
      labels: S.bool('Name the planes (and add a short legend).'),
    }),
    run: async (ctx, a) => {
      const out = await generatePlanar(ctx.editor(), { settings: a });
      if (!out.applied) throw new AutomationError(out.message);
      return { applied: true, message: out.message, ...out.counts };
    },
  });

  r.register<Record<string, never>>({
    name: 'planar.info',
    title: 'Planar diagram: info',
    writes: [],
    description: 'The planar diagram on this map: layout, planes (id, name, theme, centre, radius), links, portals. Read-only; {planar:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = planarRecordOf(ctx.editor());
      if (!rec) return { planar: false };
      return { planar: true, summary: planarSummary(rec), ...rec };
    },
  });
}
