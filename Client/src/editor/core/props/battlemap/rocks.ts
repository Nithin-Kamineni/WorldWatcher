/** Painted rocks (ART5): boulder clusters and rubble piles.
 *
 * A rock is a real faceted solid: three rings of vertices (a tilted top plane, a shoulder ring
 * offset half a step, the ground outline) triangulated into facets, each facet a height plane.
 * shadePainted lights the facets from the top-left, so every rock gets the lit top / shaded
 * flank / crisp facet seams of a painted boulder. */
import { cosT, fbmField, hexToRgb, Rng, sinT, smooth, type RGB } from '../math';
import { blendAlbedo, newFields, shadePainted, Solid, type PaintedFields } from '../painted';
import { fillDisc } from '../raster';
import { num, palette, sizeOf, type PropImage, type PropParams } from '../types';

export const ROCK_PALETTE = { base: '#8f877a', shade: '#4a4a55', highlight: '#e6dfcc' };

export interface RockSpec {
  cx: number;
  cy: number;
  /** Mean radius, px. */
  r: number;
  /** Length / width. */
  elong: number;
  /** Rotation, turns. */
  rot: number;
  /** Peak height as a fraction of r. */
  tall: number;
  /** Ground height under the rock. */
  z0: number;
  /** Albedo multiplier per rock. */
  tone: number;
  /** 0 = rounded boulder, 1 = squared cut block. */
  block: number;
}

/** Build the solid for one rock. Returns its outline (ground ring) too. */
export function rockSolid(size: number, rng: Rng, s: RockSpec): { solid: Solid; top: number } {
  const n = s.block > 0.5 ? 4 + rng.int(2) : 6 + rng.int(4);
  const cu = cosT(s.rot);
  const su = sinT(s.rot);
  const ax = s.r * Math.sqrt(s.elong);
  const ay = s.r / Math.sqrt(s.elong);
  const H = s.r * s.tall;
  const toWorld = (lx: number, ly: number): [number, number] => [s.cx + lx * cu - ly * su, s.cy + lx * su + ly * cu];
  const outer: number[] = [];
  const mid: number[] = [];
  const inner: number[] = [];
  const midZ: number[] = [];
  const innerZ: number[] = [];
  const outerZ: number[] = [];
  // top plane tilt and an off-centre top
  const offx = rng.sym(0.18) * ax;
  const offy = rng.sym(0.18) * ay;
  const tiltx = rng.sym(0.25) * (H / s.r);
  const tilty = rng.sym(0.25) * (H / s.r);
  const topScale = s.block > 0.5 ? rng.range(0.55, 0.72) : rng.range(0.32, 0.55);
  const midScale = s.block > 0.5 ? rng.range(0.82, 0.9) : rng.range(0.72, 0.84);
  const phase = rng.f();
  for (let i = 0; i < n; i++) {
    const a = (i + rng.sym(0.22) + phase) / n;
    // a block is a squarish polygon: push radius toward the square's edge
    let rad = rng.range(0.86, 1.08);
    if (s.block > 0.5) {
      const c = Math.abs(cosT(a));
      const sn = Math.abs(sinT(a));
      rad *= 1 / Math.max(c, sn) * 0.82;
    }
    const lx = cosT(a) * ax * rad;
    const ly = sinT(a) * ay * rad;
    const [ox, oy] = toWorld(lx, ly);
    outer.push(ox, oy);
    outerZ.push(H * rng.range(0.0, 0.08));
    const ix = offx + lx * topScale * rng.range(0.85, 1.1);
    const iy = offy + ly * topScale * rng.range(0.85, 1.1);
    const [wx, wy] = toWorld(ix, iy);
    inner.push(wx, wy);
    innerZ.push(H + tiltx * ix + tilty * iy + rng.sym(0.06) * H);
    const am = (i + 0.5 + rng.sym(0.15) + phase) / n;
    let mrad = rng.range(0.9, 1.06) * midScale;
    if (s.block > 0.5) {
      const c = Math.abs(cosT(am));
      const sn = Math.abs(sinT(am));
      mrad *= 1 / Math.max(c, sn) * 0.82;
    }
    const mx = cosT(am) * ax * mrad + offx * 0.4;
    const my = sinT(am) * ay * mrad + offy * 0.4;
    const [vx, vy] = toWorld(mx, my);
    mid.push(vx, vy);
    midZ.push(H * (s.block > 0.5 ? rng.range(0.7, 0.85) : rng.range(0.5, 0.72)));
  }
  // outline: outer ring, with the mid ring points pushed out where they bulge beyond it
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(outer[i * 2], outer[i * 2 + 1]);
    // a point between outer i and i+1, at the mid ring's angle, slightly outside it
    const j = (i + 1) % n;
    const ex = (outer[i * 2] + outer[j * 2]) * 0.5;
    const ey = (outer[i * 2 + 1] + outer[j * 2 + 1]) * 0.5;
    const dx = ex - s.cx;
    const dy = ey - s.cy;
    const bulge = s.block > 0.5 ? 1.0 : rng.range(1.02, 1.1);
    out.push(s.cx + dx * bulge, s.cy + dy * bulge);
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < out.length; i += 2) {
    minX = Math.min(minX, out[i]);
    maxX = Math.max(maxX, out[i]);
    minY = Math.min(minY, out[i + 1]);
    maxY = Math.max(maxY, out[i + 1]);
  }
  const solid = new Solid(size, minX, minY, maxX, maxY);
  // top fan
  let tcx = 0;
  let tcy = 0;
  let tcz = 0;
  for (let i = 0; i < n; i++) {
    tcx += inner[i * 2];
    tcy += inner[i * 2 + 1];
    tcz += innerZ[i];
  }
  tcx /= n;
  tcy /= n;
  tcz = tcz / n + H * (s.block > 0.5 ? 0 : 0.04);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    solid.tri(tcx, tcy, tcz, inner[i * 2], inner[i * 2 + 1], innerZ[i], inner[j * 2], inner[j * 2 + 1], innerZ[j]);
    // inner <-> mid zigzag (mid i sits between inner i and i+1)
    solid.tri(inner[i * 2], inner[i * 2 + 1], innerZ[i], mid[i * 2], mid[i * 2 + 1], midZ[i], inner[j * 2], inner[j * 2 + 1], innerZ[j]);
    const p = (i + n - 1) % n;
    solid.tri(mid[p * 2], mid[p * 2 + 1], midZ[p], mid[i * 2], mid[i * 2 + 1], midZ[i], inner[i * 2], inner[i * 2 + 1], innerZ[i]);
    // mid <-> outer
    solid.tri(mid[p * 2], mid[p * 2 + 1], midZ[p], outer[i * 2], outer[i * 2 + 1], outerZ[i], mid[i * 2], mid[i * 2 + 1], midZ[i]);
    solid.tri(outer[i * 2], outer[i * 2 + 1], outerZ[i], out[i * 4 + 2], out[i * 4 + 3], outerZ[i] * 0.5, mid[i * 2], mid[i * 2 + 1], midZ[i]);
    solid.tri(out[i * 4 + 2], out[i * 4 + 3], outerZ[i] * 0.5, outer[j * 2], outer[j * 2 + 1], outerZ[j], mid[i * 2], mid[i * 2 + 1], midZ[i]);
  }
  solid.outline(out);
  return { solid, top: H };
}

