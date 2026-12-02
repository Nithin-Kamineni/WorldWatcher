/** Plan 12 S6: building the people stage's coarse grid (<= 512 wide) - from a generated world's
 * climate fields, or from any map's land / elevation / freshwater layers (climate guessed), plus the
 * map's recorded rivers. Pure: samplers are plain functions the editor side supplies. */
import { BIOME_IDS } from '../biomes';
import { windAt } from '../climate';
import type { ClimateFields } from '../climateRecord';
import { cosT } from '../../props/math';
import type { PeopleInput } from './types';

const EARTH_KM = 40075;

function emptyInput(w: number, h: number, canvas: { width: number; height: number }, sphere: boolean, kmPerPx: number | null, fromWorld: boolean): PeopleInput {
  const n = w * h;
  return {
    w,
    h,
    canvas: { width: canvas.width, height: canvas.height },
    projection: sphere ? 'sphere' : 'flat',
    wrapX: sphere,
    kmPerPx: kmPerPx && kmPerPx > 0 ? kmPerPx : sphere ? EARTH_KM / canvas.width : null,
    lat: new Float32Array(h),
    land: new Uint8Array(n),
    elevM: new Int16Array(n),
    river: new Uint8Array(n),
    biome: new Uint8Array(n).fill(255),
    soil: new Uint8Array(n).fill(128),
    tMean: new Int8Array(n),
    rain: new Uint16Array(n),
    forest: new Uint8Array(n),
    windU: new Float32Array(h),
    windV: new Float32Array(h),
    deposits: [],
    volcanoes: [],
    area: null,
    fromWorld,
  };
}

/** From a generated world's climate fields (nearest down-sample to <= maxW wide). */
export function peopleInputFromFields(fields: ClimateFields, opts: { kmPerPx: number | null; deposits?: PeopleInput['deposits']; volcanoes?: PeopleInput['volcanoes']; maxW?: number }): PeopleInput {
  const maxW = opts.maxW ?? 512;
  const step = Math.max(1, Math.ceil(fields.w / maxW));
  const w = Math.max(1, Math.floor(fields.w / step));
  const h = Math.max(1, Math.floor(fields.h / step));
  const inp = emptyInput(w, h, fields.canvas, fields.projection === 'sphere', opts.kmPerPx, true);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(fields.h - 1, y * step + (step >> 1));
    inp.lat[y] = fields.lat[sy];
    inp.windU[y] = fields.windU[sy];
    inp.windV[y] = fields.windV[sy];
    for (let x = 0; x < w; x++) {
      const sx = Math.min(fields.w - 1, x * step + (step >> 1));
      const s = sy * fields.w + sx;
      const i = y * w + x;
      const l = fields.land[s];
      inp.land[i] = l;
      inp.elevM[i] = l === 0 ? 0 : Math.max(0, fields.elevM[s]);
      inp.biome[i] = l === 1 ? fields.biome[s] : 255;
      inp.soil[i] = fields.soil[s];
      inp.tMean[i] = Math.max(-127, Math.min(127, Math.round((fields.tJan[s] + fields.tJul[s]) / 2)));
      inp.rain[i] = Math.round((fields.pJan[s] + fields.pJul[s]) / 2);
      inp.forest[i] = fields.forest[s];
    }
  }
  if (opts.deposits) inp.deposits = opts.deposits.map((d) => ({ ...d }));
  if (opts.volcanoes) inp.volcanoes = opts.volcanoes.map((v) => ({ ...v }));
  return inp;
}

const B = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);

/** Annual mean sea-level temperature guessed from latitude (Earth-like: 27 °C at the equator, ~12 at
 * 45, ~0 at 60), less 6.5 °C per km of height. */
export function guessTemperature(latDeg: number, elevM: number): number {
  return 27 - 0.0075 * latDeg * latDeg - 0.0065 * Math.max(0, elevM);
}

/** A Whittaker-style biome guess from temperature (rain is a flat ~70 mm a month without a world). */
export function guessBiome(t: number, elevM: number): number {
  if (elevM > 2600) return B('alpine');
  if (t < -8) return B('ice');
  if (t < 0) return B('tundra');
  if (t < 5) return B('taiga');
  if (t < 18) return B('temperate-forest');
  if (t < 23) return B('grassland');
  return B('savanna');
}

