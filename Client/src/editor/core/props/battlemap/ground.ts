/** Painted ground props (ART5): puddles, blood, floor cracks with debris, leaf litter,
 * mushroom clusters and scattered bones.
 *
 * Puddles and blood are metaball shapes (a sum of r²/d² fields, edge warped by noise) with an
 * exact anti-aliased rim from the field's gradient; cracks are branching random walks; leaves
 * are pointed blades folded along a midrib; mushrooms and bones are domes and limbs. The flat
 * ones (puddle, blood, cracks, litter) must be placed with the layer's drop shadow OFF -
 * `PropDef.shadow = false` in index.ts. */
import { clamp01, cosT, fbm, hexToRgb, mixRgb, noise1p, Rng, sinT, smooth, vnoise, type RGB } from '../math';
import { newFields, shadePainted } from '../painted';
import { PropCanvas, strokeSegment, fillPolygon } from '../raster';
import { num, palette, sizeOf, str, type PropImage, type PropParams } from '../types';
import { dome, limb, ovalDome } from './organic';
import { addRock, ROCK_PALETTE } from './rocks';

// ------------------------------------------------------------------------------ metaballs

interface Ball {
  x: number;
  y: number;
  r: number;
}

/** Metaball field over the canvas (0 far away, 1 on the rim, > 1 inside) with warped edges. */
function ballField(S: number, balls: readonly Ball[], warp: number, warpFreq: number, seed: number): Float32Array {
  const F = new Float32Array(S * S);
  let x0 = S;
  let y0 = S;
  let x1 = 0;
  let y1 = 0;
  for (const b of balls) {
    x0 = Math.min(x0, b.x - b.r * 2.2);
    y0 = Math.min(y0, b.y - b.r * 2.2);
    x1 = Math.max(x1, b.x + b.r * 2.2);
    y1 = Math.max(y1, b.y + b.r * 2.2);
  }
  const ix0 = Math.max(0, Math.floor(x0));
  const iy0 = Math.max(0, Math.floor(y0));
  const ix1 = Math.min(S - 1, Math.ceil(x1));
  const iy1 = Math.min(S - 1, Math.ceil(y1));
  for (let y = iy0; y <= iy1; y++)
    for (let x = ix0; x <= ix1; x++) {
      let s = 0;
      for (const b of balls) {
        const dx = x + 0.5 - b.x;
        const dy = y + 0.5 - b.y;
        s += (b.r * b.r) / (dx * dx + dy * dy + 1);
      }
      if (s < 0.2) continue;
      if (warp > 0) s *= 1 + (fbm(x * warpFreq, y * warpFreq, 3, seed) - 0.5) * warp;
      F[y * S + x] = s;
    }
  return F;
}

/** Anti-aliased coverage of F >= level, from the field's gradient. */
function fieldCoverage(F: Float32Array, S: number, level: number, k: number): number {
  const v = F[k] - level;
  const x = k % S;
  const gx = x > 0 && x < S - 1 ? (F[k + 1] - F[k - 1]) * 0.5 : 0;
  const gy = k >= S && k < S * (S - 1) ? (F[k + S] - F[k - S]) * 0.5 : 0;
  const g = Math.sqrt(gx * gx + gy * gy) + 1e-4;
  return clamp01(0.5 + v / g);
}

// ------------------------------------------------------------------------------ puddle

export const PUDDLE_PALETTE = { base: '#5b6d78', shade: '#26343d', highlight: '#d2e2ea' };

export function generatePuddle(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, PUDDLE_PALETTE);
  const rng = new Rng(seed, 0x9dd1);
  const c = S / 2;
  const balls: Ball[] = [];
  const nb = 3 + rng.int(5);
  const R = S * 0.2;
  for (let i = 0; i < nb; i++) {
    const a = rng.f();
    const d = i === 0 ? 0 : R * rng.range(0.4, 0.95);
    balls.push({ x: c + cosT(a) * d, y: c + sinT(a) * d * 0.8, r: R * rng.range(0.4, 0.75) * (i === 0 ? 1.15 : 1) });
  }
  const F = ballField(S, balls, 0.55, 0.02 / u, seed + 3);
  const base = hexToRgb(pal.base);
  const deep = hexToRgb(pal.shade);
  const hi = hexToRgb(pal.highlight);
  const cv = new PropCanvas(S);
  const wet: RGB = [40, 34, 28];
  for (let y = 1; y < S - 1; y++)
    for (let x = 1; x < S - 1; x++) {
      const k = y * S + x;
      const v = F[k];
      if (v < 0.55) continue;
      // the wet margin: darkened ground just outside the water
      const wetA = smooth(0.55, 1.0, v) * 0.38;
      cv.over(k, wet[0], wet[1], wet[2], wetA);
      const cov = fieldCoverage(F, S, 1, k);
      if (cov <= 0) continue;
      const depth = clamp01((v - 1) * 1.1);
      let col = mixRgb(base, deep, depth);
      // sky reflection: a soft diagonal sheen broken by ripples
      // sky reflection: brighter toward the top-left, broken by long soft ripple streaks
      const diag = clamp01(0.5 - ((x - c) + (y - c)) / (R * 3.2));
      const streak = fbm(x * 0.004 / u + y * 0.004 / u, (y - x) * 0.025 / u, 3, seed + 7);
      const sheen = clamp01(diag * 0.75 + (streak - 0.5) * 0.6) * 0.65;
      col = mixRgb(col, hi, sheen * (0.5 + depth * 0.5));
      // the meniscus: a bright line just inside the lower-right rim, dark on the upper-left
      const gx = F[k + 1] - F[k - 1];
      const gy = F[k + S] - F[k - S];
      const gl = Math.sqrt(gx * gx + gy * gy) + 1e-6;
      const rim = 1 - smooth(0, 0.12, v - 1);
      const facing = (-gx - gy) / (gl * 1.4142); // rim facing down-right
      if (rim > 0) {
        if (facing > 0) col = mixRgb(col, hi, rim * facing * 0.8);
        else col = mixRgb(col, deep, rim * -facing * 0.6);
      }
      const alpha = 0.38 + depth * 0.32 + sheen * 0.2;
      cv.over(k, col[0], col[1], col[2], cov * alpha);
    }
  // a few drifting specks / a leaf or two on the surface
  const specks = Math.round(num(params, 'specks', rng.int(6), 0, 30));
  for (let i = 0; i < specks; i++) {
    const a = rng.f();
    const d = rng.f() * R * 0.8;
    const x = c + cosT(a) * d;
    const y = c + sinT(a) * d;
    const r = rng.range(1, 2.5) * u;
    const t = rng.range(0.8, 1.2);
    for (let yy = Math.floor(y - r - 1); yy <= y + r + 1; yy++)
      for (let xx = Math.floor(x - r - 1); xx <= x + r + 1; xx++) {
        const ex = xx + 0.5 - x;
        const ey = yy + 0.5 - y;
        const dd = Math.sqrt(ex * ex + ey * ey);
        const cc = clamp01(r - dd + 0.5);
        if (cc > 0 && xx >= 0 && yy >= 0 && xx < S && yy < S) cv.over(yy * S + xx, 70 * t, 60 * t, 40 * t, cc * 0.8);
      }
  }
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

