/** Plan 12 S6 (NM7): the people stage's generators as commands - `people.generate` (everything),
 * `kingdoms.generate`, `settlements.generate`, `roads.generate`, `landmarks.generate`,
 * `cultures.generate` and the read-only `people.info`. They are the map chat's "algorithms, not
 * pencils" (Plan 12 section 11): Claude picks counts, areas and seeds; the engine draws the borders
 * and places the towns. Every one runs `settleWorld` (worldgen/applyPeople.ts): ONE undo step,
 * joining a batch's step, NEVER writing land, heights or water. Pure. */
import type { Editor } from '../Editor';
import { selectionArea } from '../chat/chatArea';
import { selectedTerritory } from '../vector/regionActions';
import { peopleRecordOf, settleWorld, type PeopleOutcome, type SettleOptions } from '../worldgen/applyPeople';
import { peopleSummaryText } from '../worldgen/people/record';
import { LANDMARK_KINDS, type LandmarkKind, type LandmarkTier, type PeoplePart, type PeopleSettings } from '../worldgen/people/types';
import { AutomationError, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';

type Area = number[] | 'selection';

const seedArg = S.int('0..2147483647. Default: the map\'s previous settle seed (else the world\'s seed) - so a single generator lines up with what is already there.', { minimum: 0, maximum: 2147483647 });
const areaArg: JsonSchema = {
  type: ['array', 'string'],
  items: S.num(),
  description: "Only inside this area: a FLAT polygon [x0, y0, x1, y1, ...] in image px (>= 3 points), or 'selection' (the lasso selection, else the selected territory, else the selected stamps' box). Generated items outside it are kept.",
};

/** The area argument as an image-px polygon, or null (the whole map). */
export function resolvePeopleArea(ed: Editor, area: Area | undefined): number[] | null {
  if (area === undefined) return null;
  if (Array.isArray(area)) {
    if (area.length < 6 || area.length % 2 !== 0) throw new AutomationError('area must be a flat polygon [x0, y0, x1, y1, ...] with at least 3 points.');
    return area;
  }
  if (area !== 'selection') throw new AutomationError("area must be a flat polygon or 'selection'.");
  if (ed.selection.active) {
    // the biggest lasso piece
    let best: number[] = [];
    let bestA = -1;
    for (const poly of ed.selection.paths) {
      const flat = poly.flatMap((p) => [p.x, p.y]);
      let a = 0;
      for (let i = 0, n = poly.length; i < n; i++) {
        const j = (i + 1) % n;
        a += poly[i].x * poly[j].y - poly[j].x * poly[i].y;
      }
      if (Math.abs(a) > bestA) {
        bestA = Math.abs(a);
        best = flat;
      }
    }
    if (best.length >= 6) return best;
  }
  const t = selectedTerritory(ed);
  if (t && t.points.length >= 6) return t.points;
  const r = selectionArea(ed);
  if (r) return [r.x, r.y, r.x + r.width, r.y, r.x + r.width, r.y + r.height, r.x, r.y + r.height];
  throw new AutomationError('Nothing is selected - lasso an area, select a territory, or pass area as a polygon.');
}

async function run(ed: Editor, opts: SettleOptions): Promise<Record<string, unknown>> {
  const out: PeopleOutcome = await settleWorld(ed, opts);
  if (!out.applied) throw new AutomationError(out.message || 'Nothing was generated.');
  await ed.idle();
  return { applied: true, message: out.message, counts: out.counts, ms: Math.round(out.ms) };
}

/** Only the keys that were given (an undefined must not override the map's previous settings). */
function settingsOf(o: Partial<Record<keyof PeopleSettings, unknown>>): Partial<PeopleSettings> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<PeopleSettings>;
}

interface GenerateArgs {
  seed?: number;
  kingdoms?: number;
  provinces?: number;
  followRidges?: boolean;
  followRivers?: boolean;
  settlements?: number;
  cultures?: number;
  roads?: boolean;
  seaLanes?: boolean;
  strongholds?: boolean;
  landmarks?: number;
  landmarkTier?: number;
  landmarkKinds?: LandmarkKind[];
  labels?: boolean;
  factions?: boolean;
  area?: Area;
}

