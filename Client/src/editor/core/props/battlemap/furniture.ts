/** Painted built props (Plan/09 Session C, ART-C): a ship's wheel, an anchor, a bar counter and a
 * market stall - the battlemap pieces no house-style art covered.
 *
 * Same rules as the rest of props/: real geometry into the painted fields (height, albedo,
 * coverage), lit by shadePainted; integer-hash noise and the polynomial trig only. Hard-edged
 * shapes are signed distance functions (`sdfSolid`): a bevelled slab is a rounded rectangle with
 * a short rise, a rod or a ring is the same with the bevel at half its width, so every edge gets
 * its lit / shaded rim from the height field. Wood is streaked along its grain with a plank seam
 * every few px (dark map), metal is a dull glossy albedo with rust or patina patches. */
import { clamp01, cosT, fbm, hexToRgb, mixRgb, Rng, sinT, vnoise, type RGB } from '../math';
import { newFields, shadePainted, type PaintedFields } from '../painted';
import { num, palette, sizeOf, type PropImage, type PropParams } from '../types';
import { dome, limb, ovalDome, put, type AlbedoFn } from './organic';

export const WHEEL_PALETTE = { base: '#7a5232', shade: '#2a1a14', highlight: '#d6a874' };
export const ANCHOR_PALETTE = { base: '#5b5f63', shade: '#1c1f26', highlight: '#b9c0c4' };
export const COUNTER_PALETTE = { base: '#86603a', shade: '#2d1c14', highlight: '#dcb27c' };
export const STALL_PALETTE = { base: '#8a6a44', shade: '#2e2018', highlight: '#e6c896' };

// ------------------------------------------------------------------------------ shared shapes

/** Signed distance (px, negative inside). */
type Sdf = (x: number, y: number) => number;

/** A solid from a signed distance: coverage from the distance (exact AA edge), height = z0 + a
 * rounded bevel `rise` tall reached `bevel` px inside the edge. Written "on top" by height. */
function sdfSolid(f: PaintedFields, bx0: number, by0: number, bx1: number, by1: number, sd: Sdf, z0: number, rise: number, bevel: number, col: AlbedoFn, always = false): void {
  const S = f.size;
  const x0 = Math.max(0, Math.floor(bx0) - 1);
  const y0 = Math.max(0, Math.floor(by0) - 1);
  const x1 = Math.min(S - 1, Math.ceil(bx1) + 1);
  const y1 = Math.min(S - 1, Math.ceil(by1) + 1);
  const bv = Math.max(0.5, bevel);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const d = -sd(x + 0.5, y + 0.5);
      const c = d + 0.5;
      if (c <= 0) continue;
      const q = d <= 0 ? 0 : d >= bv ? 1 : d / bv;
      const h = z0 + rise * Math.sqrt(1 - (1 - q) * (1 - q));
      put(f, y * S + x, h, c > 1 ? 1 : c, x, y, 1 - q, col, always);
    }
}

/** Rounded rectangle centred at (cx, cy), long axis (ux, uy), half sizes hx / hy, corner rc. */
function roundRect(cx: number, cy: number, ux: number, uy: number, hx: number, hy: number, rc: number): Sdf {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const a = Math.abs(dx * ux + dy * uy) - (hx - rc);
    const b = Math.abs(-dx * uy + dy * ux) - (hy - rc);
    const ox = a > 0 ? a : 0;
    const oy = b > 0 ? b : 0;
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(a, b), 0) - rc;
  };
}

/** Capsule from (ax, ay) to (bx, by), radius r. */
function capsule(ax: number, ay: number, bx: number, by: number, r: number): Sdf {
  const vx = bx - ax;
  const vy = by - ay;
  const ll = vx * vx + vy * vy || 1;
  return (x, y) => {
    let t = ((x - ax) * vx + (y - ay) * vy) / ll;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = x - ax - vx * t;
    const dy = y - ay - vy * t;
    return Math.sqrt(dx * dx + dy * dy) - r;
  };
}

/** Ring of mid radius R and half width w. */
function ring(cx: number, cy: number, R: number, w: number): Sdf {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return Math.abs(Math.sqrt(dx * dx + dy * dy) - R) - w;
  };
}

/** Simple polygon (flat x, y list), exact distance, even-odd sign. */
function polygon(pts: number[]): Sdf {
  const n = pts.length >> 1;
  return (x, y) => {
    let d = Infinity;
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = pts[i * 2];
      const yi = pts[i * 2 + 1];
      const xj = pts[j * 2];
      const yj = pts[j * 2 + 1];
      const ex = xj - xi;
      const ey = yj - yi;
      const wx = x - xi;
      const wy = y - yi;
      let t = (wx * ex + wy * ey) / (ex * ex + ey * ey || 1);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = wx - ex * t;
      const dy = wy - ey * t;
      const dd = dx * dx + dy * dy;
      if (dd < d) d = dd;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside ? -Math.sqrt(d) : Math.sqrt(d);
  };
}

function disc(cx: number, cy: number, r: number): Sdf {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return Math.sqrt(dx * dx + dy * dy) - r;
  };
}