/** Lay a rock into the fields with a stone albedo. */
export function addRock(f: PaintedFields, rng: Rng, s: RockSpec, base: RGB, _seed: number, lichen = 0): void {
  const { solid, top } = rockSolid(f.size, rng, s);
  const lich: RGB = [104, 118, 70];
  const sp = rng.int(1 << 20);
  const S = f.size;
  const u = 512 / S;
  const nF = fbmField(S, 0.06 * u, 3, 61);
  const fineF = fbmField(S, 0.25 * u, 2, 67);
  const lichF = lichen > 0 ? fbmField(S, 0.09 * u, 3, 71) : null;
  // a per-rock offset into the shared fields so neighbouring rocks don't share a pattern
  const ox = sp % 97;
  const oy = (sp >> 7) % 89;
  solid.commit(f, s.z0, (x, y, h, k) => {
    const kk = ((y + oy) % S) * S + ((x + ox) % S);
    const n = nF[kk];
    const fine = fineF[kk];
    const up = 0.86 + 0.22 * (top > 0 ? h / top : 0);
    const m = s.tone * up * (0.84 + 0.3 * n) * (0.94 + 0.12 * fine);
    let r = base[0] * m;
    let g = base[1] * m;
    let b = base[2] * m;
    if (lichen > 0) {
      const l = lichF ? lichF[kk] : 0;
      const t = Math.max(0, (l - (0.62 - lichen * 0.2)) * 4) * (h / Math.max(1, top));
      if (t > 0) {
        const q = t > 1 ? 1 : t;
        r += (lich[0] - r) * q;
        g += (lich[1] - g) * q;
        b += (lich[2] - b) * q;
      }
    }
    f.albedo[k * 3] = r;
    f.albedo[k * 3 + 1] = g;
    f.albedo[k * 3 + 2] = b;
  });
}

