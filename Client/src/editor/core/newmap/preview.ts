/** Plan 12 S1: the New map screen's live preview - pure, RGBA bytes out, ~256 px on the long side.
 *
 *   Land     today's landmass generator at the solved water level (landSolve.ts), in the theme's
 *            water / ground / coast colours.
 *   Height   today's elevation generator (procgen/elevation.ts, the very function
 *            `elevation.generate` runs) on that land; sea depth by distance from the coast.
 *   Climate  Engine kinds (S4): the world engine's annual mean temperature or annual rain
 *            (`previewBaseFromMasks`' `engine`) - what Generate makes. Other kinds: a STAND-IN - mean
 *            temperature from latitude, lapse rate on height, the climate settings' shift.
 *   Biomes   Engine kinds (S4): the engine's 12 biomes in their data-map colours. Other kinds: a
 *            STAND-IN 10-biome classifier on that temperature and a moisture from distance to the
 *            sea (+ a dry subtropical belt).
 *   Kingdoms STAND-IN until S6: a seeded flood fill from N capitals over land.
 *
 * Everything is a pure function of the inputs (integer hashes, polynomial trig - props/math), so
 * golden hashes pin each view (`preview.test.ts`). The screen caches `previewBase` and redraws a
 * view at most once per animation frame. */
import { cosT, sinT } from '../props/math';
import { generateElevation } from '../procgen/elevation';
import { terrainNoise } from '../raster/noise';
import { cachedHeights, rowWeights, solveWaterLevel } from './landSolve';
import type { LandmassParams, LandmassProjection } from '../procgen/landmass';
import type { ClimateSettings, Relief } from './mapKinds';
import { climateShift, reliefArgs } from './mapKinds';
import type { WorldSettings } from '../worldgen/settings';
import type { PreviewKingdoms, PreviewPeopleSettings } from './previewPeople';

export type PreviewView = 'land' | 'height' | 'biomes' | 'climate' | 'kingdoms';
export const PREVIEW_VIEWS: ReadonlyArray<{ id: PreviewView; label: string }> = [
  { id: 'land', label: 'Land' },
  { id: 'height', label: 'Height' },
  { id: 'biomes', label: 'Biomes' },
  { id: 'climate', label: 'Climate' },
  { id: 'kingdoms', label: 'Kingdoms' },
];

export interface PreviewInput {
  /** null = no land (a blank sea). */
  land: (Omit<LandmassParams, 'waterLevel' | 'invert'> & { landPct: number }) | null;
  gridW: number;
  gridH: number;
  projection: LandmassProjection;
  /** Canvas px across (relief's mountain spacing is in canvas px). */
  canvasW: number;
  /** Real km per canvas px (null = a diagram: areas are not given). */
  kmPerPx: number | null;
  relief: Relief;
  /** The stand-in previews read only these two (engine kinds take the engine's climate). */
  climate: Pick<ClimateSettings, 'temperature' | 'rainfall'>;
  /** North and south edge latitudes (globe 90 .. -90). */
  latitudes: [number, number];
  realms: number;
  /** The theme's flat colours: water, ground, coast (themeSwatches()). */
  colours: { water: string; ground: string; coast: string };
  /** Plan 12 S2: engine kinds - the world engine's settings. The screen then builds the base from
   * the engine's preview (`previewBaseFromMasks`), never from `previewBase`. */
  world?: WorldSettings | null;
  /** Plan 12 S6: engine kinds - the People group's settings for the Kingdoms view (the real
   * people engine on the preview's world); `on` = the group is switched on. */
  people?: PreviewPeopleSettings & { on: boolean };
}

