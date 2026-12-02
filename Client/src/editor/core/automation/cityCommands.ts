/** Plan 12 S12: the city / town generator as commands - `city.generate` (streets, blocks and
 * buildings, walls and gates, districts, docks, plazas, points of interest and their names; ONE undo
 * step "Generate city", on an atlas map; a blank map gets its coast / river first), `city.remove`,
 * the read-only `city.info` / `cityBuilding.get`, and `interior.generate` (a building's rooms, walls,
 * doors and lights on a battlemap - what "Make battle map" queues). Pure. */
import { cityBuildingInfo, cityRecordOf, generateCity, removeCity } from '../worldgen/applyCity';
import { generateInterior } from '../worldgen/applyInterior';
import { LANDMARK_LABELS, cityRecordSummary } from '../worldgen/city/record';
import { BUILDING_USES, CITY_DEFENCES, CITY_LAYOUTS, CITY_SITES, CITY_SIZES, OPTIONAL_DISTRICTS, type CitySettings, type InteriorSettings } from '../worldgen/city/types';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

type GenArgs = Partial<CitySettings> & { mPerPx?: number };

const CITY_WRITES = ['paths', 'pins', 'territories', 'labels', 'layers'] as const;

export function registerCityCommands(r: CommandRegistry): void {
  r.register<GenArgs>({
    name: 'city.generate',
    title: 'Generate city',
    writes: [...CITY_WRITES],
    writesFor: (a) => (a.mPerPx ? [...CITY_WRITES, 'canvas'] : [...CITY_WRITES]),
    description:
      "Lay out a city or town on the open ATLAS map: streets (paths), blocks and buildings (shapes), walls with gates and towers, districts (territories), plazas, bridges, docks, fields, points of interest (tier 3-5 pins) and names (labels). A blank map first gets the site's coast / river. Replaces the previous generated city; hand-made items stay. Omitted args keep the last run (else defaults).",
    args: S.obj({
      size: S.oneOf(CITY_SIZES, 'hamlet (~20 buildings) .. metropolis (10,000+).'),
      site: S.oneOf(CITY_SITES, 'Where it sits.'),
      defences: S.oneOf(CITY_DEFENCES, 'none / palisade / stone walls / walls plus a citadel.'),
      gates: S.int('Gates in the wall, 0 = one per arriving road.', { minimum: 0, maximum: 8 }),
      layout: S.oneOf(CITY_LAYOUTS, 'organic (old town), grid (planned), radial (around a keep), terraced.'),
      districts: S.arr(S.oneOf(OPTIONAL_DISTRICTS), 'Optional districts wanted (market and residential are always there).'),
      density: S.num('0 sparse with gardens .. 1 packed.', { minimum: 0, maximum: 1 }),
      landmarks: S.int('Points of interest: 0 none, 1 a few, 2 some, 3 many.', { minimum: 0, maximum: 3 }),
      topTier: S.int('Tier of the most important point of interest (3 kingdom-known .. 5 street level).', { minimum: 3, maximum: 5 }),
      labels: S.bool('Name districts, main streets and places.'),
      name: S.str("The settlement's name ('' = generated).", { maxLength: 80 }),
      seed: S.int('0..2147483647.', { minimum: 0, maximum: 2147483647 }),
      mPerPx: S.num('Set the map scale first: metres per px (written as km units).', { minimum: 0.01, maximum: 50 }),
    }),
    run: async (ctx, a) => {
      const { mPerPx, ...settings } = a;
      const out = await generateCity(ctx.editor(), { settings, ...(mPerPx ? { mPerPx } : {}) });
      if (!out.applied) throw new AutomationError(out.message);
      return { applied: out.applied, message: out.message, ...out.counts };
    },
  });

  r.register<Record<string, never>>({
    name: 'city.remove',
    title: 'Remove city',
    writes: ['paths', 'pins', 'territories', 'labels'],
    description: 'Remove every generated street, building, wall, district, place and name and the city record (one undo step). Hand-made items and the ground stay.',
    args: S.obj({}),
    run: async (ctx) => ({ removed: await removeCity(ctx.editor()) }),
  });

  r.register<Record<string, never>>({
    name: 'city.info',
    title: 'City: info',
    writes: [],
    description: 'What the city generator made (doc.city): settings, stats, districts, points of interest with kind, district and why. Read-only; {city:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = cityRecordOf(ctx.editor());
      if (!rec) return { city: false };
      return {
        city: true,
        name: rec.name,
        summary: cityRecordSummary(rec),
        settings: rec.settings,
        stats: rec.stats,
        mPerPx: rec.mPerPx,
        districts: rec.districts.map((d) => ({ regionId: d.regionId, name: d.name, kind: d.kind })),
        places: rec.landmarks.map((l) => ({ pinId: l.pinId, shapeId: l.shapeId, name: l.name, kind: LANDMARK_LABELS[l.kind], district: rec.districts[l.district]?.name ?? '', why: l.why })),
        buildingIds: Object.keys(rec.buildings).slice(0, 50),
      };
    },
  });

  r.register<{ id: string }>({
    name: 'cityBuilding.get',
    title: 'City: building',
    writes: [],
    description: 'One generated building (shape id): its use, district, storeys, footprint in metres and the place in it. Read-only.',
    args: S.obj({ id: S.str('Building shape id (city.info buildingIds).', { minLength: 1 }) }, ['id']),
    run: (ctx, a) => {
      const info = cityBuildingInfo(ctx.editor(), a.id);
      if (!info) throw new AutomationError(`"${a.id}" is not a generated building.`);
      return info;
    },
  });

  r.register<Partial<InteriorSettings>>({
    name: 'interior.generate',
    title: 'Generate interior',
    writes: ['paths', 'labels', 'layers'],
    description:
      "Lay out a building's interior on the open BATTLEMAP: rooms named by use (an inn's common room, kitchen, stores...), floors, walls cut at the doors, every room reachable from the front door, a back door and the odd secret door by rule, lights. Units are 5 ft squares; the building sits inside `margin` squares of street. Replaces the previous generated interior.",
    args: S.obj({
      use: S.oneOf(BUILDING_USES, 'What the building is.'),
      widthSq: S.int('Footprint width, squares.', { minimum: 4, maximum: 40 }),
      heightSq: S.int('Footprint height, squares.', { minimum: 4, maximum: 40 }),
      doorSide: S.oneOf(['n', 'e', 's', 'w'], 'The street side (front door).'),
      margin: S.int('Squares of street round it (default 2).', { minimum: 0, maximum: 6 }),
      seed: S.int('0..2147483647.', { minimum: 0, maximum: 2147483647 }),
      name: S.str('The building (for the message).', { maxLength: 80 }),
    }),
    run: async (ctx, a) => {
      const out = await generateInterior(ctx.editor(), a);
      if (!out.applied) throw new AutomationError(out.message);
      return out;
    },
  });
}
