/** Painted low plants (Plan/09 Session C, ART-C "thin bush coverage"): a leafy shrub built from
 * individual pointed leaves (FA's bushes read as leaves, not as blobs) and a fern of arched,
 * pinnate fronds. Same rules as vegetation.ts: real geometry, integer-hash noise, no trig. */
import { cosT, fbmField, hexToRgb, mixRgb, Rng, sinT, type RGB } from '../math';
import { newFields, shadePainted, type PaintedFields } from '../painted';
import { num, palette, sizeOf, str, type PropImage, type PropParams } from '../types';
import { dome, limb } from './organic';
import { roughen } from './rocks';

export const SHRUB_PALETTE = { base: '#4f8a3e', shade: '#173a2c', highlight: '#c6e07a' };
export const FERN_PALETTE = { base: '#5d9640', shade: '#1a3b26', highlight: '#cfe684' };

/** One pointed leaf: a blade along (dx, dy) from (x, y), length L, max half width w, folded on a
 * midrib (the rib is a crease in the height and a thin dark line). */
function leaf(f: PaintedFields, x: number, y: number, dx: number, dy: number, L: number, w: number, z: number, lift: number, col: RGB, spot: Float32Array): void {
  const S = f.size;
  const R = L + w + 2;
  const x0 = Math.max(0, Math.floor(x - R));
  const x1 = Math.min(S - 1, Math.ceil(x + R));
  const y0 = Math.max(0, Math.floor(y - R));
  const y1 = Math.min(S - 1, Math.ceil(y + R));
  for (let py = y0; py <= y1; py++)
    for (let px = x0; px <= x1; px++) {
      const rx = px + 0.5 - x;
      const ry = py + 0.5 - y;
      const s = (rx * dx + ry * dy) / L; // 0 base .. 1 tip
      if (s < -0.02 || s > 1.02) continue;
      const t = -rx * dy + ry * dx;
      // blade outline: widest at 40%, a pointed tip and a narrow stalk
      const prof = s < 0.4 ? Math.sqrt(Math.max(0, s / 0.4)) : 1 - ((s - 0.4) / 0.6) * ((s - 0.4) / 0.6);
      const hw = w * prof;
      const cov = hw - Math.abs(t) + 0.5;
      if (cov <= 0 || hw <= 0.2) continue;
      const q = Math.abs(t) / Math.max(0.5, hw);
      // folded: high on the rib, falling to the edges; the whole leaf droops toward the tip
      const h = z + lift * (1 - s * 0.7) + (1 - q) * w * 0.55;
      const k = py * S + px;
      if (f.alpha[k] >= 0.01 && h < f.height[k]) {
        f.alpha[k] = f.alpha[k] + Math.min(1, cov) * (1 - f.alpha[k]);
        continue;
      }
      const c = cov > 1 ? 1 : cov;
      const a0 = f.alpha[k];
      const m = (0.88 + spot[k] * 0.24) * (0.94 + s * 0.12);
      const r = col[0] * m;
      const g = col[1] * m;
      const b = col[2] * m;
      if (a0 < 0.01 || c >= 1) {
        f.height[k] = h;
        f.albedo[k * 3] = r;
        f.albedo[k * 3 + 1] = g;
        f.albedo[k * 3 + 2] = b;
      } else {
        f.height[k] += (h - f.height[k]) * c;
        f.albedo[k * 3] += (r - f.albedo[k * 3]) * c;
        f.albedo[k * 3 + 1] += (g - f.albedo[k * 3 + 1]) * c;
        f.albedo[k * 3 + 2] += (b - f.albedo[k * 3 + 2]) * c;
      }
      f.alpha[k] = a0 + c - a0 * c;
      if (!f.dark) f.dark = new Float32Array(S * S);
      // the midrib and the leaf's own rim (where it lies over another leaf)
      const rib = Math.abs(t) < 0.7 * (S / 512) && s > 0.08 && s < 0.9 ? 0.32 : 0;
      const rim = a0 > 0.3 && hw - Math.abs(t) < 1.4 * (S / 512) ? 0.55 : 0;
      f.dark[k] = Math.max(rib, rim);
    }
}

/** A leafy shrub: rings of pointed leaves from the outside in, each one higher, a few twigs
 * under them, sometimes flowers. */
