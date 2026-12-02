/** Plan 12 S1 "exact land %" (P7): the landmass generator only has a water level, a noise
 * threshold, so the same level gives 12 % land on one pattern and 57 % on another. This finds the
 * water level that gives the land share asked for.
 *
 * The height field does not depend on the water level (landmass.ts: land = height > level), so it
 * is computed ONCE per shape (cached) and the level is found by bisection on it - 40 passes of a
 * sum over ~32k heights, well under a millisecond. On a globe the share is of the SURFACE, so each
 * row is weighted by cos(latitude) (equirect rows near the poles cover less ground). The solved
 * level is then used at full size: the generator keeps the 8K map's amplitude at preview size, so
 * the share carries over (landmass.ts `norm`). */
import { cosT } from '../props/math';
import { heightField, normalizeLandmassParams, type LandmassParams, type LandmassProjection } from '../procgen/landmass';

/** Per-row area weights: 1 on a flat map, cos(latitude) on a globe. */
export function rowWeights(gridH: number, projection: LandmassProjection): Float64Array {
  const w = new Float64Array(gridH);
  for (let y = 0; y < gridH; y++) w[y] = projection === 'equirect' ? cosT((0.5 - (y + 0.5) / gridH) * 0.5) : 1;
  return w;
}

/** Area-weighted land share 0..1 of an R8 mask (byte / 255 = how much of a pixel is land). */
export function weightedLandFraction(mask: Uint8Array, gridW: number, gridH: number, projection: LandmassProjection): number {
  const rw = rowWeights(gridH, projection);
  let land = 0;
  let total = 0;
  for (let y = 0; y < gridH; y++) {
    let row = 0;
    for (let x = 0, o = y * gridW; x < gridW; x++) row += mask[o + x];
    land += (row / 255) * rw[y];
    total += gridW * rw[y];
  }
  return total > 0 ? land / total : 0;
}

interface CachedField {
  key: string;
  heights: Float64Array;
  levelOffset: number;
}
let cache: CachedField | null = null;

/** The height field for a shape (everything but the water level), cached for the last shape. */
export function cachedHeights(params: LandmassParams, gridW: number, gridH: number, projection: LandmassProjection): CachedField {
  const p = normalizeLandmassParams(params);
  const key = `${p.pattern}|${p.roughness}|${p.detail}|${p.seed}|${gridW}|${gridH}|${projection}`;
  if (cache?.key === key) return cache;
  const f = heightField({ ...p, waterLevel: 0.5, invert: false }, gridW, gridH, projection);
  cache = { key, heights: f.heights, levelOffset: f.levelOffset };
  return cache;
}

/** Weighted share of heights above `level`. */
function shareAbove(h: Float64Array, gridW: number, rw: Float64Array, level: number, total: number): number {
  let land = 0;
  for (let y = 0, n = rw.length; y < n; y++) {
    let c = 0;
    for (let x = 0, o = y * gridW; x < gridW; x++) if (h[o + x] > level) c++;
    land += c * rw[y];
  }
  return land / total;
}

/** The water level (0..1) whose land share is closest to `target` (0..1). `fraction` = the share
 * that level gives on this grid (it differs from `target` only when the target is out of the
 * pattern's reach at water level 0 or 1). Inverted maps are not solved (the screen never makes one). */
export function solveWaterLevel(params: LandmassParams, target: number, gridW: number, gridH: number, projection: LandmassProjection = 'flat'): { waterLevel: number; fraction: number } {
  const { heights, levelOffset } = cachedHeights(params, gridW, gridH, projection);
  const rw = rowWeights(gridH, projection);
  let total = 0;
  for (let y = 0; y < gridH; y++) total += gridW * rw[y];
  const t = Math.min(1, Math.max(0, target));
  // land share falls as the water level rises.
  let lo = 0;
  let hi = 1;
  const at = (wl: number) => shareAbove(heights, gridW, rw, wl + levelOffset, total);
  if (at(lo) <= t) return { waterLevel: 0, fraction: at(0) };
  if (at(hi) >= t) return { waterLevel: 1, fraction: at(1) };
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) > t) lo = mid;
    else hi = mid;
  }
  const waterLevel = Math.round(((lo + hi) / 2) * 1e5) / 1e5;
  return { waterLevel, fraction: at(waterLevel) };
}