/** From any map's layers. `land` 0 sea / 1 land / 2 lake, `elevM` metres, `fresh` 0..255. */
export function peopleInputFromSamplers(
  s: { canvas: { width: number; height: number }; projection: 'sphere' | 'flat'; kmPerPx: number | null; land: (x: number, y: number) => 0 | 1 | 2; elevM: (x: number, y: number) => number; fresh?: (x: number, y: number) => number },
  maxW = 512,
): PeopleInput {
  const w = Math.max(1, Math.min(maxW, Math.round(s.canvas.width)));
  const h = Math.max(1, Math.round((w * s.canvas.height) / s.canvas.width));
  const sphere = s.projection === 'sphere';
  const inp = emptyInput(w, h, s.canvas, sphere, s.kmPerPx, false);
  const sx = s.canvas.width / w;
  const sy = s.canvas.height / h;
  for (let y = 0; y < h; y++) {
    const lat = sphere ? 90 - ((y + 0.5) / h) * 180 : 55 - ((y + 0.5) / h) * 20;
    inp.lat[y] = lat;
    const wd = windAt(lat);
    inp.windU[y] = wd.u;
    inp.windV[y] = wd.v;
    const py = (y + 0.5) * sy;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const px = (x + 0.5) * sx;
      const l = s.land(px, py);
      inp.land[i] = l === 1 || l === 2 ? l : 0;
      if (l !== 1) continue;
      const e = Math.max(0, Math.min(32767, Math.round(s.elevM(px, py) || 0)));
      inp.elevM[i] = e;
      const t = guessTemperature(lat, e);
      inp.tMean[i] = Math.max(-127, Math.min(127, Math.round(t)));
      inp.rain[i] = 70;
      const b = guessBiome(t, e);
      inp.biome[i] = b;
      inp.forest[i] = b === B('taiga') || b === B('temperate-forest') ? 170 : b === B('savanna') ? 50 : 20;
    }
  }
  if (s.fresh) addFreshwater(inp, s.fresh);
  return inp;
}

/** Fold a freshwater coverage sampler (0..255) in: 3x3 samples per cell; a fully covered land cell is
 * a lake, a partly covered one a river sized by how much is water. */
export function addFreshwater(input: PeopleInput, fresh: (x: number, y: number) => number): void {
  const { w, h } = input;
  const sx = input.canvas.width / w;
  const sy = input.canvas.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (input.land[i] !== 1) continue;
      let c = 0;
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (fresh((x + (b + 0.5) / 3) * sx, (y + (a + 0.5) / 3) * sy) >= 128) c++;
      if (c === 9) {
        input.land[i] = 2;
        input.river[i] = 0;
      } else if (c > 0) input.river[i] = Math.max(input.river[i], Math.min(255, 30 + c * 25));
    }
  }
}

/** Rasterise recorded river courses (flat image px, source first) into `input.river`; size grows from
 * the source to the mouth with the river's width. Only land cells are marked (a river never turns
 * land into water here). */
export function addRiverCourses(input: PeopleInput, rivers: Array<{ points: number[]; width: number }>): void {
  const { w, h } = input;
  const sx = input.canvas.width / w;
  const sy = input.canvas.height / h;
  for (const r of rivers) {
    const p = r.points;
    if (!Array.isArray(p) || p.length < 4) continue;
    const full = Math.max(20, Math.min(255, Math.round(8 + (Number.isFinite(r.width) ? r.width : 16) * 6)));
    let total = 0;
    for (let k = 2; k + 1 < p.length; k += 2) {
      const ax = p[k] - p[k - 2];
      const ay = p[k + 1] - p[k - 1];
      total += Math.sqrt(ax * ax + ay * ay);
    }
    let run = 0;
    for (let k = 2; k + 1 < p.length; k += 2) {
      const x0 = p[k - 2];
      const y0 = p[k - 1];
      const dx = p[k] - x0;
      const dy = p[k + 1] - y0;
      const len = Math.sqrt(dx * dx + dy * dy);
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx) / sx, Math.abs(dy) / sy) * 2));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const f = total > 0 ? (run + len * t) / total : 1;
        let gx = Math.floor((x0 + dx * t) / sx);
        const gy = Math.floor((y0 + dy * t) / sy);
        if (gy < 0 || gy >= h) continue;
        if (gx < 0 || gx >= w) {
          if (!input.wrapX) continue;
          gx = ((gx % w) + w) % w;
        }
        const i = gy * w + gx;
        if (input.land[i] !== 1) continue;
        const v = Math.round(full * (0.35 + 0.65 * f));
        if (v > input.river[i]) input.river[i] = v;
      }
      run += len;
    }
  }
}

/** cos latitude helper for callers that weight areas (re-exported for the editor side). */
export const cosLatDeg = (latDeg: number): number => cosT(latDeg / 360);
