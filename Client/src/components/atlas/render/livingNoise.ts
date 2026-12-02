/** Plan 12 S9 (F18, "living atlas"): the two seamless tiles the Atlas viewer's living layer
 * drifts over the map in Present mode (render/LivingAtlasLayer.ts). Pure - no Pixi, no DOM - so
 * the bytes are unit-tested and golden-hashed (livingNoise.test.ts).
 *
 * Both tiles are built from PERIODIC gradient noise: the lattice wraps at `period` cells, and every
 * octave's period divides the tile, so column 0 continues column `size - 1` and the tile repeats
 * with no seam. Integer hashes + plain arithmetic only (no Math.random / sin / pow), so a seed
 * gives the same bytes on every machine.
 *
 * - `cloudShadowTile`: soft blobby fbm, domain-warped, thresholded at a quantile so a fixed share
 *   of the tile is covered (CLOUD_COVER) whatever the seed; alpha = shadow density, rgb black.
 * - `waterGlintTile`: thin bright ridges (ridged, warped noise, two octaves that cross) broken into
 *   patches by a low-frequency mask, so it reads as sun on ripples, not a net; rgb near-white. */

/** Share of the cloud tile above the shadow threshold BEFORE the edge blur; after it, ~35% of the
 * tile reads as shadow (alpha > 25, 35-40% over seeds) and about half is clear (alpha 0). */
export const CLOUD_COVER = 0.21;
/** Inside that share, how much is the soft edge: alpha ramps 0 -> 1 between the cover quantile
 * and this one (higher = softer, fewer solid cores). */
const CLOUD_CORE_QUANTILE = 0.8;

/** 32-bit integer hash of a lattice point (lowbias32-style mixing). */
function hash3(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 16 unit gradients, literal constants (cos / sin of k * 22.5 degrees). */
const GX = [1, 0.92388, 0.70711, 0.38268, 0, -0.38268, -0.70711, -0.92388, -1, -0.92388, -0.70711, -0.38268, 0, 0.38268, 0.70711, 0.92388];
const GY = [0, 0.38268, 0.70711, 0.92388, 1, 0.92388, 0.70711, 0.38268, 0, -0.38268, -0.70711, -0.92388, -1, -0.92388, -0.70711, -0.38268];

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const mod = (a: number, p: number): number => ((a % p) + p) % p;

/** Gradient noise at (x, y) in lattice cells, wrapping every `period` cells. About [-0.75, 0.75]. */
export function periodicNoise(x: number, y: number, period: number, seed: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  const x0 = mod(fx, period);
  const y0 = mod(fy, period);
  const x1 = x0 + 1 === period ? 0 : x0 + 1;
  const y1 = y0 + 1 === period ? 0 : y0 + 1;
  const g00 = hash3(x0, y0, seed) & 15;
  const g10 = hash3(x1, y0, seed) & 15;
  const g01 = hash3(x0, y1, seed) & 15;
  const g11 = hash3(x1, y1, seed) & 15;
  const n00 = GX[g00] * tx + GY[g00] * ty;
  const n10 = GX[g10] * (tx - 1) + GY[g10] * ty;
  const n01 = GX[g01] * tx + GY[g01] * (ty - 1);
  const n11 = GX[g11] * (tx - 1) + GY[g11] * (ty - 1);
  const u = fade(tx);
  const v = fade(ty);
  const a = n00 + (n10 - n00) * u;
  const b = n01 + (n11 - n01) * u;
  return a + (b - a) * v;
}

/** fbm over a tile: `u`, `v` in [0, 1) tile units, base period `period` cells, each octave doubles
 * the period (so it still divides the tile) and halves the amplitude. Normalised to about [-1, 1]. */
function fbm(u: number, v: number, period: number, octaves: number, seed: number, gain = 0.5): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let p = period;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise(u * p, v * p, p, seed + o * 1013);
    norm += amp;
    amp *= gain;
    p *= 2;
  }
  return (sum / norm) * 1.6;
}

const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = (t: number): number => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

/** The value below which `q` of `values` lies (a sorted copy, nearest rank). */
function quantile(values: Float64Array, q: number): number {
  const sorted = Float64Array.from(values).sort();
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i];
}

