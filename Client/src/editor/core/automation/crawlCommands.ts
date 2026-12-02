/** Plan 12 S13: the hex-crawl, point-crawl and sea-chart generators as commands -
 * `hexcrawl.terrain` / `hexcrawl.info`, `pointcrawl.generate` / `pointcrawl.remove` /
 * `pointcrawl.info`, `seachart.generate` / `seachart.remove` / `seachart.info`. Each generate is ONE
 * undo step on an ATLAS map (battlemaps are refused), replaces only its own generated items, and
 * keeps the last run's settings for omitted args. Pure. */
import type { Editor } from '../Editor';
import { generateHexcrawl, hexcrawlRecordOf } from '../worldgen/kinds/applyHexcrawl';
import { generatePointcrawl, pointcrawlRecordOf, removePointcrawl } from '../worldgen/kinds/applyPointcrawl';
import { generateSeachart, removeSeachart, seachartRecordOf } from '../worldgen/kinds/applySeachart';
import { HEX_SITE_LABELS, hexcrawlSummary, type HexcrawlSettings } from '../worldgen/kinds/hexcrawl';
import { POINTCRAWL_KIND_LABELS, POINTCRAWL_PACES, pointcrawlSummary, type PointcrawlSettings } from '../worldgen/kinds/pointcrawl';
import { SEA_UNITS, seachartSummary, type SeachartSettings } from '../worldgen/kinds/seachart';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const seedArg = S.int('0..2147483647 (default: the last run, else 1).', { minimum: 0, maximum: 2147483647 });

function atlasOnly(ed: Editor, what: string): Editor {
  if (ed.doc.mode !== 'atlas') throw new AutomationError(`${what} works on atlas maps, not battlemaps.`);
  return ed;
}

