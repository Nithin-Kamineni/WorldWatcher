/** Plan 12 S4 (NM5): climate - a stage after relief, on the SAME height grid (no mesh). Pure and
 * seeded; the same determinism rules as the rest of the engine (polynomial trig, no Math.sin /
 * exp / pow, integer hashes).
 *
 *   1. Seasons from tilt (RR13). Two seasons are worked out, January and July (northern winter and
 *      summer). Sea-level temperature is a latitude profile whose pole-to-equator gradient flattens
 *      as the tilt grows; the seasonal swing grows with the tilt and with latitude, and is damped
 *      by the sea (continentality, carried downwind - which is why west coasts in the westerlies
 *      are mild and east coasts are not). -6.5 °C per km of height. Day length and growing season
 *      come from the same numbers (`dayLengthH`, `growingMonths`).
 *   2. Winds (RR11): three belts per hemisphere (trade winds, westerlies, polar easterlies), shifted
 *      towards the summer hemisphere with the sun. Monsoons: over big land at 5-40 degrees the
 *      summer brings rain from the nearest sea and the winter is dry.
 *   3. Currents (RR12): gyres follow the winds - in the subtropics warm currents run poleward on
 *      the WEST side of an ocean (the east coast of the land) and cold ones equatorward on its east
 *      side; at 45-70 degrees the pattern flips (the drift that keeps Western Europe mild). Each
 *      sea px gets a sea-surface anomaly and a current vector; cold coasts get fog (`fogCoasts`).
 *   4. Rain: moisture is evaporated over the sea (more over warm water), carried along the wind,
 *      rained out at a rate set by the latitude belt (wet at the equator, dry near 25 degrees,
 *      stormy at 45-60) and forced out climbing a range, with a rain shadow behind it. Part of what
 *      falls on land is recycled. Rows are swept along the wind then blurred across it.
 *   5. Ice (RR3): land whose warmest month stays below freezing is ice; the last ice age (6 °C
 *      colder) left fjords, lake districts, U-shaped valleys and moraines where there is no ice now.
 *      Sea ice (RR16): a sea whose winter water is below -1 °C freezes, all year when its summer is
 *      too.
 *   6. Tides (RR10): a range from the moons, amplified in funnel-shaped bays over a shallow shelf
 *      (Fundy); small islands just off such a coast are tidal islands.
 *
 * Soil, biomes and forests need the water stage (floodplains, deltas, wetlands) and live in
 * biomes.ts. */
import { cosT, sinT } from '../props/math';
import { pixelPoint, type MeshDomain } from './mesh';
import type { HeightGrid } from './raster';
import type { WorldSettings } from './settings';
import { fbm3, HEIGHT_UNIT_M } from './tectonics';
import { gridGeo, seaDistanceKm, type GridGeo } from './water';

// ------------------------------------------------------------------------------ results

export interface ClimatePt {
  x: number;
  y: number;
}

export interface ClimateMonsoon extends ClimatePt {
  id: string;
  /** 0..1 */
  strength: number;
  /** The hemisphere's summer: 'jul' north, 'jan' south. */
  wetSeason: 'jan' | 'jul';
}

export interface ClimateCurrent extends ClimatePt {
  id: string;
  kind: 'warm' | 'cold';
  /** Sea-surface anomaly, °C. */
  anomalyC: number;
}

export type GlacierKind = 'ice-cap' | 'glacier';
export type IceMarkKind = 'fjord' | 'lake-district' | 'u-valley' | 'moraine';
export type TideKind = 'funnel-bay' | 'tidal-island';

export interface ClimateGlacier extends ClimatePt {
  id: string;
  kind: GlacierKind;
}
export interface ClimateIceMark extends ClimatePt {
  id: string;
  kind: IceMarkKind;
}
export interface ClimateTide extends ClimatePt {
  id: string;
  kind: TideKind;
  /** Spring tide range, metres. */
  rangeM: number;
}

export interface ClimateResult {
  w: number;
  h: number;
  /** Latitude per row, degrees. */
  lat: Float64Array;
  /** 1 = land (the relief grid above the sea). */
  land: Uint8Array;
  /** Metres above the sea (0 on the sea). */
  elevM: Float32Array;
  /** °C, January and July (sea px: the water's surface). */
  tJan: Float32Array;
  tJul: Float32Array;
  /** mm per month, January and July. */
  pJan: Float32Array;
  pJul: Float32Array;
  /** 0..1: how much the sea tempers a place (1 = on the coast downwind of the sea). */
  maritime: Float32Array;
  /** 0..1 monsoon strength (land). */
  monsoon: Float32Array;
  /** Prevailing wind per row (annual), east and north components, -1..1. */
  windU: Float32Array;
  windV: Float32Array;
  /** Sea px: current east / north components (-1..1) and the surface anomaly (°C). */
  currU: Float32Array;
  currV: Float32Array;
  sstAnom: Float32Array;
  /** Sea px: 0 open, 1 frozen in winter, 2 frozen all year. */
  seaIce: Uint8Array;
  /** Land px: 0 none, 1 ice now, 2 marked by the last ice age. */
  ice: Uint8Array;
  /** Sea px on the coast: spring tide range, metres (0 elsewhere). */
  tide: Float32Array;
  /** Rain for the water stage: annual mm / 1500. */
  rain: Float32Array;
  /** Open-water evaporation in the same units (from the annual mean temperature). */
  evap: Float32Array;
  monsoons: ClimateMonsoon[];
  currents: ClimateCurrent[];
  fogCoasts: Array<ClimatePt & { id: string }>;
  glaciers: ClimateGlacier[];
  iceMarks: ClimateIceMark[];
  tides: ClimateTide[];
  /** Area-weighted means. */
  meanTempC: number;
  landMeanTempC: number;
  iceCapPct: number;
  seaIceShare: { seasonalPct: number; permanentPct: number };
}