interface KingdomArgs {
  count?: number;
  provinces?: number;
  follow?: Array<'ridges' | 'rivers'>;
  factions?: boolean;
  labels?: boolean;
  area?: Area;
  seed?: number;
}

const NEVER_LAND = 'Never touches land, heights, rivers or lakes - it reads them.';

export function registerPeopleCommands(r: CommandRegistry): void {
  r.register<GenerateArgs>({
    name: 'people.generate',
    title: 'Settle the world',
    writes: ['territories', 'pins', 'paths', 'labels', 'layers'],
    description: `Settle the map in one go (Plan 12 S6): towns where the geography favours them (harbours, river mouths, fords, passes, mines...), roads between them, sea lanes between ports, castles at chokepoints, kingdoms on natural borders (ridges, rivers, deserts) with provinces and capitals, cultures (a few languages) that name everything, landmarks and labels placed for you. Works on any atlas map with land (a generated world gives the best climate). ${NEVER_LAND} Writes generated layers (Kingdoms, Provinces, Cultures (GM, hidden), Settlements, Strongholds, Landmarks (GM), Roads, Sea lanes, Realm / Town / Local names) and REPLACES their previous generated items; hand-made items stay. Kingdoms create factions. One undo step.`,
    args: S.obj({
      seed: seedArg,
      kingdoms: S.int('Number of kingdoms (0 = none). Omitted = automatic from the land area and scale.', { minimum: 0, maximum: 24 }),
      provinces: S.int('Provinces per kingdom on average (0 = none). Default 4.', { minimum: 0, maximum: 12 }),
      followRidges: S.bool('Borders prefer mountain ridges. Default true.'),
      followRivers: S.bool('Borders prefer rivers. Default true.'),
      settlements: S.num('0..2 multiplier on how many settlements (1 = a few cities, more towns, villages a day apart).', { minimum: 0, maximum: 2 }),
      cultures: S.int('Cultures = languages, 1..6. Default 3.', { minimum: 1, maximum: 6 }),
      roads: S.bool('Roads between settlements. Default true.'),
      seaLanes: S.bool('Sea lanes between ports. Default true.'),
      strongholds: S.bool('Castles, tolls and watchtowers at chokepoints. Default true.'),
      landmarks: S.num('Landmarks per 1,000,000 km² of land (per 10% of the land without km); 0 = none (default).', { minimum: 0, maximum: 50 }),
      landmarkTier: S.int('Finest landmark tier made: 1 world .. 5 street. Default 2.', { minimum: 1, maximum: 5 }),
      landmarkKinds: S.arr(S.oneOf(LANDMARK_KINDS), 'Landmark kinds made. Default all.', { maxItems: LANDMARK_KINDS.length }),
      labels: S.bool('Place name labels. Default true.'),
      factions: S.bool('Kingdoms create "generated" factions in the campaign. Default true.'),
      area: areaArg,
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const { area, ...rest } = a;
      return run(ed, { settings: settingsOf({ ...rest, landmarkTier: rest.landmarkTier as LandmarkTier | undefined }), area: resolvePeopleArea(ed, area) });
    },
  });

  r.register<KingdomArgs>({
    name: 'kingdoms.generate',
    title: 'Generate kingdoms',
    writes: ['territories', 'labels', 'layers'],
    writesFor: (a) => (a?.labels === false ? ['territories', 'layers'] : ['territories', 'labels', 'layers']),
    description: `Divide the land into kingdoms with provinces, their borders drawn by the algorithm along ridges, rivers and deserts around capitals - the way to make kingdoms (never hand-draw them with territory.add). ${NEVER_LAND} Writes only the Kingdoms and Provinces territory layers and their name labels, REPLACING previously generated kingdoms (inside the area, when given); settlements, roads and hand-drawn territories stay. Each kingdom gets a "generated" faction (factions:false to skip). One undo step.`,
    args: S.obj({
      count: S.int('Number of kingdoms. Omitted = automatic from the land area and scale.', { minimum: 1, maximum: 24 }),
      provinces: S.int('Provinces per kingdom on average (0 = none). Default 4.', { minimum: 0, maximum: 12 }),
      follow: S.arr(S.oneOf(['ridges', 'rivers']), 'Natural borders to follow. Default both; [] = neither.', { maxItems: 2 }),
      factions: S.bool('Create / reuse a "generated" faction per kingdom. Default true.'),
      labels: S.bool('Place kingdom and province names. Default true.'),
      area: areaArg,
      seed: seedArg,
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const follow = a.follow ? new Set(a.follow) : null;
      const settings = settingsOf({
        kingdoms: a.count,
        provinces: a.provinces,
        followRidges: follow ? follow.has('ridges') : undefined,
        followRivers: follow ? follow.has('rivers') : undefined,
        factions: a.factions,
        labels: a.labels,
        seed: a.seed,
      });
      return run(ed, { settings, parts: ['kingdoms'], area: resolvePeopleArea(ed, a.area), label: 'Generate kingdoms' });
    },
  });

  r.register<{ density?: number; area?: Area; seed?: number; labels?: boolean }>({
    name: 'settlements.generate',
    title: 'Generate settlements',
    writes: ['pins', 'labels', 'layers'],
    writesFor: (a) => (a?.labels === false ? ['pins', 'layers'] : ['pins', 'labels', 'layers']),
    description: `Place capitals, cities, towns and villages where the geography favours them (harbours, river mouths, confluences, fords, passes, mines, oases, farmland), each pin remembering why it is there and its rough population. ${NEVER_LAND} Writes the Settlements pin group and the town / village name labels, REPLACING previously generated settlements (inside the area, when given). One undo step.`,
    args: S.obj({
      density: S.num('0..2 multiplier (1 = a few cities, more towns, villages a day apart).', { minimum: 0, maximum: 2 }),
      area: areaArg,
      seed: seedArg,
      labels: S.bool('Place their names. Default true.'),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      return run(ed, { settings: settingsOf({ settlements: a.density, seed: a.seed, labels: a.labels }), parts: ['settlements'], area: resolvePeopleArea(ed, a.area), label: 'Generate settlements' });
    },
  });

  r.register<{ seaLanes?: boolean; strongholds?: boolean; seed?: number }>({
    name: 'roads.generate',
    title: 'Generate roads',
    writes: ['paths', 'layers'],
    writesFor: (a) => (a?.strongholds ? ['paths', 'pins', 'labels', 'layers'] : ['paths', 'layers']),
    description: `Join the settlements with least-cost roads (highways between cities, tracks to villages, bridges and passes where they must) and, by default, sea lanes between ports. ${NEVER_LAND} Writes the Roads and Sea lanes path layers, REPLACING previously generated ones; strongholds:true also places castles, tolls and watchtowers at the chokepoints. One undo step.`,
    args: S.obj({
      seaLanes: S.bool('Also sea lanes between ports. Default true.'),
      strongholds: S.bool('Also castles / tolls / watchtowers at chokepoints (pins + names). Default false.'),
      seed: seedArg,
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const parts: PeoplePart[] = ['roads'];
      if (a.seaLanes !== false) parts.push('seaLanes');
      if (a.strongholds) parts.push('strongholds');
      return run(ed, { settings: settingsOf({ roads: true, seaLanes: a.seaLanes !== false, ...(a.strongholds ? { strongholds: true } : {}), seed: a.seed }), parts, label: 'Generate roads' });
    },
  });

  r.register<{ perMillionKm2?: number; tier?: number; kinds?: LandmarkKind[]; area?: Area; seed?: number }>({
    name: 'landmarks.generate',
    title: 'Generate landmarks',
    writes: ['pins', 'labels', 'layers'],
    description: `Place landmarks by reason - lairs, mines on ore, ruins, sacred groves, lighthouses, battlefields, holy sites, portals, camps, towers - each with a tier (1 world .. 5 street) and a one-line why. ${NEVER_LAND} Writes the GM-only Landmarks pin group and their names, REPLACING previously generated landmarks (inside the area, when given). One undo step.`,
    args: S.obj({
      perMillionKm2: S.num('Density: landmarks per 1,000,000 km² of land (per 10% of the land without km). Default the map\'s setting, else 5.', { minimum: 0.1, maximum: 50 }),
      tier: S.int('Finest tier made ("show from tier"): 1 world, 2 continent, 3 kingdom, 4 province, 5 street. Default 2.', { minimum: 1, maximum: 5 }),
      kinds: S.arr(S.oneOf(LANDMARK_KINDS), 'Kinds to make. Default all.', { minItems: 1, maxItems: LANDMARK_KINDS.length }),
      area: areaArg,
      seed: seedArg,
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const prev = peopleRecordOf(ed)?.settings.landmarks ?? 0;
      const density = a.perMillionKm2 ?? (prev > 0 ? prev : 5);
      return run(ed, {
        settings: settingsOf({ landmarks: density, landmarkTier: a.tier as LandmarkTier | undefined, landmarkKinds: a.kinds, seed: a.seed }),
        parts: ['landmarks'],
        area: resolvePeopleArea(ed, a.area),
        label: 'Generate landmarks',
      });
    },
  });

  r.register<{ count?: number; seed?: number }>({
    name: 'cultures.generate',
    title: 'Generate cultures',
    writes: ['territories', 'labels', 'layers'],
    description: `Spread a few cultures (languages) out from their homelands across the land; they name the places. ${NEVER_LAND} Writes the GM-only, hidden Cultures territory layer (a domains layer: overlapping, blended) and its names, REPLACING the previous generated cultures. One undo step.`,
    args: S.obj({
      count: S.int('Cultures = languages, 1..6. Default 3.', { minimum: 1, maximum: 6 }),
      seed: seedArg,
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      return run(ed, { settings: settingsOf({ cultures: a.count, seed: a.seed }), parts: ['cultures'], label: 'Generate cultures' });
    },
  });

  r.register<Record<string, never>>({
    name: 'people.info',
    title: 'Settlements and kingdoms: info',
    writes: [],
    description: "What the people stage made on this map (doc.people): the summary line, the settings, every kingdom with its capital, settlement count, provinces and faction, and the counts. Read-only; {settled:false} on a map that was never settled.",
    args: S.obj({}),
    run: (ctx) => {
      const ed = ctx.editor();
      const rec = peopleRecordOf(ed);
      if (!rec) return { settled: false };
      const byPin = new Map(rec.settlements.map((s) => [s.pinId, s]));
      return {
        settled: true,
        summary: peopleSummaryText(rec),
        settings: rec.settings,
        kingdoms: rec.kingdoms.map((k, i) => ({
          name: k.name,
          ...(k.capital && byPin.get(k.capital) ? { capital: byPin.get(k.capital)!.name } : {}),
          settlements: rec.settlements.filter((s) => s.kingdom === i).length,
          provinces: k.provinces.map((p) => p.name),
          ...(k.factionId ? { factionId: k.factionId } : {}),
          regionIds: k.regionIds,
          ...(k.areaKm2 ? { areaKm2: k.areaKm2 } : {}),
        })),
        cultures: rec.cultures.map((c) => ({ name: c.name, language: c.language })),
        counts: {
          settlements: rec.settlements.length,
          byTier: rec.settlements.reduce<Record<string, number>>((m, s) => ((m[s.tier] = (m[s.tier] ?? 0) + 1), m), {}),
          strongholds: rec.strongholds.length,
          landmarks: rec.landmarks.length,
          roads: rec.roads,
          seaLanes: rec.seaLanes,
        },
        generatedAt: rec.generatedAt,
      };
    },
  });
}