function darkAt(f: PaintedFields, k: number, v: number): void {
  if (!f.dark) f.dark = new Float32Array(f.size * f.size);
  if (v > f.dark[k]) f.dark[k] = v;
}

function setRgb(f: PaintedFields, k: number, r: number, g: number, b: number): void {
  f.albedo[k * 3] = r;
  f.albedo[k * 3 + 1] = g;
  f.albedo[k * 3 + 2] = b;
}

/** Wood: streaks along (ux, uy), a plank seam every `plank` px across it (0 = one piece), tone
 * per plank, a few knots. `salt` keeps two boards from sharing a grain. */
function wood(f: PaintedFields, base: RGB, ux: number, uy: number, plank: number, u: number, salt: number, ox = 0, oy = 0): AlbedoFn {
  return (k, x, y) => {
    const s = (x - ox) * ux + (y - oy) * uy;
    const t = -(x - ox) * uy + (y - oy) * ux;
    const pi = plank > 0 ? Math.floor(t / plank) : 0;
    const pt = plank > 0 ? t - pi * plank : t;
    const tone = 0.86 + ((((pi + 7) * 2654435761 + salt * 40503) >>> 0) % 1000) / 1000 * 0.24;
    // long streaks: stretched noise, plus a fine line grain
    const g1 = fbm(s * 0.011 / u, (t + pi * 31) * 0.32 / u, 3, salt);
    const g2 = vnoise(s * 0.05 / u, t * 1.3 / u, salt + 17);
    let m = tone * (0.8 + g1 * 0.32 + (g2 - 0.5) * 0.12);
    // knots: rare dark eyes
    const kn = vnoise(s * 0.02 / u, t * 0.09 / u, salt + 3);
    if (kn > 0.86) m *= 1 - (kn - 0.86) * 2.2;
    setRgb(f, k, base[0] * m, base[1] * m, base[2] * m);
    if (plank > 0 && (pt < 1.3 * u || pt > plank - 0.7 * u)) darkAt(f, k, 0.55);
  };
}

/** Wood whose grain runs round a centre (a wheel rim, a barrel top). */
function woodRound(f: PaintedFields, base: RGB, cx: number, cy: number, u: number, salt: number): AlbedoFn {
  return (k, x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.sqrt(dx * dx + dy * dy);
    const g1 = fbm(r * 0.35 / u, (dx + dy) * 0.012 / u, 3, salt);
    const m = 0.82 + g1 * 0.34;
    setRgb(f, k, base[0] * m, base[1] * m, base[2] * m);
  };
}

/** Dull metal: mottled, with rust (warm) or patina patches by `rust`. */
function metal(f: PaintedFields, base: RGB, rust: number, rustCol: RGB, u: number, salt: number, gloss = 0.35): AlbedoFn {
  return (k, x, y) => {
    const n = fbm(x * 0.03 / u, y * 0.03 / u, 3, salt);
    const m = 0.85 + n * 0.3;
    let r = base[0] * m;
    let g = base[1] * m;
    let b = base[2] * m;
    if (rust > 0) {
      const p = fbm(x * 0.045 / u, y * 0.045 / u, 3, salt + 9);
      const t = clamp01((p - (0.62 - rust * 0.2)) * 5) * rust;
      r += (rustCol[0] - r) * t;
      g += (rustCol[1] - g) * t;
      b += (rustCol[2] - b) * t;
      if (f.gloss) f.gloss[k] = gloss * (1 - t);
    } else if (f.gloss) f.gloss[k] = gloss;
    setRgb(f, k, r, g, b);
  };
}

function flat(f: PaintedFields, col: RGB): AlbedoFn {
  return (k) => setRgb(f, k, col[0], col[1], col[2]);
}