// ------------------------------------------------------------------------------ blood

export const BLOOD_PALETTE = { base: '#7a0f10', shade: '#3a0506', highlight: '#e0675a' };

export function generateBlood(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, BLOOD_PALETTE);
  const rng = new Rng(seed, 0xb100);
  const kind = str(params, 'kind', ['pool', 'splatter'] as const, rng.chance(0.5) ? 'pool' : 'splatter');
  const c = S / 2;
  const balls: Ball[] = [];
  const R = S * (kind === 'pool' ? 0.17 : 0.1);
  const nb = kind === 'pool' ? 3 + rng.int(4) : 2 + rng.int(3);
  for (let i = 0; i < nb; i++) {
    const a = rng.f();
    const d = i === 0 ? 0 : R * rng.range(0.4, 1.0);
    balls.push({ x: c + cosT(a) * d, y: c + sinT(a) * d, r: R * rng.range(0.45, 0.8) * (i === 0 ? 1.2 : 1) });
  }
  // the splash: droplets thrown along a few directions, elongated away from the centre, and
  // runs (narrow streaks) that taper out
  const dir = rng.f();
  const throws = kind === 'splatter' ? 26 + rng.int(30) : 8 + rng.int(12);
  const drops: { x: number; y: number; rx: number; ry: number; ux: number; uy: number }[] = [];
  for (let i = 0; i < throws; i++) {
    const a = kind === 'splatter' && rng.chance(0.7) ? dir + rng.gauss(0.18) : rng.f();
    const d = R * rng.range(1.1, kind === 'splatter' ? 3.6 : 2.2);
    const ux = cosT(a);
    const uy = sinT(a);
    const r = rng.range(1.5, 6.5) * u * (1.4 - d / (R * 4));
    const x = c + ux * d;
    const y = c + uy * d;
    if (x < 8 || y < 8 || x > S - 8 || y > S - 8) continue;
    drops.push({ x, y, rx: r * rng.range(1.2, 2.6), ry: r, ux, uy });
    // a run from the pool toward bigger drops
    if (r > 4 * u && rng.chance(0.5)) balls.push({ x: c + ux * d * 0.62, y: c + uy * d * 0.62, r: r * 0.9 });
  }
  const F = ballField(S, balls, 0.35, 0.03 / u, seed + 5);
  // drops become part of the field too (their own little metaballs keep the rims smooth)
  for (const dp of drops) {
    const R2 = dp.rx * 2 + 2;
    for (let y = Math.max(1, Math.floor(dp.y - R2)); y <= Math.min(S - 2, dp.y + R2); y++)
      for (let x = Math.max(1, Math.floor(dp.x - R2)); x <= Math.min(S - 2, dp.x + R2); x++) {
        const dx = x + 0.5 - dp.x;
        const dy = y + 0.5 - dp.y;
        const a = (dx * dp.ux + dy * dp.uy) / dp.rx;
        const b = (-dx * dp.uy + dy * dp.ux) / dp.ry;
        const q = a * a + b * b;
        const k = y * S + x;
        const add = 1 / (q + 0.02) - 0.3;
        if (add > 0) F[k] += add;
      }
  }
  const base = hexToRgb(pal.base);
  const deep = hexToRgb(pal.shade);
  const hi = hexToRgb(pal.highlight);
  const cv = new PropCanvas(S);
  for (let y = 1; y < S - 1; y++)
    for (let x = 1; x < S - 1; x++) {
      const k = y * S + x;
      const v = F[k];
      if (v < 0.6) continue;
      const cov = fieldCoverage(F, S, 1, k);
      if (cov <= 0) continue;
      const depth = clamp01((v - 1) * 0.5);
      // dried, darker rim; wetter, deeper middle
      const rim = 1 - smooth(0, 0.35, v - 1);
      let col = mixRgb(base, deep, depth * 0.6 + rim * 0.45);
      const gx = F[k + 1] - F[k - 1];
      const gy = F[k + S] - F[k - S];
      const gl = Math.sqrt(gx * gx + gy * gy) + 1e-6;
      // the thick edge catches the light on its upper-left inside (a meniscus), gloss streak
      const facing = (gx + gy) / (gl * 1.4142);
      const edgeHi = (1 - smooth(0.05, 0.4, v - 1)) * smooth(0.2, 0.9, facing);
      const gloss = smooth(0.62, 0.8, fbm(x * 0.012 / u, y * 0.012 / u, 3, seed + 9)) * depth;
      col = mixRgb(col, hi, edgeHi * 0.55 + gloss * 0.45);
      const alpha = 0.8 + depth * 0.18;
      cv.over(k, col[0], col[1], col[2], cov * alpha);
    }
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