export interface ClimateInputs {
  domain: MeshDomain;
  grid: HeightGrid;
  sea: number;
  settings: WorldSettings;
  canvas: { width: number; height: number };
  /** Previews: skip the tides and the ice-age marks (record-only detail). */
  lite?: boolean;
}

// ------------------------------------------------------------------------------ helpers

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Piecewise linear through [x, y] points (x ascending). */
function pw(pts: readonly (readonly [number, number])[], x: number): number {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const t = (x - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
    }
  }
  return pts[pts.length - 1][1];
}

/** e^-x for x >= 0, as a rational fit (no Math.exp; < 1 % error, exact at 0, -> 0). */
export function expNeg(x: number): number {
  if (x <= 0) return 1;
  if (x > 30) return 0;
  // (1 + x/16)^-16 ~ e^-x
  let v = 1 + x / 16;
  v *= v;
  v *= v;
  v *= v;
  v *= v;
  return 1 / v;
}

/** Latitude per row, degrees: a globe spans 90..-90; a flat map its own latitudes. */
export function rowLatitudes(domain: MeshDomain, settings: Pick<WorldSettings, 'latNorth' | 'latSouth'>, h: number): Float64Array {
  const lat = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    const t = (y + 0.5) / h;
    lat[y] = domain.projection === 'sphere' ? (0.5 - t) * 180 : settings.latNorth + (settings.latSouth - settings.latNorth) * t;
  }
  return lat;
}

/** Annual mean sea-level temperature at a latitude, °C (Earth at tilt 23.5 and mean 14). */
export function seaLevelMeanC(latDeg: number, tilt: number, meanC: number): number {
  const s = sinT(latDeg / 360);
  const s2 = s * s;
  // tilt flattens the pole-to-equator gradient (the poles get summers)
  const g = 1.15 - 0.15 * (tilt / 23.5);
  // the profile's own global mean is ~ 14.6 (cos-weighted), so `meanC` shifts it
  return 27 + (-30 * s2 - 15 * s2 * s2) * g + (meanC - 14);
}

/** Half the January..July swing at a latitude (signed: + = July warmer), °C, for a place with
 * continentality `cont` 0 (open sea) .. 1 (deep inland). */
export function seasonalHalfSwingC(latDeg: number, tilt: number, cont: number): number {
  const s = sinT(latDeg / 360);
  const a = s < 0 ? -s : s;
  const k = tilt / 23.5;
  // the swing peaks round 60-70 degrees; nearer the pole ice and long nights flatten it
  const taper = a > 0.85 ? 1 - 1.4 * (a - 0.85) : 1;
  const amp = k * (0.6 + 4 * a + 18 * a * a) * taper * (0.22 + 0.95 * cont);
  return s < 0 ? -amp : amp;
}

/** Day length in hours on the longest day at a latitude (RR13): from the tilt, polynomial only. */
export function dayLengthH(latDeg: number, tilt: number): number {
  const a = Math.abs(latDeg);
  const polar = 90 - tilt;
  if (tilt < 0.01) return 12;
  if (a >= polar) return 24;
  // tan(lat) tan(decl) through sin / cos; then the hour angle by a fitted arc-cos
  const tl = sinT(a / 360) / Math.max(1e-6, cosT(a / 360));
  const td = sinT(tilt / 360) / Math.max(1e-6, cosT(tilt / 360));
  const x = clamp(-tl * td, -1, 1);
  // acos(x) ~ pi/2 - (x + x^3/6 + 3x^5/40) for |x| <= 0.7, then a blend to the end points
  const acos = x > 0.7 ? Math.sqrt(2 * (1 - x)) * (1 + (1 - x) / 12) : x < -0.7 ? Math.PI - Math.sqrt(2 * (1 + x)) * (1 + (1 + x) / 12) : Math.PI / 2 - (x + (x * x * x) / 6 + (3 * x * x * x * x * x) / 40);
  return r1((24 * acos) / Math.PI);
}