function shade(cv: ReturnType<typeof shadePainted>, S: number): PropImage {
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

// ------------------------------------------------------------------------------ ship's wheel

const BRASS: RGB = [176, 136, 58];

/** A ship's wheel seen from above: rim, 6-10 spokes running out into turned handles, a hub with
 * a brass cap. */
export function generateShipWheel(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, WHEEL_PALETTE);
  const rng = new Rng(seed, 0x5e1f);
  const f = newFields(S, true);
  const base = hexToRgb(pal.base);
  const c = S / 2;
  const spokes = Math.round(num(params, 'spokes', [6, 8, 8, 10][rng.int(4)], 4, 12));
  const Rr = S * rng.range(0.28, 0.31); // rim mid radius
  const rw = Rr * rng.range(0.1, 0.12); // rim half width
  const handle = S * 0.44 - Rr - rw; // how far the handles reach past the rim
  const ph = rng.f();
  const tone = rng.range(0.85, 1.12);
  const wb: RGB = [base[0] * tone, base[1] * tone, base[2] * tone];
  const dark: RGB = [wb[0] * 0.72, wb[1] * 0.7, wb[2] * 0.7];
  const brassBand = rng.chance(0.5);
  // spokes + handles first (lowest)
  for (let i = 0; i < spokes; i++) {
    const a = i / spokes + ph;
    const dx = cosT(a);
    const dy = sinT(a);
    const sr = rw * 0.68;
    // spoke: hub to rim, a slim turned rod
    const sx = c + dx * (Rr + rw * 0.5);
    const sy = c + dy * (Rr + rw * 0.5);
    sdfSolid(f, Math.min(c, sx) - sr - 2, Math.min(c, sy) - sr - 2, Math.max(c, sx) + sr + 2, Math.max(c, sy) + sr + 2, capsule(c, c, sx, sy, sr), 4 * u, sr * 1.2, sr, wood(f, wb, dx, dy, 0, u, 21 + i));
    // the handle past the rim: knob - neck - bead - knob profile
    const pts: number[] = [];
    const radii: number[] = [];
    const hz: number[] = [];
    const prof = [0.9, 1.25, 0.75, 1.1, 1.35, 1.0, 0.55];
    for (let j = 0; j < prof.length; j++) {
      const s = Rr + rw * 0.8 + ((handle + rw * 0.2) * j) / (prof.length - 1);
      pts.push(c + dx * s, c + dy * s);
      radii.push(sr * prof[j]);
      hz.push(6 * u);
    }
    limb(f, pts, radii, hz, 1.1, wood(f, dark, dx, dy, 0, u, 41 + i));
  }
  // rim
  const R2 = Rr + rw + 2;
  sdfSolid(f, c - R2, c - R2, c + R2, c + R2, ring(c, c, Rr, rw), 8 * u, rw * 1.1, rw * 0.9, woodRound(f, wb, c, c, u, 7));
  if (brassBand) {
    sdfSolid(f, c - R2, c - R2, c + R2, c + R2, ring(c, c, Rr, rw * 0.28), 8 * u + rw * 1.1, 1.5 * u, rw * 0.28, metal(f, BRASS, 0.25, [70, 110, 90], u, 5, 0.6));
  }
  // studs where the spokes meet the rim
  for (let i = 0; i < spokes; i++) {
    const a = i / spokes + ph;
    dome(f, c + cosT(a) * Rr, c + sinT(a) * Rr, rw * 0.32, 8 * u + rw * 1.1, 0.6, metal(f, BRASS, 0, BRASS, u, 6, 0.7));
  }
  // hub: wooden boss, brass ring, cap
  const hr = Rr * rng.range(0.2, 0.26);
  sdfSolid(f, c - hr - 2, c - hr - 2, c + hr + 2, c + hr + 2, disc(c, c, hr), 6 * u, hr * 0.55, hr * 0.7, woodRound(f, wb, c, c, u, 9));
  sdfSolid(f, c - hr, c - hr, c + hr, c + hr, ring(c, c, hr * 0.62, hr * 0.12), 6 * u + hr * 0.55, 2 * u, hr * 0.12, metal(f, BRASS, 0.2, [70, 110, 90], u, 8, 0.6));
  dome(f, c, c, hr * 0.38, 6 * u + hr * 0.55, 0.55, metal(f, BRASS, 0, BRASS, u, 10, 0.8));
  const cv = shadePainted(f, { palette: pal, relief: 0.8, smoothR: 1, contrast: 1.25, ao: 1, aoR: Math.round(5 * u), selfShadow: 0.5, outline: 0.9, outlineR: Math.max(1, Math.round(2 * u)), shininess: 32, seed, brush: 0.55 });
  return shade(cv, S);
}

// ------------------------------------------------------------------------------ anchor

/** An admiralty anchor lying on the deck: ring, stock, shank, curved arms with spade flukes,
 * often with a few turns of rope from the ring. Drawn upright; the stamp rotates. */
