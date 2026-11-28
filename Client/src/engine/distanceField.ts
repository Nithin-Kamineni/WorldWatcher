/** Signed distance field of a land mask - what the coast shader draws hatching, ripple rings
 * and glow from (Plan/04 §3.5, §4.1: "R16F at 1:4, regenerated after a land edit").
 *
 * Phase 2 moves this onto the GPU (jump flooding). Phase 0 computes it exactly on the CPU in a
 * worker (`distanceField.worker.ts`) with Felzenszwalb & Huttenlocher's linear-time Euclidean
 * distance transform, which doubles as the reference the JFA result will be tested against.
 *
 * Encoding: one byte per texel, 128 = the coastline, larger = further out to sea, smaller =
 * further inland, `FIELD_RANGE_WORLD` world px either side. Bilinear filtering of that byte is
 * smooth enough for rings 30+ px apart; the crisp edge comes from the 1:2 mask, not from here.
 *
 * Pure; `distanceField.test.ts`. */

export const FIELD_RANGE_WORLD = 256;
const INF = 1e20;

/** 1D squared-distance transform of `f` (length n) into `d`. Scratch arrays are passed in so a
 * 2048-row pass allocates nothing per row. */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** Squared Euclidean distance (in texels) from every texel to the nearest texel where
 * `isTarget` holds. Texels with no target anywhere read as a huge number. */
export function squaredDistanceTransform(width: number, height: number, isTarget: (i: number) => boolean): Float64Array {
  const grid = new Float64Array(width * height);
  for (let i = 0; i < grid.length; i++) grid[i] = isTarget(i) ? 0 : INF;
  const n = Math.max(width, height);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x];
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) grid[y * width + x] = d[y];
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) f[x] = grid[row + x];
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) grid[row + x] = d[x];
  }
  return grid;
}

/** Encode a land grid (1 = land) as the signed byte field described above.
 * `worldPerTexel` converts texel distances to world px. */
export function encodeSignedField(land: Uint8Array, width: number, height: number, worldPerTexel: number, out?: Uint8Array): Uint8Array {
  const result = out ?? new Uint8Array(width * height);
  let anyLand = false;
  let anyWater = false;
  for (let i = 0; i < land.length; i++) {
    if (land[i]) anyLand = true;
    else anyWater = true;
    if (anyLand && anyWater) break;
  }
  if (!anyLand) return result.fill(255);
  if (!anyWater) return result.fill(0);
  const toLand = squaredDistanceTransform(width, height, (i) => land[i] !== 0);
  const toWater = squaredDistanceTransform(width, height, (i) => land[i] === 0);
  const unit = 127 / FIELD_RANGE_WORLD;
  for (let i = 0; i < result.length; i++) {
    // Half a texel either side of the boundary, so the coastline sits between texels.
    const sd = land[i] ? -(Math.sqrt(toWater[i]) - 0.5) : Math.sqrt(toLand[i]) - 0.5;
    const v = Math.round(128 + sd * worldPerTexel * unit);
    result[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return result;
}

/** Decode one field byte back to signed world px (positive = sea). */
export function decodeFieldByte(byte: number): number {
  return ((byte - 128) * FIELD_RANGE_WORLD) / 127;
}

/** Downsample sparse 1:2 mask tiles into a whole-map land grid at `factor` mask px per texel
 * (2 -> 1:4 of the world). A texel is land when the mean of its block is past half. Missing
 * tiles are sea. */
export function landGridFromTiles(
  tiles: Map<number, Uint8Array> | ReadonlyMap<number, Uint8Array>,
  tilesX: number,
  tilesY: number,
  tileSize: number,
  factor: number,
  out?: Uint8Array,
): { grid: Uint8Array; width: number; height: number } {
  const width = (tilesX * tileSize) / factor;
  const height = (tilesY * tileSize) / factor;
  const grid = out && out.length === width * height ? out : new Uint8Array(width * height);
  grid.fill(0);
  const per = tileSize / factor;
  const threshold = 128 * factor * factor;
  for (const [key, tile] of tiles) {
    const tx = key % 65536;
    const ty = Math.floor(key / 65536);
    for (let gy = 0; gy < per; gy++) {
      for (let gx = 0; gx < per; gx++) {
        let sum = 0;
        for (let by = 0; by < factor; by++) {
          const row = (gy * factor + by) * tileSize + gx * factor;
          for (let bx = 0; bx < factor; bx++) sum += tile[row + bx];
        }
        if (sum >= threshold) grid[(ty * per + gy) * width + tx * per + gx] = 1;
      }
    }
  }
  return { grid, width, height };
}
