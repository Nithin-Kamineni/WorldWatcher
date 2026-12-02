/** Plan 12 S4: the map views, the seasons look and the "what's here" probe (F3 / F17). View state
 * only - nothing here writes the document or records an undo step (`writes: []`). */
import { probeClimate } from '../worldgen/climateRecord';
import { climateFieldsFor, climateFieldsKey } from '../worldgen/climateFieldsCache';
import { normalizeWorldgen } from '../worldgen/record';
import { legendFor } from '../view/climateOverlay';
import { CLIMATE_MAPS, MAP_VIEW_IDS, SEASONS, TEMP_MONTHS, dataModeOf, mapViewInfo, mapViewState, setMapView, type ClimateMap, type MapViewId, type Season, type TempMonth } from '../view/mapView';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const NO_CLIMATE = 'This map has no world climate - generate a world first (world.generate, atlas maps).';

export function registerClimateCommands(r: CommandRegistry): void {
  r.register<{ x: number; y: number }>({
    name: 'climate.at',
    writes: [],
    title: "What's here (climate)",
    description:
      "The climate probe at an image point (px): biome, Köppen class, January / July and summer / winter °C, rain mm a year, soil and forest (0..1), height, sea ice, ice, monsoon, day length on the longest day, growing months and the env: tags random tables use for encounters (F3). Maps with a generated world only. Read-only.",
    args: S.obj({ x: S.num('Image x, px.'), y: S.num('Image y, px.') }, ['x', 'y']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!climateFieldsKey(ed)) throw new AutomationError(NO_CLIMATE);
      const f = await climateFieldsFor(ed);
      if (!f) throw new AutomationError('The climate could not be rebuilt for this map.');
      return probeClimate(f, a.x, a.y);
    },
  });

  r.register<{ view: MapViewId; climateMap?: ClimateMap; month?: TempMonth; probe?: boolean }>({
    name: 'view.set',
    writes: [],
    title: 'Map view',
    description:
      "Switch the map view (view only - the layers' own eye toggles, the document and undo are untouched; exports never show a view): physical (territories and pins hidden), political (everything as the layers have it), climate (physical + a data map: climateMap koppen | temperature | rainfall | soil, month annual | jan | jul for temperature), biomes, winds (winds and warm / cold currents), magic (physical + ley lines, nexuses, magic zones and floating islands, hidden magic layers shown). `probe` turns the \"what's here\" readout on or off. Returns the view state.",
    args: S.obj(
      {
        view: S.str('physical | political | climate | biomes | winds | magic', { enum: [...MAP_VIEW_IDS] }),
        climateMap: S.str('The Climate view\'s data map.', { enum: [...CLIMATE_MAPS] }),
        month: S.str('Temperature month.', { enum: [...TEMP_MONTHS] }),
        probe: S.bool('"What\'s here" on hover / click (default on).'),
      },
      ['view'],
    ),
    run: (ctx, a) => {
      const ed = ctx.editor();
      setMapView(ed, { view: a.view, climateMap: a.climateMap, month: a.month, probe: a.probe });
      return mapViewInfo(ed, ed.doc);
    },
  });

  r.register<Record<string, never>>({
    name: 'view.get',
    writes: [],
    title: 'Current map view',
    description: 'The map view state (view, climate data map, month, season, probe, the layers it hides), whether this map has a world climate, and the legend the card shows.',
    args: S.obj({}),
    run: (ctx) => {
      const ed = ctx.editor();
      const s = mapViewState(ed);
      const rec = normalizeWorldgen(ed.doc.worldgen)?.climate ?? null;
      const shares = rec ? { biomes: rec.biomes, koppen: rec.koppen } : {};
      return { ...mapViewInfo(ed, ed.doc), climate: !!climateFieldsKey(ed), legend: legendFor(dataModeOf(s), s.month, s.season, shares), seasonLegend: s.season !== 'off' ? legendFor(null, s.month, s.season) : null };
    },
  });

  r.register<{ season: Season }>({
    name: 'seasons.set',
    writes: [],
    title: 'Seasons look',
    description:
      "A seasonal look over the map (view only, F17): winter = snow where each place's own winter is below about -1 °C (soft edge) plus seasonal and permanent sea ice; summer = only what never melts; autumn = autumn colours over temperate forest (a little on taiga); spring = lingering snow and fresh green; off. Maps with a generated world only.",
    args: S.obj({ season: S.str('off | spring | summer | autumn | winter', { enum: [...SEASONS] }) }, ['season']),
    run: (ctx, a) => {
      const ed = ctx.editor();
      if (a.season !== 'off' && !climateFieldsKey(ed)) throw new AutomationError(NO_CLIMATE);
      setMapView(ed, { season: a.season });
      return mapViewInfo(ed, ed.doc);
    },
  });
}