export interface PreviewBase {
  w: number;
  h: number;
  projection: LandmassProjection;
  /** R8 land (anti-aliased coast). */
  mask: Uint8Array;
  waterLevel: number;
  /** Area-weighted land share 0..1. */
  landFraction: number;
  /** R8 heights, 0 on sea (relief none = all 0). */
  elev: Uint8Array;
  /** Distance (preview px x 3) of each sea px to land / each land px to the sea. */
  seaDist: Uint32Array;
  landDist: Uint32Array;
  input: PreviewInput;
  /** Lazily filled. */
  climate?: { temp: Float32Array; moist: Float32Array };
  realms?: Int16Array;
  /** S4, engine kinds: the world engine's own climate and biomes (`previewBaseFromMasks`); the
   * Biomes and Climate views draw these instead of the stand-ins. */
  engine?: EngineClimate;
  /** S6, engine kinds: the real people engine's kingdoms on this world (`previewPeople.ts`); the
   * Kingdoms view draws these instead of the stand-in flood fill. */
  people?: PreviewKingdoms;
}

/** The world engine's climate at preview size (worldgen/preview.ts `WorldPreview` fields). */
export interface EngineClimate {
  /** Biome index per px into `palette`; 255 = sea or lake. */
  biome: Uint8Array;
  /** Annual mean °C per px. */
  tempC: Int8Array;
  /** Annual rain, mm per px (land). */
  rainMm: Uint16Array;
  /** The biome colours, by index (worldgen/biomes.ts BIOMES in BIOME_IDS order). */
  palette: readonly string[];
}

/** Which field the Climate view shows. */
export type ClimateLayer = 'temperature' | 'rain';

// ------------------------------------------------------------------------------ helpers

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Two-pass 3-4 chamfer distance to the nearest px where `target(i)` is true. x wraps on a globe;
 * otherwise the map edge is NOT a target (land runs off the map). */
function chamfer(w: number, h: number, isTarget: (i: number) => boolean, wrap: boolean): Uint32Array {
  const INF = 0x3fffffff;
  const d = new Uint32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = isTarget(i) ? 0 : INF;
  const at = (x: number, y: number) => {
    if (y < 0 || y >= h) return INF;
    if (x < 0 || x >= w) {
      if (!wrap) return INF;
      x = (x + w) % w;
    }
    return d[y * w + x];
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!d[i]) continue;
        d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      for (let x = w - 1; x >= 0; x--) {
        const i = y * w + x;
        if (!d[i]) continue;
        d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
      }
    }
    if (!wrap) break; // a second pass only matters to carry distances across the seam
  }
  return d;
}

type RGB = [number, number, number];
export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Piecewise-linear colour ramp over sorted stops. */
function ramp(stops: ReadonlyArray<[number, RGB]>, v: number): RGB {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1];
      const [b, cb] = stops[i];
      return mix(ca, cb, (v - a) / (b - a));
    }
  }
  return stops[stops.length - 1][1];
}

const put = (out: Uint8ClampedArray, i: number, c: RGB) => {
  const o = i * 4;
  out[o] = c[0];
  out[o + 1] = c[1];
  out[o + 2] = c[2];
  out[o + 3] = 255;
};

/** Latitude in degrees of a preview row. */
function latOf(base: PreviewBase, y: number): number {
  const [n, s] = base.input.latitudes;
  return n + (s - n) * ((y + 0.5) / base.h);
}

// ------------------------------------------------------------------------------ base