export function registerCrawlCommands(r: CommandRegistry): void {
  r.register<Partial<HexcrawlSettings>>({
    name: 'hexcrawl.terrain',
    title: 'Hex terrain',
    writes: ['paths', 'pins', 'layers', 'cartography'],
    description:
      'Hex-crawl: classify every hex of the map\'s hex grid (water, lake, plains, forest, hills, mountains, swamp, desert) from land / elevation / freshwater (and the world\'s biomes when there is one) and fill each with a translucent terrain colour on a "Hex terrain" layer; a hashed share of land hexes get a site pin (lair, ruin, village, shrine, camp) on the GM-only "Hex sites" layer. A map without a hex grid gets a flat one. ONE undo step; re-runs replace only generated hexes.',
    args: S.obj({
      seed: seedArg,
      sites: S.num('0..1 share of land hexes holding a site (0 = none).', { minimum: 0, maximum: 1 }),
      opacity: S.num('0.05..1 fill opacity of the terrain colour.', { minimum: 0.05, maximum: 1 }),
      hexPx: S.int("Hex width (flat-to-flat) in image px; 0 = the map's hex grid, else ~40 across.", { minimum: 0, maximum: 4096 }),
    }),
    run: async (ctx, a) => {
      const out = await generateHexcrawl(atlasOnly(ctx.editor(), 'hexcrawl.terrain'), { settings: a });
      if (!out.applied) throw new AutomationError(out.message);
      return out;
    },
  });

  r.register<Record<string, never>>({
    name: 'hexcrawl.info',
    title: 'Hex terrain: info',
    writes: [],
    description: 'What the hex-crawl generator made: settings, hex size, hexes per terrain and the sites. Read-only; {hexcrawl:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = hexcrawlRecordOf(ctx.editor());
      if (!rec) return { hexcrawl: false };
      return { hexcrawl: true, summary: hexcrawlSummary(rec.settings), settings: rec.settings, hexPx: rec.hexPx, counts: rec.counts, sites: rec.sites.map((s) => ({ ...s, kind: HEX_SITE_LABELS[s.kind] })) };
    },
  });

  r.register<Partial<PointcrawlSettings>>({
    name: 'pointcrawl.generate',
    title: 'Point-crawl',
    writes: ['pins', 'paths', 'labels', 'layers'],
    description:
      'Point-crawl: 6..40 sites (town, village, ruin, dungeon, lair, shrine, tower, camp, cave; on land when the map has land) joined by trails - always connected, at most 4 per site - with the travel time of each trail at the chosen 5e pace (hills and mountains slower) labelled at its middle, and the sites named. Layers Sites (pins), Trails, Site names, Travel times. ONE undo step; re-runs replace only generated items.',
    args: S.obj({
      seed: seedArg,
      sites: S.int('Number of sites, 6..40.', { minimum: 6, maximum: 40 }),
      links: S.num('0..1: 0 a bare tree of trails, 1 every natural neighbour.', { minimum: 0, maximum: 1 }),
      pace: S.oneOf(POINTCRAWL_PACES, '5e travel pace: slow 18, normal 24, fast 30 miles a day.'),
    }),
    run: async (ctx, a) => {
      const out = await generatePointcrawl(atlasOnly(ctx.editor(), 'pointcrawl.generate'), { settings: a });
      if (!out.applied) throw new AutomationError(out.message);
      return out;
    },
  });

  r.register<Record<string, never>>({
    name: 'pointcrawl.remove',
    title: 'Remove point-crawl',
    writes: ['pins', 'paths', 'labels'],
    description: 'Remove every generated site, trail and label and the graph (one undo step). Hand-made items stay.',
    args: S.obj({}),
    run: async (ctx) => ({ removed: await removePointcrawl(atlasOnly(ctx.editor(), 'pointcrawl.remove')) }),
  });

  r.register<Record<string, never>>({
    name: 'pointcrawl.info',
    title: 'Point-crawl: info',
    writes: [],
    description: 'The point-crawl graph: settings, sites (pin id, kind, name, position) and trails (pin ids at each end, miles, hours, label text). Read-only; {pointcrawl:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = pointcrawlRecordOf(ctx.editor());
      if (!rec) return { pointcrawl: false };
      return {
        pointcrawl: true,
        summary: pointcrawlSummary(rec.settings),
        settings: rec.settings,
        scaleAssumed: rec.scaleAssumed,
        nodes: rec.nodes.map((n) => ({ ...n, kindLabel: POINTCRAWL_KIND_LABELS[n.kind] })),
        edges: rec.edges,
      };
    },
  });

  r.register<Partial<SeachartSettings>>({
    name: 'seachart.generate',
    title: 'Sea chart',
    writes: ['labels', 'paths', 'pins', 'symbols', 'cartography', 'layers'],
    description:
      'Sea chart: depth soundings over the sea (deeper away from the coast, with shoals), current streamlines with their speed in knots, ports in sheltered bays with names, ink reefs on shoals and a compass rose with rhumb lines on the open sea. Layers Soundings, Currents, Ports, Port names, Reefs, Chart rose. ONE undo step; re-runs replace only generated items.',
    args: S.obj({
      seed: seedArg,
      soundings: S.num('0..1 density of soundings (0 = none).', { minimum: 0, maximum: 1 }),
      currents: S.int('0..5 current streamlines.', { minimum: 0, maximum: 5 }),
      ports: S.int('0..8 ports.', { minimum: 0, maximum: 8 }),
      unit: S.oneOf(SEA_UNITS, 'Depth unit.'),
      rose: S.bool('Add a compass rose and rhumb lines on the open sea (default true).'),
    }),
    run: async (ctx, a) => {
      const out = await generateSeachart(atlasOnly(ctx.editor(), 'seachart.generate'), { settings: a });
      if (!out.applied) throw new AutomationError(out.message);
      return out;
    },
  });

  r.register<Record<string, never>>({
    name: 'seachart.remove',
    title: 'Remove sea chart',
    writes: ['labels', 'paths', 'pins', 'symbols', 'cartography'],
    description: 'Remove every generated sounding, current, port, reef and rose and the record (one undo step). Hand-made items stay.',
    args: S.obj({}),
    run: async (ctx) => ({ removed: await removeSeachart(atlasOnly(ctx.editor(), 'seachart.remove')) }),
  });

  r.register<Record<string, never>>({
    name: 'seachart.info',
    title: 'Sea chart: info',
    writes: [],
    description: 'What the sea chart generator made: settings, counts, ports (pin id, name, shelter) and currents (knots). Read-only; {seachart:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = seachartRecordOf(ctx.editor());
      if (!rec) return { seachart: false };
      return { seachart: true, summary: seachartSummary(rec.settings), ...rec };
    },
  });
}
