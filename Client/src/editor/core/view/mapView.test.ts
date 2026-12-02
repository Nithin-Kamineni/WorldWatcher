import { describe, expect, it } from 'vitest';
import type { MapProjectDoc } from '../document/types';
import { createDocument } from '../document/createDocument';
import { BIOME_IDS, KOPPEN_IDS } from '../worldgen/biomes';
import type { ClimateFields } from '../worldgen/climateRecord';
import { dataArrows, legendFor, paintDataMap, paintSeason, rampColour, seasonTemp, snowCover, TEMP_STOPS } from './climateOverlay';
import { matchTablesToEnv, splitTag, untaggedEnv } from './climateTags';
import { MAP_VIEW_IDS, type MapViewId, clearProbePin, dataModeOf, hiddenLayerIds, hiddenLayerKinds, mapViewInfo, mapViewState, nextMapView, onMapViewChange, probeArmed, probePress, setMapView, setProbeHover } from './mapView';

const doc = (kinds: string[]) =>
  ({ groups: [{ id: 'g', layers: kinds.map((kind, i) => ({ id: `${kind}${i}`, kind, visible: true })) }] }) as unknown as MapProjectDoc;

/** A tiny 4 x 2 world: top row north (lat 45), bottom row south (lat -45). */
function fields(over: Partial<ClimateFields> = {}): ClimateFields {
  const w = 4;
  const h = 2;
  const n = w * h;
  return {
    w,
    h,
    projection: 'flat',
    canvas: { width: 400, height: 200 },
    tilt: 23.5,
    lat: Float32Array.from([45, -45]),
    land: Uint8Array.from([1, 1, 0, 2, 1, 1, 0, 1]),
    biome: Uint8Array.from([BIOME_IDS.indexOf('temperate-forest'), BIOME_IDS.indexOf('taiga'), 255, 255, BIOME_IDS.indexOf('desert'), BIOME_IDS.indexOf('temperate-forest'), 255, BIOME_IDS.indexOf('grassland')]),
    koppen: Uint8Array.from([KOPPEN_IDS.indexOf('Cf'), KOPPEN_IDS.indexOf('Df'), 255, 255, KOPPEN_IDS.indexOf('BWh'), KOPPEN_IDS.indexOf('Cf'), 255, KOPPEN_IDS.indexOf('Cf')]),
    // north: Jan is winter; south: Jul is winter
    tJan: Int8Array.from([-10, -25, 2, -5, 30, 18, 20, 15]),
    tJul: Int8Array.from([20, 15, 12, 18, 28, 2, 10, -6]),
    pJan: Uint16Array.from([60, 40, 0, 0, 5, 80, 0, 50]),
    pJul: Uint16Array.from([70, 60, 0, 0, 5, 90, 0, 50]),
    forest: Uint8Array.from([230, 200, 0, 0, 0, 220, 0, 10]),
    soil: Uint8Array.from([170, 80, 0, 0, 20, 160, 0, 220]),
    seaIce: Uint8Array.from([0, 0, 1, 0, 0, 0, 2, 0]),
    ice: new Uint8Array(n),
    elevM: new Int16Array(n),
    tideDm: new Uint8Array(n),
    monsoon: new Uint8Array(n),
    currU: Int8Array.from([0, 0, 100, 0, 0, 0, -100, 0]),
    currV: new Int8Array(n),
    sstAnom: Int8Array.from([0, 0, 4, 0, 0, 0, -5, 0]),
    windU: Float32Array.from([0.8, -0.6]),
    windV: Float32Array.from([0.1, 0.2]),
    ...over,
  };
}

const alpha = (px: Uint8Array, i: number) => px[i * 4 + 3];

