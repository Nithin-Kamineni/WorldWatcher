/** Plan 12 S2 + S3: the world engine's commands (plates and relief, then water). The same `applyWorld` the New map
 * screen's recipe, the Ctrl+G wizard and the Map menu call, so a generated world is one "Generate
 * world" undo step from anywhere (inside a batch it joins the batch's step). Pure. */
import { applyWorld, regenerateWorldStage, type RegenerateStage } from '../worldgen/applyWorld';
import { buildWorld } from '../worldgen/pipeline';
import { previewFromBuild, previewSpec } from '../worldgen/preview';
import { normalizeWorldgen } from '../worldgen/record';
import { normalizeWorldSettings, WORLD_DEFAULTS, WORLD_LIMITS, type WorldSettings } from '../worldgen/settings';
import { randomSeed } from '../procgen/landmass';
import { landLayerId } from '../procgen/applyLandmass';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const D = WORLD_DEFAULTS;

const SETTINGS = {
  landPct: S.num(`${WORLD_LIMITS.landPct[0]}..${WORLD_LIMITS.landPct[1]}: share of the surface that is land, hit exactly. Default ${D.landPct}.`, { minimum: 5, maximum: 95 }),
  continents: S.int(`1..12 major landmasses. Default ${D.continents}.`, { minimum: 1, maximum: 12 }),
  sizeSpread: S.num(`0..1: continents all about equal .. one giant plus small ones. Default ${D.sizeSpread}.`, { minimum: 0, maximum: 1 }),
  islands: S.num(`0..1: none .. many small islands. Default ${D.islands}.`, { minimum: 0, maximum: 1 }),
  plates: S.int(`4..24 tectonic plates; ranges rise where they collide. Default ${D.plates}.`, { minimum: 4, maximum: 24 }),
  volcanism: S.num(`0..1: none .. active (hotspot chains, arc and rift volcanoes). Default ${D.volcanism}.`, { minimum: 0, maximum: 1 }),
  mountains: S.num(`0..1: low worn ranges .. towering young ones. Default ${D.mountains}.`, { minimum: 0, maximum: 1 }),
  roughness: S.num(`0..1: smooth coasts .. fjords and peninsulas. Default ${D.roughness}.`, { minimum: 0, maximum: 1 }),
  rivers: S.num(`0..1: few big rivers .. dense river networks. Default ${D.rivers}.`, { minimum: 0, maximum: 1 }),
  lakes: S.num(`0..1: none .. many lakes (basins that hold water; dry closed basins become salt lakes and salt flats). Default ${D.lakes}.`, { minimum: 0, maximum: 1 }),
  erosion: S.num(`0..1: young sharp ranges .. old worn ones with river-cut valleys. Default ${D.erosion}.`, { minimum: 0, maximum: 1 }),
  temperature: S.num(`-5..30: the world's mean surface temperature in °C (ice age .. hothouse; Earth 14). Default ${D.temperature}.`, { minimum: -5, maximum: 30 }),
  rainfall: S.num(`0..1: arid .. soaked (0.5 = Earth-like). Default ${D.rainfall}.`, { minimum: 0, maximum: 1 }),
  tilt: S.num(`0..60 degrees of axial tilt: no seasons .. extreme ones; sets the tropics and polar circles. Default ${D.tilt}.`, { minimum: 0, maximum: 60 }),
  moons: S.int(`0..4 moons (tides). Default ${D.moons}.`, { minimum: 0, maximum: 4 }),
  iceCaps: S.num(`-1..1: less .. more ice than the temperature alone gives. Default ${D.iceCaps}.`, { minimum: -1, maximum: 1 }),
  latNorth: S.num(`Flat maps only: latitude of the top edge, degrees (north +). Default ${D.latNorth}.`, { minimum: -90, maximum: 90 }),
  latSouth: S.num(`Flat maps only: latitude of the bottom edge. Default ${D.latSouth}.`, { minimum: -90, maximum: 90 }),
  paintBiomes: S.bool('Paint the biomes onto a "Biomes" texture layer. Default true.'),
  seed: S.int('0..4294967295. Same seed + settings = the same world on any machine. Omitted = a random seed (returned).', { minimum: 0, maximum: 4294967295 }),
};

type SettingsArgs = Partial<WorldSettings>;

const settingsOf = (a: SettingsArgs): WorldSettings => normalizeWorldSettings({ ...D, ...a, seed: a.seed ?? randomSeed() });