/** Land, height and distances for the settings - what every view and the stats read. */
export function previewBase(input: PreviewInput): PreviewBase {
  const { gridW: w, gridH: h, projection } = input;
  const mask = new Uint8Array(w * h);
  let waterLevel = 0.5;
  let landFraction = 0;
  if (input.land) {
    const params: LandmassParams = {
      pattern: input.land.pattern,
      roughness: input.land.roughness,
      detail: input.land.detail,
      seed: input.land.seed,
      waterLevel: 0.5,
      invert: false,
    };
    const solved = solveWaterLevel(params, input.land.landPct / 100, w, h, projection);
    waterLevel = solved.waterLevel;
    const { heights, levelOffset } = cachedHeights(params, w, h, projection);
    const level = waterLevel + levelOffset;
    // landmass.ts's anti-aliased coast: alpha = 0.5 + (h - level) / (1.5 |grad h|).
    const wrap = projection === 'equirect';
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : y;
      const yp = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : wrap ? w - 1 : x;
        const xp = x < w - 1 ? x + 1 : wrap ? 0 : x;
        const i = y * w + x;
        const dx = (heights[y * w + xp] - heights[y * w + xm]) * 0.5;
        const dy = (heights[yp * w + x] - heights[ym * w + x]) * 0.5;
        let g = Math.sqrt(dx * dx + dy * dy) * 1.5;
        if (g < 1e-6) g = 1e-6;
        let a = 0.5 + (heights[i] - level) / g;
        a = a < 0 ? 0 : a > 1 ? 1 : a;
        mask[i] = (a * 255 + 0.5) | 0;
      }
    }
    const rw = rowWeights(h, projection);
    let land = 0;
    let total = 0;
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) row += mask[y * w + x];
      land += (row / 255) * rw[y];
      total += w * rw[y];
    }
    landFraction = total ? land / total : 0;
  }
  const wrap = projection === 'equirect';
  const seaDist = chamfer(w, h, (i) => mask[i] >= 128, wrap);
  const landDist = chamfer(w, h, (i) => mask[i] < 128, wrap);
  let elev: Uint8Array = new Uint8Array(w * h);
  if (input.land) {
    const args = reliefArgs(input.relief, input.land.seed >>> 0, input.canvasW);
    if (args) elev = generateElevation(mask, w, h, w / input.canvasW, args);
  }
  return {
    w,
    h,
    projection,
    mask,
    waterLevel,
    landFraction,
    elev,
    seaDist,
    landDist,
    input,
  };
}

/** Plan 12 S2: a base from masks someone else made - the world engine's preview
 * (worldgen/preview.ts `previewMasks`) - so every view, the stats and the globe read it exactly
 * like today's generator's. `input.land` only says "there is land"; the shape is the masks.
 * S4: `engine` = the engine's climate and biomes, which the Biomes and Climate views then draw. */
export function previewBaseFromMasks(input: PreviewInput, mask: Uint8Array, elev: Uint8Array, engine?: EngineClimate): PreviewBase {
  const { gridW: w, gridH: h, projection } = input;
  const rw = rowWeights(h, projection);
  let land = 0;
  let total = 0;
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) row += mask[y * w + x];
    land += (row / 255) * rw[y];
    total += w * rw[y];
  }
  const wrap = projection === 'equirect';
  return {
    w,
    h,
    projection,
    mask,
    waterLevel: 0.5,
    landFraction: total ? land / total : 0,
    elev,
    seaDist: chamfer(w, h, (i) => mask[i] >= 128, wrap),
    landDist: chamfer(w, h, (i) => mask[i] < 128, wrap),
    input,
    ...(engine ? { engine } : {}),
  };
}

// ------------------------------------------------------------------------------ climate (stand-in)

/** Mean temperature °C and moisture 0..1 per px (stand-ins until S4). */
export function climateOf(base: PreviewBase): {
  temp: Float32Array;
  moist: Float32Array;
} {
  if (base.climate) return base.climate;
  const { w, h, mask, elev, landDist, input } = base;
  const temp = new Float32Array(w * h);
  const moist = new Float32Array(w * h);
  const seed = (input.land?.seed ?? 1) >>> 0;
  const noise = terrainNoise((seed ^ 0xc11a7e) >>> 0, Math.max(8, w / 6));
  // Preview px in km (distance to the sea drives rain).
  const kmPerPreviewPx = input.kmPerPx ? (input.kmPerPx * input.canvasW) / w : 10;
  const shift = climateShift(input.climate);
  for (let y = 0; y < h; y++) {
    const lat = latOf(base, y);
    const alat = Math.abs(lat);
    const c = cosT(lat / 360);
    // Equator ~27 °C, poles ~ -25 °C at sea level (Earth's annual means).
    const t0 = -25 + 52 * c + shift.tempShift;
    // The dry subtropical belt near 27°.
    const belt = Math.max(0, 1 - Math.abs(alat - 27) / 12);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const n = noise(x, y);
      // ~6.5 °C per km and the top byte ~ 3 km up.
      temp[i] = t0 - (elev[i] / 255) * 18 + n * 2;
      if (mask[i] < 128) {
        moist[i] = 1;
        continue;
      }
      const dKm = (landDist[i] / 3) * kmPerPreviewPx;
      let m = 1 / (1 + dKm / 1800);
      m = m * (1 - 0.45 * belt) * shift.wetness + n * 0.12;
      moist[i] = m < 0 ? 0 : m > 1 ? 1 : m;
    }
  }
  base.climate = { temp, moist };
  return base.climate;
}

