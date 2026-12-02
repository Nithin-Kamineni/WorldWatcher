import { describe, expect, it } from 'vitest';
import { createAutomationRegistry } from '../automation';
import { renderGrid } from '../procgen/landmass';
import { weightedLandFraction, solveWaterLevel } from './landSolve';
import {
  KIND_GROUPS,
  MAP_KINDS,
  applyPreset,
  battleGenSettings,
  areaComparison,
  blankNote,
  RELIEF_MOUNTAINS,
  canvasSize,
  createTimeHint,
  defaultSettings,
  documentUnits,
  engineLandSummary,
  engineReliefSummary,
  engineWaterSummary,
  hexPx,
  usesEngine,
  worldSettingsOf,
  climateShift,
  climateSummary,
  initialKind,
  kindsInGroup,
  mapKind,
  perPixelText,
  planetHint,
  presetsOf,
  scaleLine,
  sizeSummary,
  toKm,
  displaySize,
  NEW_MAP_PEOPLE_DEFAULTS,
  peopleSummary,
  NEW_MAP_MAGIC_DEFAULTS,
  magicSummary,
  cityOf,
  type MapKindId,
} from './mapKinds';
import { buildNewMapPlan, cityArgs, cityPreviewSettings, layoutCommands, layoutSquares, previewGrid, previewInput, solvedWaterLevel, transformLayout } from './newMapPlan';
import { normalizeWorldSettings, temperatureLabel } from '../worldgen/settings';

const mk = (id: MapKindId, pxLong = 8192, seed = 4242) => defaultSettings(id, { pxLong, seed });

describe('map kinds', () => {
  it('groups the kinds exactly as the preview does', () => {
    expect(KIND_GROUPS.map((g) => g.title)).toEqual(['Worlds and lands', 'Settlements', 'Below and beyond', 'Battle maps', 'Start from']);
    expect(kindsInGroup('lands').map((k) => k.title)).toEqual(['World', 'Continent', 'Kingdom or region', 'Hex-crawl', 'Point-crawl', 'Sea chart']);
    expect(kindsInGroup('settlements').map((k) => k.title)).toEqual(['City', 'Town or village']);
    expect(kindsInGroup('beyond').map((k) => k.title)).toEqual(['Underdark', 'Planar diagram']);
    expect(kindsInGroup('battle').map((k) => k.title)).toEqual(['Dungeon level', 'Cave', 'Wilderness', 'Building', 'Ship']);
    expect(kindsInGroup('start').map((k) => k.title)).toEqual(['Part of my world', 'My templates', 'Import']);
    expect(new Set(MAP_KINDS.map((k) => k.id)).size).toBe(MAP_KINDS.length);
  });

  it('a World is always a globe; every other atlas kind is flat', () => {
    for (const k of MAP_KINDS) if (k.flavour === 'atlas') expect(k.projection).toBe(k.id === 'world' ? 'equirect' : 'flat');
    expect(initialKind('atlas')).toBe('world');
    expect(initialKind('battlemap')).toBe('dungeon');
  });

  it('World presets are the five named ones; Continent keeps the old built-ins as presets', () => {
    expect(presetsOf(mapKind('world')).map((p) => p.name)).toEqual(['Earth-like', 'Many islands', 'Supercontinent', 'Ice age', 'Dry world']);
    expect(presetsOf(mapKind('continent')).map((p) => p.id)).toEqual(expect.arrayContaining(['continent', 'archipelago', 'one-island', 'coastal']));
    expect(presetsOf(mapKind('dungeon')).some((p) => 'layout' in p && p.layout === 'dungeon')).toBe(true);
    expect(presetsOf(mapKind('building')).some((p) => 'layout' in p && p.layout === 'tavern')).toBe(true);
  });

  it("presets carry no seed: the seed is the settings' own (random per new map)", () => {
    const a = applyPreset(mk('continent', 8192, 11), 'archipelago');
    expect(a.seed).toBe(11);
    expect(a.land?.pattern).toBe('archipelago');
    expect(applyPreset(a, 'nope')).toBe(a);
  });

  it('since S13 every kind has a generator - none says "No generator yet"', () => {
    for (const k of MAP_KINDS) if (k.flavour !== 'start') expect(blankNote(k, mk(k.id))).toBeNull();
  });
});