export function generateShrub(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, SHRUB_PALETTE);
  const rng = new Rng(seed, 0x5b2b);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const c = S / 2;
  const R = S * 0.4 * rng.range(0.82, 1);
  const leafL = R * rng.range(0.24, 0.32);
  const leafW = leafL * rng.range(0.26, 0.36);
  const spot = fbmField(S, 0.25 * (512 / S), 2, 61);
  const warm: RGB = [base[0] * 1.2 + 14, base[1] * 1.06 + 6, base[2] * 0.7];
  const cool: RGB = [base[0] * 0.7, base[1] * 0.92, base[2] * 1.1 + 8];
  // irregular outline: the radius wobbles round the bush
  const lobes = 3 + rng.int(3);
  const lph = rng.f();
  const radius = (a: number) => R * (0.86 + 0.14 * cosT(a * lobes + lph));
  // twigs, peeking out between the outer leaves
  const twig: RGB = [92, 66, 44];
  for (let i = 0; i < 7; i++) {
    const a = rng.f();
    const L = radius(a) * rng.range(0.75, 1.02);
    limb(f, [c, c, c + cosT(a) * L * 0.5, c + sinT(a) * L * 0.5, c + cosT(a + rng.sym(0.03)) * L, c + sinT(a + rng.sym(0.03)) * L], [3 * u, 2 * u, 0.8 * u], [2 * u, 2 * u, 1 * u], 0.6, (k) => {
      f.albedo[k * 3] = twig[0];
      f.albedo[k * 3 + 1] = twig[1];
      f.albedo[k * 3 + 2] = twig[2];
    });
  }
  // leaves, outer ring first; inner rings sit higher
  const rings = 5;
  for (let ri = rings - 1; ri >= 0; ri--) {
    const rf = ri / (rings - 1); // 1 outer .. 0 centre
    const n = Math.max(3, Math.round(6 + rf * 26 * (R / (S * 0.4))));
    const ph = rng.f();
    for (let i = 0; i < n; i++) {
      const a = (i + rng.sym(0.4)) / n + ph;
      const rr = radius(a) - leafL * 0.95;
      const d = rr * rf * rng.range(0.85, 1.05);
      const x = c + cosT(a) * d;
      const y = c + sinT(a) * d;
      // leaves point outward, the inner ones more loosely (no star in the middle)
      const la = a + rng.sym(0.05 + (1 - rf) * 0.2);
      const t = rng.f();
      const col = t < 0.5 ? mixRgb(base, cool, (0.5 - t) * 0.7) : mixRgb(base, warm, (t - 0.5) * 0.7);
      const tone = 0.9 + (1 - rf) * 0.14 + rng.sym(0.05);
      leaf(f, x, y, cosT(la), sinT(la), leafL * rng.range(0.85, 1.12), leafW * rng.range(0.85, 1.1), (1 - rf) * R * 0.32, leafL * 0.25, [col[0] * tone, col[1] * tone, col[2] * tone], spot);
    }
  }
  // a loose crown of short leaves near the middle, scattered, not radial
  for (let i = 0; i < 7; i++) {
    const a = rng.f();
    const d = R * rng.range(0.04, 0.22);
    const la = rng.f();
    leaf(f, c + cosT(a) * d, c + sinT(a) * d, cosT(la), sinT(la), leafL * rng.range(0.6, 0.8), leafW * 0.9, R * 0.34, leafL * 0.2, mixRgb(base, warm, 0.3), spot);
  }
  const bloom = str(params, 'bloom', ['none', 'flowers'] as const, rng.chance(0.35) ? 'flowers' : 'none');
  if (bloom === 'flowers') {
    const cols: RGB[] = [
      [238, 234, 222],
      [240, 196, 64],
      [214, 102, 150],
      [150, 110, 214],
      [224, 96, 60],
    ];
    const col = rng.pick(cols);
    const n = 6 + rng.int(8);
    for (let i = 0; i < n; i++) {
      const a = rng.f();
      const d = Math.sqrt(rng.f()) * R * 0.75;
      const x = c + cosT(a) * d;
      const y = c + sinT(a) * d;
      const k = Math.floor(y) * S + Math.floor(x);
      if (f.alpha[k] < 0.5) continue;
      const z = f.height[k] + 1;
      const pr = rng.range(4.4, 6) * u;
      const pa = rng.f();
      for (let p = 0; p < 5; p++) {
        const qa = pa + p / 5;
        dome(f, x + cosT(qa) * pr, y + sinT(qa) * pr, pr * 0.85, z, 0.4, (kk) => {
          f.albedo[kk * 3] = col[0];
          f.albedo[kk * 3 + 1] = col[1];
          f.albedo[kk * 3 + 2] = col[2];
        });
      }
      dome(f, x, y, pr * 0.55, z + 1, 0.5, (kk) => {
        f.albedo[kk * 3] = 232;
        f.albedo[kk * 3 + 1] = 190;
        f.albedo[kk * 3 + 2] = 60;
      });
    }
  }
  roughen(f, 0.8 * u, 0.3 * (512 / S), 5);
  const cv = shadePainted(f, { palette: pal, relief: 1.0, smoothR: 1, contrast: 1.45, ao: 1.2, aoR: Math.round(7 * u), selfShadow: 0.6, outline: 0.75, outlineR: Math.max(1, Math.round(2 * u)), darkR: 0.5, darkGain: 1.2, seed, brush: 0.4, cliff: 4 * u });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}