// ------------------------------------------------------------------------------ cracks + debris

export const CRACK_PALETTE = { base: '#8a8378', shade: '#1a1715', highlight: '#cfc6b4' };

export function generateCracks(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, CRACK_PALETTE);
  const rng = new Rng(seed, 0xc4ac);
  const c = S / 2;
  const dark = hexToRgb(pal.shade);
  const lip = hexToRgb(pal.highlight);
  const base = hexToRgb(pal.base);
  const cv = new PropCanvas(S);
  const crackM = new Float32Array(S * S);
  const lipM = new Float32Array(S * S);
  const impact = rng.chance(0.6);
  // dust: a pale, patchy haze around the damage
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const dx = (x - c) / (S * 0.42);
      const dy = (y - c) / (S * 0.42);
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1) continue;
      const n = fbm(x * 0.02 / u, y * 0.02 / u, 4, seed + 3);
      const a = smooth(0.45, 0.75, n) * (1 - d) * (impact ? 0.42 : 0.25);
      if (a > 0.004) cv.over(y * S + x, base[0] * 1.05, base[1] * 1.03, base[2] * 0.98, a);
    }
  // cracks: branching random walks, width tapering with generation and length
  const walk = (x: number, y: number, a: number, w: number, len: number, gen: number) => {
    let px = x;
    let py = y;
    let ang = a;
    const step = 6 * u;
    const n = Math.max(2, Math.floor(len / step));
    for (let i = 0; i < n; i++) {
      // mostly straight runs with sharp kinks: fractured stone, not a twig
      ang += rng.chance(0.18) ? rng.sym(0.09) : rng.sym(0.015);
      const nx = px + cosT(ang) * step;
      const ny = py + sinT(ang) * step;
      // a stamp must not be cut off at its edge: the crack peters out before the border
      const m = 10 * u;
      if (nx < m || ny < m || nx > S - m || ny > S - m) break;
      const t = i / n;
      const w0 = w * (1 - t * 0.8) * (0.75 + 0.5 * vnoise(i * 0.7, gen, seed + 11));
      const w1 = w * (1 - ((i + 1) / n) * 0.8) * (0.75 + 0.5 * vnoise((i + 1) * 0.7, gen, seed + 11));
      strokeSegment(S, px, py, nx, ny, w0, w1, (xx, yy, cc) => {
        const k = yy * S + xx;
        if (cc > crackM[k]) crackM[k] = cc;
      });
      // the lit far lip: the crack's lower-right wall catches the top-left light
      strokeSegment(S, px + 1.2 * u, py + 1.2 * u, nx + 1.2 * u, ny + 1.2 * u, w0 * 0.9, w1 * 0.9, (xx, yy, cc) => {
        const k = yy * S + xx;
        if (cc > lipM[k]) lipM[k] = cc;
      });
      if (gen < 2 && rng.chance(0.07) && i > 1) walk(nx, ny, ang + rng.sym(0.14) + (rng.chance(0.5) ? 0.08 : -0.08), w0 * 0.65, len * (1 - t) * rng.range(0.4, 0.8), gen + 1);
      px = nx;
      py = ny;
    }
  };
  const arms = Math.round(num(params, 'arms', impact ? 4 + rng.int(4) : 1 + rng.int(2), 1, 10));
  const ph = rng.f();
  for (let i = 0; i < arms; i++) {
    const a = impact ? (i + rng.sym(0.3)) / arms + ph : ph + i * 0.5 + rng.sym(0.05);
    const sx = impact ? c + rng.sym(6 * u) : c - cosT(a) * S * 0.38;
    const sy = impact ? c + rng.sym(6 * u) : c - sinT(a) * S * 0.38;
    walk(sx, sy, a, rng.range(2.4, 3.6) * u, impact ? S * rng.range(0.25, 0.42) : S * 0.76, 0);
  }
  // concentric fracture at the impact: short arcs between the arms
  if (impact) {
    const rings = 1 + rng.int(2);
    for (let r = 0; r < rings; r++) {
      const rad = S * rng.range(0.07, 0.16) * (r + 1);
      const segs = 3 + rng.int(4);
      for (let sgi = 0; sgi < segs; sgi++) {
        const a0 = rng.f();
        const span = rng.range(0.05, 0.12);
        let px = c + cosT(a0) * rad;
        let py = c + sinT(a0) * rad;
        const N = 3;
        for (let j = 1; j <= N; j++) {
          const aa = a0 + (span * j) / N;
          const rr = rad * (1 + rng.sym(0.06));
          const nx = c + cosT(aa) * rr;
          const ny = c + sinT(aa) * rr;
          strokeSegment(S, px, py, nx, ny, 1.4 * u, 1.1 * u, (xx, yy, cc) => {
            const k = yy * S + xx;
            if (cc > crackM[k]) crackM[k] = cc;
          });
          strokeSegment(S, px + u, py + u, nx + u, ny + u, 1.2 * u, 1 * u, (xx, yy, cc) => {
            const k = yy * S + xx;
            if (cc > lipM[k]) lipM[k] = cc;
          });
          px = nx;
          py = ny;
        }
      }
    }
  }
  for (let k = 0; k < S * S; k++) {
    if (lipM[k] > 0) cv.over(k, lip[0], lip[1], lip[2], lipM[k] * 0.45);
    if (crackM[k] > 0) cv.over(k, dark[0], dark[1], dark[2], crackM[k] * 0.92);
  }
  // debris: chips and pebbles knocked loose (shaded like the rocks)
  const f = newFields(S);
  const chips = Math.round(num(params, 'debris', impact ? 10 + rng.int(14) : 3 + rng.int(6), 0, 60));
  for (let i = 0; i < chips; i++) {
    const a = rng.f();
    const d = (impact ? rng.range(0.03, 0.4) : rng.range(0, 0.4)) * S;
    const r = rng.range(3, impact ? 13 : 9) * u;
    const x = c + cosT(a) * d;
    const y = c + sinT(a) * d;
    if (x < r + 4 || y < r + 4 || x > S - r - 4 || y > S - r - 4) continue;
    addRock(f, rng, { cx: x, cy: y, r, elong: rng.range(1, 1.8), rot: rng.f(), tall: rng.range(0.4, 0.7), z0: 0, tone: rng.range(0.85, 1.1), block: rng.chance(0.4) ? 1 : 0 }, base, seed);
  }
  const rocks = shadePainted(f, { palette: { base: pal.base, shade: ROCK_PALETTE.shade, highlight: '#b4ab9c' }, relief: 1.0, contrast: 1.2, ao: 0.8, aoR: 3, outline: 0.6, outlineR: 1, seed, selfShadow: 0.4 });
  cv.drawOver(rocks);
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