describe('map views (Plan 12 S4)', () => {
  it('a view hides territories and pins unless it is Political', () => {
    expect(hiddenLayerKinds('political')).toEqual([]);
    for (const v of ['physical', 'climate', 'biomes', 'winds'] as const) expect(hiddenLayerKinds(v)).toEqual(['regions', 'pins']);
    const d = doc(['land', 'regions', 'labels', 'pins', 'regions']);
    expect(hiddenLayerIds(d, 'physical')).toEqual(['regions1', 'pins3', 'regions4']);
    expect(hiddenLayerIds(d, 'political')).toEqual([]);
  });

  it('data mode per view; the cycle visits every view', () => {
    expect(dataModeOf({ view: 'climate', climateMap: 'rainfall' })).toBe('rainfall');
    expect(dataModeOf({ view: 'biomes', climateMap: 'rainfall' })).toBe('biomes');
    expect(dataModeOf({ view: 'winds', climateMap: 'koppen' })).toBe('winds');
    expect(dataModeOf({ view: 'physical', climateMap: 'koppen' })).toBeNull();
    const seen = new Set<string>();
    let v: MapViewId = MAP_VIEW_IDS[0];
    for (let i = 0; i < MAP_VIEW_IDS.length; i++) {
      seen.add(v);
      v = nextMapView(v);
    }
    expect(seen.size).toBe(MAP_VIEW_IDS.length);
    expect(v).toBe(MAP_VIEW_IDS[0]);
  });

  it('state per editor: defaults, validated patches, listeners, probe arming and pins', () => {
    const ed = {};
    const other = {};
    expect(mapViewState(ed)).toMatchObject({ view: 'political', season: 'off', probe: true });
    let calls = 0;
    const off = onMapViewChange(ed, () => calls++);
    // Political, seasons off: the probe is not armed - hover and presses fall through.
    expect(probeArmed(ed)).toBe(false);
    expect(probePress(ed, { x: 1, y: 1, sx: 1, sy: 1 })).toBe(false);
    setMapView(ed, { view: 'climate', climateMap: 'temperature', month: 'jul' });
    expect(calls).toBe(1);
    setMapView(ed, { view: 'nope' as never, season: 'monsoon' as never }); // ignored, no notify
    expect(calls).toBe(1);
    expect(mapViewState(other).view).toBe('political');
    expect(probeArmed(ed)).toBe(true);
    setProbeHover(ed, { x: 5, y: 6, sx: 7, sy: 8 });
    expect(mapViewState(ed).hover).toMatchObject({ x: 5 });
    const v = mapViewState(ed).version;
    setProbeHover(ed, { x: 6, y: 6, sx: 7, sy: 8 });
    expect(mapViewState(ed).version).toBe(v); // hover moves don't bump the data version
    expect(probePress(ed, { x: 10, y: 20, sx: 0, sy: 0 })).toBe(true);
    expect(mapViewInfo(ed, doc(['regions'])).pinned).toEqual({ x: 10, y: 20 });
    clearProbePin(ed);
    expect(mapViewState(ed).pinned).toBeNull();
    probePress(ed, { x: 10, y: 20, sx: 0, sy: 0 });
    // Turning the probe off (or leaving every data look) drops the pin and the hover.
    setMapView(ed, { probe: false });
    expect(mapViewState(ed).pinned).toBeNull();
    expect(probeArmed(ed)).toBe(false);
    // Seasons alone arm it too.
    setMapView(ed, { probe: true, view: 'physical', season: 'winter' });
    expect(probeArmed(ed)).toBe(true);
    expect(mapViewInfo(ed, doc(['regions', 'pins']))).toMatchObject({ view: 'physical', season: 'winter', dataMode: null, hiddenLayers: ['regions0', 'pins1'] });
    off();
  });
});