export function generateAnchor(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, ANCHOR_PALETTE);
  const rng = new Rng(seed, 0xa7c4);
  const f = newFields(S, true);
  const base = hexToRgb(pal.base);
  const c = S / 2;
  const L = S * rng.range(0.66, 0.74); // ring top to crown
  const top = c - L * 0.52;
  const crown = top + L;
  const shR = S * rng.range(0.022, 0.028); // shank half width
  const rust = num(params, 'rust', rng.chance(0.6) ? rng.range(0.3, 0.8) : 0.1, 0, 1);
  const iron = metal(f, base, rust, [128, 74, 44], u, 3 + seed, 0.18);
  const woodStock = rng.chance(0.4);
  // rope first, under everything: from the ring, a coil lying beside the shank
  if (rng.chance(0.65)) {
    const side = rng.chance(0.5) ? 1 : -1;
    const ccx = c + side * S * 0.2;
    const ccy = top + L * rng.range(0.3, 0.42);
    const pts: number[] = [c, top];
    const rr: number[] = [6.5 * u];
    const hz: number[] = [3 * u];
    const n = 48;
    const turns = 1.6 + rng.f() * 0.6;
    const a0 = side > 0 ? 0.5 : 0; // start on the shank side
    for (let j = 0; j <= n; j++) {
      const t = j / n;
      const a = a0 + side * t * turns;
      const R = S * (0.11 - 0.055 * t);
      pts.push(ccx + cosT(a) * R, ccy + sinT(a) * R);
      rr.push(6.5 * u);
      hz.push(3 * u + t * 6 * u);
    }
    limb(f, pts, rr, hz, 0.9, ropeFn(f, u, 13));
  }
  // arms: a curve from the crown up and out to each side
  const span = L * rng.range(0.36, 0.42);
  const rise = L * rng.range(0.28, 0.34);
  for (const side of [-1, 1]) {
    const pts: number[] = [];
    const rr: number[] = [];
    const hz: number[] = [];
    const n = 12;
    for (let j = 0; j <= n; j++) {
      const t = j / n;
      // quarter-ellipse from the crown (leaving it level) up to the arm tip (pointing up)
      pts.push(c + side * span * sinT(t * 0.25), crown - rise * (1 - cosT(t * 0.25)));
      rr.push(shR * (1.25 - t * 0.35));
      hz.push(6 * u + shR * 0.4);
    }
    limb(f, pts, rr, hz, 0.9, iron);
    // the fluke: a spade on the arm tip, pointing up and out
    const ex = pts[pts.length - 2];
    const ey = pts[pts.length - 1];
    const px = pts[pts.length - 4];
    const py = pts[pts.length - 3];
    let ax = ex - px;
    let ay = ey - py;
    const al = Math.sqrt(ax * ax + ay * ay) || 1;
    ax /= al;
    ay /= al;
    // spade: a neck on the arm, two barbs, the bill pointing on along the arm
    const fl = L * 0.14;
    const P = (s2: number, p2: number): [number, number] => [ex + ax * s2 * fl - ay * p2 * fl, ey + ay * s2 * fl + ax * p2 * fl];
    const spade = [P(-0.7, 0.16), P(0.0, 0.62), P(0.12, 0.42), P(0.75, 0.0), P(0.12, -0.42), P(0.0, -0.62), P(-0.7, -0.16)].flat();
    sdfSolid(f, ex - fl, ey - fl, ex + fl, ey + fl, polygon(spade), 6 * u + shR * 1.1, 5 * u, fl * 0.32, iron);
  }
  // shank
  limb(f, [c, top + shR * 2, c, crown], [shR, shR * 1.3], [8 * u + shR, 8 * u + shR], 1, iron);
  // crown boss
  dome(f, c, crown, shR * 1.6, 8 * u, 0.7, iron);
  // stock: a crossbar under the ring, ball-ended iron or a squared wooden beam
  const sy = top + L * 0.12;
  const sw = L * rng.range(0.34, 0.42);
  if (woodStock) {
    const wcol = hexToRgb(COUNTER_PALETTE.base);
    sdfSolid(f, c - sw - 4, sy - shR * 2, c + sw + 4, sy + shR * 2, roundRect(c, sy, 1, 0, sw, shR * 1.35, shR * 0.5), 12 * u + shR, 6 * u, 4 * u, wood(f, wcol, 1, 0, 0, u, 31));
    for (const sx of [c - sw * 0.25, c + sw * 0.25]) sdfSolid(f, sx - 6 * u, sy - shR * 2, sx + 6 * u, sy + shR * 2, roundRect(sx, sy, 1, 0, 4 * u, shR * 1.5, 1.5 * u), 12 * u + shR + 6 * u, 1.5 * u, 1.5 * u, iron);
  } else {
    limb(f, [c - sw, sy, c + sw, sy], [shR * 0.75, shR * 0.75], [12 * u + shR, 12 * u + shR], 1, iron);
    for (const sx of [c - sw, c + sw]) dome(f, sx, sy, shR * 1.25, 12 * u + shR * 0.4, 0.85, iron);
  }
  // ring through the eye
  const rR = S * 0.045;
  sdfSolid(f, c - rR * 1.4, top - rR * 1.4, c + rR * 1.4, top + rR * 1.4, ring(c, top, rR, shR * 0.5), 10 * u, shR * 0.7, shR * 0.5, iron);
  dome(f, c, top + rR, shR * 1.1, 10 * u + shR * 0.5, 0.8, iron);
  const cv = shadePainted(f, { palette: pal, relief: 0.9, smoothR: 1, contrast: 1.3, ao: 0.9, aoR: Math.round(5 * u), selfShadow: 0.5, outline: 0.9, outlineR: Math.max(1, Math.round(2 * u)), shininess: 16, seed, brush: 0.35 });
  return shade(cv, S);
}

/** Twisted rope: diagonal strands along the limb. */
function ropeFn(f: PaintedFields, u: number, salt: number): AlbedoFn {
  const base: RGB = [176, 146, 98];
  return (k, x, y, _h, q) => {
    const strand = (x + y) * 0.32 / u;
    const s = strand - Math.floor(strand);
    const m = (0.8 + (s < 0.5 ? s : 1 - s) * 0.5) * (1 - q * 0.25) * (0.94 + vnoise(x * 0.2, y * 0.2, salt) * 0.12);
    setRgb(f, k, base[0] * m, base[1] * m, base[2] * m);
    if (s < 0.12) darkAt(f, k, 0.3);
  };
}

// ------------------------------------------------------------------------------ bar counter

interface Item {
  x: number;
  y: number;
}

/** Tankard / mug: a short cylinder (flat-topped disc) with a dark drink or foam inside and a
 * handle. */