export interface BiomeDef {
  id: string;
  name: string;
  colour: string;
}

export const BIOMES: readonly BiomeDef[] = [
  { id: 'ice', name: 'Ice', colour: '#eef3f6' },
  { id: 'tundra', name: 'Tundra', colour: '#b7b8a0' },
  { id: 'taiga', name: 'Taiga', colour: '#5f7f62' },
  { id: 'temperate-forest', name: 'Temperate forest', colour: '#4f8a46' },
  { id: 'grassland', name: 'Grassland', colour: '#a9c06a' },
  { id: 'shrubland', name: 'Shrubland', colour: '#c2b27a' },
  { id: 'desert', name: 'Desert', colour: '#e3cf98' },
  { id: 'savanna', name: 'Savanna', colour: '#c9bb5c' },
  { id: 'rainforest', name: 'Rainforest', colour: '#2f6e3a' },
  { id: 'mountain', name: 'Mountains', colour: '#8d8478' },
];
const BIOME_RGB = BIOMES.map((b) => hexToRgb(b.colour));

/** Index into BIOMES for a land px. */
export function classifyBiome(temp: number, moist: number, elev: number): number {
  if (elev > 225) return temp < -8 ? 0 : 9;
  if (temp < -10) return 0;
  if (temp < -1) return 1;
  if (temp < 6) return moist > 0.3 ? 2 : 1;
  if (temp < 19) return moist < 0.16 ? 6 : moist < 0.28 ? 5 : moist < 0.45 ? 4 : 3;
  return moist < 0.18 ? 6 : moist < 0.42 ? 7 : moist < 0.62 ? 4 : 8;
}

// ------------------------------------------------------------------------------ kingdoms (stand-in)

/** Realm index per px (-1 = sea or unclaimed): N seeded capitals on land, a flood fill with a
 * hashed per-px cost so borders wander. */
export function realmsOf(base: PreviewBase): Int16Array {
  if (base.realms) return base.realms;
  const { w, h, mask, input } = base;
  const out = new Int16Array(w * h).fill(-1);
  base.realms = out;
  const seed = (input.land?.seed ?? 1) >>> 0;
  let landPx = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] >= 128) landPx++;
  if (!landPx) return out;
  const n = Math.max(1, input.realms);
  const minD = Math.sqrt(landPx / n) * 0.7;
  const wrap = base.projection === 'equirect';
  const seeds: number[] = [];
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < 400; t++) {
      const i = hash2(k, t, seed ^ 0x6b1d) % (w * h);
      if (mask[i] < 128 || out[i] >= 0) continue;
      const x = i % w;
      const y = (i / w) | 0;
      const far = seeds.every((j) => {
        let dx = Math.abs((j % w) - x);
        if (wrap) dx = Math.min(dx, w - dx);
        const dy = ((j / w) | 0) - y;
        return dx * dx + dy * dy >= minD * minD * (t < 300 ? 1 : 0.25);
      });
      if (!far) continue;
      seeds.push(i);
      out[i] = seeds.length - 1;
      break;
    }
  }
  // Dijkstra over land with integer costs 2..5 (binary heap of packed cost * 2^20 + index).
  const cost = new Uint32Array(w * h).fill(0xffffffff);
  const heap: number[] = [];
  const push = (c: number, i: number) => {
    heap.push(c * 1048576 + i);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p] <= heap[k]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && heap[l] < heap[m]) m = l;
        if (r < heap.length && heap[r] < heap[m]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]];
        k = m;
      }
    }
    return top;
  };
  for (const i of seeds) {
    cost[i] = 0;
    push(0, i);
  }
  while (heap.length) {
    const v = pop();
    const i = v % 1048576;
    const c = Math.floor(v / 1048576);
    if (c > cost[i]) continue;
    const x = i % w;
    const y = (i / w) | 0;
    for (let d = 0; d < 4; d++) {
      let nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0);
      const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
      if (ny < 0 || ny >= h) continue;
      if (nx < 0 || nx >= w) {
        if (!wrap) continue;
        nx = (nx + w) % w;
      }
      const j = ny * w + nx;
      if (mask[j] < 128) continue;
      // Mountains are costly to cross, so borders like ridges.
      const step = 2 + (hash2(nx, ny, seed) & 3) + (base.elev[j] >> 6);
      const nc = c + step;
      if (nc < cost[j]) {
        cost[j] = nc;
        out[j] = out[i];
        push(nc, j);
      }
    }
  }
  return out;
}