describe('climate data maps', () => {
  it('ramps interpolate and clamp', () => {
    expect(rampColour(TEMP_STOPS, -100)).toEqual(rampColour(TEMP_STOPS, -40));
    expect(rampColour(TEMP_STOPS, 100)).toEqual(rampColour(TEMP_STOPS, 40));
    const mid = rampColour([{ at: 0, colour: '#000000' }, { at: 10, colour: '#ffffff' }], 5);
    expect(mid).toEqual([128, 128, 128]);
  });

  it('land-only maps leave the sea and lakes clear; temperature covers the sea; output is premultiplied', () => {
    const f = fields();
    for (const mode of ['koppen', 'biomes', 'rainfall', 'soil'] as const) {
      const px = paintDataMap(f, mode)!;
      expect(px.length).toBe(f.w * f.h * 4);
      expect(alpha(px, 2)).toBe(0); // sea
      expect(alpha(px, 3)).toBe(0); // lake
      expect(alpha(px, 0)).toBeGreaterThan(100);
      for (let i = 0; i < f.w * f.h; i++) for (let c = 0; c < 3; c++) expect(px[i * 4 + c]).toBeLessThanOrEqual(px[i * 4 + 3]);
    }
    const t = paintDataMap(f, 'temperature', 'jan')!;
    expect(alpha(t, 2)).toBeGreaterThan(0);
    // January: the northern taiga (-25) is bluer than the southern desert (+30) is.
    expect(t[1 * 4 + 2]).toBeGreaterThan(t[4 * 4 + 2]);
    expect(paintDataMap(f, 'winds')).toBeNull();
  });

  it('winds over everything, currents over the sea coloured warm / cold', () => {
    const f = fields({ land: Uint8Array.from([1, 1, 0, 2, 1, 0, 0, 1]), currU: Int8Array.from([0, 0, 0, 0, 0, 100, 0, 0]), sstAnom: Int8Array.from([0, 0, 0, 0, 0, -5, 0, 0]) });
    const arrows = dataArrows(f, 2);
    const winds = arrows.filter((a) => a.kind === 'wind');
    expect(winds.length).toBeGreaterThan(0);
    // The sampled row (1) blows west (-u); image y is down, so a northward v points up (dy < 0).
    const w1 = winds[0];
    expect(w1.dx).toBeLessThan(0);
    expect(w1.dy).toBeLessThan(0);
    for (const a of arrows) {
      expect(a.x).toBeGreaterThanOrEqual(-100);
      expect(a.x).toBeLessThanOrEqual(500);
    }
    const kinds = new Set(arrows.map((a) => a.kind));
    expect(kinds.has('warm') || kinds.has('cold')).toBe(true);
  });
});

describe('seasons look (F17)', () => {
  it('snow fades in from +1 to -3 °C', () => {
    expect(snowCover(5)).toBe(0);
    expect(snowCover(1)).toBe(0);
    expect(snowCover(-3)).toBe(1);
    expect(snowCover(-1)).toBeCloseTo(0.5);
  });

  it("each place in its own hemisphere's season", () => {
    const f = fields();
    expect(seasonTemp(f, 0, 'winter')).toBe(-10); // north: Jan
    expect(seasonTemp(f, 5, 'winter')).toBe(2); // south: Jul
    expect(seasonTemp(f, 0, 'summer')).toBe(20);
    expect(seasonTemp(f, 0, 'autumn')).toBe(5);
  });

  it('winter snows on cold land and freezes seasonal sea ice; summer keeps only what never melts; autumn tints forest', () => {
    const f = fields();
    const w = paintSeason(f, 'winter')!;
    expect(alpha(w, 0)).toBeGreaterThan(150); // -10 in winter
    expect(alpha(w, 4)).toBe(0); // warm desert
    expect(alpha(w, 2)).toBeGreaterThan(150); // seasonal sea ice
    expect(alpha(w, 6)).toBeGreaterThan(150); // permanent sea ice
    expect(alpha(w, 3)).toBeGreaterThan(150); // frozen lake
    const s = paintSeason(f, 'summer')!;
    expect(alpha(s, 0)).toBe(0);
    expect(alpha(s, 2)).toBe(0);
    expect(alpha(s, 6)).toBeGreaterThan(150);
    const a = paintSeason(f, 'autumn')!;
    // Temperate forest in the south (autumn mean 10 °C): coloured, red-dominant.
    expect(alpha(a, 5)).toBeGreaterThan(40);
    expect(a[5 * 4]).toBeGreaterThan(a[5 * 4 + 2]);
    expect(paintSeason(f, 'off')).toBeNull();
  });
});