/** Months a year above 6 °C (two-season sinusoid through January and July). */
export function growingMonths(tJan: number, tJul: number): number {
  const mean = (tJan + tJul) / 2;
  const half = (tJul - tJan) / 2;
  let n = 0;
  for (let m = 0; m < 12; m++) {
    // month 0 = January (coldest in the north), 6 = July
    const t = mean - half * cosT(m / 12);
    if (t > 6) n++;
  }
  return n;
}

/** Saturation-ish moisture over water at a temperature (0.1 .. ~1.2). */
const qsat = (t: number) => clamp(0.15 + (0.85 * (t + 5)) / 35, 0.08, 1.25);

/** Rain factor of the large-scale circulation at a latitude (shifted with the sun). */
const BELT: ReadonlyArray<readonly [number, number]> = [
  [0, 2.0],
  [7, 1.8],
  [14, 1.0],
  [21, 0.3],
  [28, 0.22],
  [36, 0.8],
  [46, 1.65],
  [58, 1.5],
  [70, 0.7],
  [90, 0.35],
];

/** Prevailing wind at a latitude: east component (+ = blowing east, the westerlies) and north
 * component, -1..1. Boundaries at ~25 and ~62 degrees (with the season's shift already applied). */
export function windAt(latDeg: number): { u: number; v: number } {
  const a = Math.abs(latDeg);
  const sgn = latDeg < 0 ? -1 : 1;
  // trades 0..25 (from the east, towards the equator), westerlies 25..62 (from the west, poleward),
  // polar easterlies beyond (towards the equator)
  let u: number;
  let vPole: number;
  if (a < 25) {
    u = -(0.35 + 0.65 * (1 - Math.abs(a - 12) / 13));
    vPole = -0.35 * sinT(a / 50);
  } else if (a < 62) {
    const t = (a - 25) / 37;
    u = sinT(t * 0.5);
    vPole = 0.3 * sinT(t * 0.5);
  } else {
    const t = (a - 62) / 28;
    u = -(0.2 + 0.7 * sinT(Math.min(1, t) * 0.25));
    vPole = -0.25;
  }
  return { u: clamp(u, -1, 1), v: clamp(vPole * sgn, -1, 1) };
}

/** Box blur of a field, separable, `rx` columns (wrapping when `wrap`) and `ry` rows - running sums,
 * so the cost does not grow with the radius. Off-map taps are left out (the mean of what is there). */
function blur(src: Float32Array, w: number, h: number, rx: number, ry: number, wrap: boolean): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  if (rx > 0) {
    const r = Math.min(rx, wrap ? (w - 1) >> 1 : w);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      if (wrap) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += src[o + ((k + w) % w)];
        const c = 2 * r + 1;
        for (let x = 0; x < w; x++) {
          tmp[o + x] = s / c;
          s += src[o + ((x + r + 1) % w)] - src[o + ((x - r + w) % w)];
        }
      } else {
        let s = 0;
        let c = 0;
        for (let k = 0; k <= r && k < w; k++) {
          s += src[o + k];
          c++;
        }
        for (let x = 0; x < w; x++) {
          tmp[o + x] = s / c;
          const add = x + r + 1;
          const del = x - r;
          if (add < w) {
            s += src[o + add];
            c++;
          }
          if (del >= 0) {
            s -= src[o + del];
            c--;
          }
        }
      }
    }
  } else tmp.set(src);
  if (ry > 0) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = 0; k <= ry && k < h; k++) {
        s += tmp[k * w + x];
        c++;
      }
      for (let y = 0; y < h; y++) {
        out[y * w + x] = s / c;
        const add = y + ry + 1;
        const del = y - ry;
        if (add < h) {
          s += tmp[add * w + x];
          c++;
        }
        if (del >= 0) {
          s -= tmp[del * w + x];
          c--;
        }
      }
    }
  } else out.set(tmp);
  return out;
}