/** Soft cloud shadows: rgb 0, alpha = density. About CLOUD_COVER of the tile is shaded, with wide
 * soft edges and a little internal billow so a cloud is not a flat stencil. */
export function cloudShadowTile(size = 256, seed = 1): Uint8ClampedArray {
  const n = size * size;
  const field = new Float64Array(n);
  const billow = new Float64Array(n);
  const s = seed | 0;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Domain warp (periodic itself, and the noise wraps, so the warped tile still wraps).
      const wu = u + 0.07 * fbm(u, v, 2, 2, s + 7001);
      const wv = v + 0.07 * fbm(u, v, 2, 2, s + 7919);
      const i = y * size + x;
      field[i] = fbm(wu, wv, 3, 4, s, 0.45);
      billow[i] = fbm(u, v, 8, 2, s + 4409);
    }
  }
  const lo = quantile(field, 1 - CLOUD_COVER);
  const hi = quantile(field, CLOUD_CORE_QUANTILE);
  const span = hi - lo || 1;
  const alpha = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = field[i];
    if (f > lo) alpha[i] = smooth((f - lo) / span) * (0.9 + 0.1 * billow[i]);
  }
  // The noise's fine octaves make the threshold edge crisp; a wrapped blur (three box passes ~ a
  // Gaussian) gives the wide penumbra a real cloud shadow has, and wraps, so the seam stays clean.
  wrappedBlur(alpha, size, Math.max(1, Math.round(size / 30)));
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a > 0.02) out[i * 4 + 3] = Math.round(clamp01(a) * 255); // the blur's faint tail -> clear sky
  }
  return out;
}

/** Three passes of a wrapped box blur along x then y, in place. */
function wrappedBlur(a: Float64Array, size: number, r: number): void {
  const line = new Float64Array(size);
  const w = 2 * r + 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let axis = 0; axis < 2; axis++) {
      const step = axis === 0 ? 1 : size;
      for (let k = 0; k < size; k++) {
        const base = axis === 0 ? k * size : k;
        let sum = 0;
        for (let d = -r; d <= r; d++) sum += a[base + mod(d, size) * step];
        for (let j = 0; j < size; j++) {
          line[j] = sum / w;
          sum += a[base + mod(j + r + 1, size) * step] - a[base + mod(j - r, size) * step];
        }
        for (let j = 0; j < size; j++) a[base + j * step] = line[j];
      }
    }
  }
}

/** Sun glints on ripples: thin bright ridges, rgb near-white with a faint blue, alpha = highlight.
 * Two ridged octaves at different periods cross into a caustic net; a low-frequency mask breaks it
 * into patches so most of the tile is quiet. */
export function waterGlintTile(size = 256, seed = 2): Uint8ClampedArray {
  const n = size * size;
  const out = new Uint8ClampedArray(n * 4);
  const s = seed | 0;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const wu = u + 0.035 * fbm(u, v, 4, 2, s + 311);
      const wv = v + 0.035 * fbm(u, v, 4, 2, s + 733);
      const r1 = 1 - Math.abs(fbm(wu, wv, 6, 2, s, 0.45));
      const r2 = 1 - Math.abs(fbm(wv + 0.37, wu + 0.61, 10, 2, s + 97, 0.45));
      // Ridges thinned by repeated squaring (r^8 / r^16) - no pow.
      let a1 = r1 * r1; a1 *= a1; a1 *= a1;
      let a2 = r2 * r2; a2 *= a2; a2 *= a2; a2 *= a2;
      // Brightest where the two nets cross; each alone is faint.
      let g = 0.45 * a1 + 0.35 * a2 + 1.6 * a1 * a2;
      const patch = smooth(0.5 + 0.9 * fbm(u, v, 2, 2, s + 5003));
      g *= 0.15 + 0.85 * patch;
      const a = clamp01((g - 0.06) * 1.35);
      const i = (y * size + x) * 4;
      out[i] = 232;
      out[i + 1] = 243;
      out[i + 2] = 255;
      out[i + 3] = Math.round(a * 255);
    }
  }
  return out;
}

/** FNV-1a over the bytes (the tests' golden hash). */
export function fnv1a(bytes: Uint8ClampedArray | Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