export function registerWorldCommands(r: CommandRegistry): void {
  r.register<SettingsArgs>({
    name: 'world.generate',
    writes: ['land', 'elevation', 'water', 'layers'],
    title: 'Generate world (plates, relief and water)',
    description:
      "World engine (Plan 12): plates, continental crust, mountains where plates collide, island arcs, hotspot volcano chains, rock types and ores; then water - pits filled, erosion, lakes (salt lakes / salt flats in dry closed basins), rivers that join downhill and split only in deltas, waterfalls and rapids, navigable reaches, wetlands, karst and caves - then climate (seasons from tilt, wind belts and monsoons, warm and cold currents, rain and rain shadows, ice caps and glaciers, sea ice, tides) and biomes (Köppen classes, 12 biomes with soft edges, forest cover, soil fertility) - then land, elevation, freshwater and the biome paint written at full size with the land % hit exactly. Every river is recorded in doc.rivers (re-drawable with river.update). Replaces the map's land, heights, freshwater and rivers; one undo step (\"Generate world\"). Atlas maps; a globe map (projection equirect) generates on the sphere. Returns the summary (land %, continents, islands, highest point), the seed and timings.",
    args: S.obj(SETTINGS),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'atlas') throw new AutomationError('world.generate works on atlas maps only.');
      if (!landLayerId(ed)) throw new AutomationError('This map has no land layer.');
      const settings = settingsOf(a);
      const out = await applyWorld(ed, settings);
      if (out.cancelled) return { applied: false, cancelled: true };
      if (!out.record) throw new AutomationError(ed.notice?.message ?? 'The world was not generated.');
      return { applied: out.applied, settings, summary: out.record.summary, water: out.record.water?.summary ?? null, climate: out.record.climate ? { meanTempC: out.record.climate.meanTempC, biomes: out.record.climate.biomes, forestPct: out.record.climate.forestPct } : null, volcanoes: out.record.volcanoes.length, deposits: out.record.deposits.length, stages: out.record.stages, ms: Math.round(out.ms) };
    },
  });

  r.register<SettingsArgs & { size?: number }>({
    name: 'world.preview',
    writes: [],
    title: 'Preview a world',
    description: 'Run the world engine at preview size without changing the map: land %, continents, islands, highest point and volcano count for these settings. Same seed + settings = the same world.',
    args: S.obj({ ...SETTINGS, size: S.int('Preview long side in px (default 256).', { minimum: 64, maximum: 1024 }) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const settings = settingsOf(a);
      const sphere = ed.doc.canvas.projection === 'equirect';
      const long = a.size ?? 256;
      const aspect = ed.doc.canvas.width / ed.doc.canvas.height;
      const w = sphere ? long : aspect >= 1 ? long : Math.max(16, Math.round(long * aspect));
      const h = sphere ? long / 2 : aspect >= 1 ? Math.max(16, Math.round(long / aspect)) : long;
      const t0 = performance.now();
      const p = previewFromBuild(buildWorld(previewSpec(settings, sphere ? 'sphere' : 'flat', aspect, w, h)), 0);
      return { settings, landPercent: Math.round(p.land * 1000) / 10, rivers: p.rivers.length, continents: p.masses.length, islands: p.islands, highestM: p.highestM, volcanoes: p.volcanoes.length, ms: Math.round(performance.now() - t0) };
    },
  });

  r.register<{ stage: RegenerateStage; seed?: number }>({
    name: 'world.regenerate',
    writesFor: (a) => (a.stage === 'features' ? [] : a.stage === 'relief' ? ['elevation'] : a.stage === 'water' ? ['water'] : a.stage === 'climate' ? ['ground', 'layers'] : ['land', 'elevation', 'water', 'ground', 'layers']),
    writes: ['land', 'elevation', 'water', 'layers'],
    title: 'Regenerate one stage of the world',
    description:
      "Redo one stage from the map's saved world settings (doc.worldgen): 'world' = everything (seed = a new seed, else the same world again), 'relief' = heights only, over the land as it is now (hand-edited coasts kept), 'features' = volcanoes, rock and ores only (nothing on the canvas changes), 'water' = lakes and rivers only (the freshwater mask and doc.rivers are rewritten from the engine; land and heights stay), 'climate' = the climate record and the Biomes paint layer only (land, heights and rivers stay). One undo step.",
    args: S.obj({ stage: S.oneOf(['world', 'relief', 'features', 'water', 'climate'], 'Which stage.'), seed: S.int("'world' only: a new seed.", { minimum: 0, maximum: 4294967295 }) }, ['stage']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!normalizeWorldgen(ed.doc.worldgen)) throw new AutomationError('This map has no world record - run world.generate first.');
      const out = await regenerateWorldStage(ed, a.stage, { newSeed: a.seed });
      return { applied: out.applied, cancelled: out.cancelled, summary: out.record?.summary ?? null, water: out.record?.water?.summary ?? null, ms: Math.round(out.ms) };
    },
  });

  r.register<{ lists?: boolean }>({
    name: 'world.info',
    writes: [],
    title: 'World info',
    description: "The map's world record (doc.worldgen): settings, summary, plates, rock shares, the climate summary (mean temperature, biome and Köppen shares, forest, ice, sea ice, counts of monsoons / currents / glaciers / ice marks / tides / fertile spots), the water summary (rivers, lakes, deltas, falls, wetlands, karst; km figures nominal when the map has no km scale), and - with lists: true - every volcano, ore deposit, river (order, flow, length, course to the sea, mouth, navigable km), lake, waterfall / rapids, delta, wetland, sinkhole, spring and cave (image px). null when the engine never ran on this map.",
    args: S.obj({ lists: S.bool('Include the feature lists (volcanoes, deposits, rivers, lakes, falls, wetlands, caves). Default false (counts only).') }),
    run: (ctx, a) => {
      const rec = normalizeWorldgen(ctx.editor().doc.worldgen);
      if (!rec) return null;
      const { volcanoes, deposits, water, climate, ...rest } = rec;
      return a.lists
        ? rec
        : {
            ...rest,
            volcanoes: volcanoes.length,
            deposits: deposits.length,
            water: water ? { summary: water.summary, nominalScale: water.nominalScale } : null,
            climate: climate
              ? { meanTempC: climate.meanTempC, landMeanTempC: climate.landMeanTempC, tropicsLat: climate.tropicsLat, polarCircleLat: climate.polarCircleLat, biomes: climate.biomes, koppen: climate.koppen, forestPct: climate.forestPct, iceCapPct: climate.iceCapPct, seaIce: climate.seaIce, monsoons: climate.monsoons.length, currents: climate.currents.length, glaciers: climate.glaciers.length, iceMarks: climate.iceMarks.length, tides: climate.tides.length, fertile: climate.fertile.length }
              : null,
          };
    },
  });
}