// ------------------------------------------------------------------------------ leaf litter

export const LITTER_PALETTE = { base: '#9a5a26', shade: '#4a2a14', highlight: '#e0b45a' };

export function generateLeafLitter(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, LITTER_PALETTE);
  const rng = new Rng(seed, 0x1ea5);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const hi = hexToRgb(pal.highlight);
  const sh = hexToRgb(pal.shade);
  const greenish: RGB = [118, 112, 52];
  const tones: RGB[] = [base, mixRgb(base, hi, 0.55), mixRgb(base, sh, 0.35), mixRgb(base, greenish, 0.6), [base[0] * 1.15, base[1] * 0.8, base[2] * 0.6]];
  const n = Math.round(num(params, 'count', rng.range(55, 95), 5, 200));
  const c = S / 2;
  // two or three drifts so they gather rather than spread evenly
  const drifts: [number, number][] = [];
  for (let i = 0; i < 2 + rng.int(2); i++) drifts.push([c + rng.sym(S * 0.14), c + rng.sym(S * 0.14)]);
  const outline: number[] = [];
  for (let i = 0; i < n; i++) {
    const [dx0, dy0] = drifts[i % drifts.length];
    const a = rng.f();
    const d = Math.abs(rng.gauss(S * 0.34));
    const cx = dx0 + cosT(a) * d;
    const cy = dy0 + sinT(a) * d;
    const L = rng.range(26, 48) * u;
    const W = L * rng.range(0.28, 0.45);
    const rot = rng.f();
    const ux = cosT(rot);
    const uy = sinT(rot);
    if (cx < L + 2 || cy < L + 2 || cx > S - L - 2 || cy > S - L - 2) continue;
    const col = rng.pick(tones);
    const tone = rng.range(0.85, 1.12);
    const curl = rng.sym(0.25);
    const lobed = rng.chance(0.35);
    // outline: a pointed blade (wider toward the stem), optionally lobed like an oak leaf
    outline.length = 0;
    const N = 16;
    for (let side = 0; side < 2; side++) {
      for (let j = 0; j <= N; j++) {
        const t = side === 0 ? j / N : 1 - j / N;
        const s = t * 2 - 1; // -1 stem .. +1 tip
        const prof = (1 - s * s) * (1 + 0.25 * (1 - s));
        const lobe = lobed ? 1 + 0.28 * (vnoise(t * 7, side, seed + i) * 2 - 1) : 1;
        const v = (side === 0 ? 1 : -1) * W * 0.5 * prof * lobe;
        const along = s * L * 0.5;
        const bendV = curl * along * along / L;
        outline.push(cx + ux * along - uy * (v + bendV), cy + uy * along + ux * (v + bendV));
      }
    }
    const fold = rng.range(0.6, 1.4);
    const z0 = i * 0.02;
    fillPolygon(S, outline, (x, y, cc) => {
      const k = y * S + x;
      const px = x + 0.5 - cx;
      const py = y + 0.5 - cy;
      const along = (px * ux + py * uy) / (L * 0.5);
      const across = (-px * uy + py * ux - curl * (along * L * 0.5) * (along * L * 0.5) / L) / (W * 0.5);
      // folded along the midrib: a ridge, so one half is lit, the other shaded
      const h = z0 + (1 - Math.min(1, Math.abs(across))) * 3 * fold * u;
      const a0 = f.alpha[k];
      if (a0 < 0.01 || h >= f.height[k] - 0.5) {
        f.height[k] = a0 < 0.01 ? h : f.height[k] + (h - f.height[k]) * cc;
        const vein = Math.abs(across) < 0.07 && along > -0.95 && along < 0.9 ? 0.72 : 1;
        const sideVein = Math.abs(((Math.abs(across) * 0.6 + along * 0.8) * 5) % 1 - 0.5) < 0.04 ? 0.88 : 1;
        const m = tone * vein * sideVein * (0.9 + 0.2 * vnoise(x * 0.3 / u, y * 0.3 / u, seed + 9));
        const r = col[0] * m;
        const g = col[1] * m;
        const b = col[2] * m;
        if (a0 < 0.01 || cc >= 1) {
          f.albedo[k * 3] = r;
          f.albedo[k * 3 + 1] = g;
          f.albedo[k * 3 + 2] = b;
        } else {
          f.albedo[k * 3] += (r - f.albedo[k * 3]) * cc;
          f.albedo[k * 3 + 1] += (g - f.albedo[k * 3 + 1]) * cc;
          f.albedo[k * 3 + 2] += (b - f.albedo[k * 3 + 2]) * cc;
        }
      }
      f.alpha[k] = a0 + cc - a0 * cc;
    });
    // the stem
    limb(f, [cx - ux * L * 0.5, cy - uy * L * 0.5, cx - ux * L * 0.72, cy - uy * L * 0.72], [1.1 * u, 0.7 * u], [z0 + 2, z0 + 1], 0.3, (k) => {
      f.albedo[k * 3] = col[0] * 0.6;
      f.albedo[k * 3 + 1] = col[1] * 0.55;
      f.albedo[k * 3 + 2] = col[2] * 0.5;
    });
  }
  const cv = shadePainted(f, { palette: pal, relief: 0.9, contrast: 1.3, ao: 0.5, aoR: 3, outline: 0.35, outlineR: 1, seed, selfShadow: 0.5, shadowSteps: 4, cliff: 1.5 });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

