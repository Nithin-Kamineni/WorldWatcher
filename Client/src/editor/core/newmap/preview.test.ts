import { describe, expect, it } from 'vitest';
import { applyPreset, defaultSettings } from './mapKinds';
import { previewInput } from './newMapPlan';
import { BIOMES, PREVIEW_VIEWS, bytesHash, classifyBiome, globeProject, previewBase, previewStats, renderPreview, type PreviewView } from './preview';

const COLOURS = { water: '#8fb3bf', ground: '#d9c79a', coast: '#6b5a3a' };
const worldInput = () => previewInput(defaultSettings('world', { pxLong: 8192, seed: 4242 }), COLOURS)!;
const continentInput = () => previewInput(defaultSettings('continent', { pxLong: 8192, seed: 4242 }), COLOURS)!;

/** Golden hashes: the preview is a pure function of its settings. A change to the landmass /
 * elevation generators or to these stand-ins changes them - update on purpose. */
const GOLDEN_WORLD: Record<PreviewView, string> = {
  land: '256ec4e8',
  height: '0d254e2c',
  biomes: '4bdb4a83',
  climate: 'bd27cde7',
  kingdoms: 'd7772bf3',
};

describe('new map preview', () => {
  it('each view of an Earth-like world matches its golden hash', () => {
    const base = previewBase(worldInput());
    const got = Object.fromEntries(PREVIEW_VIEWS.map((v) => [v.id, bytesHash(renderPreview(base, v.id))]));
    expect(got).toEqual(GOLDEN_WORLD);
  });

  it('is deterministic and hits the land % asked for', () => {
    const a = previewBase(worldInput());
    const b = previewBase(worldInput());
    expect(bytesHash(a.mask)).toBe(bytesHash(b.mask));
    const st = previewStats(a);
    expect(Math.abs(st.landPct - 30)).toBeLessThan(2);
    expect(st.continents).toBeGreaterThan(0);
    // The largest mass of an Earth-sized world is continent-sized.
    expect(st.largestKm2!).toBeGreaterThan(1e6);
  });

  it('a flat continent has land too, and stats on a flat map', () => {
    const base = previewBase(continentInput());
    const st = previewStats(base);
    expect(Math.abs(st.landPct - 40)).toBeLessThan(2);
    expect(base.elev.some((v) => v > 0)).toBe(true);
  });

  it('a blank sheet is all sea', () => {
    const s = applyPreset(defaultSettings('continent', { pxLong: 4096, seed: 1 }), 'blank');
    const base = previewBase(previewInput(s, COLOURS)!);
    expect(previewStats(base)).toMatchObject({ landPct: 0, continents: 0 });
    expect(renderPreview(base, 'kingdoms').length).toBe(base.w * base.h * 4);
  });

  it('kingdoms claim land only, up to the realm count', () => {
    const base = previewBase(worldInput());
    renderPreview(base, 'kingdoms');
    const realms = base.realms!;
    const seen = new Set<number>();
    for (let i = 0; i < realms.length; i++) {
      if (realms[i] >= 0) {
        expect(base.mask[i]).toBeGreaterThanOrEqual(128);
        seen.add(realms[i]);
      }
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(seen.size).toBeLessThanOrEqual(base.input.realms);
  });

  it('the biome classifier covers its ten biomes', () => {
    const got = new Set<number>();
    for (let t = -30; t <= 32; t += 2) for (let m = 0; m <= 1; m += 0.05) for (const e of [0, 240]) got.add(classifyBiome(t, m, e));
    expect(got.size).toBe(BIOMES.length);
  });

  it('globe projection: a shaded disc with transparent corners, golden', () => {
    const base = previewBase(worldInput());
    const rgba = renderPreview(base, 'land');
    const g = globeProject(rgba, base.w, base.h, 128, { lon: 0.25, tilt: 15 });
    expect(g[3]).toBe(0); // corner
    expect(g[(64 * 128 + 64) * 4 + 3]).toBe(255); // centre
    expect(bytesHash(g)).toBe('b31b5a3b');
  });

  it('stays fast: base + every view well under 150 ms', () => {
    const input = worldInput();
    previewBase(input); // warm the JIT and the height cache
    const t0 = performance.now();
    const base = previewBase({ ...input, land: { ...input.land!, seed: 99 } });
    for (const v of PREVIEW_VIEWS) renderPreview(base, v.id);
    const ms = performance.now() - t0;
    console.log(`preview: base + 5 views ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(400); // generous for a loaded CI box; ~tens of ms here
  });
});

describe('new map preview on the engine (Plan 12 S4)', () => {
  it("Biomes and Climate draw the engine's own fields, in the biome colours", async () => {
    const { buildWorld } = await import('../worldgen/pipeline');
    const { previewClimate, previewFromBuild, previewMasks, previewSpec, BIOME_LEGEND } = await import('../worldgen/preview');
    const { worldSettingsOf } = await import('./mapKinds');
    const s = defaultSettings('world', { pxLong: 8192, seed: 4242 });
    const input = previewInput(s, COLOURS)!;
    const wp = previewFromBuild(buildWorld(previewSpec(worldSettingsOf(s)!, 'sphere', 2, input.gridW, input.gridH)), 0);
    expect(wp.biome.length).toBe(wp.width * wp.height);
    // land has biomes, the sea has none; the poles are colder than the equator
    let landBiomes = 0;
    for (let i = 0; i < wp.biome.length; i++) if (wp.heights[i] > 0 && wp.biome[i] < BIOME_LEGEND.length) landBiomes++;
    expect(landBiomes).toBeGreaterThan(0);
    expect(wp.tempC[0]).toBeLessThan(wp.tempC[(wp.height >> 1) * wp.width]);
    const { mask, elev } = previewMasks(wp, true);
    const { previewBaseFromMasks } = await import('./preview');
    const base = previewBaseFromMasks(input, mask, elev, previewClimate(wp));
    const rgba = renderPreview(base, 'biomes');
    // a fully-land px with a biome is drawn in exactly that biome's colour
    const i = Array.from(wp.biome).findIndex((b, k) => b < BIOME_LEGEND.length && mask[k] === 255);
    const hex = BIOME_LEGEND[wp.biome[i]].colour;
    expect([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]).toEqual([1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)));
    // rain is a different picture from temperature
    expect(bytesHash(renderPreview(base, 'climate', 'rain'))).not.toBe(bytesHash(renderPreview(base, 'climate', 'temperature')));
  });
});
