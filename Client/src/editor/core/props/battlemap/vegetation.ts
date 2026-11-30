/** Painted top-down vegetation (ART5): tree canopies (broadleaf, conifer, dead, palm) and bushes.
 *
 * Real geometry, layered the way a painter builds a crown: a broadleaf crown is a dome of
 * clumps, each clump a heap of leaf domes - the scalloped rim, the lit top-left of every clump
 * and the shade cast by one clump on the next all come from that height field. A conifer is
 * tiers of tapered radial branches carrying herringbone needles; a dead tree is a recursive
 * random-walk limb system; a palm is curved ribs with drooping leaflets. */
import { cosT, fbmField, hexToRgb, mixRgb, Rng, sinT, vnoise, type RGB } from '../math';
import { newFields, shadePainted, type PaintedFields } from '../painted';
import { num, palette, sizeOf, str, type PropImage, type PropParams } from '../types';
import { dome, limb } from './organic';
import { roughen } from './rocks';

export const BROADLEAF_PALETTE = { base: '#557f37', shade: '#1d3a2e', highlight: '#bcd46c' };
export const CONIFER_PALETTE = { base: '#33613f', shade: '#11292a', highlight: '#93b67a' };
export const DEAD_PALETTE = { base: '#75685a', shade: '#2c2a2e', highlight: '#c2b39c' };
export const PALM_PALETTE = { base: '#6f8f3a', shade: '#263a24', highlight: '#d2dc84' };
export const BUSH_PALETTE = { base: '#5a8a3c', shade: '#1f3d2d', highlight: '#c0d870' };

function leafColour(f: PaintedFields, col: RGB, salt: number) {
  const nf = fbmField(f.size, 0.42 * (512 / f.size), 1, salt);
  return (k: number) => {
    const sp = nf[k];
    const m = 0.86 + 0.26 * sp;
    f.albedo[k * 3] = col[0] * m;
    f.albedo[k * 3 + 1] = col[1] * m;
    f.albedo[k * 3 + 2] = col[2] * m;
  };
}

interface CrownOpts {
  R: number;
  cx: number;
  cy: number;
  /** Clump radius as a fraction of R. */
  clumpR: [number, number];
  /** Leaf radius as a fraction of R. */
  leafR: [number, number];
  leaves: number;
  rings: number[];
  /** Crown dome height as a fraction of R. */
  domeK: number;
  hueJitter: number;
}

/** A broadleaf-style crown: clumps on a dome, leaf domes on each clump. */
function crown(f: PaintedFields, rng: Rng, base: RGB, o: CrownOpts, seed: number): void {
  const { R, cx, cy } = o;
  const warm: RGB = [base[0] * 1.15 + 18, base[1] * 1.08 + 8, base[2] * 0.7];
  const cool: RGB = [base[0] * 0.75, base[1] * 0.95, base[2] * 1.15 + 10];
  type Clump = { x: number; y: number; r: number; col: RGB };
  const clumps: Clump[] = [];
  const ringCount = o.rings;
  for (let ri = ringCount.length - 1; ri >= 0; ri--) {
    const m = ringCount[ri];
    const rad = ri === 0 ? 0 : (ri / (ringCount.length - 1 || 1)) * 0.68;
    const ph = rng.f();
    for (let i = 0; i < m; i++) {
      const a = (i + rng.sym(0.3)) / m + ph;
      const d = R * (rad + rng.sym(0.06)) * (ri === 0 ? 0 : 1) + (ri === 0 ? rng.f() * R * 0.08 : 0);
      const r = R * rng.range(o.clumpR[0], o.clumpR[1]) * (ri === 0 ? 1.1 : 1);
      const t = rng.f();
      const col = t < 0.5 ? mixRgb(base, cool, (0.5 - t) * 2 * o.hueJitter) : mixRgb(base, warm, (t - 0.5) * 2 * o.hueJitter);
      const tone = rng.range(0.88, 1.08);
      clumps.push({ x: cx + cosT(a) * d, y: cy + sinT(a) * d, r, col: [col[0] * tone, col[1] * tone, col[2] * tone] });
    }
  }
  const crownZ = (x: number, y: number) => {
    const dx = (x - cx) / R;
    const dy = (y - cy) / R;
    const q = dx * dx + dy * dy;
    return q < 1 ? (1 - q) * R * o.domeK : 0;
  };
  // outer clumps first (lower), inner last
  for (const c of clumps) {
    const z0 = crownZ(c.x, c.y);
    const cs = leafColour(f, c.col, seed + 5);
    const nLeaves = Math.round(o.leaves * (c.r / (R * 0.36)) * (c.r / (R * 0.36)));
    // the clump's body: a broad, low lobe with a leafy rim
    dome(f, c.x, c.y, c.r * 0.86, z0, 0.42, cs, false, 0.16, 0.09 * (512 / f.size), 41);
    for (let i = 0; i < nLeaves; i++) {
      const a = rng.f();
      const q = Math.sqrt(rng.f());
      const d = q * c.r * 0.92;
      const lx = c.x + cosT(a) * d;
      const ly = c.y + sinT(a) * d;
      const lr = R * rng.range(o.leafR[0], o.leafR[1]) * (1.15 - q * 0.35);
      const lz = z0 + Math.sqrt(1 - q * q * 0.95) * c.r * 0.36 - lr * 0.15;
      const tone = rng.range(0.9, 1.1);
      dome(f, lx, ly, lr, lz, 0.3, leafColour(f, [c.col[0] * tone, c.col[1] * tone, c.col[2] * tone], 9), false, 0.3, 0.3 * (512 / f.size), 43);
    }
  }
}