/** Thin a list of candidate grid px to at most `max`, at least `minGap` px apart, best first. */
function pickSpaced(cands: Array<{ i: number; score: number }>, w: number, minGap: number, max: number, wrap: boolean): number[] {
  cands.sort((a, b) => b.score - a.score || a.i - b.i);
  const out: number[] = [];
  for (const c of cands) {
    if (out.length >= max) break;
    const x = c.i % w;
    const y = (c.i / w) | 0;
    let ok = true;
    for (const j of out) {
      let dx = Math.abs((j % w) - x);
      if (wrap) dx = Math.min(dx, w - dx);
      const dy = ((j / w) | 0) - y;
      if (dx * dx + dy * dy < minGap * minGap) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(c.i);
  }
  return out;
}

/** Bilinear read of a coarse nw x nh field at a W x H grid px (wrapping in x on a globe). */
export function coarseSampler(f: Float32Array, nw: number, nh: number, W: number, H: number, wrap: boolean): (x: number, y: number) => number {
  const sx = nw / W;
  const sy = nh / H;
  return (x, y) => {
    let fx = (x + 0.5) * sx - 0.5;
    let fy = (y + 0.5) * sy - 0.5;
    if (fy < 0) fy = 0;
    else if (fy > nh - 1) fy = nh - 1;
    let x0: number;
    let x1: number;
    if (wrap) {
      if (fx < 0) fx += nw;
      x0 = Math.floor(fx);
      if (x0 >= nw) x0 -= nw;
      x1 = x0 + 1 >= nw ? 0 : x0 + 1;
    } else {
      if (fx < 0) fx = 0;
      else if (fx > nw - 1) fx = nw - 1;
      x0 = Math.floor(fx);
      x1 = x0 + 1 < nw ? x0 + 1 : x0;
    }
    const y0 = Math.floor(fy);
    const y1 = y0 + 1 < nh ? y0 + 1 : y0;
    const tx = fx - Math.floor(fx);
    const ty = fy - y0;
    const a = f[y0 * nw + x0];
    const b = f[y0 * nw + x1];
    const cc = f[y1 * nw + x0];
    const d = f[y1 * nw + x1];
    return a + (b - a) * tx + (cc - a + (a - b + d - cc) * tx) * ty;
  };
}

// ------------------------------------------------------------------------------ the stage

export function climateStage(inp: ClimateInputs): ClimateResult {
  const { domain, grid, sea, settings, canvas } = inp;
  const W = grid.width;
  const H = grid.height;
  const n = W * H;
  const sphere = domain.projection === 'sphere';
  const wrap = sphere;
  const g: GridGeo = gridGeo(domain, W, H);
  const lat = rowLatitudes(domain, settings, H);
  // cos latitude per row from OUR latitudes (flat maps too: a flat map's area is still even, but
  // a degree of longitude shortens with latitude, which is all this is used for)
  const pxKmRow = new Float64Array(H);
  for (let y = 0; y < H; y++) pxKmRow[y] = g.cellKm * (sphere ? g.cosRow[y] : 1);
  const tilt = settings.tilt;
  const meanC = settings.temperature;
  const rainMul = 1.35 * (settings.rainfall <= 0.5 ? 0.3 + 1.4 * settings.rainfall : 1 + 1.8 * (settings.rainfall - 0.5));
  const seed = settings.seed;
  const pxX = canvas.width / W;
  const pxY = canvas.height / H;

  const land = new Uint8Array(n);
  const elevM = new Float32Array(n);
  const seaMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = grid.h[i] - sea;
    if (v > 0) {
      land[i] = 1;
      elevM[i] = v * HEIGHT_UNIT_M;
    } else seaMask[i] = 1;
  }
  const seaKm = seaDistanceKm(g, seaMask);

  // ---- noise (half resolution, bilinear): wanders the belts so they are not ruler lines
  const nw = Math.max(8, W >> 2);
  const nh = Math.max(4, H >> 2);
  const noise = new Float32Array(nw * nh);
  {
    const p = new Float64Array(3);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++) {
        pixelPoint(domain, nw, nh, x, y, p);
        const zz = sphere ? p[2] : 0.61;
        noise[y * nw + x] = fbm3(p[0] * 3.1 + 1.3, p[1] * 3.1 + 7.7, zz * 3.1 + 2.2, 3, (seed ^ 0x5c1a7e) | 0);
      }
  }
  const noiseAt = coarseSampler(noise, nw, nh, W, H, wrap);

  // ---- winds per row (annual) and per season
  const windU = new Float32Array(H);
  const windV = new Float32Array(H);
  for (let y = 0; y < H; y++) {
    const wnd = windAt(lat[y]);
    windU[y] = wnd.u;
    windV[y] = wnd.v;
  }

  // ---- currents: distance to land east and west along each row (km)
  const LIM = 6000;
  const dE = new Float32Array(n).fill(LIM);
  const dW = new Float32Array(n).fill(LIM);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    const step = pxKmRow[y];
    // eastward distance: scan from east to west
    let carry = LIM;
    for (let lap = 0; lap < (wrap ? 2 : 1); lap++)
      for (let x = W - 1; x >= 0; x--) {
        const i = o + x;
        carry = land[i] ? 0 : Math.min(LIM, carry + step);
        if (lap === (wrap ? 1 : 0) || !wrap) dE[i] = land[i] ? 0 : carry;
      }
    carry = LIM;
    for (let lap = 0; lap < (wrap ? 2 : 1); lap++)
      for (let x = 0; x < W; x++) {
        const i = o + x;
        carry = land[i] ? 0 : Math.min(LIM, carry + step);
        if (lap === (wrap ? 1 : 0) || !wrap) dW[i] = land[i] ? 0 : carry;
      }
  }
  const currU = new Float32Array(n);
  const currV = new Float32Array(n);
  const sstAnom = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    const a = Math.abs(lat[y]);
    const pole = lat[y] < 0 ? -1 : 1;
    // gyre strength by band: subtropical 10..42, subpolar 42..70
    const fSub = a < 10 ? a / 10 : a < 34 ? 1 : a < 46 ? (46 - a) / 12 : 0;
    const fPol = a < 38 ? 0 : a < 50 ? (a - 38) / 12 : a < 66 ? 1 : a < 76 ? (76 - a) / 10 : 0;
    const fEq = a < 12 ? 1 - a / 12 : 0;
    let rowHasLand = false;
    for (let x = 0; x < W && !rowHasLand; x++) if (land[y * W + x]) rowHasLand = true;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (land[i]) continue;
      const west = expNeg(dW[i] / 900); // near the WEST side of the ocean (land to the west)
      const east = expNeg(dE[i] / 900); // near the EAST side of the ocean (land to the east)
      const basin = clamp((dE[i] + dW[i]) / 2500, 0, 1); // narrow seas have weak gyres
      // subtropics: warm poleward on the west side, cold equatorward on the east side
      const sub = fSub * basin * (west * 1.0 - east * 1.15);
      // subpolar: the drift brings warm water to the east side, cold water down the west side
      const pol = fPol * basin * (east * 1.25 - west * 0.9);
      const anom = 6.5 * sub + 6 * pol;
      sstAnom[i] = anom;
      let u = 0;
      let v = 0;
      v += fSub * basin * (west - east) * pole * 0.9; // poleward (west side), equatorward (east side)
      v += fPol * basin * (east - west) * pole * 0.7;
      u += -0.6 * fEq; // equatorial currents run west
      if (!rowHasLand && a > 40) u += 0.8; // a circumpolar current runs east round an open ring
      else u += 0.25 * windU[y] * (1 - fEq);
      currU[i] = clamp(u, -1, 1);
      currV[i] = clamp(v, -1, 1);
    }
  }

  // ---- maritime influence and the carried sea anomaly, swept along the annual wind per row
  const maritime = new Float32Array(n);
  const carryAnom = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    const east = windU[y] >= 0; // the wind blows east: sweep west -> east
    const step = pxKmRow[y];
    const decay = expNeg(step / 750);
    let m = sphere ? 1 : 0.85;
    let an = 0;
    for (let lap = 0; lap < (wrap ? 2 : 1); lap++)
      for (let k = 0; k < W; k++) {
        const x = east ? k : W - 1 - k;
        const i = o + x;
        if (land[i]) {
          m *= decay;
          an *= decay;
        } else {
          m = 1;
          an = sstAnom[i];
        }
        if (lap === (wrap ? 1 : 0) || !wrap) {
          maritime[i] = land[i] ? Math.max(m, expNeg(seaKm[i] / 220)) : 1;
          carryAnom[i] = land[i] ? an : sstAnom[i];
        }
      }
  }
  const maritimeB = blur(maritime, W, H, 1, Math.max(1, Math.round(150 / g.cellKm)), wrap);
  const anomB = blur(carryAnom, W, H, 1, Math.max(1, Math.round(200 / g.cellKm)), wrap);

  // ---- temperatures
  const tJan = new Float32Array(n);
  const tJul = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    const base = seaLevelMeanC(lat[y], tilt, meanC);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (land[i]) {
        const cont = clamp(1 - maritimeB[i], 0, 1);
        const swing = seasonalHalfSwingC(lat[y], tilt, cont);
        const t = base - (6.5 * elevM[i]) / 1000 + 0.75 * anomB[i] * (1 - 0.5 * cont) + 0.6 * noiseAt(x, y);
        let jan = t - swing;
        let jul = t + swing;
        // ice-albedo: deep polar cold keeps its summers cold too
        if (t < -10) {
          const capC = t + 10;
          if (jan > capC) jan = capC;
          if (jul > capC) jul = capC;
        }
        tJan[i] = jan;
        tJul[i] = jul;
      } else {
        const swing = seasonalHalfSwingC(lat[y], tilt, 0) * 0.85;
        const t = base + sstAnom[i];
        // water does not freeze below -2
        tJan[i] = Math.max(-2, t - swing);
        tJul[i] = Math.max(-2, t + swing);
      }
    }
  }

  // ---- monsoon strength: big land in the outer tropics / subtropics
  const landF = new Float32Array(n);
  for (let i = 0; i < n; i++) landF[i] = land[i];
  const rLand = Math.max(1, Math.round(1100 / g.cellKm));
  const landFrac = blur(landF, W, H, Math.max(1, Math.round(rLand / Math.max(0.3, sphere ? 1 : 1))), rLand, wrap);
  const monsoon = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    const a = Math.abs(lat[y]);
    const band = a < 5 ? a / 5 : a < 30 ? 1 : a < 42 ? (42 - a) / 12 : 0;
    if (band <= 0) continue;
    const k = clamp(tilt / 23.5, 0, 2);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!land[i]) continue;
      monsoon[i] = clamp(((landFrac[i] - 0.45) / 0.3) * band * k, 0, 1);
    }
  }

  // ---- rain, per season: sweep moisture along each row's wind
  const pSeason = [new Float32Array(n), new Float32Array(n)];
  for (let s = 0; s < 2; s++) {
    const decl = s === 0 ? -tilt : tilt;
    const shift = 0.3 * decl;
    const raw = new Float32Array(n);
    const T = s === 0 ? tJan : tJul;
    for (let y = 0; y < H; y++) {
      const o = y * W;
      const latS = lat[y] - shift;
      const belt = pw(BELT, Math.abs(latS));
      const u = windAt(latS).u;
      const east = u >= 0;
      const step = pxKmRow[y];
      const loseK = step / 1500;
      const evapK = Math.min(1, step / 700);
      let q = sphere ? qsat(T[o]) * 0.7 : qsat(seaLevelMeanC(lat[y], tilt, meanC)) * 0.6;
      let prevM = 0;
      for (let lap = 0; lap < (wrap ? 2 : 1); lap++)
        for (let k = 0; k < W; k++) {
          const x = east ? k : W - 1 - k;
          const i = o + x;
          const record = lap === (wrap ? 1 : 0) || !wrap;
          if (!land[i]) {
            // cold water: little evaporation and a stable, dry air mass (coastal deserts)
            const cold = sstAnom[i] < 0 ? clamp(1 + sstAnom[i] / 6, 0.2, 1) : 1;
            q += (qsat(T[i]) * cold - q) * evapK;
            if (record) raw[i] = 100 * q * belt * cold;
            prevM = 0;
            continue;
          }
          const dm = elevM[i] - prevM;
          prevM = elevM[i];
          let oro = 0;
          let lee = 1;
          if (dm > 0) oro = Math.min(3, dm / 500);
          else if (dm < 0) lee = 1 / (1 + -dm / 350);
          // cold air holds little water
          const cap = qsat(T[i] - 4);
          if (q > cap * 1.3) q = cap * 1.3 + (q - cap * 1.3) * 0.5;
          const rate = belt * (1 + oro) * lee;
          const loss = Math.min(q * 0.9, q * rate * loseK);
          q -= loss;
          // part of what falls is evaporated again downwind (not in a rain shadow)
          q += loss * (lee < 0.9 ? 0.1 : 0.42);
          if (record) raw[i] = 100 * q * rate * (0.55 + 0.45 * lee);
        }
    }
    // across the wind: blur (meridional transport, and the steps of row-only advection)
    const p = blur(raw, W, H, Math.max(1, Math.round(120 / g.cellKm)), Math.max(1, Math.round(260 / g.cellKm)), wrap);
    // coasts always get some rain from the sea next to them; monsoons: wet summer, dry winter
    const summerNorth = s === 1;
    for (let y = 0; y < H; y++) {
      const north = lat[y] >= 0;
      const summer = north === summerNorth;
      const beltS = pw(BELT, Math.abs(lat[y] - shift));
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!land[i]) {
          pSeason[s][i] = p[i] * rainMul;
          continue;
        }
        const coastQ = qsat(T[i] + 2);
        let v = p[i] + 32 * coastQ * beltS * expNeg(seaKm[i] / 380);
        const m = monsoon[i];
        if (m > 0) {
          if (summer) v += m * 190 * coastQ * expNeg(seaKm[i] / 1300);
          else v *= 1 - 0.75 * m;
        }
        v *= 1 + 0.18 * noiseAt(x, y);
        pSeason[s][i] = Math.max(0, v * rainMul);
      }
    }
  }
  const pJan = pSeason[0];
  const pJul = pSeason[1];

  // ---- rain units for the water stage (annual mm / 1500)
  const rain = new Float32Array(n);
  const evap = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rain[i] = clamp(((pJan[i] + pJul[i]) * 6) / 1500, 0, 2.2);
    evap[i] = clamp((55 * ((tJan[i] + tJul[i]) / 2 + 5)) / 1500, 0.05, 1.4);
  }

  // ---- sea ice
  const seaIce = new Uint8Array(n);
  let seaW = 0;
  let seaSeasonal = 0;
  let seaPerm = 0;
  for (let y = 0; y < H; y++) {
    const rw = sphere ? g.cosRow[y] : 1;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (land[i]) continue;
      seaW += rw;
      const cold = Math.min(tJan[i], tJul[i]);
      const warm = Math.max(tJan[i], tJul[i]);
      // a noisy edge: pack ice does not stop on a line of latitude
      const jit = 2.6 * noiseAt(x, y);
      if (cold + jit > -1.2) continue;
      if (warm + jit < 0.5) {
        seaIce[i] = 2;
        seaPerm += rw;
      } else {
        seaIce[i] = 1;
        seaSeasonal += rw;
      }
    }
  }

  // ---- land ice now and the marks of the last ice age
  const ice = new Uint8Array(n);
  const iceThr = 0 + 5 * settings.iceCaps;
  let landW = 0;
  let iceW = 0;
  let landT = 0;
  let allT = 0;
  let allW = 0;
  const glacierCands: Array<{ i: number; score: number }> = [];
  const capCands: Array<{ i: number; score: number }> = [];
  for (let y = 0; y < H; y++) {
    const rw = sphere ? g.cosRow[y] : 1;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const warm = Math.max(tJan[i], tJul[i]);
      allT += ((tJan[i] + tJul[i]) / 2) * rw;
      allW += rw;
      if (!land[i]) continue;
      landW += rw;
      landT += ((tJan[i] + tJul[i]) / 2) * rw;
      if (warm < iceThr) {
        ice[i] = 1;
        iceW += rw;
        if (elevM[i] > 1800 && Math.abs(lat[y]) < 70) glacierCands.push({ i, score: elevM[i] });
        else capCands.push({ i, score: -warm });
      } else if (warm < iceThr + 6 + 4 * Math.max(0, settings.iceCaps)) ice[i] = 2;
    }
  }

  // ---- tides
  const tide = new Float32Array(n);
  const moonsF = settings.moons <= 0 ? 0.45 : 0.45 + 0.55 * settings.moons;
  const baseRange = 0.9 * moonsF;
  const tideCands: Array<{ i: number; score: number }> = [];
  const RT = Math.max(2, Math.round(160 / g.cellKm));
  const HL = inp.lite ? 0 : H;
  for (let y = 0; y < HL; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (land[i]) continue;
      // coastal sea only
      let coast = false;
      for (let dy = -1; dy <= 1 && !coast; dy++)
        for (let dx = -1; dx <= 1 && !coast; dx++) {
          const yy = y + dy;
          let xx = x + dx;
          if (yy < 0 || yy >= H) continue;
          if (xx < 0 || xx >= W) {
            if (!wrap) continue;
            xx = (xx + W) % W;
          }
          if (land[yy * W + xx]) coast = true;
        }
      if (!coast) continue;
      // enclosure: land share in a ring around; funnel bays sit at 0.5..0.8
      let lc = 0;
      let c = 0;
      for (let dy = -RT; dy <= RT; dy += 2)
        for (let dx = -RT; dx <= RT; dx += 2) {
          const yy = y + dy;
          let xx = x + dx;
          if (yy < 0 || yy >= H) continue;
          if (xx < 0 || xx >= W) {
            if (!wrap) continue;
            xx = (xx + W) % W;
          }
          c++;
          if (land[yy * W + xx]) lc++;
        }
      const enc = c ? lc / c : 0;
      const funnel = enc < 0.42 ? 0 : enc < 0.62 ? (enc - 0.42) / 0.2 : enc < 0.85 ? 1 : Math.max(0, 1 - (enc - 0.85) / 0.1);
      // shallow water amplifies (a shelf), deep water does not
      const depthM = (sea - grid.h[i]) * HEIGHT_UNIT_M;
      const shelf = depthM < 200 ? 1 : depthM < 1500 ? 1 - (depthM - 200) / 1300 : 0;
      const range = baseRange * (1 + 1.2 * enc + 11 * funnel * funnel * shelf);
      tide[i] = r1(range);
      if (funnel > 0.6 && range > 4) tideCands.push({ i, score: range });
    }
  }

  // ---- what the record keeps: points on the canvas
  const pt = (i: number) => {
    const y = (i / W) | 0;
    const x = i - y * W;
    return { x: r1((x + 0.5) * pxX), y: r1((y + 0.5) * pxY) };
  };
  const gap = Math.max(3, Math.round(W / 40));

  const monsoons: ClimateMonsoon[] = [];
  {
    const c: Array<{ i: number; score: number }> = [];
    for (let i = 0; i < n; i += 3) if (monsoon[i] > 0.45) c.push({ i, score: monsoon[i] + 0.01 * landFrac[i] });
    pickSpaced(c, W, Math.max(6, Math.round(W / 10)), 8, wrap).forEach((i, k) => {
      const y = (i / W) | 0;
      monsoons.push({ id: `mo${k}`, ...pt(i), strength: Math.round(monsoon[i] * 100) / 100, wetSeason: lat[y] >= 0 ? 'jul' : 'jan' });
    });
  }
  const currents: ClimateCurrent[] = [];
  {
    const c: Array<{ i: number; score: number }> = [];
    for (let i = 0; i < n; i += 2) if (!land[i] && Math.abs(sstAnom[i]) > 2.5 && Math.min(dE[i], dW[i]) < 600) c.push({ i, score: Math.abs(sstAnom[i]) });
    pickSpaced(c, W, Math.max(6, Math.round(W / 12)), 16, wrap).forEach((i, k) => {
      currents.push({ id: `cu${k}`, ...pt(i), kind: sstAnom[i] > 0 ? 'warm' : 'cold', anomalyC: r1(sstAnom[i]) });
    });
  }
  const fogCoasts: Array<ClimatePt & { id: string }> = [];
  {
    const c: Array<{ i: number; score: number }> = [];
    for (let i = 0; i < n; i++) {
      if (!land[i] || seaKm[i] > g.cellKm * 1.6) continue;
      const pAnn = (pJan[i] + pJul[i]) * 6;
      if (pAnn < 350 && anomB[i] < -1.2) c.push({ i, score: -anomB[i] });
    }
    pickSpaced(c, W, gap * 2, 10, wrap).forEach((i, k) => fogCoasts.push({ id: `fg${k}`, ...pt(i) }));
  }
  const glaciers: ClimateGlacier[] = [];
  pickSpaced(capCands, W, gap * 3, 8, wrap).forEach((i) => glaciers.push({ id: `gl${glaciers.length}`, kind: 'ice-cap', ...pt(i) }));
  pickSpaced(glacierCands, W, gap, 16, wrap).forEach((i) => glaciers.push({ id: `gl${glaciers.length}`, kind: 'glacier', ...pt(i) }));

  const iceMarks: ClimateIceMark[] = [];
  {
    const fj: Array<{ i: number; score: number }> = [];
    const ld: Array<{ i: number; score: number }> = [];
    const uv: Array<{ i: number; score: number }> = [];
    const mo: Array<{ i: number; score: number }> = [];
    for (let y = 1; y < HL - 1; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (ice[i] !== 2) continue;
        const coastal = seaKm[i] <= g.cellKm * 1.6;
        const e = elevM[i];
        // steep coast once under ice = fjords
        if (coastal && e > 350) fj.push({ i, score: e });
        else if (!coastal && e < 450 && e > 30) ld.push({ i, score: 1000 - e + 300 * noiseAt(x, y) });
        else if (!coastal && e > 1200) uv.push({ i, score: e });
        // the old ice's equatorward edge: the moraines
        const eq = lat[y] >= 0 ? i + W : i - W;
        if (eq >= 0 && eq < n && land[eq] && ice[eq] === 0) mo.push({ i, score: 1 + noiseAt(x, y) });
      }
    const add = (list: Array<{ i: number; score: number }>, kind: IceMarkKind, max: number, sp: number) =>
      pickSpaced(list, W, sp, max, wrap).forEach((i) => iceMarks.push({ id: `im${iceMarks.length}`, kind, ...pt(i) }));
    add(fj, 'fjord', 10, gap);
    add(ld, 'lake-district', 6, gap * 2);
    add(uv, 'u-valley', 6, gap * 2);
    add(mo, 'moraine', 8, gap * 2);
  }

  const tides: ClimateTide[] = [];
  pickSpaced(tideCands, W, gap * 2, 8, wrap).forEach((i) => tides.push({ id: `td${tides.length}`, kind: 'funnel-bay', ...pt(i), rangeM: r1(tide[i]) }));
  // tidal islands: tiny land specks (1-3 px) next to a high-tide coast
  {
    const cands: Array<{ i: number; score: number }> = [];
    for (let y = 1; y < HL - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!land[i]) continue;
        let landN = 0;
        let maxTide = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const j = (y + dy) * W + x + dx;
            if (land[j]) landN++;
            else if (tide[j] > maxTide) maxTide = tide[j];
          }
        if (landN > 1 || maxTide < 3) continue;
        // and the mainland is close by (within ~4 px)
        let near = false;
        for (let dy = -4; dy <= 4 && !near; dy++)
          for (let dx = -4; dx <= 4 && !near; dx++) {
            if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) continue;
            const yy = y + dy;
            const xx = x + dx;
            if (yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
            if (land[yy * W + xx] && seaKm[yy * W + xx] > g.cellKm * 1.5) near = true;
          }
        if (near) cands.push({ i, score: maxTide });
      }
    pickSpaced(cands, W, gap, 6, wrap).forEach((i) => {
      let mt = 0;
      const y = (i / W) | 0;
      const x = i - y * W;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) mt = Math.max(mt, tide[(y + dy) * W + x + dx]);
      tides.push({ id: `td${tides.length}`, kind: 'tidal-island', ...pt(i), rangeM: r1(mt) });
    });
  }

  return {
    w: W,
    h: H,
    lat,
    land,
    elevM,
    tJan,
    tJul,
    pJan,
    pJul,
    maritime: maritimeB,
    monsoon,
    windU,
    windV,
    currU,
    currV,
    sstAnom,
    seaIce,
    ice,
    tide,
    rain,
    evap,
    monsoons,
    currents,
    fogCoasts,
    glaciers,
    iceMarks,
    tides,
    meanTempC: r1(allW ? allT / allW : 0),
    landMeanTempC: r1(landW ? landT / landW : 0),
    iceCapPct: r1(landW ? (iceW / landW) * 100 : 0),
    seaIceShare: { seasonalPct: r1(seaW ? (seaSeasonal / seaW) * 100 : 0), permanentPct: r1(seaW ? (seaPerm / seaW) * 100 : 0) },
  };
}