function mug(f: PaintedFields, x: number, y: number, r: number, z: number, rng: Rng, u: number): void {
  const pewter = rng.chance(0.4);
  const body: RGB = pewter ? [150, 152, 150] : [112, 76, 44];
  const ha = rng.f();
  const hx = x + cosT(ha) * r * 1.05;
  const hy = y + sinT(ha) * r * 1.05;
  sdfSolid(f, hx - r, hy - r, hx + r, hy + r, ring(hx, hy, r * 0.42, r * 0.14), z, r * 0.9, r * 0.14, pewter ? metal(f, body, 0, body, u, 2, 0.5) : wood(f, body, 0, 1, 0, u, 61));
  sdfSolid(f, x - r - 1, y - r - 1, x + r + 1, y + r + 1, disc(x, y, r), z, r * 1.2, r * 0.25, pewter ? metal(f, body, 0, body, u, 2, 0.5) : wood(f, body, 0, 1, r * 0.5, u, 62));
  // drink: foam (ale) or a dark surface, recessed
  const foam = rng.chance(0.55);
  const dc: RGB = foam ? [232, 220, 190] : [70, 40, 24];
  sdfSolid(f, x - r, y - r, x + r, y + r, disc(x, y, r * 0.72), z + r * 1.0, 1 * u, 1.5 * u, flat(f, dc), true);
}

function bottle(f: PaintedFields, x: number, y: number, r: number, z: number, rng: Rng): void {
  const cols: RGB[] = [
    [52, 96, 52],
    [92, 54, 30],
    [48, 70, 110],
    [120, 40, 46],
  ];
  const col = rng.pick(cols);
  const glass: AlbedoFn = (k, xx, yy) => {
    setRgb(f, k, col[0], col[1], col[2]);
    if (f.gloss) f.gloss[k] = 0.9;
    void xx;
    void yy;
  };
  dome(f, x, y, r, z, 0.9, glass);
  // neck + cork from straight above
  dome(f, x, y, r * 0.42, z + r * 0.9, 0.8, glass);
  dome(f, x, y, r * 0.26, z + r * 1.25, 0.6, flat(f, [150, 112, 70]));
}

function plate(f: PaintedFields, x: number, y: number, r: number, z: number, rng: Rng, u: number): void {
  const col: RGB = rng.chance(0.5) ? [210, 200, 180] : [130, 96, 62];
  sdfSolid(f, x - r - 1, y - r - 1, x + r + 1, y + r + 1, disc(x, y, r), z, 2.5 * u, r * 0.35, flat(f, col));
  // something on it: bread, an apple, cheese
  const what = rng.int(3);
  if (what === 0) ovalDome(f, x, y, r * 0.55, r * 0.35, cosT(rng.f()), sinT(rng.f()), z + 2.5 * u, 0.55, flat(f, [196, 140, 72]));
  else if (what === 1) dome(f, x + r * 0.15, y, r * 0.32, z + 2.5 * u, 0.85, flat(f, [176, 44, 36]));
  else sdfSolid(f, x - r, y - r, x + r, y + r, roundRect(x, y, 1, 0, r * 0.45, r * 0.3, 1.5 * u), z + 2.5 * u, 4 * u, 2.5 * u, flat(f, [228, 190, 90]));
}

function rag(f: PaintedFields, x: number, y: number, r: number, z: number, rng: Rng, u: number): void {
  const a = rng.f();
  const col: RGB = rng.chance(0.5) ? [214, 206, 186] : [170, 150, 120];
  ovalDome(f, x, y, r * 1.3, r * 0.75, cosT(a), sinT(a), z, 0.12, (k, xx, yy) => {
    const n = vnoise(xx * 0.12 / u, yy * 0.12 / u, 71);
    const m = 0.85 + n * 0.25;
    setRgb(f, k, col[0] * m, col[1] * m, col[2] * m);
  });
}

/** A bar counter: a long planked top with a raised rail on the customer side, straight or
 * L-shaped, with tankards, bottles, a plate and a rag on it. Long axis horizontal. */