describe('world engine settings (Plan 12 S2)', () => {
  it('only World and Continent use the engine', () => {
    const engine = MAP_KINDS.filter((k) => k.flavour === 'atlas' && k.engine).map((k) => k.id);
    expect(engine).toEqual(['world', 'continent']);
    for (const id of ['kingdom', 'hex-crawl', 'sea-chart', 'city'] as MapKindId[]) {
      expect(usesEngine({ kind: id })).toBe(false);
      expect(mk(id).world).toBeNull();
      expect(worldSettingsOf(mk(id))).toBeNull();
    }
  });

  it('every engine preset with land carries engine settings in range; a blank one carries none', () => {
    for (const id of ['world', 'continent'] as MapKindId[]) {
      for (const p of presetsOf(mapKind(id))) {
        const s = applyPreset(mk(id), p.id);
        if (!s.land) {
          expect(s.world).toBeNull();
          expect(worldSettingsOf(s)).toBeNull();
          continue;
        }
        const w = worldSettingsOf(s)!;
        expect(w).toEqual(normalizeWorldSettings(w));
        expect(w.landPct).toBe(s.land.landPct);
        expect(w.roughness).toBe(s.land.roughness);
      }
    }
  });

  it('the presets read as named', () => {
    const w = (p: string) => applyPreset(mk('world'), p).world!;
    expect(w('earth-like')).toEqual({ continents: 5, sizeSpread: 0.5, islands: 0.4, plates: 9, volcanism: 0.5, rivers: 0.5, lakes: 0.4, erosion: 0.45 });
    expect(w('dry-world').rivers).toBeLessThan(0.5);
    expect(w('dry-world').lakes).toBeLessThan(0.4);
    expect(w('ice-age').lakes).toBeGreaterThan(0.4);
    expect(w('supercontinent').continents).toBe(1);
    expect(w('many-islands')).toMatchObject({ continents: 8, islands: 0.9 });
    expect(w('ice-age').volcanism).toBeLessThan(0.5);
    expect(applyPreset(mk('continent'), 'one-island').world!.continents).toBe(1);
    expect(applyPreset(mk('continent'), 'archipelago').world!.islands).toBeGreaterThan(0.8);
  });

  it('mountains follow Relief, the seed is the map seed (uint32)', () => {
    const s = mk('world', 8192, -5);
    expect(worldSettingsOf({ ...s, relief: 'none' })!.mountains).toBe(0.1);
    expect(worldSettingsOf({ ...s, relief: 'some' })!.mountains).toBe(0.55);
    expect(worldSettingsOf({ ...s, relief: 'rugged' })!.mountains).toBe(0.9);
    expect(worldSettingsOf(s)!.seed).toBe(-5 >>> 0);
    // Out-of-range values from a hand-edited record are clamped.
    expect(worldSettingsOf({ ...s, world: { ...s.world!, continents: 40, plates: 1 } })).toMatchObject({ continents: 12, plates: 4 });
  });

  it('closed groups say the values', () => {
    const s = mk('world');
    expect(engineLandSummary(s.land, s.world)).toBe('30% land · 5 continents · some islands');
    expect(engineLandSummary(s.land, { ...s.world!, continents: 1, islands: 0 })).toBe('30% land · 1 continent · no islands');
    expect(engineLandSummary(null, null)).toBe('No land');
    expect(engineReliefSummary(s.world, 'rugged')).toBe('9 plates · some volcanoes · rugged, weathered');
    expect(engineReliefSummary({ ...s.world!, volcanism: 0.9, erosion: 0.1 }, 'some')).toBe('9 plates · active volcanoes · mountains, young, sharp');
    expect(engineWaterSummary(s.world)).toBe('Some rivers · some lakes');
    expect(engineWaterSummary({ ...s.world!, rivers: 0.1, lakes: 0 })).toBe('Few, big rivers · no lakes');
    expect(engineWaterSummary(null)).toBe('No land');
  });

  it('the preview input carries the engine settings for engine kinds only', () => {
    const colours = { water: '#336699', ground: '#aa9966', coast: '#333333' };
    expect(previewInput(mk('world', 8192, 9), colours)!.world).toEqual(worldSettingsOf(mk('world', 8192, 9)));
    expect(previewInput(applyPreset(mk('continent'), 'blank'), colours)!.world).toBeNull();
    expect(previewInput(mk('kingdom'), colours)!.world).toBeUndefined();
    // The engine solves its own sea level.
    expect(solvedWaterLevel(mk('world'))).toBeNull();
    expect(solvedWaterLevel(mk('kingdom'))).not.toBeNull();
  });
});