export const REALM_COLOURS = ['#d98c6a', '#8fb36b', '#c9a54a', '#7d9fc7', '#b886b5', '#6fb3a8', '#d1747c', '#a0a06a', '#8a8fd0', '#c48a52', '#6c9c7c', '#bfa0c4'];
const REALM_RGB = REALM_COLOURS.map(hexToRgb);

// ------------------------------------------------------------------------------ views

const DEPTH: ReadonlyArray<[number, RGB]> = [
  [0, [143, 193, 212]],
  [30, [82, 142, 178]],
  [120, [29, 74, 107]],
];
const HYPSO: ReadonlyArray<[number, RGB]> = [
  [0, [95, 158, 90]],
  [60, [168, 192, 112]],
  [120, [217, 201, 138]],
  [180, [168, 132, 92]],
  [230, [140, 122, 108]],
  [255, [244, 244, 242]],
];
export const TEMP_STOPS: ReadonlyArray<[number, string]> = [
  [-30, '#3b4cc0'],
  [-10, '#8db0fe'],
  [5, '#dddddd'],
  [18, '#f6b48f'],
  [30, '#b40426'],
];
const TEMP_RGB: ReadonlyArray<[number, RGB]> = TEMP_STOPS.map(([v, c]) => [v, hexToRgb(c)]);
/** Annual rain, mm (the engine's Climate view on "Rain"). */
export const RAIN_STOPS: ReadonlyArray<[number, string]> = [
  [0, '#e9d8a6'],
  [250, '#d9c27a'],
  [600, '#a9c46c'],
  [1200, '#4f9a5a'],
  [2200, '#2a7a8c'],
  [3500, '#23457a'],
];
const RAIN_RGB: ReadonlyArray<[number, RGB]> = RAIN_STOPS.map(([v, c]) => [v, hexToRgb(c)]);

const paletteCache = new WeakMap<readonly string[], RGB[]>();
const paletteRgb = (p: readonly string[]): RGB[] => {
  let v = paletteCache.get(p);
  if (!v) paletteCache.set(p, (v = p.map(hexToRgb)));
  return v;
};

/** RGBA bytes of one view. `climateLayer` picks temperature or rain for the Climate view (rain
 * needs the engine; the stand-ins have temperature only). */