describe('legend', () => {
  it('matches the mode; class swatches sort by share and drop absent ones', () => {
    expect(legendFor('temperature', 'jul', 'off')!.title).toMatch(/July/);
    expect(legendFor('rainfall', 'annual', 'off')!.ramp!.unit).toBe('mm');
    const b = legendFor('biomes', 'annual', 'off', { biomes: { desert: 30, taiga: 50 } })!;
    expect(b.swatches!.map((s) => s.label)).toEqual(['Taiga', 'Desert']);
    expect(legendFor('koppen', 'annual', 'off')!.swatches!.length).toBe(KOPPEN_IDS.length);
    expect(legendFor('winds', 'annual', 'off')!.swatches!.length).toBe(3);
    expect(legendFor(null, 'annual', 'off')).toBeNull();
    expect(legendFor(null, 'annual', 'autumn')!.swatches!.some((s) => /Autumn/.test(s.label))).toBe(true);
  });
});

describe('encounter tables here (F3)', () => {
  const ids = new Map([
    ['env:forest', 't-forest'],
    ['env:taiga', 't-taiga'],
    ['env:coast', 't-coast'],
  ]);
  it('splits tags', () => {
    expect(splitTag('env:forest')).toEqual({ namespace: 'env', value: 'forest' });
    expect(splitTag('forest')).toBeNull();
    expect(splitTag('env:')).toBeNull();
  });

  it('more matched tags first, input (usefulness) order among equals, capped', () => {
    const tables = [
      { id: 'a', name: 'Forest A', tagIds: ['t-forest'] },
      { id: 'b', name: 'Coast', tagIds: ['t-coast'] },
      { id: 'c', name: 'Taiga forest', tagIds: ['t-forest', 't-taiga'] },
      { id: 'd', name: 'Desert', tagIds: ['t-desert'] },
    ];
    const m = matchTablesToEnv(tables, ['env:forest', 'env:taiga', 'env:mountain'], ids);
    expect(m.map((x) => x.table.id)).toEqual(['c', 'a']);
    expect(m[0].matched).toEqual(['env:forest', 'env:taiga']);
    expect(matchTablesToEnv(tables, ['env:forest', 'env:coast'], ids, 1).map((x) => x.table.id)).toEqual(['a']);
    expect(matchTablesToEnv(tables, ['env:swamp'], ids)).toEqual([]);
    expect(untaggedEnv(['env:forest', 'env:swamp'], ids)).toEqual(['env:swamp']);
  });
});

describe('Plan 12 S8: the Magic view', () => {
  it('is offered only with magic, hides like Physical but keeps and shows the magic layers', async () => {
    const { availableMapViews, shownLayerIds } = await import("./mapView");
    expect(availableMapViews({ climate: false, magic: true })).toEqual(['physical', 'political', 'magic']);
    expect(availableMapViews({ climate: true, magic: false })).not.toContain('magic');
    expect(nextMapView('political', ['physical', 'political', 'magic'])).toBe('magic');
    expect(nextMapView('magic', ['physical', 'political', 'magic'])).toBe('physical');
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    const pinsGroup = doc.groups.find((g) => g.layers.some((l) => l.kind === 'pins')) ?? doc.groups[doc.groups.length - 1];
    pinsGroup.layers.push(
      { id: 'pinsA', kind: 'pins', name: 'Towns', visible: true, locked: false, opacity: 1, params: {} } as never,
      { id: 'pinsM', kind: 'pins', name: 'Ley nexuses', visible: true, locked: false, opacity: 1, params: { worldgenMagic: 'nexuses' } } as never,
      { id: 'zonesM', kind: 'regions', name: 'Magic zones', visible: false, locked: false, opacity: 1, params: { worldgenMagic: 'zones' } } as never,
    );
    const hidden = hiddenLayerIds(doc, 'magic');
    expect(hidden).toContain('pinsA');
    expect(hidden).not.toContain('pinsM');
    expect(hidden).not.toContain('zonesM');
    expect(shownLayerIds(doc, 'magic').sort()).toEqual(['pinsM', 'zonesM']);
    expect(shownLayerIds(doc, 'political')).toEqual([]);
  });
});