/** Low-amplitude surface relief over everything covered (chips and pits on the facets). */
export function roughen(f: PaintedFields, amp: number, freq: number, salt: number): void {
  const S = f.size;
  const nf = fbmField(S, freq, 3, salt);
  for (let k = 0; k < S * S; k++) if (f.alpha[k] > 0) f.height[k] += (nf[k] - 0.5) * amp;
}

/** Boulder cluster: one or two big rocks with smaller ones nestled against them. */
export function generateRockCluster(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const pal = palette(params, ROCK_PALETTE);
  const rng = new Rng(seed, 0x0c0c);
  const count = Math.round(num(params, 'count', 3 + rng.int(5), 1, 12));
  const lichen = num(params, 'lichen', rng.chance(0.4) ? rng.range(0.2, 0.8) : 0, 0, 1);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const u = S / 512;
  const c = S / 2;
  const bigR = (count === 1 ? rng.range(120, 160) : rng.range(90, 130)) * u;
  const specs: RockSpec[] = [];
  specs.push({ cx: c + rng.sym(20) * u, cy: c + rng.sym(20) * u, r: bigR, elong: rng.range(1, 1.6), rot: rng.f(), tall: rng.range(0.55, 0.8), z0: 0, tone: rng.range(0.92, 1.05), block: 0 });
  for (let i = 1; i < count; i++) {
    const a = rng.f();
    const r = bigR * rng.range(0.25, 0.6);
    const d = bigR * rng.range(0.8, 1.15) + r * 0.4;
    specs.push({ cx: c + cosT(a) * d, cy: c + sinT(a) * d, r, elong: rng.range(1, 1.7), rot: rng.f(), tall: rng.range(0.5, 0.8), z0: 0, tone: rng.range(0.85, 1.08), block: 0 });
  }
  // keep inside the canvas
  for (const s of specs) {
    const m = s.r * 1.25 + 6 * u;
    s.cx = Math.min(S - m, Math.max(m, s.cx));
    s.cy = Math.min(S - m, Math.max(m, s.cy));
  }
  // the big one first; the small ones sit against its foot
  for (const s of specs) addRock(f, rng, s, base, seed, lichen);
  // pebbles
  const peb = Math.round(num(params, 'pebbles', rng.range(4, 12), 0, 40));
  for (let i = 0; i < peb; i++) {
    const a = rng.f();
    const d = bigR * rng.range(1.0, 1.6);
    const r = rng.range(4, 10) * u;
    const cx = c + cosT(a) * d;
    const cy = c + sinT(a) * d;
    if (cx < r + 4 || cy < r + 4 || cx > S - r - 4 || cy > S - r - 4) continue;
    // pebbles lie on the ground beside the boulders, never on top of them
    if (f.alpha[Math.floor(cy) * S + Math.floor(cx)] > 0.01) continue;
    const z0 = 0;
    addRock(f, rng, { cx, cy, r, elong: rng.range(1, 1.5), rot: rng.f(), tall: 0.6, z0, tone: rng.range(0.8, 1.05), block: 0 }, base, seed);
  }
  roughen(f, 2 * u, 0.1 / u, 99);
  const cv = shadePainted(f, { palette: pal, relief: 1.25, smoothR: Math.max(1, Math.round(u)), contrast: 1.7, ao: 1.2, aoR: Math.round(8 * u), darkR: Math.max(1, Math.round(2 * u)), darkGain: 1.8, outline: 0.7, outlineR: Math.max(1, Math.round(2 * u)), seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

/** Rubble pile: dozens of broken stones (some cut blocks) heaped into a mound, gravel at the
 * foot. Rocks near the middle sit higher, so the pile reads as a heap under the same light. */
export function generateRubble(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const pal = palette(params, { base: '#8c8378', shade: '#4b4a52', highlight: '#d8cdb8' });
  const rng = new Rng(seed, 0x2b2b);
  const blocks = num(params, 'blocks', rng.range(0.15, 0.5), 0, 1);
  const n = Math.round(num(params, 'count', rng.range(70, 100), 5, 200));
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const u = S / 512;
  const c = S / 2;
  const R = rng.range(150, 185) * u;
  const ex = rng.range(0.85, 1.2);
  // the dust and gravel bed the stones lie in: a low mound with a ragged, soft edge
  const dust: RGB = [base[0] * 0.94, base[1] * 0.91, base[2] * 0.87];
  dustMound(f, c, c, R * 1.08 * ex, R * 1.08 / ex, R * 0.4, dust, seed + 17);
  for (let i = 0; i < 160 * u * u; i++) {
    const a = rng.f();
    const d = R * Math.sqrt(rng.f()) * 1.0;
    const x = c + cosT(a) * d * ex;
    const y = c + sinT(a) * d / ex;
    const r = rng.range(2.2, 5) * u;
    const tone = rng.range(0.8, 1.15);
    const k0 = Math.floor(y) * S + Math.floor(x);
    const zb = f.height[k0] ?? 0;
    fillDisc(S, x, y, r, (px, py, cv) => {
      const k = py * S + px;
      const z = zb + cv * r * 0.9;
      if (z > f.height[k]) f.height[k] = z;
      f.alpha[k] = f.alpha[k] + cv - f.alpha[k] * cv;
      blendAlbedo(f, k, base[0] * tone, base[1] * tone, base[2] * tone, cv);
    });
  }
  const specs: RockSpec[] = [];
  for (let i = 0; i < n; i++) {
    const a = rng.f();
    const q = Math.sqrt(rng.f());
    const d = R * q * 0.9;
    const big = 1 - q * 0.5;
    const r = rng.range(14, 36) * u * big;
    const x = c + cosT(a) * d * ex;
    const y = c + sinT(a) * d / ex;
    const mound = (1 - q * q) * R * 0.45;
    specs.push({ cx: x, cy: y, r, elong: rng.range(1, 1.9), rot: rng.f(), tall: rng.range(0.45, 0.75), z0: mound, tone: rng.range(0.82, 1.1), block: rng.chance(blocks) ? 1 : 0 });
  }
  // low first so the higher stones lie over them
  specs.sort((a, b) => a.z0 - b.z0);
  for (const s of specs) {
    // sit ON the bed (and on stones already laid), never sunk into it
    const kc = Math.min(S - 1, Math.max(0, Math.floor(s.cy))) * S + Math.min(S - 1, Math.max(0, Math.floor(s.cx)));
    s.z0 = Math.max(s.z0 * 0.6, f.height[kc] - s.r * 0.15);
    addRock(f, rng, s, base, seed);
  }
  roughen(f, 2.5 * u, 0.15 / u, 5);
  const cv = shadePainted(f, { palette: pal, relief: 1.2, smoothR: 1, contrast: 1.6, ao: 1.4, aoR: Math.round(6 * u), outline: 0.55, outlineR: Math.max(1, Math.round(2 * u)), seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

/** A low mound of dust and grit (rx, ry radii, peak `h`), ragged soft edge, speckled albedo. */
export function dustMound(f: PaintedFields, cx: number, cy: number, rx: number, ry: number, h: number, col: RGB, seed: number): void {
  const S = f.size;
  const x0 = Math.max(0, Math.floor(cx - rx * 1.3));
  const x1 = Math.min(S - 1, Math.ceil(cx + rx * 1.3));
  const y0 = Math.max(0, Math.floor(cy - ry * 1.3));
  const y1 = Math.min(S - 1, Math.ceil(cy + ry * 1.3));
  const sc = 512 / S;
  const warpF = fbmField(S, 0.012 * sc, 3, 17);
  const wox = (((seed * 131) % S) + S) % S;
  const woy = (((seed * 71) % S) + S) % S;
  const gritF = fbmField(S, 0.5 * sc, 1, 3);
  const tA = fbmField(S, 0.9 * sc, 1, 5);
  const tB = fbmField(S, 0.05 * sc, 2, 7);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      const warp = (warpF[((y + woy) % S) * S + ((x + wox) % S)] - 0.5) * 0.7;
      const d = Math.sqrt(dx * dx + dy * dy) + warp;
      if (d >= 1.05) continue;
      const a = 1 - smooth(0.78, 1.05, d);
      if (a <= 0) continue;
      const k = y * S + x;
      const prof = d < 1 ? 1 - d * d : 0;
      const grit = gritF[k];
      const z = prof * h + grit * 2.5;
      if (z > f.height[k]) f.height[k] = z;
      f.alpha[k] = f.alpha[k] + a * 0.95 - f.alpha[k] * a * 0.95;
      const t = 0.8 + 0.35 * tA[k] + 0.12 * tB[k];
      f.albedo[k * 3] = col[0] * t;
      f.albedo[k * 3 + 1] = col[1] * t;
      f.albedo[k * 3 + 2] = col[2] * t;
    }
}