export function generateTreeBroadleaf(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const pal = palette(params, BROADLEAF_PALETTE);
  const rng = new Rng(seed, 0x7ee1);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const R = S * 0.44 * rng.range(0.86, 1);
  const c = S / 2;
  crown(
    f,
    rng,
    base,
    {
      R,
      cx: c,
      cy: c,
      clumpR: [0.3, 0.4],
      leafR: [0.045, 0.08],
      leaves: Math.round(num(params, 'leaves', 34, 4, 120)),
      rings: [1, 5 + rng.int(2), 8 + rng.int(3)],
      domeK: 0.5,
      hueJitter: num(params, 'hue', 0.35, 0, 1),
    },
    seed,
  );
  roughen(f, 1.6 * (S / 512), 0.3 * (512 / S), 3);
  const cv = shadePainted(f, { palette: pal, relief: 1.05, smoothR: 1, contrast: 1.5, ao: 1.3, aoR: Math.round(10 * (S / 512)), selfShadow: 0.7, outline: 0.55, outlineR: 2, darkGain: 1.5, seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

export function generateBush(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const pal = palette(params, BUSH_PALETTE);
  const rng = new Rng(seed, 0xb054);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const R = S * 0.36 * rng.range(0.8, 1);
  const c = S / 2;
  const elong = rng.range(1, 1.35);
  crown(
    f,
    rng,
    base,
    { R, cx: c, cy: c, clumpR: [0.38, 0.5], leafR: [0.055, 0.09], leaves: 30, rings: [1, 4 + rng.int(3)], domeK: 0.45, hueJitter: 0.3 },
    seed,
  );
  if (elong > 1.05) {
    // a second lobe makes an oblong hedge-like bush
    const a = rng.f();
    crown(
      f,
      rng,
      base,
      { R: R * 0.7, cx: c + cosT(a) * R * 0.38 * elong, cy: c + sinT(a) * R * 0.38 * elong, clumpR: [0.38, 0.5], leafR: [0.075, 0.12], leaves: 26, rings: [1, 4], domeK: 0.4, hueJitter: 0.3 },
      seed + 1,
    );
  }
  const bloom = str(params, 'bloom', ['none', 'berries', 'flowers'] as const, rng.pick(['none', 'none', 'berries', 'flowers'] as const));
  if (bloom !== 'none') {
    const cols: RGB[] =
      bloom === 'berries'
        ? [
            [168, 30, 40],
            [120, 30, 90],
            [40, 60, 140],
          ]
        : [
            [236, 232, 220],
            [236, 196, 60],
            [210, 110, 170],
            [170, 120, 220],
          ];
    const col = rng.pick(cols);
    const nB = Math.round(rng.range(18, 40));
    for (let i = 0; i < nB; i++) {
      const a = rng.f();
      const d = Math.sqrt(rng.f()) * R * 0.85;
      const x = c + cosT(a) * d;
      const y = c + sinT(a) * d;
      const k = Math.floor(y) * S + Math.floor(x);
      if (f.alpha[k] < 0.5) continue;
      const r = (bloom === 'berries' ? rng.range(3, 5) : rng.range(4, 7)) * (S / 512);
      const t = rng.range(0.85, 1.1);
      dome(f, x, y, r, f.height[k] + 1, 0.7, (kk) => {
        f.albedo[kk * 3] = col[0] * t;
        f.albedo[kk * 3 + 1] = col[1] * t;
        f.albedo[kk * 3 + 2] = col[2] * t;
      });
    }
  }
  roughen(f, 1.4 * (S / 512), 0.3 * (512 / S), 3);
  const cv = shadePainted(f, { palette: pal, relief: 1.05, smoothR: 1, contrast: 1.5, ao: 1.3, aoR: Math.round(8 * (S / 512)), selfShadow: 0.65, outline: 0.55, outlineR: 2, darkGain: 1.5, seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

export function generateTreeConifer(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, CONIFER_PALETTE);
  const rng = new Rng(seed, 0xc0f1);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const R = S * 0.45 * rng.range(0.8, 1);
  const c = S / 2;
  const tiers = Math.round(num(params, 'tiers', 4, 2, 6));
  const needleF = fbmField(S, 0.5 * u, 1, 23);
  const pts: number[] = [];
  const radii: number[] = [];
  const hs: number[] = [];
  for (let t = 0; t < tiers; t++) {
    const Rt = R * (1 - (t / tiers) * 0.78);
    const zt = (t / tiers) * R * 0.55;
    const m = Math.max(7, Math.round((19 + rng.int(5)) * (1 - t * 0.2)));
    const ph = rng.f();
    for (let i = 0; i < m; i++) {
      const a = (i + rng.sym(0.25)) / m + ph;
      const L = Rt * rng.range(0.86, 1.0);
      const dx = cosT(a);
      const dy = sinT(a);
      const bend = rng.sym(0.08);
      const tone = rng.range(0.85, 1.1);
      const col: RGB = [base[0] * tone, base[1] * tone * rng.range(0.97, 1.04), base[2] * tone];
      pts.length = 0;
      radii.length = 0;
      hs.length = 0;
      const N = 6;
      const wMax = L * rng.range(0.08, 0.1);
      for (let j = 0; j <= N; j++) {
        const s = j / N;
        const along = L * s;
        const off = bend * L * s * s;
        pts.push(c + dx * along - dy * off, c + dy * along + dx * off);
        // fat at a third, pointed tip
        const w = s < 0.4 ? wMax * (0.55 + (s / 0.4) * 0.45) : wMax * (1 - ((s - 0.4) / 0.6) * 0.72);
        radii.push(w);
        hs.push(zt + R * 0.18 * (1 - s));
      }
      const cs = leafColour(f, col, 21);
      limb(f, pts, radii, hs, 0.2, (k) => {
        cs(k);
        f.albedo[k * 3] *= 0.7;
        f.albedo[k * 3 + 1] *= 0.72;
        f.albedo[k * 3 + 2] *= 0.75;
      });
      // herringbone needle sprays along the branch, both sides, swept toward the tip
      const step = 3.6 * u;
      const count = Math.floor((L * 1.0) / step);
      // the tier above hides this one's inner part: no needles there
      const hidden = t + 1 < tiers ? R * (1 - ((t + 1) / tiers) * 0.78) * 0.7 : 0;
      for (let q = Math.max(2, Math.ceil(hidden / step)); q < count; q++) {
        const s = (q * step) / L;
        const bx = c + dx * L * s - dy * bend * L * s * s;
        const by = c + dy * L * s + dx * bend * L * s * s;
        const w = s < 0.4 ? wMax * (0.55 + (s / 0.4) * 0.45) : wMax * (1 - ((s - 0.4) / 0.6) * 0.72);
        const zb = zt + R * 0.18 * (1 - s) + w * 0.35;
        for (let side = -1; side <= 1; side += 2) {
          const sw = 0.075 + rng.sym(0.02);
          const ndx = cosT(a + side * sw);
          const ndy = sinT(a + side * sw);
          const nl = (w * 2.4 + 6 * u) * rng.range(0.8, 1.1);
          const ex = bx + ndx * nl;
          const ey = by + ndy * nl;
          const nt = rng.range(0.85, 1.18);
          // needles lighten toward their tips (new growth catches the light)
          limb(f, [bx, by, (bx + ex) * 0.5, (by + ey) * 0.5, ex, ey], [1.5 * u, 1.2 * u, 0.45 * u], [zb + 1, zb - nl * 0.1, zb - nl * 0.3], 0.5, (k, x, y, _h, q) => {
            void q;
            const tx = (x + 0.5 - bx) * ndx + (y + 0.5 - by) * ndy;
            const tip = tx > 0 ? (tx / nl > 1 ? 1 : tx / nl) : 0;
            const m = nt * (0.8 + tip * 0.45) * (0.92 + 0.16 * needleF[y * S + x]);
            f.albedo[k * 3] = col[0] * m;
            f.albedo[k * 3 + 1] = col[1] * m;
            f.albedo[k * 3 + 2] = col[2] * m;
          });
        }
      }
    }
  }
  // the leader at the top
  dome(f, c + rng.sym(3), c + rng.sym(3), R * 0.07, R * 0.62, 0.6, leafColour(f, base, 25));
  const cv = shadePainted(f, { palette: pal, relief: 1.0, smoothR: 1, contrast: 1.45, ao: 1.2, aoR: Math.round(8 * u), selfShadow: 0.65, outline: 0.5, outlineR: 2, darkGain: 1.5, seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

export function generateTreeDead(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, DEAD_PALETTE);
  const rng = new Rng(seed, 0xdead);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const R = S * 0.46 * rng.range(0.8, 1);
  const c = S / 2;
  const barkA = fbmField(S, 0.08 / u, 2, 3);
  const barkB = fbmField(S, 0.9 / u, 1, 4);
  const bark = (k: number) => {
    const n = barkA[k];
    const streak = barkB[k];
    const m = 0.82 + 0.25 * n + 0.12 * streak;
    f.albedo[k * 3] = base[0] * m;
    f.albedo[k * 3 + 1] = base[1] * m;
    f.albedo[k * 3 + 2] = base[2] * m;
  };
  const maxDepth = Math.round(num(params, 'depth', 4, 2, 5));
  const branch = (x: number, y: number, a: number, len: number, w: number, z: number, depth: number) => {
    const N = 8;
    const pts: number[] = [x, y];
    const radii: number[] = [w];
    const hs: number[] = [z];
    let px = x;
    let py = y;
    let ang = a;
    for (let j = 1; j <= N; j++) {
      ang += rng.sym(0.025);
      px += cosT(ang) * (len / N);
      py += sinT(ang) * (len / N);
      pts.push(px, py);
      const s = j / N;
      radii.push(Math.max(0.7 * u, w * (1 - s * 0.45)));
      hs.push(z - len * 0.18 * s);
    }
    limb(f, pts, radii, hs, 0.8, bark);
    if (depth <= 0) return;
    const kids = depth === maxDepth - 1 ? 2 + rng.int(2) : 2 + rng.int(2);
    for (let i = 0; i < kids; i++) {
      // fork from somewhere on the outer half of this limb
      const at = 3 + rng.int(N - 2);
      const sx = pts[at * 2];
      const sy = pts[at * 2 + 1];
      const spread = rng.range(0.04, 0.12) * (rng.chance(0.5) ? 1 : -1);
      branch(sx, sy, ang + spread, len * rng.range(0.5, 0.72), radii[at] * rng.range(0.55, 0.75), hs[at] + 1, depth - 1);
    }
    // the limb carries on past the last fork, thinner
    if (rng.chance(0.6)) branch(px, py, ang + rng.sym(0.03), len * 0.45, radii[N] * 0.8, hs[N], depth - 1);
  };
  const limbs = Math.round(num(params, 'limbs', 4 + rng.int(3), 2, 9));
  const ph = rng.f();
  for (let i = 0; i < limbs; i++) {
    const a = (i + rng.sym(0.3)) / limbs + ph;
    branch(c, c, a, R * rng.range(0.42, 0.56), R * rng.range(0.05, 0.068), R * 0.45, maxDepth - 1);
  }
  // trunk top: a broken, ringed stump at the centre
  dome(f, c, c, R * 0.1, R * 0.42, 0.4, (k, x, y, _h, q) => {
    const ring = vnoise(q * 9, 0.5, seed + 8);
    const m = 0.9 + 0.18 * ring;
    f.albedo[k * 3] = base[0] * 1.08 * m;
    f.albedo[k * 3 + 1] = base[1] * 1.0 * m;
    f.albedo[k * 3 + 2] = base[2] * 0.9 * m;
    void x;
    void y;
  });
  const cv = shadePainted(f, { palette: pal, relief: 1.0, smoothR: 1, contrast: 1.5, ao: 1.0, aoR: Math.round(6 * u), selfShadow: 0.6, outline: 0.65, outlineR: 1, darkGain: 1.5, seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

export function generateTreePalm(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, PALM_PALETTE);
  const rng = new Rng(seed, 0x9a1f);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const R = S * 0.46 * rng.range(0.82, 1);
  const c = S / 2;
  const fronds = Math.round(num(params, 'fronds', 7 + rng.int(4), 4, 14));
  const ph = rng.f();
  const rib: RGB = [base[0] * 1.25 + 20, base[1] * 1.15 + 10, base[2] * 0.8];
  const order: number[] = [];
  for (let i = 0; i < fronds; i++) order.push(i);
  // lower fronds first: alternate so they interleave
  for (const i of order) {
    const a = (i + rng.sym(0.25)) / fronds + ph;
    const L = R * rng.range(0.8, 1);
    const dx = cosT(a);
    const dy = sinT(a);
    const bend = rng.sym(0.22);
    const lift = i % 2 === 0 ? 0 : R * 0.08;
    const tone = rng.range(0.85, 1.1);
    const col: RGB = [base[0] * tone, base[1] * tone, base[2] * tone];
    const at = (s: number): [number, number, number] => {
      const off = bend * L * s * s;
      return [c + dx * L * s - dy * off, c + dy * L * s + dx * off, R * 0.32 * (1 - s * s * 0.85) + lift];
    };
    // leaflets, both sides, swept toward the tip, longest mid-frond
    const step = 4.2 * u;
    const count = Math.floor(L / step);
    for (let q = 3; q < count; q++) {
      const s = q / count;
      const [bx, by, bz] = at(s);
      const prof = s < 0.45 ? 0.35 + (s / 0.45) * 0.65 : 1 - ((s - 0.45) / 0.55) * 0.8;
      for (let side = -1; side <= 1; side += 2) {
        const sw = (0.15 + rng.sym(0.025)) * side;
        const tang = a + bend * s * 0.3;
        const ldx = cosT(tang + sw);
        const ldy = sinT(tang + sw);
        const ll = L * 0.3 * prof * rng.range(0.85, 1.1);
        const mx = bx + ldx * ll * 0.55 + dx * ll * 0.08;
        const my = by + ldy * ll * 0.55 + dy * ll * 0.08;
        const ex = bx + ldx * ll;
        const ey = by + ldy * ll;
        const lt = rng.range(0.82, 1.15);
        limb(f, [bx, by, mx, my, ex, ey], [2.6 * u, 2.2 * u, 0.6 * u], [bz, bz - ll * 0.12, bz - ll * 0.35], 0.5, leafColour(f, [col[0] * lt, col[1] * lt, col[2] * lt], 31));
      }
    }
    // the rib over its leaflets
    const pts: number[] = [];
    const rr: number[] = [];
    const hz: number[] = [];
    for (let j = 0; j <= 8; j++) {
      const s = j / 8;
      const [x, y, z] = at(s);
      pts.push(x, y);
      rr.push((3.2 - 2.4 * s) * u);
      hz.push(z + 2);
    }
    limb(f, pts, rr, hz, 0.6, (k) => {
      f.albedo[k * 3] = rib[0];
      f.albedo[k * 3 + 1] = rib[1];
      f.albedo[k * 3 + 2] = rib[2];
    });
  }
  // coconuts and the crown
  const nuts = 2 + rng.int(4);
  for (let i = 0; i < nuts; i++) {
    const a = rng.f();
    const d = R * 0.06;
    const t = rng.range(0.85, 1.1);
    dome(f, c + cosT(a) * d, c + sinT(a) * d, R * 0.055, R * 0.36, 0.7, (k) => {
      f.albedo[k * 3] = 98 * t;
      f.albedo[k * 3 + 1] = 70 * t;
      f.albedo[k * 3 + 2] = 40 * t;
    });
  }
  dome(f, c, c, R * 0.05, R * 0.38, 0.5, leafColour(f, rib, 33));
  const cv = shadePainted(f, { palette: pal, relief: 0.9, smoothR: 1, contrast: 1.4, ao: 1.0, aoR: Math.round(6 * u), selfShadow: 0.6, outline: 0.5, outlineR: 1, darkGain: 1.4, seed });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}
