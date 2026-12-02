/** In-world handout maps (F7): the pure post-process that turns a rendered map into "a player's
 * copy" - aged paper, torn edges, only the explored parts, sketchy guessed coasts, room for "here be
 * dragons" and, optionally, an unreliable cartographer's mistakes.
 *
 * Pure: no React / Pixi / DOM. Same rules as the procgen generators - integer-hash value noise only
 * (no Math.random / sin / pow), every pixel computed from its own position, so the output is
 * byte-identical for the same input + options (golden hash in handout.test.ts). Low-frequency
 * fields (warps, the signed distance to the explored edge, paper mottling) live on a coarse node
 * grid and are sampled bilinearly per pixel; stains and foxing are stamped through their bounding
 * boxes. The text of the dragon marks is drawn by the caller (`editor/io/handoutDraw.ts`). */

export interface HandoutOptions {
  /** Integer seed. */
  seed: number;
  /** 0..1 - 0 = a clean copy on paper, 1 = stained, faded, foxed. */
  age: number;
  /** Ragged torn / burnt edges; outside the tear is transparent (alpha 0). */
  torn: boolean;
  /** Hide what the party has not explored (needs `input.explored`). */
  exploredOnly: boolean;
  /** Dashed, wobbly "guessed" coasts in the hidden band beyond the explored edge (needs `input.land`). */
  sketchCoasts: boolean;
  /** Return placements for "here be dragons" in the biggest hidden areas (sea preferred). */
  dragons: boolean;
  /** 0..1 unreliable cartographer: a low-frequency warp of the explored picture (up to ~2.5% of the long edge). */
  mistakes: number;
}

export const DEFAULT_HANDOUT_OPTIONS: HandoutOptions = {
  seed: 1,
  age: 0.6,
  torn: true,
  exploredOnly: true,
  sketchCoasts: true,
  dragons: true,
  mistakes: 0,
};

/** Any resolution; covers the whole image; sampled bilinearly. */
export interface MaskGrid {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface HandoutInput {
  /** The rendered map, straight (non-premultiplied) RGBA. */
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  /** 255 = explored (players may see it), 0 = not. Absent = everything explored. */
  explored?: MaskGrid | null;
  /** 255 = land, 0 = sea. Sketch coasts and the dragons' preference for sea. */
  land?: MaskGrid | null;
}

/** Output px; `size` = suggested text height px; `angle` radians (-0.25..0.25). */
export interface DragonMark {
  x: number;
  y: number;
  size: number;
  angle: number;
}

export interface HandoutResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  dragons: DragonMark[];
}

// ---------------------------------------------------------------------------------------------
// noise

const SALT = {
  grainA: 11,
  grainB: 12,
  grainC: 13,
  fibre: 14,
  mottle: 15,
  edgeA: 21,
  edgeB: 22,
  warpX: 31,
  warpY: 32,
  warpX2: 33,
  warpY2: 34,
  sketchX: 41,
  sketchY: 42,
  sketchX2: 43,
  sketchY2: 44,
  dash: 45,
  stain: 51,
  fox: 52,
  torn: 61,
  rim: 62,
  dragon: 71,
} as const;

