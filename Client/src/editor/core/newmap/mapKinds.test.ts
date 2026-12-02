import { describe, expect, it } from 'vitest';
import { createAutomationRegistry } from '../automation';
import { renderGrid } from '../procgen/landmass';
import { weightedLandFraction, solveWaterLevel } from './landSolve';
import {
  KIND_GROUPS,
  MAP_KINDS,
  applyPreset,
  areaComparison,
  blankNote,
  canvasSize,
  defaultSettings,
  documentUnits,
  hexPx,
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
  type MapKindId,
} from './mapKinds';
import { buildNewMapPlan, layoutCommands, layoutSquares, previewGrid, transformLayout } from './newMapPlan';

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

  it('kinds with no generator say so, plainly', () => {
    for (const id of ['city', 'town', 'underdark', 'planar', 'point-crawl', 'cave', 'wilderness', 'ship'] as MapKindId[]) {
      expect(blankNote(mapKind(id), mk(id))).toMatch(/^No generator yet - starts blank with /);
    }
    for (const id of ['world', 'continent', 'kingdom', 'hex-crawl', 'sea-chart', 'dungeon', 'building'] as MapKindId[]) expect(blankNote(mapKind(id))).toBeNull();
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
    const s = mk('dungeon');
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
      const s = { ...applyPreset(mk(kind, 4096, 1234), preset), unit };
      const plan = buildNewMapPlan(s);
      expect(plan.create.width).toBe(canvasSize(s).width);
      if (plan.recipe) {
        expect(plan.recipe.commands.length).toBeGreaterThan(0);
        expect(registry.check(plan.recipe.commands)).toEqual([]);
      }
    }
  });

  it('a World generates land on the globe with the solved water level and the seed', () => {
    const s = mk('world', 8192, 777);
    const plan = buildNewMapPlan(s);
    expect(plan.create).toMatchObject({
      mode: 'atlas',
      width: 8192,
      height: 4096,
      projection: 'equirect',
      units: { name: 'km' },
    });
    const land = plan.recipe!.commands.find((c) => c.name === 'landmass.generate')!;
    expect(land.args).toMatchObject({ pattern: 'continent', seed: 777 });
    expect((land.args as { waterLevel: number }).waterLevel).toBeGreaterThan(0);
    expect(plan.recipe!.commands.some((c) => c.name === 'elevation.generate')).toBe(true);
    expect(plan.recipe!.done).toMatch(/Generated the world on the globe \(seed 777, 30% land\)/);
  });

  it('flat maps can have land (P3): Continent generates, Empty sea does not', () => {
    const s = mk('continent');
    const plan = buildNewMapPlan(s);
    expect(plan.create.projection).toBeUndefined();
    expect(plan.recipe!.commands.map((c) => c.name)).toEqual(['landmass.generate', 'elevation.generate', 'compass.add']);
    const empty = buildNewMapPlan(applyPreset(s, 'blank'));
    expect(empty.recipe).toBeNull();
  });

  it('relief none adds no elevation; a theme other than the default is set first', () => {
    const s = {
      ...applyPreset(mk('continent'), 'archipelago'),
      relief: 'none' as const,
    };
    const names = buildNewMapPlan(s).recipe!.commands.map((c) => c.name);
    expect(names[0]).toBe('theme.set');
    expect(names).not.toContain('elevation.generate');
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

  it('an empty dungeon creates nothing extra; a wilderness lays its grass ground', () => {
    expect(buildNewMapPlan(mk('dungeon')).recipe).toBeNull();
    const w = buildNewMapPlan(mk('wilderness')).recipe!;
    expect(w.commands[0]).toMatchObject({
      name: 'shape.add',
      args: { fill: { material: 'grass' } },
    });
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
