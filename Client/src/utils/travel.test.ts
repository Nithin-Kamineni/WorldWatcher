import { describe, expect, it } from 'vitest';
import { TERRAIN_CLASSES, type TerrainGrid } from '../types/tableTop';
import { decodeTerrain, distanceAtDay, distanceToTownKm, elevationAt, hash01, latitudeAt, onRoad, partialRoute, planTravel, pointAtDistance, routeLengthPx, terrainAt, TERRAIN_INFO } from './travel';
import { paceInfo } from './travelPaces';

const C = (name: (typeof TERRAIN_CLASSES)[number]) => TERRAIN_CLASSES.indexOf(name);

/** 200 x 100 cells of 10 px, 0.1 km per px (1 km per cell). Plains, with a forest band at cell
 * columns 100..149 in rows 20..39, sea from column 180, and a road along y = 705 px. */
function grid(opts: { kmPerPx?: number | null; roads?: number[][]; towns?: TerrainGrid['towns'] } = {}): TerrainGrid {
  const W = 200, H = 100;
  const classes = new Uint8Array(W * H).fill(C('plains'));
  for (let y = 20; y < 40; y++) for (let x = 100; x < 150; x++) classes[y * W + x] = C('forest');
  for (let y = 0; y < H; y++) for (let x = 180; x < W; x++) classes[y * W + x] = C('sea');
  const elevation = new Uint8Array(W * H).fill(51);
  return {
    projectId: 'p', width: W, height: H, cellPx: 10, classes, elevation, peakM: 1000,
    roads: opts.roads ?? [[0, 705, 1800, 705]],
    towns: opts.towns ?? [],
    kmPerPx: opts.kmPerPx === undefined ? 0.1 : opts.kmPerPx,
    latTop: 60, latBottom: 40, world: null,
  };
}