export function generateBarCounter(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, COUNTER_PALETTE);
  const rng = new Rng(seed, 0xba12);
  const f = newFields(S, true);
  const tone = rng.range(0.82, 1.1);
  const base0 = hexToRgb(pal.base);
  const base: RGB = [base0[0] * tone, base0[1] * tone, base0[2] * tone];
  const rail: RGB = mixRgb(base, [48, 26, 16], 0.62);
  const sq = 115 * u; // one grid square at this size (pxPerSquare in index.ts)
  const L = sq * 4 - 8 * u;
  const D = sq * 0.86;
  const shapeL = num(params, 'lshape', rng.chance(0.4) ? 1 : 0, 0, 1) > 0.5;
  const c = S / 2;
  const cx = c;
  const cy = shapeL ? c - sq * 0.7 : c;
  const zTop = 10 * u;
  const plank = D / Math.round(rng.range(3, 5));
  const parts: Array<{ cx: number; cy: number; hx: number; hy: number; ux: number; uy: number }> = [{ cx, cy, hx: L / 2, hy: D / 2, ux: 1, uy: 0 }];
  if (shapeL) {
    const side = rng.chance(0.5) ? 1 : -1;
    const len = sq * 1.6;
    parts.push({ cx: cx + side * (L / 2 - D / 2), cy: cy + D / 2 + len / 2 - D * 0.1, hx: len / 2 + D * 0.1, hy: D / 2, ux: 0, uy: 1 });
  }
  // the top, then the rail along the customer (front, +y / outer) edge
  parts.forEach((p, i) => {
    const R = Math.max(p.hx, p.hy) + 4;
    sdfSolid(f, p.cx - R, p.cy - R, p.cx + R, p.cy + R, roundRect(p.cx, p.cy, p.ux, p.uy, p.hx, p.hy, 5 * u), 0, zTop, 4 * u, wood(f, base, p.ux, p.uy, plank, u, 11 + i, p.cx, p.cy - p.hy));
  });
  const rw = 7 * u;
  const p0 = parts[0];
  sdfSolid(f, p0.cx - p0.hx, p0.cy + p0.hy - rw * 2 - 2, p0.cx + p0.hx, p0.cy + p0.hy + 2, roundRect(p0.cx, p0.cy + p0.hy - rw, 1, 0, p0.hx, rw, rw * 0.9), zTop, 6 * u, rw * 0.9, wood(f, rail, 1, 0, 0, u, 19));
  if (parts[1]) {
    const p1 = parts[1];
    const ox = p1.cx > cx ? 1 : -1;
    const ex = p1.cx + ox * (p1.hy - rw);
    sdfSolid(f, ex - rw - 2, p1.cy - p1.hx, ex + rw + 2, p1.cy + p1.hx, roundRect(ex, p1.cy + rw, 0, 1, p1.hx - rw, rw, rw * 0.9), zTop, 6 * u, rw * 0.9, wood(f, rail, 0, 1, 0, u, 23));
  }
  // things on the counter, spaced along it
  const zi = zTop + 1;
  const n = Math.round(rng.range(5, 9));
  const used: Item[] = [];
  const clear = (x: number, y: number, r: number) => used.every((q) => (q.x - x) * (q.x - x) + (q.y - y) * (q.y - y) > (r * 2.3) * (r * 2.3));
  for (let i = 0; i < n * 3 && used.length < n; i++) {
    const x = cx - L / 2 + sq * 0.3 + rng.f() * (L - sq * 0.6);
    const y = cy + rng.sym(D * 0.18) - rw * 0.6;
    const what = rng.f();
    const r = what < 0.5 ? 11 * u : what < 0.75 ? 8 * u : what < 0.9 ? 16 * u : 13 * u;
    if (!clear(x, y, r)) continue;
    used.push({ x, y });
    if (what < 0.5) mug(f, x, y, r, zi, rng, u);
    else if (what < 0.75) bottle(f, x, y, r, zi, rng);
    else if (what < 0.9) plate(f, x, y, r, zi, rng, u);
    else rag(f, x, y, r, zi, rng, u);
  }
  // a few coins
  for (let i = 0; i < 3; i++) {
    const x = cx - L / 2 + sq * 0.3 + rng.f() * (L - sq * 0.6);
    const y = cy + rng.sym(D * 0.2);
    if (!clear(x, y, 6 * u)) continue;
    sdfSolid(f, x - 6 * u, y - 6 * u, x + 6 * u, y + 6 * u, disc(x, y, 3.6 * u), zi, 1.2 * u, 1.5 * u, metal(f, [204, 164, 64], 0, BRASS, u, 4, 0.8));
  }
  const cv = shadePainted(f, { palette: pal, relief: 1.05, smoothR: 1, contrast: 1.3, ao: 0.9, aoR: Math.round(5 * u), selfShadow: 0.55, outline: 0.8, outlineR: Math.max(1, Math.round(2 * u)), shininess: 32, seed, brush: 0.3 });
  return shade(cv, S);
}

// ------------------------------------------------------------------------------ market stall

const AWNINGS: Array<[RGB, RGB]> = [
  [[168, 44, 40], [226, 214, 186]],
  [[52, 86, 140], [226, 214, 186]],
  [[64, 110, 58], [222, 196, 92]],
  [[190, 120, 40], [110, 64, 36]],
  [[110, 56, 118], [226, 214, 186]],
  [[34, 34, 40], [210, 172, 60]],
];

type Goods = 'produce' | 'fish' | 'pottery' | 'cloth' | 'bread';
const GOODS: readonly Goods[] = ['produce', 'fish', 'pottery', 'cloth', 'bread'];

/** A market stall from above: a striped canvas awning with a scalloped valance over the back
 * of a trestle table, the goods on the front of the table, corner poles. */