// ------------------------------------------------------------------------------ mushrooms

const MUSHROOM_KINDS = ['amanita', 'brown', 'pale', 'glow'] as const;

/** A toadstool cap: a flat-ish crown that rolls over steeply at the rim (1 - q^4), not a ball. */
const capProfile = (q: number): number => 1 - q * q * q * q;

/** Pseudo-angle in [0, 4) (the "diamond angle"): monotonic in the true angle, no atan2. */
function diamondAngle(x: number, y: number): number {
  if (y >= 0) return x >= 0 ? y / (x + y + 1e-9) : 1 - x / (-x + y);
  return x < 0 ? 2 - y / (-x - y) : 3 + x / (x - y + 1e-9);
}

/** A clump of toadstools seen from above: short stems leaning out from one base, each ending
 * in a domed cap with its own painted outline, a paler gill lip peeking out on the shaded side,
 * radial streaks / warts by kind, a few buttons at the foot and (often) a fallen cap lying
 * gills-up. */
export function generateMushrooms(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x5401);
  const kind = str(params, 'kind', MUSHROOM_KINDS, rng.pick(MUSHROOM_KINDS));
  const defs = {
    amanita: { base: '#b4281c', shade: '#3e0c10', highlight: '#f0806a' },
    brown: { base: '#94643a', shade: '#341f12', highlight: '#e8c48e' },
    pale: { base: '#d2c6a8', shade: '#5e5044', highlight: '#fcf6e6' },
    glow: { base: '#33a093', shade: '#132c44', highlight: '#b6fff0' },
  } as const;
  const pal = palette(params, defs[kind]);
  const f = newFields(S);
  const dark = new Float32Array(S * S);
  f.dark = dark;
  const base = hexToRgb(pal.base);
  const hi = hexToRgb(pal.highlight);
  const gill: RGB = kind === 'glow' ? [196, 236, 220] : kind === 'amanita' ? [238, 226, 200] : kind === 'brown' ? [214, 186, 136] : [222, 206, 178];
  const stemCol: RGB = kind === 'glow' ? [170, 210, 196] : kind === 'brown' ? [206, 184, 146] : [228, 216, 192];
  let bx = S / 2 + rng.sym(12 * u);
  let by = S / 2 + rng.sym(12 * u);
  const n = Math.round(num(params, 'count', 3 + rng.int(6), 1, 12));
  type Shroom = { x: number; y: number; r: number; z: number; sx: number; sy: number; tone: number; streak: number };
  const shrooms: Shroom[] = [];
  const a0 = rng.f();
  const lim = S * 0.44;
  for (let i = 0; i < n; i++) {
    const r = (i === 0 ? rng.range(48, 66) : rng.range(18, 44) * (1 - (i / n) * 0.3)) * u;
    // the caps fan out over ~3/4 of a turn, so the clump reads as growing from one foot
    const a = i === 0 ? a0 + 0.3 + rng.sym(0.06) : a0 + (0.6 * (i - 1)) / Math.max(1, n - 2) + rng.sym(0.04);
    let len = i === 0 ? r * rng.range(0.95, 1.15) + 8 * u : r * rng.range(1.15, 1.6) + rng.range(14, 30) * u;
    len = Math.max(0, Math.min(len, lim - r * 1.08));
    const x = bx + cosT(a) * len;
    const y = by + sinT(a) * len;
    shrooms.push({ x, y, r, z: 8 * u + r * 0.75 + (i === 0 ? 10 * u : 0), sx: cosT(a), sy: sinT(a), tone: rng.range(0.9, 1.08), streak: rng.range(0.5, 1) });
  }
  // centre the clump's caps on the stamp (and clamp them inside it)
  {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const m of shrooms) {
      x0 = Math.min(x0, m.x - m.r);
      x1 = Math.max(x1, m.x + m.r);
      y0 = Math.min(y0, m.y - m.r);
      y1 = Math.max(y1, m.y + m.r);
    }
    const dx = S / 2 - (x0 + x1) / 2;
    const dy = S / 2 - (y0 + y1) / 2;
    bx += dx;
    by += dy;
    for (const m of shrooms) {
      m.x += dx;
      m.y += dy;
    }
  }
  // the soil the clump grows from: a low dark patch, ragged
  const soil: RGB = [62, 50, 38];
  dome(f, bx, by, (16 + n * 2) * u, 0, 0.12, (k, x, y) => {
    const m = 0.75 + 0.5 * vnoise((x * 0.35) / u, (y * 0.35) / u, seed + 1);
    f.albedo[k * 3] = soil[0] * m;
    f.albedo[k * 3 + 1] = soil[1] * m;
    f.albedo[k * 3 + 2] = soil[2] * m;
  }, false, 0.18, 0.08 / u, 0x5402);
  // stems: from the base out to under each cap (only the part between base and cap rim shows)
  for (const m of shrooms) {
    const sr = Math.max(4 * u, m.r * 0.28);
    limb(f, [bx + m.sx * 4 * u, by + m.sy * 4 * u, m.x, m.y], [sr * 0.95, sr * 1.08], [6 * u, 7 * u], 0, (k, x, y, _h, q) => {
      const v = 0.9 + 0.1 * vnoise((x * 0.6) / u, (y * 0.6) / u, seed + 3) - q * 0.12;
      f.albedo[k * 3] = stemCol[0] * v;
      f.albedo[k * 3 + 1] = stemCol[1] * v;
      f.albedo[k * 3 + 2] = stemCol[2] * v;
      dark[k] = smooth(0.82, 1, q) * 0.45;
    });
  }
  // buttons: tiny young caps at the foot
  const buttons = rng.int(4) + (n < 4 ? 2 : 0);
  const buttonCaps: Shroom[] = [];
  for (let i = 0; i < buttons; i++) {
    const a = rng.f();
    const d = rng.range(14, 30) * u;
    buttonCaps.push({ x: bx + cosT(a) * d, y: by + sinT(a) * d, r: rng.range(6, 11) * u, z: 6 * u, sx: cosT(a), sy: sinT(a), tone: rng.range(0.85, 1), streak: 0 });
  }
  const all = [...buttonCaps, ...shrooms].sort((p, q) => p.z - q.z);
  for (const m of all) {
    const capFn = (k: number, x: number, y: number, _h: number, q: number): void => {
      const dx = x + 0.5 - m.x;
      const dy = y + 0.5 - m.y;
      let col: RGB = base;
      let v = m.tone * (0.94 + 0.1 * fbm((x * 0.07) / u, (y * 0.07) / u, 2, seed + 5));
      if (kind === 'brown') col = mixRgb(mixRgb(base, [74, 44, 24], 0.55 * (1 - q)), hi, smooth(0.6, 1, q) * 0.45);
      if (kind === 'pale') col = mixRgb(base, [160, 132, 100], (1 - q) * (1 - q) * 0.5);
      if (kind === 'glow') col = mixRgb(base, hi, (1 - q) * 0.45);
      if (kind === 'amanita') col = mixRgb(base, [214, 84, 34], smooth(0.55, 1, q) * 0.45);
      // radial streaks toward the rim
      if (m.streak > 0 && q > 0.3) {
        const p = diamondAngle(dx, dy);
        const st = noise1p(p * 14, 56, seed + 9 + Math.floor(m.x));
        v *= 1 + st * 0.12 * m.streak * smooth(0.3, 0.95, q);
      }
      // the lip: the cap's underside (gills) shows as a pale fringe on the shaded lower-right
      const side = (dx * 0.7071 + dy * 0.7071) / Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const lip = smooth(0.8, 0.95, q) * smooth(-0.25, 0.5, side);
      col = mixRgb(col, gill, lip * 0.85);
      f.albedo[k * 3] = col[0] * v;
      f.albedo[k * 3 + 1] = col[1] * v;
      f.albedo[k * 3 + 2] = col[2] * v;
      // each cap's own painted outline (over whatever it overlaps)
      dark[k] = smooth(0.9, 1, q) * 0.85 + lip * smooth(0.97, 1, q) * 0.2;
    };
    dome(f, m.x, m.y, m.r, m.z, 0.34, capFn, false, 0.025, 0.05 / u, 0x5403, false, capProfile);
    // a dark ring where the gill fringe meets the cap top
    // warts / scales on top
    if (m.r > 14 * u && (kind === 'amanita' || (kind === 'pale' && m.r > 30 * u))) {
      const ns = Math.round((m.r * (kind === 'amanita' ? 0.3 : 0.18)) / u);
      const wcol: RGB = kind === 'amanita' ? [244, 238, 222] : [168, 146, 112];
      for (let s = 0; s < ns; s++) {
        const a = rng.f();
        const d = Math.sqrt(rng.f()) * m.r * 0.78;
        const sx = m.x + cosT(a) * d;
        const sy = m.y + sinT(a) * d;
        const sr = rng.range(2.2, 5.5) * u * (1 - (d / m.r) * 0.45);
        const k0 = Math.floor(sy) * S + Math.floor(sx);
        dome(f, sx, sy, sr, f.height[k0], 0.45, (k) => {
          f.albedo[k * 3] = wcol[0];
          f.albedo[k * 3 + 1] = wcol[1];
          f.albedo[k * 3 + 2] = wcol[2];
          dark[k] *= 0.3;
        }, true);
      }
    }
  }
  // a fallen cap lying gills-up beside the clump
  if (n >= 2 && num(params, 'fallen', rng.chance(0.55) ? 1 : 0, 0, 1) > 0.5) {
    const a = a0 + 0.5 / Math.max(1, n - 1) + rng.sym(0.05);
    const r = rng.range(24, 34) * u;
    const d = Math.min(lim - r * 1.1, shrooms[0].r + r * 1.25 + rng.range(4, 14) * u);
    const fx = bx + cosT(a) * d;
    const fy = by + sinT(a) * d;
    const G = Math.round(rng.range(30, 44));
    dome(f, fx, fy, r, 2 * u, 0.22, (k, x, y, _h, q) => {
      const dx = x + 0.5 - fx;
      const dy = y + 0.5 - fy;
      let col: RGB;
      if (q > 0.86) col = mixRgb(base, gill, 0.2); // the cap's edge
      else {
        const p = diamondAngle(dx, dy) * G;
        const g = p - Math.floor(p);
        const line = smooth(0.25, 0, Math.abs(g - 0.5) - 0.25) * smooth(0.18, 0.4, q);
        col = mixRgb(gill, [120, 96, 70], line * 0.6);
      }
      f.albedo[k * 3] = col[0];
      f.albedo[k * 3 + 1] = col[1];
      f.albedo[k * 3 + 2] = col[2];
      dark[k] = smooth(0.9, 1, q) * 0.8 + smooth(0.86, 0.9, q) * smooth(0.95, 0.9, q) * 0.4;
    }, false, 0.03, 0.08 / u, 0x5404, true);
    // the snapped stem stub in the middle
    dome(f, fx, fy, r * 0.24, 2 * u + r * 0.22, 0.4, (k, _x, _y, _h, q) => {
      f.albedo[k * 3] = stemCol[0] * 0.95;
      f.albedo[k * 3 + 1] = stemCol[1] * 0.92;
      f.albedo[k * 3 + 2] = stemCol[2] * 0.88;
      dark[k] = smooth(0.75, 1, q) * 0.6;
    }, true);
  }
  const cv = shadePainted(f, { palette: pal, relief: 0.8, contrast: 1.3, ao: 0.8, aoR: Math.round(5 * u), outline: 0.7, outlineR: 1, seed, selfShadow: 0.6, brush: 0.3, darkR: 1, darkGain: 1.2 });
  if (kind === 'glow') {
    // a soft bioluminescent halo (baked: the play map has no bloom)
    const halo = new PropCanvas(S);
    for (const cp of shrooms) {
      const R = cp.r * 1.8;
      for (let y = Math.max(0, Math.floor(cp.y - R)); y < Math.min(S, cp.y + R); y++)
        for (let x = Math.max(0, Math.floor(cp.x - R)); x < Math.min(S, cp.x + R); x++) {
          const ex = x - cp.x;
          const ey = y - cp.y;
          const d = Math.sqrt(ex * ex + ey * ey) / R;
          if (d >= 1) continue;
          const a = (1 - d) * (1 - d) * 0.22;
          halo.over(y * S + x, hi[0], hi[1], hi[2], a);
        }
    }
    halo.drawOver(cv);
    return { width: S, height: S, rgba: halo.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
  }
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

// ------------------------------------------------------------------------------ bones

export const BONE_PALETTE = { base: '#d6cbb0', shade: '#6a5c4c', highlight: '#fbf6e8' };

export function generateBones(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, BONE_PALETTE);
  const rng = new Rng(seed, 0xb0e5);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const c = S / 2;
  const boneCol = (tone: number) => (k: number, x: number, y: number) => {
    const m = tone * (0.9 + 0.14 * fbm(x * 0.07 / u, y * 0.07 / u, 2, seed + 3));
    f.albedo[k * 3] = base[0] * m;
    f.albedo[k * 3 + 1] = base[1] * m;
    f.albedo[k * 3 + 2] = base[2] * m * 0.98;
  };
  const longBone = (x: number, y: number, a: number, L: number, w: number, z: number) => {
    const ux = cosT(a);
    const uy = sinT(a);
    const px = -uy;
    const py = ux;
    const tone = rng.range(0.88, 1.06);
    const col = boneCol(tone);
    const ax = x - ux * L * 0.5;
    const ay = y - uy * L * 0.5;
    const bx = x + ux * L * 0.5;
    const by = y + uy * L * 0.5;
    // shaft, slightly waisted
    limb(f, [ax, ay, x, y, bx, by], [w * 0.75, w * 0.58, w * 0.75], [z, z, z], 0.9, col);
    // knobbly ends: two condyles at one end, a head at the other
    dome(f, ax - ux * w * 0.4 + px * w * 0.55, ay - uy * w * 0.4 + py * w * 0.55, w * 0.85, z, 0.7, col);
    dome(f, ax - ux * w * 0.4 - px * w * 0.55, ay - uy * w * 0.4 - py * w * 0.55, w * 0.85, z, 0.7, col);
    dome(f, bx + ux * w * 0.35, by + uy * w * 0.35, w * 1.05, z, 0.7, col);
    dome(f, bx - ux * w * 0.2 + px * w * 0.7, by - uy * w * 0.2 + py * w * 0.7, w * 0.55, z, 0.6, col);
  };
  const rib = (x: number, y: number, a: number, L: number, w: number, z: number, bend: number) => {
    const pts: number[] = [];
    const rr: number[] = [];
    const hz: number[] = [];
    for (let j = 0; j <= 8; j++) {
      const t = j / 8;
      // a parabolic arc: offset across grows with the square of the distance from the middle
      const s = (t - 0.5) * L;
      const off = (bend * s * s * 2) / L;
      pts.push(x + cosT(a) * s - sinT(a) * off, y + sinT(a) * s + cosT(a) * off);
      rr.push(w * (1 - Math.abs(t - 0.3) * 0.6));
      hz.push(z);
    }
    limb(f, pts, rr, hz, 0.8, boneCol(rng.range(0.85, 1.02)));
  };
  const skull = (x: number, y: number, a: number, s: number, z: number) => {
    const ux = cosT(a);
    const uy = sinT(a);
    const col = boneCol(rng.range(0.95, 1.05));
    // cranium (back) and the face (front, lower)
    ovalDome(f, x - ux * s * 0.15, y - uy * s * 0.15, s * 0.62, s * 0.5, ux, uy, z, 0.85, col);
    ovalDome(f, x + ux * s * 0.42, y + uy * s * 0.42, s * 0.32, s * 0.36, ux, uy, z, 0.6, col);
    // eye sockets, nasal cavity, teeth (seen from above and a little in front)
    const sock: RGB = [44, 36, 30];
    const holes: [number, number, number, number][] = [
      [0.42, 0.2, 0.13, 0.11],
      [0.42, -0.2, 0.13, 0.11],
      [0.66, 0, 0.06, 0.05],
    ];
    for (const [fa, fb, rx, ry] of holes) {
      const hx = x + ux * s * fa - uy * s * fb;
      const hy = y + uy * s * fa + ux * s * fb;
      ovalDome(f, hx, hy, rx * s, ry * s, ux, uy, z + s * 0.1, -0.4, (k) => {
        f.albedo[k * 3] = sock[0];
        f.albedo[k * 3 + 1] = sock[1];
        f.albedo[k * 3 + 2] = sock[2];
      }, true);
    }
    for (let t = -2; t <= 2; t++) {
      const tx = x + ux * s * 0.76 - uy * s * t * 0.06;
      const ty = y + uy * s * 0.76 + ux * s * t * 0.06;
      dome(f, tx, ty, s * 0.035, z + s * 0.05, 0.6, boneCol(1.08), true);
    }
  };
  const kind = str(params, 'kind', ['scatter', 'skeleton'] as const, rng.chance(0.3) ? 'skeleton' : 'scatter');
  if (kind === 'skeleton') {
    // a sprawled skeleton: spine, ribcage, pelvis, limbs, skull
    const a = rng.f();
    const ux = cosT(a);
    const uy = sinT(a);
    const px = -uy;
    const py = ux;
    const L = S * 0.62;
    const at = (t: number, side: number): [number, number] => [c + ux * L * (t - 0.5) + px * side, c + uy * L * (t - 0.5) + py * side];
    for (let i = 0; i < 6; i++) {
      const t = 0.42 + i * 0.03;
      const [rx, ry] = at(t, 0);
      for (const sd of [-1, 1]) rib(rx + px * sd * L * 0.08, ry + py * sd * L * 0.08, a + 0.25 * sd + 0.05, L * 0.17, 3.2 * u, 6 * u, sd * 0.25);
    }
    for (let i = 0; i < 16; i++) {
      const [vx, vy] = at(0.3 + i * 0.028, 0);
      dome(f, vx, vy, 5.2 * u, 4 * u, 0.6, boneCol(rng.range(0.9, 1.02)));
    }
    const [pxx, pyy] = at(0.28, 0);
    ovalDome(f, pxx + px * 14 * u, pyy + py * 14 * u, 22 * u, 16 * u, ux, uy, 2 * u, 0.4, boneCol(0.95));
    ovalDome(f, pxx - px * 14 * u, pyy - py * 14 * u, 22 * u, 16 * u, ux, uy, 2 * u, 0.4, boneCol(0.95));
    for (const sd of [-1, 1]) {
      const [lx, ly] = at(0.12, sd * L * 0.08);
      longBone(lx, ly, a + rng.sym(0.04), L * 0.28, 7 * u, 3 * u);
      const [ax2, ay2] = at(0.58, sd * L * 0.2);
      longBone(ax2, ay2, a + 0.25 * sd + rng.sym(0.05), L * 0.2, 5.5 * u, 3 * u);
    }
    const [sx, sy] = at(0.82, rng.sym(10 * u));
    skull(sx, sy, a + rng.sym(0.06), 46 * u, 5 * u);
  } else {
    const nb = Math.round(num(params, 'count', 4 + rng.int(5), 1, 14));
    for (let i = 0; i < nb; i++) {
      const a = rng.f();
      const d = S * rng.range(0.02, 0.28);
      const x = c + cosT(a) * d;
      const y = c + sinT(a) * d;
      const pick = rng.f();
      if (pick < 0.55) longBone(x, y, rng.f(), S * rng.range(0.2, 0.34), rng.range(8, 11) * u, i * 0.3);
      else rib(x, y, rng.f(), S * rng.range(0.14, 0.22), 4.5 * u, i * 0.3, rng.sym(0.3));
    }
    if (rng.chance(0.7)) skull(c + rng.sym(S * 0.1), c + rng.sym(S * 0.1), rng.f(), S * rng.range(0.1, 0.13), 6 * u);
  }
  const cv = shadePainted(f, { palette: pal, relief: 1.0, contrast: 1.4, ao: 0.9, aoR: Math.round(4 * u), outline: 0.6, outlineR: 1, seed, selfShadow: 0.5, brush: 0.25 });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}