export function renderPreview(base: PreviewBase, view: PreviewView, climateLayer: ClimateLayer = 'temperature'): Uint8ClampedArray {
  const { w, h, mask, elev, seaDist, input } = base;
  const eng = base.engine && base.engine.biome.length === w * h ? base.engine : null;
  const pal = eng ? paletteRgb(eng.palette) : null;
  const rain = !!eng && climateLayer === 'rain';
  const out = new Uint8ClampedArray(w * h * 4);
  const water = hexToRgb(input.colours.water);
  const ground = hexToRgb(input.colours.ground);
  const coast = hexToRgb(input.colours.coast);
  const wrap = base.projection === 'equirect';
  const seaColour = (i: number): RGB => {
    const depth = ramp(DEPTH, seaDist[i]);
    return view === 'height' ? depth : mix(water, depth, 0.35);
  };
  const cl = !eng && (view === 'climate' || view === 'biomes') ? climateOf(base) : null;
  const people = view === 'kingdoms' && base.people && base.people.owner.length === w * h ? base.people : null;
  const realms = view === 'kingdoms' ? (people ? people.owner : realmsOf(base)) : null;
  const realmRgb = people ? people.kingdoms.map((k) => hexToRgb(k.colour)) : REALM_RGB;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = mask[i] / 255;
      let land: RGB;
      switch (view) {
        case 'land':
          land = ground;
          break;
        case 'height':
          land = ramp(HYPSO, elev[i]);
          break;
        case 'climate':
          land = eng ? (rain ? ramp(RAIN_RGB, eng.rainMm[i]) : ramp(TEMP_RGB, eng.tempC[i])) : ramp(TEMP_RGB, cl!.temp[i]);
          break;
        case 'biomes':
          if (eng) {
            const b = eng.biome[i];
            // 255 = a lake (or a coast px the biome grid calls sea): water
            land = b < pal!.length ? pal![b] : water;
          } else land = BIOME_RGB[classifyBiome(cl!.temp[i], cl!.moist[i], elev[i])];
          break;
        case 'kingdoms': {
          const r = realms![i];
          land = r >= 0 ? (people ? mix(ground, realmRgb[r % realmRgb.length], 0.8) : realmRgb[r % realmRgb.length]) : people ? mix(ground, [216, 207, 184], 0.5) : [216, 207, 184];
          // Borders: a neighbour of another realm.
          if (r >= 0) {
            const xr = x + 1 < w ? x + 1 : wrap ? 0 : x;
            const yd = y + 1 < h ? y + 1 : y;
            const o1 = realms![y * w + xr];
            const o2 = realms![yd * w + x];
            if ((o1 >= 0 && o1 !== r) || (o2 >= 0 && o2 !== r)) land = mix(land, [60, 40, 30], 0.6);
          }
          break;
        }
      }
      let sea = seaColour(i);
      if (view === 'climate' && eng && !rain) sea = mix(ramp(TEMP_RGB, eng.tempC[i]), water, 0.6);
      else if (view === 'climate' && cl) sea = mix(ramp(TEMP_RGB, cl.temp[i]), water, 0.6);
      let c = a >= 1 ? land : a <= 0 ? sea : mix(sea, land, a);
      // The coast line: strongest where the anti-aliased edge crosses half land, so it stays
      // as smooth as the mask when the preview is scaled up.
      const line = 1 - Math.abs(a - 0.5) * 2.2;
      if (line > 0) c = mix(c, view === 'land' ? coast : [40, 40, 40], line * (view === 'land' ? 0.9 : 0.5));
      put(out, i, c);
    }
  }
  if (people) stampCapitals(out, w, h, people.capitals);
  return out;
}

/** S6: capitals as small round dots - a light centre in a dark ring, readable on every fill. */
function stampCapitals(out: Uint8ClampedArray, w: number, h: number, capitals: ReadonlyArray<{ x: number; y: number }>): void {
  for (const c of capitals) {
    const cx = Math.floor(c.x);
    const cy = Math.floor(c.y);
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        if (Math.abs(dx) === 2 && Math.abs(dy) === 2) continue; // round the corners
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        put(out, y * w + x, Math.max(Math.abs(dx), Math.abs(dy)) <= 1 ? [250, 244, 228] : [44, 30, 22]);
      }
  }
}

// ------------------------------------------------------------------------------ stats

export interface PreviewStats {
  /** 0..100 area-weighted. */
  landPct: number;
  /** Land masses of at least 2 % of the land. */
  continents: number;
  /** km² of the largest land mass (null on a diagram). */
  largestKm2: number | null;
}