export function generateMarketStall(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, STALL_PALETTE);
  const rng = new Rng(seed, 0x57a1);
  const f = newFields(S, true);
  const c = S / 2;
  const W = S * rng.range(0.78, 0.86);
  const x0 = c - W / 2;
  const x1 = c + W / 2;
  const yBack = c - S * 0.4;
  const yEdge = c + S * rng.range(0.04, 0.1); // awning front (top of the scallops)
  const yFront = c + S * 0.36; // table front
  const [colA, colB] = AWNINGS[rng.int(AWNINGS.length)];
  const goods: Goods = GOODS[seed > 0 ? (seed - 1) % GOODS.length : 0];
  const tbase = hexToRgb(pal.base);
  const zT = 22 * u;
  // trestle table: front part shows past the awning
  const tTop = yEdge - S * 0.08;
  sdfSolid(f, x0, tTop, x1, yFront, roundRect(c, (tTop + yFront) / 2, 1, 0, W / 2 - 6 * u, (yFront - tTop) / 2, 4 * u), 0, zT, 4 * u, wood(f, tbase, 1, 0, 24 * u, u, 29, c, tTop));
  // goods along the table
  const gz = zT + 1;
  const rowY = (yEdge + yFront) / 2 + 4 * u;
  const slots = Math.round(rng.range(3, 5));
  const slotW = (W - 30 * u) / slots;
  for (let i = 0; i < slots; i++) {
    const gx = x0 + 15 * u + slotW * (i + 0.5) + rng.sym(4 * u);
    stallGoods(f, goods, gx, rowY, slotW * 0.42, Math.min(slotW * 0.42, (yFront - yEdge) * 0.42), gz, rng, u);
  }
  // corner poles (the back ones hide under the canvas, the front ones poke through)
  const pr = 7 * u;
  for (const px of [x0 + 8 * u, x1 - 8 * u]) dome(f, px, yEdge + 2 * u, pr, 0, 0.9, wood(f, [96, 66, 40], 0, 1, 0, u, 37));
  // the awning: stripes across x, each a shallow ridge of canvas; it slopes down to the front;
  // the front edge scallops (one scallop per stripe), with a dark seam at each stripe join
  const stripes = Math.round(rng.range(5, 8));
  const sw = W / stripes;
  const zA = 64 * u;
  const slope = 22 * u;
  const scal = 13 * u;
  const yLo = yEdge + scal;
  for (let y = Math.max(0, Math.floor(yBack) - 2); y <= Math.min(S - 1, Math.ceil(yLo) + 2); y++)
    for (let x = Math.max(0, Math.floor(x0) - 2); x <= Math.min(S - 1, Math.ceil(x1) + 2); x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const si = Math.floor((px - x0) / sw);
      const st = (px - x0) / sw - si; // 0..1 across a stripe
      // scallop: a half-ellipse below each stripe
      const e = (st - 0.5) * 2;
      const bottom = yEdge + scal * Math.sqrt(Math.max(0, 1 - e * e));
      const dIn = Math.min(px - x0, x1 - px, py - yBack, bottom - py);
      const cov = dIn + 0.5;
      if (cov <= 0) continue;
      const fy = (py - yBack) / (yLo - yBack);
      const ridge = 1 - e * e;
      // the valance: a flap hanging off the front, below the roof
      const flapTop = yEdge - 10 * u;
      const flap = py > flapTop ? 6 * u : 0;
      // soft folds running front to back, a gentle sag between the poles
      const fold = (fbm(px * 0.05 / u, py * 0.008 / u, 2, 81) - 0.5) * 5 * u;
      const h = zA - slope * fy + ridge * 2.5 * u + fold - flap;
      const k = y * S + x;
      const stripeCol = si % 2 === 0 ? colA : colB;
      put(f, k, h, cov > 1 ? 1 : cov, x, y, 0, (kk) => {
        const n = 0.9 + fbm(px * 0.03 / u, py * 0.006 / u, 2, 83) * 0.18;
        const weave = ((x + y) & 3) === 0 ? 0.97 : 1;
        setRgb(f, kk, stripeCol[0] * n * weave, stripeCol[1] * n * weave, stripeCol[2] * n * weave);
        if (f.gloss) f.gloss[kk] = 0;
      }, true);
      if (st < 0.025 || st > 0.975) darkAt(f, k, 0.3);
      // the seam where the valance hangs from the roof
      if (Math.abs(py - flapTop) < 1.2 * u) darkAt(f, k, 0.45);
    }
  // ties at the front corners
  for (const px of [x0 + 8 * u, x1 - 8 * u]) dome(f, px, yEdge + 4 * u, pr * 1.1, zA - slope + 4 * u, 0.7, wood(f, [96, 66, 40], 0, 1, 0, u, 38));
  const cv = shadePainted(f, { palette: pal, relief: 1.0, smoothR: 2, contrast: 1.3, ao: 0.8, aoR: Math.round(6 * u), selfShadow: 0.6, shadowSteps: Math.round(24 * u), outline: 0.8, outlineR: Math.max(1, Math.round(2 * u)), shininess: 32, seed, brush: 0.35, cliff: 5 * u });
  return shade(cv, S);
}