describe('size and scale', () => {
  it('a World is W x W/2 at the equator scale', () => {
    const s = mk('world');
    expect(canvasSize(s)).toEqual({ width: 8192, height: 4096 });
    expect(scaleLine(s)).toBe('8,192 × 4,096 px · 4.9 km per pixel');
    expect(sizeSummary(s)).toBe('40,000 km equator · 4.9 km/px');
    expect(documentUnits(s)).toEqual({ name: 'km', perPixel: 40000 / 8192 });
    expect(planetHint(40000)).toBe("about Earth's size");
    expect(planetHint(21000)).toBe("about Mars's size");
    expect(planetHint(100000)).toMatch(/× Earth's size/);
  });

  it('flat kinds take the long side and the aspect; km and mi convert', () => {
    const s = { ...mk('kingdom'), pxLong: 4096 };
    expect(canvasSize(s)).toEqual({ width: 4096, height: 2731 });
    expect(canvasSize({ ...s, aspect: 2 / 3 })).toEqual({
      width: 2731,
      height: 4096,
    });
    expect(toKm(displaySize(1234, 'mi'), 'mi')).toBeCloseTo(1234, 9);
    expect(documentUnits(s).name).toBe('mi');
    expect(documentUnits(s).perPixel).toBeCloseTo(1000 / 1.609344 / 4096, 9);
    // Small scales drop to m / ft.
    expect(perPixelText(0.0005, 'km')).toBe('0.5 m per pixel');
    expect(perPixelText(1.609344 / 5280, 'mi')).toBe('1 ft per pixel');
    // A diagram has no distances.
    expect(sizeSummary(mk('planar'))).toMatch(/no distances/);
  });

  it('battle kinds are squares x px per square', () => {
    const s = applyPreset(mk('dungeon'), 'empty');
    expect(canvasSize(s)).toEqual({ width: 40 * 140, height: 30 * 140 });
    expect(scaleLine(s)).toBe('5,600 × 4,200 px · 140 px per 5 ft square');
  });

  it('a hex-crawl gets 6-mile hexes in image px', () => {
    const s = mk('hex-crawl');
    // 120 mi across 8192 px -> 6 mi = 409.6 px.
    expect(hexPx(s)).toBe(410);
    expect(hexPx(mk('continent'))).toBeNull();
  });

  it('area comparisons name the nearest real place', () => {
    expect(areaComparison(31e6)).toBe('about Africa');
    expect(areaComparison(650000)).toBe('about France');
    expect(areaComparison(1e9)).toBe('bigger than Asia');
  });
});

describe('exact land %', () => {
  const cases: Array<{
    pattern: 'continent' | 'archipelago' | 'pangaea' | 'island' | 'uniform';
    seed: number;
    target: number;
    projection: 'flat' | 'equirect';
  }> = [
    { pattern: 'continent', seed: 11, target: 0.3, projection: 'equirect' },
    { pattern: 'archipelago', seed: 202, target: 0.18, projection: 'equirect' },
    { pattern: 'pangaea', seed: 3003, target: 0.35, projection: 'equirect' },
    { pattern: 'uniform', seed: 4242, target: 0.45, projection: 'equirect' },
    { pattern: 'continent', seed: 40004, target: 0.4, projection: 'flat' },
    { pattern: 'island', seed: 7, target: 0.25, projection: 'flat' },
    { pattern: 'uniform', seed: 99, target: 0.85, projection: 'flat' },
  ];
  for (const c of cases) {
    it(`${c.pattern} seed ${c.seed} (${c.projection}) hits ${c.target * 100}% within 2 points`, () => {
      const [w, h] = c.projection === 'equirect' ? [256, 128] : [256, 171];
      const params = {
        pattern: c.pattern,
        roughness: 0.55,
        detail: 5,
        waterLevel: 0.5,
        seed: c.seed,
        invert: false,
      };
      const solved = solveWaterLevel(params, c.target, w, h, c.projection);
      const { data } = renderGrid({ ...params, waterLevel: solved.waterLevel }, w, h, c.projection);
      expect(Math.abs(weightedLandFraction(data, w, h, c.projection) - c.target)).toBeLessThan(0.02);
    });
  }
});

describe('recipes', () => {
  const registry = createAutomationRegistry();
  const all: Array<[MapKindId, string]> = [];
  for (const k of MAP_KINDS) for (const p of presetsOf(k)) all.push([k.id, p.id]);

  it.each(all)('%s / %s builds a recipe every command of which passes registry.check()', (kind, preset) => {
    for (const unit of ['km', 'mi'] as const) {
      // S6: People off (the default) and on - kingdoms auto and a fixed count, landmarks on
      for (const people of [null, NEW_MAP_PEOPLE_DEFAULTS, { kingdoms: 4, settlements: 1.6, cultures: 2, landmarks: 5 }]) {
        // S8: Magic off with People off, on (defaults) otherwise
        const s = { ...applyPreset(mk(kind, 4096, 1234), preset), unit, people, magic: people ? NEW_MAP_MAGIC_DEFAULTS : null };
        const plan = buildNewMapPlan(s);
        expect(plan.create.width).toBe(canvasSize(s).width);
        if (plan.recipe) {
          expect(plan.recipe.commands.length).toBeGreaterThan(0);
          expect(registry.check(plan.recipe.commands)).toEqual([]);
        }
      }
    }
  });

  it('People (S6) is off by default; on, people.generate follows world.generate with the map seed', () => {
    expect(mk('world').people).toBeNull();
    expect(peopleSummary(null)).toBe('Off');
    expect(peopleSummary({ kingdoms: 5, settlements: 1, cultures: 3, landmarks: 0 })).toBe('5 kingdoms · 3 languages');
    const s = { ...mk('world', 8192, 777), people: { kingdoms: 5, settlements: 1, cultures: 3, landmarks: 0 } };
    const cmds = buildNewMapPlan(s).recipe!.commands;
    expect(cmds.map((c) => c.name)).toEqual(['world.generate', 'people.generate']);
    expect(cmds[1].args).toMatchObject({ seed: 777, kingdoms: 5, settlements: 1, cultures: 3, landmarks: 0, landmarkTier: 1 });
    // auto kingdoms: no count sent
    expect('kingdoms' in (buildNewMapPlan({ ...s, people: NEW_MAP_PEOPLE_DEFAULTS }).recipe!.commands[1].args as object)).toBe(false);
    // a kind without the engine never settles
    expect(buildNewMapPlan({ ...mk('kingdom'), people: NEW_MAP_PEOPLE_DEFAULTS }).recipe?.commands.map((c) => c.name) ?? []).not.toContain('people.generate');
  });

  it('Magic (S8) is off by default; on, magic.generate follows people.generate with the map seed', () => {
    expect(mk('world').magic).toBeNull();
    expect(magicSummary(null)).toBe('Off');
    const s = { ...mk('world', 8192, 777), people: NEW_MAP_PEOPLE_DEFAULTS, magic: { ley: 0.5, wild: 1, dead: 0, planar: 2, islands: 3 } };
    const plan = buildNewMapPlan(s);
    const cmds = plan.recipe!.commands;
    expect(cmds.map((c) => c.name)).toEqual(['world.generate', 'people.generate', 'magic.generate']);
    expect(cmds[2].args).toEqual({ seed: 777, ley: 0.5, wild: 1, dead: 0, planar: 2, islands: 3 });
    expect(plan.recipe!.done).toContain(', magic');
    // without People it still follows world.generate
    expect(buildNewMapPlan({ ...s, people: null }).recipe!.commands.map((c) => c.name)).toEqual(['world.generate', 'magic.generate']);
    // a kind without the engine never weaves magic
    expect(buildNewMapPlan({ ...mk('kingdom'), magic: NEW_MAP_MAGIC_DEFAULTS }).recipe?.commands.map((c) => c.name) ?? []).not.toContain('magic.generate');
  });

  it('a World runs ONE world.generate on the globe with the full settings and the seed', () => {
    const s = mk('world', 8192, 777);
    const plan = buildNewMapPlan(s);
    expect(plan.create).toMatchObject({
      mode: 'atlas',
      width: 8192,
      height: 4096,
      projection: 'equirect',
      units: { name: 'km' },
    });
    const names = plan.recipe!.commands.map((c) => c.name);
    expect(names).toEqual(['world.generate']);
    expect(plan.recipe!.commands[0].args).toEqual({
      seed: 777,
      landPct: 30,
      continents: 5,
      sizeSpread: 0.5,
      islands: 0.4,
      plates: 9,
      volcanism: 0.5,
      rivers: 0.5,
      lakes: 0.4,
      erosion: 0.45,
      mountains: RELIEF_MOUNTAINS.some,
      roughness: 0.55,
      // S4: the Climate group, Earth's on the Earth-like preset; a globe spans the poles
      temperature: 14,
      rainfall: 0.5,
      tilt: 23.5,
      moons: 1,
      iceCaps: 0,
      latNorth: 90,
      latSouth: -90,
      paintBiomes: true,
    });
    expect(plan.recipe!.done).toBe('Generated the world on the globe (seed 777, 30% land, plates and relief) - undo (Ctrl+Z) takes it back to open sea');
  });

  it('S4: presets keep meaning what they meant on the engine (temperature = 14 + shift, rainfall = wetness / 2)', () => {
    const climate = (kind: 'world' | 'continent' | 'kingdom', preset: string) => applyPreset(mk(kind), preset).climate;
    expect(climate('world', 'earth-like')).toMatchObject({ temperature: 14, rainfall: 0.5, tilt: 23.5, moons: 1, iceCaps: 0 });
    // Ice age: -12 °C, 80 % of Earth's rain, and more ice than the temperature alone gives
    expect(climate('world', 'ice-age')).toMatchObject({ temperature: 2, rainfall: 0.4, iceCaps: 0.5 });
    expect(temperatureLabel(climate('world', 'ice-age').temperature)).toBe('Ice age');
    // Dry world: +6 °C, 40 % of Earth's rain
    expect(climate('world', 'dry-world')).toMatchObject({ temperature: 20, rainfall: 0.2 });
    expect(climate('continent', 'archipelago')).toMatchObject({ temperature: 18, rainfall: 0.6 });
    expect(climate('kingdom', 'lakes-marsh')).toMatchObject({ temperature: 14, rainfall: 0.7 });
    expect(climate('kingdom', 'highlands')).toMatchObject({ temperature: 11, rainfall: 0.5 });
    // the stand-in previews still see S1's numbers
    expect(climateShift(climate('world', 'ice-age'))).toEqual({ tempShift: -12, wetness: 0.8 });
    expect(climateShift(climate('world', 'earth-like'))).toEqual({ tempShift: 0, wetness: 1 });
  });

  it('S4: a flat kind starts at its own latitudes; a preset keeps the span and Paint biomes; the recipe carries them', () => {
    const s = mk('continent');
    expect(s.climate).toMatchObject({ latNorth: 62, latSouth: 22 });
    const moved = { ...s, climate: { ...s.climate, latNorth: 10, latSouth: -30, paintBiomes: false, tilt: 40 } };
    const re = applyPreset(moved, 'archipelago');
    expect(re.climate).toMatchObject({ latNorth: 10, latSouth: -30, paintBiomes: false, tilt: 23.5 });
    const args = buildNewMapPlan(moved).recipe!.commands.find((c) => c.name === 'world.generate')!.args;
    expect(args).toMatchObject({ latNorth: 10, latSouth: -30, paintBiomes: false, tilt: 40 });
    expect(climateSummary(moved.climate, { engine: true, flat: true })).toBe('Temperate 14 °C · Earth-like rain · 40° tilt · 10° N – 30° S');
    expect(climateSummary(mk('kingdom').climate, { flat: true })).toBe('Temperate 14 °C · Earth-like rain · 50° N – 38° N');
    // the stand-in preview reads the span too
    expect(previewInput(moved, { water: '#000000', ground: '#ffffff', coast: '#888888' })!.latitudes).toEqual([10, -30]);
  });

  it('flat maps can have land (P3): Continent runs the engine flat, Empty sea does not', () => {
    const s = mk('continent');
    const plan = buildNewMapPlan(s);
    expect(plan.create.projection).toBeUndefined();
    expect(plan.recipe!.commands.map((c) => c.name)).toEqual(['world.generate', 'compass.add']);
    expect(plan.recipe!.done).toMatch(/^Generated the continent \(seed 4242, 40% land, plates and relief\)/);
    const empty = buildNewMapPlan(applyPreset(s, 'blank'));
    expect(empty.recipe).toBeNull();
  });

  it('non-engine kinds keep landmass.generate + elevation.generate; relief none adds no elevation; a theme is set first', () => {
    const k = buildNewMapPlan(mk('kingdom')).recipe!.commands.map((c) => c.name);
    expect(k).toEqual(['theme.set', 'landmass.generate', 'elevation.generate']);
    const s = { ...applyPreset(mk('sea-chart'), 'island-waters'), relief: 'none' as const };
    const names = buildNewMapPlan(s).recipe!.commands.map((c) => c.name);
    expect(names[0]).toBe('theme.set');
    expect(names).toContain('landmass.generate');
    expect(names).not.toContain('elevation.generate');
    expect(names).not.toContain('world.generate');
    // An engine kind keeps its theme first too.
    expect(buildNewMapPlan(applyPreset(mk('continent'), 'archipelago')).recipe!.commands.map((c) => c.name)).toEqual(['theme.set', 'world.generate', 'compass.add']);
  });

  it('a hex-crawl sets a flat hex grid and starts unexplored', () => {
    const plan = buildNewMapPlan(mk('hex-crawl'));
    expect(plan.startUnexplored).toBe(true);
    expect(plan.recipe!.commands.find((c) => c.name === 'grid.set')!.args).toMatchObject({ kind: 'hex', hexOrientation: 'flat', pxPerSquare: 410 });
  });

  it('starting layouts are the old built-ins, centred and scaled to the grid', () => {
    const s = applyPreset(mk('dungeon'), 'three-rooms');
    expect([s.squaresX, s.squaresY]).toEqual(layoutSquares('dungeon'));
    const same = layoutCommands(s);
    // At the built-in's own size it is the built-in, unchanged.
    expect(same).toEqual(transformLayout(same, 1, 0, 0));
    const big = layoutCommands({
      ...s,
      squaresX: 30,
      squaresY: 26,
      pxPerSquare: 70,
    });
    const door = big.find((c) => c.name === 'door.add')!.args as {
      x: number;
      y: number;
    };
    // (10, 6) squares at 70 px, shifted by (3, 1) squares.
    expect(door).toMatchObject({ x: 13 * 70, y: 7 * 70 });
    const plan = buildNewMapPlan(s);
    expect(plan.create).toMatchObject({
      mode: 'battlemap',
      width: 24 * 140,
      height: 24 * 140,
      pxPerSquare: 140,
      feetPerSquare: 5,
    });
    expect(plan.recipe!.commands.filter((c) => c.name === 'light.add').length).toBe(3);
  });

  it('an empty dungeon creates nothing extra; an empty wilderness lays its grass ground', () => {
    expect(buildNewMapPlan(applyPreset(mk('dungeon'), 'empty')).recipe).toBeNull();
    const w = buildNewMapPlan(applyPreset(mk('wilderness'), 'empty')).recipe!;
    expect(w.commands[0]).toMatchObject({
      name: 'shape.add',
      args: { fill: { material: 'grass' } },
    });
  });

  it('engine kinds take about 5-10 s at 8K; others keep their estimate', () => {
    expect(createTimeHint(mk('world', 8192))).toBe(10);
    expect(createTimeHint(mk('world', 4096))).toBe(5);
    expect(createTimeHint(mk('continent', 8192))).toBeGreaterThanOrEqual(5);
    expect(createTimeHint(mk('continent', 8192))).toBeLessThanOrEqual(10);
    expect(createTimeHint(mk('kingdom', 8192))).toBeGreaterThan(0);
    expect(createTimeHint(applyPreset(mk('continent'), 'blank'))).toBe(0);
  });

  it('the preview grid is 256 on the long side (a globe 256 x 128)', () => {
    expect(previewGrid(mk('world'))).toEqual({
      width: 256,
      height: 128,
      projection: 'equirect',
    });
    expect(previewGrid(mk('continent'))).toEqual({
      width: 256,
      height: 128,
      projection: 'flat',
    });
  });
});

describe('settlement kinds (Plan 12 S12)', () => {
  it('City and Town carry city settings; no other kind does', () => {
    expect(mk('city').city).toMatchObject({ size: 'city' });
    expect(mk('town').city).toMatchObject({ size: 'village' });
    for (const k of MAP_KINDS) if (k.id !== 'city' && k.id !== 'town' && k.flavour !== 'start') expect(mk(k.id).city).toBeUndefined();
  });

  it('every settlement preset is a valid, clamped city with no land', () => {
    for (const id of ['city', 'town'] as MapKindId[])
      for (const p of presetsOf(mapKind(id))) {
        const s = applyPreset(mk(id), p.id);
        expect(s.land).toBeNull();
        expect(s.city).toEqual(cityOf(s.city!));
      }
    expect(applyPreset(mk('town'), 'fishing-village').city).toMatchObject({ site: 'coast', defences: 'none', districts: ['docks', 'outside'] });
  });

  it('the recipe runs city.generate with exactly the CitySettings fields and the map seed (31-bit)', () => {
    const s = { ...mk('city', 4096, 0xfffffff5), city: { ...mk('city').city!, name: 'Saltmere', gates: 4 } };
    const plan = buildNewMapPlan(s);
    expect(plan.create.mode).toBe('atlas');
    const cmds = plan.recipe!.commands;
    expect(cmds.map((c) => c.name)).toEqual(['theme.set', 'city.generate']);
    const args = cmds[1].args as Record<string, unknown>;
    expect(Object.keys(args).sort()).toEqual(['defences', 'density', 'districts', 'gates', 'labels', 'landmarks', 'layout', 'name', 'seed', 'site', 'size', 'topTier'].sort());
    expect(args).toMatchObject({ seed: 0xfffffff5 & 0x7fffffff, name: 'Saltmere', gates: 4, size: 'city' });
    expect(cityArgs(s)).toEqual(args);
    expect(plan.recipe!.done).toMatch(/^Laid out the city \(seed \d+\)/);
    // no land generator runs for a settlement
    expect(cmds.map((c) => c.name)).not.toContain('landmass.generate');
  });

  it('city settings on a non-settlement kind are ignored; the city preview uses the map seed', () => {
    const w = { ...mk('kingdom'), city: cityOf({}) };
    expect(buildNewMapPlan(w).recipe?.commands.map((c) => c.name) ?? []).not.toContain('city.generate');
    expect(cityPreviewSettings(mk('town', 4096, 99))).toMatchObject({ seed: 99, size: 'village' });
    expect(cityPreviewSettings(mk('kingdom'))).toBeNull();
  });

  it('a city or metropolis takes a few seconds; a town is instant', () => {
    expect(createTimeHint(mk('town'))).toBe(0);
    expect(createTimeHint(mk('city'))).toBe(5);
    expect(createTimeHint({ ...mk('city'), city: { ...mk('city').city!, size: 'metropolis' } })).toBe(10);
  });
});

describe('battle generators and the other kinds (Plan 12 S13)', () => {
  it('every battle kind opens on a generated preset, and keeps an Empty one', () => {
    for (const id of ['dungeon', 'cave', 'wilderness', 'building', 'ship'] as MapKindId[]) {
      const s = mk(id);
      expect(s.battleGen?.kind).toBe(id);
      expect(presetsOf(mapKind(id)).some((p) => p.id === 'empty')).toBe(true);
    }
  });

  it('a generated preset becomes ONE <kind>.generate with the map seed and the grid size', () => {
    const s = { ...mk('cave', 8192, 4242), squaresX: 50, squaresY: 36 };
    const plan = buildNewMapPlan(s);
    expect(plan.create).toMatchObject({ mode: 'battlemap', width: 50 * 140, height: 36 * 140 });
    expect(plan.recipe!.commands).toHaveLength(1);
    expect(plan.recipe!.commands[0]).toMatchObject({ name: 'cave.generate', args: { seed: 4242, widthSq: 50, heightSq: 36 } });
  });

  it('a building or a ship sizes the grid from its own settings', () => {
    const b = applyPreset(mk('building'), 'tower');
    expect([b.squaresX, b.squaresY]).toEqual([8 + 4, 8 + 4]);
    const sh = applyPreset(mk('ship'), 'galleon');
    expect(buildNewMapPlan(sh).recipe!.commands[0].name).toBe('ship.generate');
    expect(sh.squaresX).toBeGreaterThan(32);
    expect(battleGenSettings(sh)).toMatchObject({ vessel: 'galleon', decks: 2 });
  });

  it('atlas kinds with a generator run it after the land (hex terrain after the grid)', () => {
    const names = (id: MapKindId) => buildNewMapPlan(mk(id, 4096, 9)).recipe!.commands.map((c) => c.name);
    const hex = names('hex-crawl');
    expect(hex.indexOf('hexcrawl.terrain')).toBeGreaterThan(hex.indexOf('grid.set'));
    expect(names('point-crawl')).toContain('pointcrawl.generate');
    expect(names('sea-chart')).toContain('seachart.generate');
    expect(names('underdark')).toEqual(['theme.set', 'underdark.generate']);
    expect(names('planar')).toEqual(['theme.set', 'planar.generate']);
    expect(buildNewMapPlan(mk('planar', 4096, 9)).recipe!.commands[1].args).toEqual({ seed: 9 });
  });
});