/** A fern: arched pinnate fronds from a centre, lower fronds first, pinnae shrinking to the tip,
 * the unfurled fiddleheads in the middle on some. */
export function generateFern(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const pal = palette(params, FERN_PALETTE);
  const rng = new Rng(seed, 0xfe24);
  const f = newFields(S);
  const base = hexToRgb(pal.base);
  const c = S / 2;
  const R = S * 0.43 * rng.range(0.82, 1);
  const fronds = Math.round(num(params, 'fronds', 7 + rng.int(5), 4, 14));
  const ph = rng.f();
  const spot = fbmField(S, 0.3 * (512 / S), 2, 67);
  const rib: RGB = [base[0] * 0.8 + 10, base[1] * 0.85, base[2] * 0.6];
  for (let i = 0; i < fronds; i++) {
    const a = (i + rng.sym(0.3)) / fronds + ph;
    const L = R * rng.range(0.72, 1);
    const dx = cosT(a);
    const dy = sinT(a);
    const bend = rng.sym(0.32);
    const lift = (i % 2) * 4 * u;
    const tone = rng.range(0.86, 1.1);
    const col: RGB = [base[0] * tone, base[1] * tone, base[2] * tone];
    // the frond arches: up from the centre, down to the tip
    const at = (s: number): [number, number, number] => {
      const off = bend * L * s * s;
      return [c + dx * L * s - dy * off, c + dy * L * s + dx * off, R * 0.22 * (s * 2.2) * (1 - s) + lift + 2 * u];
    };
    const n = Math.floor(L / (9.5 * u));
    for (let q = 2; q < n; q++) {
      const s = q / n;
      const [bx, by, bz] = at(s);
      const prof = s < 0.25 ? 0.5 + (s / 0.25) * 0.5 : 1 - ((s - 0.25) / 0.75) * 0.85;
      const pl = L * 0.26 * prof * rng.range(0.9, 1.08);
      for (let side = -1; side <= 1; side += 2) {
        const sw = 0.17 * side;
        const tg = a + bend * s * 0.3;
        const lx = cosT(tg + sw);
        const ly = sinT(tg + sw);
        const t = rng.range(0.9, 1.1);
        leaf(f, bx, by, lx, ly, pl, Math.max(1.4 * u, pl * 0.19), bz - pl * 0.1, 0, [col[0] * t, col[1] * t, col[2] * t], spot);
      }
    }
    const pts: number[] = [];
    const rr: number[] = [];
    const hz: number[] = [];
    for (let j = 0; j <= 8; j++) {
      const s = j / 8;
      const [x, y, z] = at(s);
      pts.push(x, y);
      rr.push((2.2 - 1.6 * s) * u);
      hz.push(z + 2 * u);
    }
    limb(f, pts, rr, hz, 0.6, (k) => {
      f.albedo[k * 3] = rib[0];
      f.albedo[k * 3 + 1] = rib[1];
      f.albedo[k * 3 + 2] = rib[2];
    });
  }
  // fiddleheads: little coiled tips in the middle
  if (rng.chance(0.5)) {
    for (let i = 0; i < 3; i++) {
      const a = rng.f();
      const d = R * 0.08;
      dome(f, c + cosT(a) * d, c + sinT(a) * d, 5 * u, R * 0.2, 0.8, (k) => {
        f.albedo[k * 3] = base[0] * 1.15;
        f.albedo[k * 3 + 1] = base[1] * 1.12;
        f.albedo[k * 3 + 2] = base[2] * 0.8;
      });
    }
  }
  const cv = shadePainted(f, { palette: pal, relief: 1.0, smoothR: 1, contrast: 1.4, ao: 1.1, aoR: Math.round(6 * u), selfShadow: 0.6, outline: 0.7, outlineR: Math.max(1, Math.round(2 * u)), darkR: 0.5, darkGain: 1.2, seed, brush: 0.35, cliff: 4 * u });
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY: 0.5 };
}