function hash3(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(s | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
/** [0, 1). */
const rnd = (x: number, y: number, s: number): number => hash3(x, y, s) / 4294967296;

/** Smooth value noise in [0, 1) at frequency `inv` (1 / period px). */
function vnoise(x: number, y: number, inv: number, s: number): number {
  const fx = x * inv;
  const fy = y * inv;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  let tx = fx - ix;
  let ty = fy - iy;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const a = rnd(ix, iy, s);
  const b = rnd(ix + 1, iy, s);
  const c = rnd(ix, iy + 1, s);
  const d = rnd(ix + 1, iy + 1, s);
  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * ty;
}

/** 1-D value noise in [0, 1). */
function vnoise1(t: number, inv: number, s: number): number {
  const f = t * inv;
  const i = Math.floor(f);
  let u = f - i;
  u = u * u * (3 - 2 * u);
  const a = rnd(i, 0, s);
  return a + (rnd(i + 1, 0, s) - a) * u;
}

function smoothstep(a: number, b: number, x: number): number {
  let t = (x - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** A mask-shaped grid of 0..255 values (a MaskGrid, or a blurred copy as floats). */
interface Grid {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** Bilinear sample of a mask in IMAGE px (0..1). */
function sampleMask(m: Grid, x: number, y: number, sx: number, sy: number): number {
  let u = x * sx - 0.5;
  let v = y * sy - 0.5;
  const mw = m.width;
  const mh = m.height;
  if (u < 0) u = 0;
  else if (u > mw - 1) u = mw - 1;
  if (v < 0) v = 0;
  else if (v > mh - 1) v = mh - 1;
  const iu = u | 0;
  const iv = v | 0;
  const tu = u - iu;
  const tv = v - iv;
  const iu1 = iu + 1 < mw ? iu + 1 : iu;
  const iv1 = iv + 1 < mh ? iv + 1 : iv;
  const d = m.data;
  const r0 = iv * mw;
  const r1 = iv1 * mw;
  const top = d[r0 + iu] + (d[r0 + iu1] - d[r0 + iu]) * tu;
  const bot = d[r1 + iu] + (d[r1 + iu1] - d[r1 + iu]) * tu;
  return (top + (bot - top) * tv) / 255;
}

// ---------------------------------------------------------------------------------------------
// coarse node grid

interface Coarse {
  /** Node spacing in image px. */
  c: number;
  inv: number;
  gw: number;
  gh: number;
}

function coarseGrid(w: number, h: number): Coarse {
  const c = Math.max(2, Math.round(Math.max(w, h) / 256));
  return { c, inv: 1 / c, gw: Math.ceil((w - 1) / c) + 2, gh: Math.ceil((h - 1) / c) + 2 };
}

function fillCoarse(g: Coarse, fn: (x: number, y: number) => number): Float32Array {
  const out = new Float32Array(g.gw * g.gh);
  for (let j = 0; j < g.gh; j++) for (let i = 0; i < g.gw; i++) out[j * g.gw + i] = fn(i * g.c, j * g.c);
  return out;
}

function sampleCoarse(g: Coarse, f: Float32Array, x: number, y: number): number {
  let u = x * g.inv;
  let v = y * g.inv;
  if (u < 0) u = 0;
  else if (u > g.gw - 1.001) u = g.gw - 1.001;
  if (v < 0) v = 0;
  else if (v > g.gh - 1.001) v = g.gh - 1.001;
  const i = u | 0;
  const j = v | 0;
  const tu = u - i;
  const tv = v - j;
  const o = j * g.gw + i;
  const top = f[o] + (f[o + 1] - f[o]) * tu;
  const bot = f[o + g.gw] + (f[o + g.gw + 1] - f[o + g.gw]) * tu;
  return top + (bot - top) * tv;
}

/** Exact squared Euclidean distance transform (Felzenszwalb) of a grid: 0 at features, 1e20 elsewhere. */
function edt2(f: Float64Array, w: number, h: number): void {
  const n = Math.max(w, h);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const tmp = new Float64Array(n);
  const pass = (get: (k: number) => number, set: (k: number, val: number) => void, len: number) => {
    for (let q = 0; q < len; q++) tmp[q] = get(q);
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = (tmp[q] + q * q - (tmp[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (tmp[q] + q * q - (tmp[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const dq = q - v[k];
      d[q] = dq * dq + tmp[v[k]];
    }
    for (let q = 0; q < len; q++) set(q, d[q]);
  };
  for (let x = 0; x < w; x++) pass((y) => f[y * w + x], (y, val) => (f[y * w + x] = val), h);
  for (let y = 0; y < h; y++) pass((x) => f[y * w + x], (x, val) => (f[y * w + x] = val), w);
}

/** Distance (in nodes) from each node to the nearest node where `feature` is true. */
function distanceTo(g: Coarse, feature: (k: number) => boolean): Float64Array {
  const n = g.gw * g.gh;
  const f = new Float64Array(n);
  let any = false;
  for (let k = 0; k < n; k++) {
    const isF = feature(k);
    f[k] = isF ? 0 : 1e20;
    any ||= isF;
  }
  if (!any) return f.fill(Infinity);
  edt2(f, g.gw, g.gh);
  for (let k = 0; k < n; k++) f[k] = Math.sqrt(f[k]);
  return f;
}

// ---------------------------------------------------------------------------------------------
// the process

const INK = [74, 58, 40] as const; // #4a3a28
const STAIN_TINT = [0.8, 0.66, 0.46] as const;
const FOX_TINT = [0.72, 0.5, 0.34] as const;
const BURN = [78, 48, 22] as const;

function paperBase(age: number): [number, number, number] {
  return [242 - 20 * age, 234 - 31 * age, 214 - 49 * age];
}

interface Spot {
  x: number;
  y: number;
  r: number;
  strength: number;
  ring: number;
  salt: number;
}

export function makeHandout(input: HandoutInput, opts: HandoutOptions): HandoutResult {
  const W = input.width | 0;
  const H = input.height | 0;
  if (W < 1 || H < 1) throw new Error(`Bad handout size ${W}x${H}`);
  if (input.rgba.length < W * H * 4) throw new Error(`Expected ${W * H * 4} bytes of RGBA, got ${input.rgba.length}`);
  const seed = Math.trunc(opts.seed) | 0;
  const S = (salt: number) => (Math.imul(seed, 0x2c1b3c6d) ^ Math.imul(salt, 0x297a2d39)) | 0;
  const age = clamp01(opts.age);
  const mistakes = clamp01(opts.mistakes);
  const long = Math.max(W, H);
  const short = Math.min(W, H);
  const sc = long / 2048; // feature scale relative to a 2K handout
  const src = input.rgba;
  const out = new Uint8ClampedArray(W * H * 4);
  const g = coarseGrid(W, H);
  const nNodes = g.gw * g.gh;

  const explored = opts.exploredOnly ? (input.explored ?? null) : null;
  const land: Grid | null = input.land ? blurMask(input.land) : null;
  const ex_sx = explored ? explored.width / W : 0;
  const ex_sy = explored ? explored.height / H : 0;
  const ld_sx = land ? land.width / W : 0;
  const ld_sy = land ? land.height / H : 0;

  // ---- signed distance to the explored edge (px, + = hidden), on the coarse grid
  let sd: Float32Array | null = null;
  let anyHidden = false;
  const nodeHidden = new Uint8Array(nNodes);
  if (explored) {
    for (let j = 0; j < g.gh; j++)
      for (let i = 0; i < g.gw; i++) {
        const hid = sampleMask(explored, Math.min(W - 1, i * g.c), Math.min(H - 1, j * g.c), ex_sx, ex_sy) < 0.5;
        nodeHidden[j * g.gw + i] = hid ? 1 : 0;
        anyHidden ||= hid;
      }
    if (anyHidden) {
      const toExplored = distanceTo(g, (k) => nodeHidden[k] === 0);
      const toHidden = distanceTo(g, (k) => nodeHidden[k] === 1);
      sd = new Float32Array(nNodes);
      const big = long * 4;
      for (let k = 0; k < nNodes; k++) {
        sd[k] = nodeHidden[k]
          ? Math.min(big, (toExplored[k] - 0.5) * g.c)
          : -Math.min(big, (toHidden[k] - 0.5) * g.c);
      }
    }
  }

  // ---- warps (coarse)
  const warpAmp = mistakes * 0.025 * long;
  const warpX = warpAmp > 0 ? fillCoarse(g, (x, y) => ((vnoise(x, y, 2.5 / long, S(SALT.warpX)) - 0.5) * 1.5 + (vnoise(x, y, 6 / long, S(SALT.warpX2)) - 0.5) * 0.6) * warpAmp) : null;
  const warpY = warpAmp > 0 ? fillCoarse(g, (x, y) => ((vnoise(x, y, 2.5 / long, S(SALT.warpY)) - 0.5) * 1.5 + (vnoise(x, y, 6 / long, S(SALT.warpY2)) - 0.5) * 0.6) * warpAmp) : null;
  const doSketch = opts.sketchCoasts && !!sd && !!land;
  const skAmp = 0.016 * long;
  const skAmp2 = 0.0035 * long;
  const sketchX = doSketch ? fillCoarse(g, (x, y) => (vnoise(x, y, 3 / long, S(SALT.sketchX)) - 0.5) * 2 * skAmp + (vnoise(x, y, 22 / long, S(SALT.sketchX2)) - 0.5) * 2 * skAmp2) : null;
  const sketchY = doSketch ? fillCoarse(g, (x, y) => (vnoise(x, y, 3 / long, S(SALT.sketchY)) - 0.5) * 2 * skAmp + (vnoise(x, y, 22 / long, S(SALT.sketchY2)) - 0.5) * 2 * skAmp2) : null;
  const mottle = fillCoarse(g, (x, y) => vnoise(x, y, 4 / long, S(SALT.mottle)) * 0.6 + vnoise(x, y, 11 / long, S(SALT.mottle + 1)) * 0.4);

  // ---- torn edge: inset per row / column
  const tornIns = opts.torn ? tornInsets(W, H, short, long, S) : null;

  // ---- stains and foxing (stamped per pixel through their bounding boxes)
  const stain = new Float32Array(W * H);
  const fox = new Float32Array(W * H);
  if (age > 0.02) {
    const areaK = (W * H) / (2048 * 1448);
    const nStain = Math.round(1 + age * 5 + rnd(1, 0, S(SALT.stain)) * 2 * age);
    const stains: Spot[] = [];
    for (let i = 0; i < nStain; i++) {
      stains.push({
        x: rnd(i, 1, S(SALT.stain)) * W,
        y: rnd(i, 2, S(SALT.stain)) * H,
        r: long * (0.035 + 0.1 * rnd(i, 3, S(SALT.stain))),
        strength: age * (0.14 + 0.16 * rnd(i, 4, S(SALT.stain))),
        ring: 0.6 + 0.8 * rnd(i, 5, S(SALT.stain)),
        salt: S(SALT.stain + 100 + i),
      });
    }
    stampSpots(stain, W, H, stains, true);
    const nFox = Math.round(age * age * 55 * Math.max(0.15, areaK));
    const foxes: Spot[] = [];
    for (let i = 0; i < nFox; i++) {
      // foxing clusters toward the edges of the sheet
      const ex = rnd(i, 1, S(SALT.fox));
      const ey = rnd(i, 2, S(SALT.fox));
      const bx = ex < 0.5 ? ex * ex * 2 : 1 - (1 - ex) * (1 - ex) * 2;
      const by = ey < 0.5 ? ey * ey * 2 : 1 - (1 - ey) * (1 - ey) * 2;
      const pickEdge = rnd(i, 6, S(SALT.fox)) < 0.6;
      foxes.push({
        x: (pickEdge ? bx : ex) * W,
        y: (pickEdge ? by : ey) * H,
        r: long * (0.0018 + 0.0055 * rnd(i, 3, S(SALT.fox)) * rnd(i, 7, S(SALT.fox))),
        strength: 0.35 + 0.5 * rnd(i, 4, S(SALT.fox)),
        ring: 0,
        salt: S(SALT.fox + 100 + i),
      });
    }
    stampSpots(fox, W, H, foxes, false);
  }

  // ---- per pixel
  const base = paperBase(age);
  const grainAmp = 0.045 + 0.04 * age;
  const pG1 = 1 / Math.max(6, 42 * sc);
  const pG2 = 1 / Math.max(2.5, 9 * sc);
  const pG3 = 1 / Math.max(1.2, 2.2 * sc);
  const sepiaMix = age * 0.58;
  const fadeMix = age * 0.2;
  const fw = 0.014 * long; // explored fade width
  const edgeInvA = 1 / (0.03 * long);
  const edgeInvB = 1 / (0.007 * long);
  const band = 0.12 * long; // sketch coast band
  const lineW = Math.max(1.1, 2 * sc);
  const dashInv = 1 / Math.max(4, 11 * sc);
  const ldCell = land ? Math.max(0.75, 0.5 * Math.max(W / land.width, H / land.height)) : 1;
  const vigW = 0.22 * short;
  const vigK = age * 0.26;
  const rimW = Math.max(1.5, 0.0065 * short);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;

      // torn edge distance (or the sheet's own edge)
      let dEdge: number;
      if (tornIns) {
        const a = x - tornIns.l[y];
        const b = W - 1 - x - tornIns.r[y];
        const c = y - tornIns.t[x];
        const d = H - 1 - y - tornIns.b[x];
        dEdge = Math.min(a, b, c, d);
        if (dEdge < -1) {
          out[p] = out[p + 1] = out[p + 2] = out[p + 3] = 0;
          continue;
        }
      } else dEdge = Math.min(x, W - 1 - x, y, H - 1 - y);

      // paper
      const grain = vnoise(x, y, pG1, S(SALT.grainA)) * 0.5 + vnoise(x, y, pG2, S(SALT.grainB)) * 0.3 + vnoise(x, y, pG3, S(SALT.grainC)) * 0.2;
      const fibre = (rnd(x, y, S(SALT.fibre)) - 0.5) * 0.035;
      const mot = sampleCoarse(g, mottle, x, y);
      const tex = 1 + grainAmp * (grain - 0.5) * 2 + fibre + (mot - 0.5) * (0.035 + 0.06 * age);
      const pr = base[0] * tex;
      const pg = base[1] * tex;
      const pb = base[2] * tex;

      // warped lookup (mistakes)
      let qx = x;
      let qy = y;
      if (warpX && warpY) {
        qx = x + sampleCoarse(g, warpX, x, y);
        qy = y + sampleCoarse(g, warpY, x, y);
      }

      // visibility of the explored picture
      let vis = 1;
      let sdv = -Infinity;
      if (sd) {
        sdv = sampleCoarse(g, sd, qx, qy);
        if (sdv > -2 * fw && sdv < 2 * fw) {
          const n = (vnoise(x, y, edgeInvA, S(SALT.edgeA)) - 0.5) * fw * 1.3 + (vnoise(x, y, edgeInvB, S(SALT.edgeB)) - 0.5) * fw * 0.55;
          vis = 1 - smoothstep(-fw * 0.55, fw * 0.55, sdv + n);
        } else vis = sdv <= -2 * fw ? 1 : 0;
      }

      let r: number;
      let gg: number;
      let bb: number;
      if (vis > 0) {
        // the map, toned toward sepia, faded, printed on the paper's texture
        let sr: number;
        let sg: number;
        let sb: number;
        let sa: number;
        if (warpX) {
          const s = sampleRgba(src, W, H, qx, qy);
          sr = s[0];
          sg = s[1];
          sb = s[2];
          sa = s[3];
        } else {
          sr = src[p];
          sg = src[p + 1];
          sb = src[p + 2];
          sa = src[p + 3];
        }
        const al = sa / 255;
        const lum = 0.3 * sr + 0.59 * sg + 0.11 * sb;
        // sepia of the luminance, kept roughly as bright
        const er = Math.min(255, lum * 1.08 + 12);
        const eg = Math.min(255, lum * 0.96 + 4);
        const eb = lum * 0.74;
        let mr = sr + (er - sr) * sepiaMix;
        let mg = sg + (eg - sg) * sepiaMix;
        let mb = sb + (eb - sb) * sepiaMix;
        mr += (base[0] - mr) * fadeMix;
        mg += (base[1] - mg) * fadeMix;
        mb += (base[2] - mb) * fadeMix;
        const mt = 1 + (tex - 1) * 0.7;
        mr = mr * mt * al + pr * (1 - al);
        mg = mg * mt * al + pg * (1 - al);
        mb = mb * mt * al + pb * (1 - al);
        r = pr + (mr - pr) * vis;
        gg = pg + (mg - pg) * vis;
        bb = pb + (mb - pb) * vis;
        if (vis < 1) {
          // ink wash where the known world runs out
          const wash = 4 * vis * (1 - vis) * 0.5;
          r += (INK[0] * 1.6 - r) * wash * 0.5;
          gg += (INK[1] * 1.6 - gg) * wash * 0.5;
          bb += (INK[2] * 1.6 - bb) * wash * 0.5;
        }
      } else {
        r = pr;
        gg = pg;
        bb = pb;
      }

      // guessed coasts in the hidden band
      if (doSketch && sdv > 0 && sdv < band && vis < 0.95) {
        const kx = qx + sampleCoarse(g, sketchX!, x, y);
        const ky = qy + sampleCoarse(g, sketchY!, x, y);
        const l = sampleMask(land!, kx, ky, ld_sx, ld_sy);
        if (l > 0.02 && l < 0.98) {
          const gx = (sampleMask(land!, kx + ldCell, ky, ld_sx, ld_sy) - sampleMask(land!, kx - ldCell, ky, ld_sx, ld_sy)) / (2 * ldCell);
          const gy = (sampleMask(land!, kx, ky + ldCell, ld_sx, ld_sy) - sampleMask(land!, kx, ky - ldCell, ld_sx, ld_sy)) / (2 * ldCell);
          const gm = Math.sqrt(gx * gx + gy * gy);
          if (gm > 1e-4) {
            const dist = Math.abs(l - 0.5) / gm;
            const wob = lineW * (0.75 + 0.5 * vnoise(x, y, dashInv * 0.6, S(SALT.dash + 1)));
            const line = 1 - smoothstep(wob * 0.5, wob * 0.5 + 1, dist);
            if (line > 0) {
              const dash = smoothstep(0.3, 0.38, vnoise(x, y, dashInv, S(SALT.dash)));
              const fade = 1 - smoothstep(band * 0.3, band, sdv);
              const a = line * dash * fade * (1 - vis) * 0.9;
              r += (INK[0] - r) * a;
              gg += (INK[1] - gg) * a;
              bb += (INK[2] - bb) * a;
            }
          }
        }
      }

      // stains, foxing
      const i1 = y * W + x;
      const st = stain[i1];
      if (st > 0) {
        r *= 1 - st * (1 - STAIN_TINT[0]);
        gg *= 1 - st * (1 - STAIN_TINT[1]);
        bb *= 1 - st * (1 - STAIN_TINT[2]);
      }
      const fx = fox[i1];
      if (fx > 0) {
        r *= 1 - fx * (1 - FOX_TINT[0]);
        gg *= 1 - fx * (1 - FOX_TINT[1]);
        bb *= 1 - fx * (1 - FOX_TINT[2]);
      }

      // vignette toward the edge of the sheet
      if (vigK > 0 && dEdge < vigW) {
        const v = (1 - smoothstep(0, vigW, dEdge)) * vigK;
        r *= 1 - v * 0.35;
        gg *= 1 - v * 0.45;
        bb *= 1 - v * 0.62;
      }

      // scorched rim and the tear's alpha
      let alpha = 255;
      if (tornIns) {
        const rw = rimW * (0.55 + 0.9 * vnoise(x, y, 1 / Math.max(4, 14 * sc), S(SALT.rim)));
        if (dEdge < rw) {
          const burn = (1 - smoothstep(-0.5, rw, dEdge)) * 0.85;
          r += (BURN[0] - r) * burn;
          gg += (BURN[1] - gg) * burn;
          bb += (BURN[2] - bb) * burn;
        }
        alpha = Math.round(clamp01(dEdge + 0.5) * 255);
      }

      out[p] = r;
      out[p + 1] = gg;
      out[p + 2] = bb;
      out[p + 3] = alpha;
    }
  }

  const dragons = opts.dragons && sd ? placeDragons(g, nodeHidden, sd, land, W, H, long, tornIns ? 0.05 * short : 0.015 * short, S(SALT.dragon)) : [];
  return { rgba: out, width: W, height: H, dragons };
}

/** A smoothed float copy of a mask (two box passes each way), so a binary land mask gives a smooth
 * contour instead of a staircase when it is sampled bilinearly. */
function blurMask(m: MaskGrid): Grid {
  const w = m.width;
  const h = m.height;
  const r = Math.max(1, Math.round(Math.max(w, h) / 400));
  let a = Float32Array.from(m.data);
  let b = new Float32Array(w * h);
  const norm = 1 / (2 * r + 1);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += a[o + (x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k)];
        b[o + x] = s * norm;
      }
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += b[(y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k) * w + x];
        a[y * w + x] = s * norm;
      }
  }
  return { data: a, width: w, height: h };
}

function sampleRgba(src: Uint8ClampedArray | Uint8Array, W: number, H: number, x: number, y: number): [number, number, number, number] {
  if (x < 0) x = 0;
  else if (x > W - 1) x = W - 1;
  if (y < 0) y = 0;
  else if (y > H - 1) y = H - 1;
  const ix = x | 0;
  const iy = y | 0;
  const tx = x - ix;
  const ty = y - iy;
  const ix1 = ix + 1 < W ? ix + 1 : ix;
  const iy1 = iy + 1 < H ? iy + 1 : iy;
  const a = (iy * W + ix) * 4;
  const b = (iy * W + ix1) * 4;
  const c = (iy1 * W + ix) * 4;
  const d = (iy1 * W + ix1) * 4;
  const o: [number, number, number, number] = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const top = src[a + k] + (src[b + k] - src[a + k]) * tx;
    const bot = src[c + k] + (src[d + k] - src[c + k]) * tx;
    o[k] = top + (bot - top) * ty;
  }
  return o;
}

function stampSpots(field: Float32Array, W: number, H: number, spots: Spot[], tide: boolean): void {
  for (const s of spots) {
    const reach = s.r * 1.25;
    const x0 = Math.max(0, Math.floor(s.x - reach));
    const x1 = Math.min(W - 1, Math.ceil(s.x + reach));
    const y0 = Math.max(0, Math.floor(s.y - reach));
    const y1 = Math.min(H - 1, Math.ceil(s.y + reach));
    const inv = 1 / Math.max(2, s.r * 0.45);
    for (let y = y0; y <= y1; y++) {
      const dy = y - s.y;
      for (let x = x0; x <= x1; x++) {
        const dx = x - s.x;
        const d2 = dx * dx + dy * dy;
        if (d2 > reach * reach) continue;
        const re = s.r * (0.78 + 0.44 * vnoise(x, y, inv, s.salt));
        const t = Math.sqrt(d2) / re;
        if (t >= 1.02) continue;
        let v: number;
        if (tide) {
          // a pale body with a darker tide mark at the rim
          const body = 0.4 * (1 - smoothstep(0.2, 1, t));
          const ringV = smoothstep(0.78, 0.95, t) * (1 - smoothstep(0.96, 1.02, t)) * s.ring;
          v = (body + ringV) * s.strength;
        } else {
          v = (1 - smoothstep(0.15, 1, t)) * s.strength;
        }
        const k = y * W + x;
        field[k] = 1 - (1 - field[k]) * (1 - v);
      }
    }
  }
}

interface TornInsets {
  l: Float32Array;
  r: Float32Array;
  t: Float32Array;
  b: Float32Array;
}

function tornInsets(W: number, H: number, short: number, long: number, S: (salt: number) => number): TornInsets {
  const i0 = 0.026 * short;
  const side = (len: number, salt: number): Float32Array => {
    const a = new Float32Array(len);
    const s = S(SALT.torn + salt * 10);
    const pA = 1 / (0.07 * long);
    const pB = 1 / (0.018 * long);
    const pC = 1 / Math.max(2, 0.0045 * long);
    const pD = 1 / Math.max(1.2, 0.0014 * long);
    // a bite out of one end now and then (a corner torn off)
    const biteAt = rnd(salt, 1, s) < 0.5 ? 0 : len - 1;
    const bite = rnd(salt, 2, s) < 0.45 ? 0.035 * short * (0.6 + rnd(salt, 3, s)) : 0;
    const biteLen = (0.06 + 0.08 * rnd(salt, 4, s)) * long;
    for (let i = 0; i < len; i++) {
      const n = vnoise1(i, pA, s) * 0.45 + vnoise1(i, pB, s + 1) * 0.3 + vnoise1(i, pC, s + 2) * 0.17 + vnoise1(i, pD, s + 3) * 0.08;
      a[i] = i0 * (0.35 + 1.3 * n) + bite * (1 - smoothstep(0, biteLen, Math.abs(i - biteAt)));
    }
    return a;
  };
  return { l: side(H, 1), r: side(H, 2), t: side(W, 3), b: side(W, 4) };
}

function placeDragons(g: Coarse, nodeHidden: Uint8Array, sd: Float32Array, land: Grid | null, W: number, H: number, long: number, margin: number, salt: number): DragonMark[] {
  const n = g.gw * g.gh;
  const nodeIn = (k: number): boolean => {
    const i = k % g.gw;
    const j = (k / g.gw) | 0;
    const x = i * g.c;
    const y = j * g.c;
    return x >= margin && y >= margin && x <= W - 1 - margin && y <= H - 1 - margin;
  };
  const nodeLand = new Uint8Array(n);
  if (land) {
    const sx = land.width / W;
    const sy = land.height / H;
    for (let k = 0; k < n; k++) nodeLand[k] = sampleMask(land, Math.min(W - 1, (k % g.gw) * g.c), Math.min(H - 1, ((k / g.gw) | 0) * g.c), sx, sy) >= 0.5 ? 1 : 0;
  }
  const minSize = long * 0.011;
  const maxSize = long * 0.03;
  const keepOff = 0.01 * long; // clear of the explored fade
  const pick = (wantSea: boolean): DragonMark[] => {
    const ok = (k: number) => nodeHidden[k] === 1 && sd[k] > keepOff && nodeIn(k) && (!wantSea || nodeLand[k] === 0);
    const dist = distanceTo(g, (k) => !ok(k));
    const blocked = new Uint8Array(n);
    const marks: DragonMark[] = [];
    for (let m = 0; m < 3; m++) {
      let best = -1;
      let bestD = 0;
      for (let k = 0; k < n; k++) {
        if (blocked[k] || !ok(k)) continue;
        // ties broken by a hash so equal basins don't always pick the top-left
        const d = dist[k] + rnd(k, m, salt) * 0.01;
        if (d > bestD) {
          bestD = d;
          best = k;
        }
      }
      if (best < 0) break;
      const r = dist[best] * g.c; // inscribed radius, px
      const size = Math.min(maxSize, r * 0.19);
      if (size < minSize) break;
      const bx = (best % g.gw) * g.c;
      const by = ((best / g.gw) | 0) * g.c;
      marks.push({ x: bx, y: by, size: Math.round(size * 10) / 10, angle: Math.round((rnd(best, 7, salt) - 0.5) * 0.4 * 1000) / 1000 });
      // keep the next one well away
      const clear = Math.max(r * 1.2, 0.22 * long) * g.inv;
      const ci = best % g.gw;
      const cj = (best / g.gw) | 0;
      const c2 = clear * clear;
      for (let j = Math.max(0, Math.floor(cj - clear)); j <= Math.min(g.gh - 1, Math.ceil(cj + clear)); j++)
        for (let i = Math.max(0, Math.floor(ci - clear)); i <= Math.min(g.gw - 1, Math.ceil(ci + clear)); i++) {
          const di = i - ci;
          const dj = j - cj;
          if (di * di + dj * dj <= c2) blocked[j * g.gw + i] = 1;
        }
    }
    return marks;
  };
  if (!land) return pick(false);
  const sea = pick(true);
  return sea.length ? sea : pick(false);
}

/** FNV-1a over the pixels, size and dragon marks - for goldens. */
export function handoutHash(r: HandoutResult): string {
  let h = 0x811c9dc5;
  h = Math.imul(h ^ r.width, 0x01000193);
  h = Math.imul(h ^ r.height, 0x01000193);
  const d = r.rgba;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193);
  for (const m of r.dragons) for (const v of [m.x, m.y, Math.round(m.size * 10), Math.round(m.angle * 1000)]) h = Math.imul(h ^ (v | 0), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