export function previewStats(base: PreviewBase): PreviewStats {
  const { w, h, mask, input } = base;
  const rw = rowWeights(h, base.projection);
  const wrap = base.projection === 'equirect';
  const seen = new Uint8Array(w * h);
  const areas: number[] = [];
  const stack: number[] = [];
  let totalLand = 0;
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || mask[s] < 128) continue;
    let area = 0;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i / w) | 0;
      area += rw[y];
      for (let d = 0; d < 4; d++) {
        let nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0);
        const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
        if (ny < 0 || ny >= h) continue;
        if (nx < 0 || nx >= w) {
          if (!wrap) continue;
          nx = (nx + w) % w;
        }
        const j = ny * w + nx;
        if (seen[j] || mask[j] < 128) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    areas.push(area);
    totalLand += area;
  }
  const continents = areas.filter((a) => a >= Math.max(3, totalLand * 0.02)).length;
  const largest = areas.length ? Math.max(...areas) : 0;
  let largestKm2: number | null = null;
  if (input.kmPerPx) {
    // A preview px (weight 1 = the equator's / a flat map's px) in km².
    const side = (input.kmPerPx * input.canvasW) / w;
    largestKm2 = largest * side * side;
  }
  return { landPct: base.landFraction * 100, continents, largestKm2 };
}

// ------------------------------------------------------------------------------ globe

/** An equirect RGBA image on an orthographic sphere, `size` x `size`, the centre at longitude
 * `rotation.lon` (turns) and latitude `rotation.tilt` (degrees). Lit from the upper left with a
 * darkened rim; outside the disc is transparent. */
export function globeProject(rgba: Uint8ClampedArray, w: number, h: number, size: number, rotation: { lon: number; tilt: number } = { lon: 0, tilt: 15 }): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  const ct = cosT(rotation.tilt / 360);
  const st = sinT(rotation.tilt / 360);
  const r = size / 2;
  for (let j = 0; j < size; j++) {
    const ny = 1 - ((j + 0.5) / size) * 2;
    for (let i = 0; i < size; i++) {
      const nx = ((i + 0.5) / size) * 2 - 1;
      const r2 = nx * nx + ny * ny;
      if (r2 > 1) continue;
      const nz = Math.sqrt(1 - r2);
      // Tilt about the x axis: the view's centre sits at latitude `tilt`.
      const y3 = ny * ct + nz * st;
      const z3 = -ny * st + nz * ct;
      const lat = Math.asin(Math.max(-1, Math.min(1, y3)));
      const lon = Math.atan2(nx, z3) / (2 * Math.PI) + rotation.lon;
      const u = lon - Math.floor(lon);
      const v = 0.5 - lat / Math.PI;
      // Bilinear, wrapping in longitude, clamped at the poles.
      const fx = u * w - 0.5;
      const fy = Math.min(h - 1, Math.max(0, v * h - 0.5));
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const xa = ((x0 % w) + w) % w;
      const xb = (xa + 1) % w;
      const ya = y0 * w;
      const yb = Math.min(h - 1, y0 + 1) * w;
      const i00 = (ya + xa) * 4;
      const i10 = (ya + xb) * 4;
      const i01 = (yb + xa) * 4;
      const i11 = (yb + xb) * 4;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      // Light from the upper left + a darker rim.
      const lambert = Math.max(0, -0.45 * nx + 0.5 * ny + 0.74 * nz);
      const shade = 0.5 + 0.5 * lambert - (r2 > 0.85 ? (r2 - 0.85) * 1.2 : 0);
      const o = (j * size + i) * 4;
      for (let k = 0; k < 3; k++) out[o + k] = (rgba[i00 + k] * w00 + rgba[i10 + k] * w10 + rgba[i01 + k] * w01 + rgba[i11 + k] * w11) * shade;
      // Anti-aliased limb: the last px of radius fades.
      const edge = (1 - Math.sqrt(r2)) * r;
      out[o + 3] = edge >= 1 ? 255 : Math.max(0, edge) * 255;
    }
  }
  return out;
}

/** FNV-1a of bytes, for golden tests. */
export function bytesHash(b: ArrayLike<number>): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ (b[i] & 255), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