/** One slot of a stall's goods centred at (x, y), half sizes hx / hy. */
function stallGoods(f: PaintedFields, goods: Goods, x: number, y: number, hx: number, hy: number, z: number, rng: Rng, u: number): void {
  const crateCol: RGB = [150, 110, 66];
  if (goods === 'produce') {
    // a shallow crate heaped with one kind of fruit / veg
    const kinds: RGB[] = [
      [186, 44, 34],
      [222, 140, 40],
      [120, 160, 56],
      [214, 190, 70],
      [110, 52, 96],
    ];
    const col = rng.pick(kinds);
    const big = rng.chance(0.3);
    sdfSolid(f, x - hx - 2, y - hy - 2, x + hx + 2, y + hy + 2, roundRect(x, y, 1, 0, hx, hy, 2 * u), z, 10 * u, 2.5 * u, wood(f, crateCol, 1, 0, hy * 0.66, u, 51));
    const fr = (big ? 11 : 7.5) * u;
    for (let yy = y - hy + fr * 1.3; yy < y + hy - fr * 0.9; yy += fr * 1.55)
      for (let xx = x - hx + fr * 1.3; xx < x + hx - fr * 0.9; xx += fr * 1.6) {
        const t = rng.range(0.82, 1.12);
        const cc: RGB = [col[0] * t, col[1] * t, col[2] * t];
        dome(f, xx + rng.sym(fr * 0.25), yy + rng.sym(fr * 0.25), fr * rng.range(0.85, 1.05), z + 6 * u, 0.85, (k) => {
          setRgb(f, k, cc[0], cc[1], cc[2]);
          if (f.gloss) f.gloss[k] = 0.35;
        });
      }
  } else if (goods === 'fish') {
    // fish laid in a row on a bed of ice / straw
    sdfSolid(f, x - hx - 2, y - hy - 2, x + hx + 2, y + hy + 2, roundRect(x, y, 1, 0, hx, hy, 3 * u), z, 4 * u, 3 * u, flat(f, [200, 214, 216]));
    const n = 3 + rng.int(2);
    for (let i = 0; i < n; i++) {
      const fy = y - hy + ((i + 0.5) / n) * hy * 2;
      const t = rng.range(0.85, 1.1);
      const col: RGB = [120 * t, 132 * t, 140 * t];
      ovalDome(f, x, fy, hx * 0.85, hy / n * 0.8, 1, 0, z + 4 * u, 0.35, (k) => {
        setRgb(f, k, col[0], col[1], col[2]);
        if (f.gloss) f.gloss[k] = 0.8;
      });
      // tail
      limb(f, [x + hx * 0.75, fy, x + hx * 0.98, fy - hy / n * 0.4], [hy / n * 0.3, hy / n * 0.1], [z + 6 * u, z + 5 * u], 0.3, flat(f, [100 * t, 110 * t, 118 * t]));
    }
  } else if (goods === 'pottery') {
    const n = 2 + rng.int(2);
    for (let i = 0; i < n; i++) {
      const px = x - hx + ((i + 0.5) / n) * hx * 2;
      const r = Math.min(hx / n, hy) * rng.range(0.7, 0.9);
      const col: RGB = rng.chance(0.5) ? [168, 92, 56] : [190, 170, 130];
      dome(f, px, y, r, z, 0.8, flat(f, col));
      sdfSolid(f, px - r, y - r, px + r, y + r, disc(px, y, r * 0.38), z + r * 0.7, 0.5 * u, r * 0.1, flat(f, [52, 30, 20]), true);
      sdfSolid(f, px - r, y - r, px + r, y + r, ring(px, y, r * 0.42, r * 0.08), z + r * 0.74, 2 * u, r * 0.08, flat(f, [col[0] * 1.1, col[1] * 1.1, col[2] * 1.1]));
    }
  } else if (goods === 'cloth') {
    // folded bolts of cloth, a stack of colours
    const n = 3 + rng.int(2);
    for (let i = 0; i < n; i++) {
      const by = y - hy + ((i + 0.5) / n) * hy * 2;
      const col = mixRgb([rng.range(60, 220), rng.range(40, 180), rng.range(40, 180)], [200, 180, 150], 0.25);
      sdfSolid(f, x - hx - 2, by - hy, x + hx + 2, by + hy, roundRect(x, by, 1, 0, hx * 0.95, hy / n * 0.9, 3 * u), z + i * 1.5 * u, 8 * u, hy / n * 0.6, (k, xx, yy) => {
        const m = 0.9 + vnoise(xx * 0.3 / u, yy * 0.08 / u, 91) * 0.15;
        setRgb(f, k, col[0] * m, col[1] * m, col[2] * m);
      });
    }
  } else {
    // bread: loaves in a basket
    sdfSolid(f, x - hx - 2, y - hy - 2, x + hx + 2, y + hy + 2, roundRect(x, y, 1, 0, hx, hy, hy * 0.6), z, 9 * u, 3 * u, (k, xx, yy) => {
      const wv = ((Math.floor(xx / (3 * u)) + Math.floor(yy / (3 * u))) & 1) === 0 ? 0.88 : 1.04;
      setRgb(f, k, 168 * wv, 128 * wv, 72 * wv);
    });
    const n = 2 + rng.int(3);
    for (let i = 0; i < n; i++) {
      const lx = x - hx + ((i + 0.5) / n) * hx * 2;
      const t = rng.range(0.85, 1.1);
      ovalDome(f, lx, y + rng.sym(hy * 0.2), hx / n * 0.85, hy * 0.62, 0, 1, z + 6 * u, 0.6, (k, xx, yy) => {
        const sc = vnoise(xx * 0.15 / u, yy * 0.4 / u, 93) > 0.72 ? 1.18 : 1;
        setRgb(f, k, 190 * t * sc, 128 * t * sc, 62 * t * sc);
      });
    }
  }
}