describe('travel', () => {
  it('decodes the DTO', () => {
    const bytes = String.fromCharCode(C('forest'), C('sea'), 0, C('marsh'));
    const g = decodeTerrain({
      project_id: 'x', width: 2, height: 2, cell_px: 4, classes: btoa(bytes), elevation: btoa('ÿ\u0000\u0000\u0000'), peak_m: 2000,
      roads: [[0, 0, 4, 4], [1]], towns: [{ x: 1, y: 1, tier: 2 }], km_per_px: 0.5, lat_top: null, lat_bottom: null, world: null,
    });
    expect(terrainAt(g, 1, 1)).toBe('forest');
    expect(terrainAt(g, 5, 1)).toBe('sea');
    expect(terrainAt(g, 5, 5)).toBe('marsh');
    expect(terrainAt(g, -1, 1)).toBe('sea');
    expect(elevationAt(g, 1, 1)).toBe(2000);
    expect(g.roads).toHaveLength(1);
    expect(latitudeAt(g, 3)).toBeNull();
    expect(distanceToTownKm(g, 4, 1)).toBeCloseTo(1.5);
  });

  it('lookups on the synthetic grid', () => {
    const g = grid();
    expect(latitudeAt(g, 500)).toBeCloseTo(50);
    expect(onRoad(g, 500, 705)).toBe(true);
    expect(onRoad(g, 500, 760)).toBe(false);
    expect(distanceToTownKm(g, 0, 0)).toBe(Infinity);
    expect(TERRAIN_INFO.forest.speed).toBe(0.5);
  });

  it('normal pace over 100 km of plains takes 3 days', () => {
    const g = grid({ roads: [] });
    const p = planTravel(g, [0, 100, 1000, 100], 'normal', { seed: 1 });
    expect(p.km).toBeCloseTo(100, 6);
    expect(p.days).toBe(Math.ceil(100 / paceInfo('normal').kmPerDay));
    expect(p.days).toBe(3);
    expect(p.dayList).toHaveLength(3);
    expect(p.dayList[0].km).toBeCloseTo(paceInfo('normal').kmPerDay, 4);
    expect(p.dayList[0].text).toBe('Open country');
    expect(p.dayList[0].env).toEqual(['env:plains', 'env:grassland']);
    expect(p.dayList[2].to).toEqual({ x: 1000, y: 100 });
    expect(p.dayList[1].from).toEqual(p.dayList[0].to);
    expect(p.warnings).toEqual([]);
  });

  it('forest halves the speed, the road wins', () => {
    const g = grid({ roads: [] });
    const forest = planTravel(g, [1000, 300, 1490, 300], 'normal', { seed: 1 }); // 49 km of forest
    const plains = planTravel(g, [0, 300, 490, 300], 'normal', { seed: 1 });
    expect(forest.mix[0].terrain).toBe('forest');
    expect(forest.dayList[0].km).toBeCloseTo(plains.dayList[0].km / 2, 4);
    const road = grid({ roads: [[1000, 305, 1500, 305]] });
    const r = planTravel(road, [1000, 300, 1490, 300], 'normal', { seed: 1 });
    expect(r.mix[0].terrain).toBe('road');
    expect(r.dayList[0].text).toBe('Road');
    expect(r.dayList[0].env).toEqual(['env:road']);
    // mostly road, then open country, in one day
    const mixed = planTravel(grid({ roads: [[0, 100, 200, 100]] }), [0, 100, 380, 100], 'normal', { seed: 1 });
    expect(mixed.days).toBe(1);
    expect(mixed.dayList[0].text).toBe('Road, open country');
  });

  it('warns about water and land', () => {
    const g = grid();
    const boat = planTravel(g, [1500, 100, 1900, 100], 'boat', { seed: 1 });
    expect(boat.warnings.join(' ')).toMatch(/boat can't cross land/);
    const walk = planTravel(g, [1500, 100, 1900, 100], 'normal', { seed: 1 });
    expect(walk.warnings.join(' ')).toMatch(/crosses open water/);
    const air = planTravel(g, [1500, 100, 1900, 100], 'airship', { seed: 1 });
    expect(air.warnings).toEqual([]);
    expect(air.days).toBe(1);
  });

  it('nominal scale warning', () => {
    const p = planTravel(grid({ kmPerPx: null }), [0, 100, 2000, 100], 'normal', { seed: 1 });
    expect(p.warnings).toContain('No scale on this map - distances are a guess');
    expect(p.km).toBeCloseTo(1000, 3);
  });

  it('encounters are deterministic, danger follows terrain and RR27', () => {
    const g = grid({ roads: [] });
    const a = planTravel(g, [0, 100, 1700, 100, 1700, 900, 0, 900], 'slow', { seed: 42 });
    expect(planTravel(g, [0, 100, 1700, 100, 1700, 900, 0, 900], 'slow', { seed: 42 })).toEqual(a);
    expect(a.encounterCount).toBe(a.dayList.filter((d) => d.encounter).length);
    for (const d of a.dayList) expect(d.encounter).toBe(hash01(42, d.index) < d.danger);
    const town = grid({ roads: [[0, 105, 1000, 105]], towns: [{ x: 500, y: 100, tier: 3 }] });
    const safe = planTravel(town, [400, 100, 600, 100], 'normal', { seed: 1 });
    const wild = planTravel(grid({ roads: [], towns: [{ x: 0, y: 0, tier: 3 }] }), [1050, 300, 1250, 300], 'normal', { seed: 1 });
    expect(safe.dayList[0].danger).toBeLessThan(0.06);
    expect(wild.dayList[0].danger).toBeGreaterThan(safe.dayList[0].danger * 4);
    expect(wild.dayList[0].danger).toBeLessThanOrEqual(0.6);
  });

  it('empty routes give a zero plan', () => {
    const p = planTravel(grid(), [10, 10], 'normal', { seed: 1 });
    expect(p.days).toBe(0);
    expect(p.warnings).toHaveLength(1);
  });

  it('route geometry', () => {
    const r = [0, 0, 30, 0, 30, 40];
    expect(routeLengthPx(r)).toBe(70);
    expect(pointAtDistance(r, 10)).toEqual({ x: 10, y: 0 });
    expect(pointAtDistance(r, 50)).toEqual({ x: 30, y: 20 });
    expect(pointAtDistance(r, 999)).toEqual({ x: 30, y: 40 });
    expect(partialRoute(r, 50)).toEqual([0, 0, 30, 0, 30, 20]);
    expect(partialRoute(r, 10)).toEqual([0, 0, 10, 0]);
    expect(partialRoute(r, 0)).toEqual([0, 0]);
    const g = grid({ roads: [] });
    const route = [0, 100, 1000, 100];
    const plan = planTravel(g, route, 'normal', { seed: 1 });
    expect(distanceAtDay(route, plan, 1)).toBeCloseTo(plan.dayList[0].km * 10, 3);
    expect(distanceAtDay(route, plan, 99)).toBe(1000);
  });
});
