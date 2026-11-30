/** Ink atlas terrain (ART5) - the gaps KMA and Wonderdraft's inked sets leave: volcano, mesa /
 * butte, canyon segment, glacier / ice field, dunes, swamp tufts, jungle canopy clump.
 *
 * Side-on 3/4 symbols like WD's inked mountains: light from the left, so the right-hand lines are
 * heavier and the right flank carries wash and hatching; an opaque white body fading toward the
 * base (sample_color takes the land colour). Black ink only - the existing recolour tints it. */
import { clamp01, cosT, noise1p, Rng, sinT, smooth } from '../math';
import { along, InkCanvas, inkLine, jag, quad } from '../ink';
import { newMask, type Mask } from '../raster';
import { num, sizeOf, str, type PropImage, type PropParams } from '../types';

/** Ground line as a fraction of the height: where the anchor sits (symbols stand on it). */
export const INK_BASE = 0.86;

function finish(c: InkCanvas, anchorY = INK_BASE): PropImage {
  return { width: c.size, height: c.size, rgba: c.toRGBA8(), anchorX: 0.5, anchorY };
}

/** Short parallel strokes along (dx, dy), inside `body` (> 0.5), where `want(x, y)` passes. */
function hatch(
  c: InkCanvas,
  rng: Rng,
  body: Mask,
  box: [number, number, number, number],
  dx: number,
  dy: number,
  spacing: number,
  len: number,
  width: number,
  want: (x: number, y: number) => number,
  seed: number,
): void {
  const S = c.size;
  const [x0, y0, x1, y1] = box;
  const px = -dy;
  const py = dx;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const R = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)) / 2;
  let line = 0;
  for (let o = -R; o <= R; o += spacing, line++) {
    for (let t = -R + rng.f() * len; t <= R; t += len * rng.range(1.3, 1.9)) {
      const mx = cx + px * o + dx * t;
      const my = cy + py * o + dy * t;
      const ix = Math.floor(mx);
      const iy = Math.floor(my);
      if (ix < 0 || iy < 0 || ix >= S || iy >= S || body[iy * S + ix] < 0.5) continue;
      if (rng.f() > want(mx, my)) continue;
      const l = len * rng.range(0.7, 1.15);
      inkLine(c, [mx - dx * l * 0.5, my - dy * l * 0.5, mx + dx * l * 0.5, my + dy * l * 0.5], { width, seed: seed + line * 31 + Math.floor(t), wobble: 0.4 * (S / 512), taperIn: 0.3, taperOut: 0.4, clip: body });
    }
  }
}

function stipple(c: InkCanvas, rng: Rng, body: Mask, box: [number, number, number, number], count: number, r: number, want: (x: number, y: number) => number): void {
  const S = c.size;
  for (let i = 0; i < count; i++) {
    const x = rng.range(box[0], box[2]);
    const y = rng.range(box[1], box[3]);
    const k = Math.floor(y) * S + Math.floor(x);
    if (k < 0 || k >= S * S || body[k] < 0.5 || rng.f() > want(x, y)) continue;
    const rr = r * rng.range(0.6, 1.2);
    inkLine(c, [x, y, x + rr * 0.3, y + rr * 0.2], { width: rr * 2, seed: i, wobble: 0, pressure: 0, taperIn: 0, taperOut: 0 });
  }
}

const bbox = (pts: ArrayLike<number>): [number, number, number, number] => {
  let a = Infinity;
  let b = Infinity;
  let c = -Infinity;
  let d = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    a = Math.min(a, pts[i]);
    c = Math.max(c, pts[i]);
    b = Math.min(b, pts[i + 1]);
    d = Math.max(d, pts[i + 1]);
  }
  return [a, b, c, d];
};

const rev = (pts: number[]): number[] => {
  const out: number[] = [];
  for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);
  return out;
};

// ------------------------------------------------------------------------------ volcano

export function generateInkVolcano(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x701c);
  const c = new InkCanvas(S);
  const W = S * rng.range(0.7, 0.88);
  const H = S * rng.range(0.4, 0.52);
  const cx = S / 2 + rng.sym(10 * u);
  const yb = S * INK_BASE;
  const yt = yb - H;
  const cw = W * rng.range(0.15, 0.22);
  const ch = cw * 0.3;
  const lean = rng.sym(cw * 0.15);
  const lx = cx - cw / 2 + lean;
  const rx = cx + cw / 2 + lean;
  const left = jag(quad(cx - W / 2, yb, cx - W * 0.17, yb - H * 0.3, lx, yt + ch * 0.2, 10), 7 * u, seed + 1, 2);
  const right = jag(quad(rx, yt, cx + W * 0.17, yb - H * 0.3, cx + W / 2, yb, 10), 7 * u, seed + 2, 2);
  const back = jag(quad(lx, yt + ch * 0.2, (lx + rx) / 2, yt - ch * 0.9, rx, yt, 6), 2.5 * u, seed + 3, 1);
  const front = quad(lx, yt + ch * 0.2, (lx + rx) / 2, yt + ch * 1.15, rx, yt, 8);
  const outline = [...left, ...back.slice(2), ...right.slice(2)];
  const body = c.body(outline, yb - H * 0.4, yb + 2 * u);
  c.occlude(body);
  // wash: the right flank, and the crater's inside
  c.washIn(body, (x, y) => smooth(cx - W * 0.02, cx + W * 0.3, x + (yb - y) * 0.15) * 0.55);
  const crater = c.body([...back, ...rev(front).slice(2)]);
  c.washIn(crater, () => 0.85);
  // gullies down both flanks from the front rim, more and darker on the right
  const g = Math.round(num(params, 'gullies', 7 + rng.int(5), 0, 20));
  for (let i = 0; i < g; i++) {
    const t = (i + 0.5) / g;
    const [sx, sy] = along(front, t);
    const side = t - 0.5;
    const L = H * rng.range(0.28, 0.62);
    const ex = sx + side * W * 0.55 * (L / H) + rng.sym(8 * u);
    const ey = sy + L;
    const pts = jag(quad(sx, sy + 2 * u, sx + (ex - sx) * 0.3, sy + L * 0.55, ex, ey, 8), 3 * u, seed + 40 + i, 1);
    inkLine(c, pts, { width: (side > 0 ? 1.8 : 1.2) * u, seed: seed + 60 + i, taperIn: 0.2, taperOut: 0.6, clip: body });
  }
  hatch(c, rng, body, bbox(right), 0.42, 0.9, 6 * u, 14 * u, 1.2 * u, (x, y) => smooth(cx + W * 0.04, cx + W * 0.3, x) * (1 - smooth(yb - H * 0.35, yb, y)), seed + 80);
  // the outline: thin on the lit left, heavy on the right
  inkLine(c, left, { width: 2.2 * u, seed: seed + 5, taperIn: 0.55, taperOut: 0.05 });
  inkLine(c, right, { width: 3.8 * u, seed: seed + 6, taperIn: 0.05, taperOut: 0.5 });
  inkLine(c, back, { width: 2 * u, seed: seed + 7, taperIn: 0.1, taperOut: 0.1 });
  inkLine(c, front, { width: 2.8 * u, seed: seed + 8, taperIn: 0.1, taperOut: 0.1 });
  // smoke: a few puffs rising and drifting right
  if (num(params, 'smoke', rng.chance(0.65) ? 1 : 0, 0, 1) > 0.5) {
    let px = (lx + rx) / 2;
    let py = yt - ch;
    let pr = cw * 0.32;
    const n = 3 + rng.int(3);
    for (let i = 0; i < n; i++) {
      px += pr * rng.range(0.5, 1.0);
      py -= pr * rng.range(1.1, 1.5);
      pr *= rng.range(1.05, 1.25);
      if (py - pr < 4 * u) break;
      const puff: number[] = [];
      for (let j = 0; j <= 24; j++) {
        const a = j / 24;
        const rr = pr * (1 + 0.16 * noise1p(a * 7, 7, seed + 200 + i));
        puff.push(px + cosT(a) * rr, py + sinT(a) * rr * 0.8);
      }
      const pb = c.body(puff);
      c.occlude(pb);
      // the shaded lower-right part of the puff outline only
      const arc: number[] = [];
      for (let j = 0; j <= 16; j++) {
        const a = -0.12 + (j / 16) * 0.55;
        const rr = pr * (1 + 0.16 * noise1p(a * 7, 7, seed + 200 + i));
        arc.push(px + cosT(a) * rr, py + sinT(a) * rr * 0.8);
      }
      inkLine(c, arc, { width: 1.8 * u, seed: seed + 90 + i, taperIn: 0.4, taperOut: 0.4 });
    }
  }
  return finish(c);
}

// ------------------------------------------------------------------------------ mesa / butte

export function generateInkMesa(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x3e5a);
  const kind = str(params, 'kind', ['mesa', 'butte'] as const, rng.chance(0.65) ? 'mesa' : 'butte');
  const c = new InkCanvas(S);
  const W = S * (kind === 'mesa' ? rng.range(0.74, 0.9) : rng.range(0.5, 0.62));
  const H = S * (kind === 'mesa' ? rng.range(0.3, 0.4) : rng.range(0.4, 0.5));
  const Wt = W * (kind === 'mesa' ? rng.range(0.55, 0.68) : rng.range(0.42, 0.52));
  const cx = S / 2 + rng.sym(8 * u);
  const yb = S * INK_BASE;
  const ytop = yb - H;
  const ycb = yb - H * rng.range(0.25, 0.35);
  const lean = rng.sym(Wt * 0.04);
  const tlx = cx - Wt / 2 + lean;
  const trx = cx + Wt / 2 + lean;
  const blx = tlx - W * 0.09;
  const brx = trx + W * 0.1;
  const depth = H * 0.07;
  const talusL = jag(quad(cx - W / 2, yb, blx - W * 0.05, ycb + (yb - ycb) * 0.15, blx, ycb, 8), 4 * u, seed + 1, 2);
  const cliffL = jag([blx, ycb, (blx + tlx) / 2 - 3 * u, (ycb + ytop) / 2, tlx, ytop], 8 * u, seed + 2, 3);
  const back = jag([tlx, ytop, (tlx + trx) / 2, ytop - depth * 0.6, trx, ytop], 3 * u, seed + 3, 3);
  const cliffR = jag([trx, ytop, (trx + brx) / 2 + 3 * u, (ycb + ytop) / 2, brx, ycb], 8 * u, seed + 4, 3);
  const talusR = jag(quad(brx, ycb, brx + W * 0.06, ycb + (yb - ycb) * 0.15, cx + W / 2, yb, 8), 4 * u, seed + 5, 2);
  const front = jag(quad(tlx, ytop, (tlx + trx) / 2, ytop + depth * 1.6, trx, ytop, 10), 2 * u, seed + 6, 1);
  const outline = [...talusL, ...cliffL.slice(2), ...back.slice(2), ...cliffR.slice(2), ...talusR.slice(2)];
  const body = c.body(outline, ycb, yb + 2 * u);
  c.occlude(body);
  // the cliff face below the plateau's front edge
  const face = c.body([...front, ...rev(cliffR).slice(0), brx, ycb, blx, ycb, ...rev(cliffL).slice(2)]);
  c.washIn(face, (x) => 0.18 + smooth(cx, trx, x) * 0.5);
  // strata: broken horizontal bands across the face
  const bands = 2 + rng.int(2);
  for (let i = 1; i <= bands; i++) {
    const y = ytop + depth + ((ycb - ytop - depth) * i) / (bands + 1) + rng.sym(3 * u);
    let x = blx;
    while (x < brx) {
      const l = rng.range(60, 170) * u;
      if (rng.chance(0.6)) inkLine(c, [x, y + rng.sym(1.5 * u), x + l * 0.5, y + rng.sym(2 * u), x + l, y + rng.sym(1.5 * u)], { width: 1.2 * u, seed: seed + i * 13 + Math.floor(x), clip: face, taperIn: 0.3, taperOut: 0.3 });
      x += l + rng.range(10, 40) * u;
    }
  }
  // vertical gullies / shade strokes on the right of the face
  hatch(c, rng, face, bbox([blx, ytop, brx, ycb]), 0.08, 1, 5 * u, 18 * u, 1.3 * u, (x) => smooth(cx - Wt * 0.1, trx, x) * 0.95 + 0.05, seed + 70);
  // talus: stipple, denser on the right
  stipple(c, rng, body, [cx - W / 2, ycb, cx + W / 2, yb], Math.round(260 * u * u), 1.1 * u, (x, y) => (0.25 + 0.75 * smooth(cx - W * 0.2, cx + W * 0.4, x)) * (1 - smooth(ycb + (yb - ycb) * 0.4, yb, y)));
  inkLine(c, talusL, { width: 1.8 * u, seed: seed + 11, taperIn: 0.6, taperOut: 0 });
  inkLine(c, cliffL, { width: 2.2 * u, seed: seed + 12, taperIn: 0, taperOut: 0 });
  inkLine(c, back, { width: 2 * u, seed: seed + 13 });
  inkLine(c, front, { width: 2.2 * u, seed: seed + 14 });
  inkLine(c, cliffR, { width: 3.6 * u, seed: seed + 15, taperIn: 0, taperOut: 0 });
  inkLine(c, talusR, { width: 3 * u, seed: seed + 16, taperIn: 0, taperOut: 0.6 });
  return finish(c);
}

// ------------------------------------------------------------------------------ canyon segment

export function generateInkCanyon(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0xca9e);
  const c = new InkCanvas(S);
  const x0 = S * 0.04;
  const x1 = S * 0.96;
  const N = 8;
  const far: number[] = [];
  const floor: number[] = [];
  const near: number[] = [];
  const yMid = S * 0.5 + rng.sym(10 * u);
  const D = S * rng.range(0.16, 0.22);
  const bendA = rng.sym(S * 0.06);
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const x = x0 + (x1 - x0) * t;
    const meander = bendA * sinT(t * 0.5 + rng.sym(0.02)) + rng.sym(4 * u);
    const yf = yMid - D * 0.65 + meander;
    far.push(x, yf);
    floor.push(x, yf + D + rng.sym(3 * u));
    near.push(x, yf + D + S * 0.035 + rng.sym(4 * u));
  }
  const farJ = jag(far, 10 * u, seed + 1, 3);
  const nearJ = jag(near, 7 * u, seed + 2, 3);
  const floorJ = jag(floor, 3 * u, seed + 3, 2);
  const body = c.body([...farJ, ...rev(nearJ)]);
  // fade both ends so segments chain
  const S2 = S;
  for (let y = 0; y < S2; y++)
    for (let x = 0; x < S2; x++) {
      const e = smooth(x0, x0 + S * 0.12, x) * (1 - smooth(x1 - S * 0.12, x1, x));
      body[y * S2 + x] *= e;
    }
  c.occlude(body);
  const wall = c.body([...farJ, ...rev(floorJ)]);
  for (let k = 0; k < S * S; k++) wall[k] *= body[k] > 0 ? Math.min(1, body[k] / Math.max(1e-3, body[k])) : 0;
  c.washIn(wall, (x, y) => {
    const [, fy] = along(floorJ, clamp01((x - x0) / (x1 - x0)));
    return 0.25 + 0.4 * clamp01(1 - (fy - y) / D);
  });
  // strata and gullies on the far wall
  for (let i = 1; i <= 3; i++) {
    const pts: number[] = [];
    for (let j = 0; j <= 24; j++) {
      const t = j / 24;
      const [fx, fy] = along(farJ, t);
      const [, gy] = along(floorJ, t);
      pts.push(fx, fy + (gy - fy) * (i / 4) + rng.sym(1.5 * u));
    }
    inkLine(c, pts, { width: 1.1 * u, seed: seed + 20 + i, clip: wall, opacity: 0.85 });
  }
  hatch(c, rng, wall, bbox([...farJ, ...floorJ]), 0.05, 1, 8 * u, 22 * u, 1.2 * u, (x) => 0.35 + 0.35 * smooth(x0, x1, x), seed + 40);
  // the river on the floor
  const riv: number[] = [];
  for (let j = 0; j <= 30; j++) {
    const t = j / 30;
    const [fx, fy] = along(floorJ, t);
    const [, ny] = along(nearJ, t);
    riv.push(fx, fy + (ny - fy) * 0.45);
  }
  inkLine(c, riv, { width: 1.2 * u, seed: seed + 50, clip: body, wobble: 2 * u, wave: 30 * u });
  inkLine(c, riv.map((v, i) => (i % 2 ? v + 4 * u : v)), { width: 1 * u, seed: seed + 51, clip: body, wobble: 2 * u, wave: 30 * u });
  const fadeClip = newMask(S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) fadeClip[y * S + x] = smooth(x0, x0 + S * 0.08, x) * (1 - smooth(x1 - S * 0.08, x1, x)) > 0.5 ? 1 : 0;
  inkLine(c, farJ, { width: 3.2 * u, seed: seed + 60, clip: fadeClip });
  inkLine(c, nearJ, { width: 2.4 * u, seed: seed + 61, clip: fadeClip });
  // the near rim's lip: short ticks on the ground just beyond it
  for (let j = 2; j < 38; j++) {
    const t = j / 40;
    const [nx, ny] = along(nearJ, t);
    if (rng.chance(0.55)) inkLine(c, [nx, ny + 2 * u, nx + 1.5 * u, ny + rng.range(6, 11) * u], { width: 1.1 * u, seed: seed + 70 + j, clip: fadeClip, taperIn: 0, taperOut: 0.7 });
  }
  return finish(c, 0.5);
}

// ------------------------------------------------------------------------------ glacier / ice field

export function generateInkGlacier(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x91ac);
  const c = new InkCanvas(S);
  const W = S * rng.range(0.74, 0.9);
  const H = S * rng.range(0.28, 0.4);
  const cx = S / 2;
  const yb = S * INK_BASE;
  const n = Math.round(num(params, 'spires', 4 + rng.int(4), 2, 12));
  const top: number[] = [cx - W / 2, yb];
  const peaks: [number, number][] = [];
  for (let i = 0; i <= n * 2; i++) {
    const t = i / (n * 2);
    const x = cx - W / 2 + W * t + rng.sym((W / n) * 0.18);
    const env = 1 - (2 * t - 1) * (2 * t - 1) * 0.75; // taller in the middle
    const peak = i % 2 === 1;
    const y = yb - H * env * (peak ? rng.range(0.55, 1) : rng.range(0.42, 0.68)) - (i === 0 || i === n * 2 ? -H * 0.15 : 0);
    top.push(x, y);
    if (peak) peaks.push([x, y]);
  }
  top.push(cx + W / 2, yb);
  const body = c.body(top, yb - H * 0.45, yb + 2 * u);
  c.occlude(body);
  // facets: from each spire a straight edge down-right; the face right of it is shaded
  const facetLines: number[][] = [];
  for (let i = 0; i < peaks.length; i++) {
    const [px, py] = peaks[i];
    const L = (yb - py) * rng.range(0.45, 0.75);
    const ex = px + L * rng.range(0.15, 0.35);
    const ey = py + L;
    facetLines.push([px, py, ex, ey]);
    const nx = top[(2 * i + 2) * 2 + 2];
    const ny = top[(2 * i + 2) * 2 + 3];
    const shade = c.body([px, py, nx, ny, ex + (nx - px) * 0.6, ey, ex, ey]);
    for (let k = 0; k < S * S; k++) shade[k] *= body[k];
    c.washIn(shade, () => 0.5);
    hatch(c, rng, shade, bbox([px, py, nx, ny, ex, ey]), (ex - px) / L, (ey - py) / L, 4.5 * u, 10 * u, 1 * u, () => 0.6, seed + 30 + i);
  }
  for (let i = 0; i < facetLines.length; i++) inkLine(c, facetLines[i], { width: 1.6 * u, seed: seed + 50 + i, wobble: 0.3 * u, taperIn: 0, taperOut: 0.6, clip: body });
  // crevasses across the lower body
  const cr = 6 + rng.int(8);
  for (let i = 0; i < cr; i++) {
    const x = cx + rng.sym(W * 0.38);
    const y = yb - H * rng.range(0.08, 0.35);
    const l = rng.range(14, 34) * u;
    inkLine(c, quad(x - l / 2, y, x, y + rng.range(2, 5) * u, x + l / 2, y - rng.sym(3 * u), 6), { width: 1.4 * u, seed: seed + 70 + i, clip: body, taperIn: 0.4, taperOut: 0.4 });
  }
  // the outline: rising edges thin, falling (shaded) edges heavy
  const m = top.length >> 1;
  for (let i = 1; i + 2 < m; i++) {
    const ax = top[i * 2];
    const ay = top[i * 2 + 1];
    const bx = top[i * 2 + 2];
    const by = top[i * 2 + 3];
    const falling = by > ay;
    inkLine(c, [ax, ay, bx, by], { width: (falling ? 3.2 : 1.9) * u, seed: seed + 90 + i, wobble: 0.35 * u, taperIn: 0.05, taperOut: 0.05 });
  }
  inkLine(c, [top[0], top[1], top[2], top[3]], { width: 1.8 * u, seed: seed + 2, taperIn: 0.7, taperOut: 0 });
  inkLine(c, [top[(m - 2) * 2], top[(m - 2) * 2 + 1], top[(m - 1) * 2], top[(m - 1) * 2 + 1]], { width: 3 * u, seed: seed + 3, taperIn: 0, taperOut: 0.7 });
  return finish(c);
}

// ------------------------------------------------------------------------------ dunes

export function generateInkDunes(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0xd0e5);
  const c = new InkCanvas(S);
  const n = Math.round(num(params, 'count', 2 + rng.int(2), 1, 4));
  const yb0 = S * INK_BASE;
  for (let i = 0; i < n; i++) {
    // back dunes first: higher on the page, smaller
    const back = n - 1 - i;
    const yb = yb0 - back * S * 0.1;
    const W = S * rng.range(0.5, 0.75) * (1 - back * 0.12);
    const H = W * rng.range(0.26, 0.38);
    const cx = S / 2 + rng.sym(S * 0.14);
    const crestX = cx + W * rng.range(0.05, 0.2);
    const crestY = yb - H;
    const fl = cx - W / 2;
    const fr = cx + W / 2;
    const wind = quad(fl, yb, crestX - W * 0.3, crestY + H * 0.15, crestX, crestY, 16);
    const slip = quad(crestX, crestY, crestX + W * 0.1, crestY + H * 0.3, fr, yb, 16);
    const body = c.body([...wind, ...slip.slice(2)], yb - H * 0.35, yb + 2 * u);
    c.occlude(body);
    // the knife-edge crest seen from above-front: from the crest it curls down toward the base
    const ridge = quad(crestX, crestY, crestX - W * 0.02, crestY + H * 0.55, crestX - W * 0.12, yb - H * 0.02, 16);
    const face = c.body([...ridge, fr, yb, ...rev(slip)]);
    for (let k = 0; k < S * S; k++) face[k] *= body[k];
    c.washIn(face, () => 0.45);
    // slip-face shading: fine strokes running down the slope
    hatch(c, rng, face, bbox([crestX - W * 0.15, crestY, fr, yb]), 0.35, 0.94, 4 * u, 9 * u, 0.9 * u, (x, y) => 0.75 * (1 - smooth(yb - H * 0.3, yb, y)) + 0.1 * (x > 0 ? 1 : 0), seed + 10 + i);
    stipple(c, rng, body, [fl, crestY, crestX, yb], Math.round(30 * u * u), 0.9 * u, (x, y) => 0.4 * (1 - smooth(yb - H * 0.4, yb, y)) * smooth(fl, crestX, x));
    inkLine(c, wind, { width: 1.7 * u, seed: seed + 20 + i, taperIn: 0.7, taperOut: 0.05 });
    inkLine(c, ridge, { width: 2.8 * u, seed: seed + 30 + i, taperIn: 0.05, taperOut: 0.75 });
    inkLine(c, slip, { width: 2.4 * u, seed: seed + 40 + i, taperIn: 0.05, taperOut: 0.7 });
  }
  return finish(c);
}

// ------------------------------------------------------------------------------ swamp tufts

export function generateInkSwamp(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x5a4b);
  const c = new InkCanvas(S);
  const tufts = Math.round(num(params, 'tufts', 4 + rng.int(4), 1, 10));
  const spots: [number, number][] = [];
  for (let i = 0; i < tufts; i++) spots.push([S * 0.5 + rng.sym(S * 0.24), S * rng.range(0.52, 0.78)]);
  spots.sort((a, b) => a[1] - b[1]);
  for (let i = 0; i < spots.length; i++) {
    const [bx, by] = spots[i];
    const sc = rng.range(1.1, 1.6) * (0.75 + (by / S) * 0.4);
    // water lines under the tuft
    const wl = 2 + rng.int(2);
    for (let j = 0; j < wl; j++) {
      const y = by + (3 + j * 6) * u * sc;
      const l = rng.range(30, 70) * u * sc * (1 - j * 0.25);
      const x = bx + rng.sym(10 * u) - l / 2;
      inkLine(c, [x, y, x + l * 0.5, y + rng.sym(1 * u), x + l, y], { width: 1.5 * u, seed: seed + i * 10 + j, taperIn: 0.35, taperOut: 0.35 });
    }
    const blades = 5 + rng.int(6);
    for (let j = 0; j < blades; j++) {
      const a = (j / (blades - 1) - 0.5) * rng.range(0.16, 0.24) + rng.sym(0.02);
      const L = rng.range(30, 70) * u * sc * (1 - Math.abs(a) * 2.5);
      const tx = bx + sinT(a) * L * 1.1 + rng.sym(4 * u);
      const ty = by - cosT(a) * L;
      const bend = rng.sym(10 * u) + a * 40 * u;
      const pts = quad(bx + a * 18 * u, by, bx + a * 18 * u + (tx - bx) * 0.2, by - L * 0.6, tx + bend, ty, 10);
      inkLine(c, pts, { width: 2.1 * u, seed: seed + i * 50 + j, taperIn: 0, taperOut: 0.9, wobble: 0.3 * u });
    }
    // a cattail or two
    const cats = rng.chance(0.6) ? 1 + rng.int(2) : 0;
    for (let j = 0; j < cats; j++) {
      const a = rng.sym(0.05);
      const L = rng.range(55, 85) * u * sc;
      const tx = bx + sinT(a) * L;
      const ty = by - cosT(a) * L;
      inkLine(c, [bx, by, (bx + tx) / 2 + rng.sym(3 * u), (by + ty) / 2, tx, ty], { width: 1.4 * u, seed: seed + i * 70 + j, taperIn: 0, taperOut: 0.2 });
      const hx = bx + sinT(a) * L * 0.78;
      const hy = by - cosT(a) * L * 0.78;
      inkLine(c, [hx, hy + 8 * u * sc, hx + sinT(a) * 4 * u, hy - 8 * u * sc], { width: 6.5 * u * sc, seed: seed + i * 90 + j, taperIn: 0.3, taperOut: 0.3, wobble: 0.2 * u });
    }
  }
  return finish(c, 0.78);
}

// ------------------------------------------------------------------------------ jungle canopy

export function generateInkJungle(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x1a9e);
  const c = new InkCanvas(S);
  const n = Math.round(num(params, 'crowns', 5 + rng.int(4), 2, 10));
  type Crown = { x: number; y: number; r: number };
  const crowns: Crown[] = [];
  for (let i = 0; i < n; i++) {
    const row = i < Math.ceil(n / 2) ? 0 : 1;
    crowns.push({ x: S * 0.5 + rng.sym(S * (row === 0 ? 0.2 : 0.24)), y: S * (row === 0 ? rng.range(0.47, 0.53) : rng.range(0.6, 0.66)), r: rng.range(56, 80) * u });
  }
  crowns.sort((a, b) => a.y - b.y);
  // palms poke out of the back
  const palms = rng.chance(0.7) ? 1 + rng.int(2) : 0;
  for (let p = 0; p < palms; p++) {
    const host = crowns[rng.int(Math.ceil(n / 2))];
    const px = host.x + rng.sym(host.r * 0.5);
    const py = host.y - host.r * rng.range(1.15, 1.45);
    const fr = 5 + rng.int(3);
    for (let j = 0; j < fr; j++) {
      const a = 0.5 + (j / (fr - 1)) * 0.5 + rng.sym(0.03); // left .. right across the top
      const L = rng.range(36, 54) * u;
      const ex = px + cosT(a) * L;
      const ey = py + sinT(a) * L * 0.5 + L * 0.35;
      const pts = quad(px, py, px + cosT(a) * L * 0.6, py + sinT(a) * L * 0.9, ex, ey, 10);
      inkLine(c, pts, { width: 2 * u, seed: seed + p * 30 + j, taperIn: 0, taperOut: 0.8 });
      for (let q = 2; q < 9; q++) {
        const [lx, ly] = along(pts, q / 10);
        inkLine(c, [lx, ly, lx + (ex - px) * 0.05, ly + 6 * u], { width: 1 * u, seed: seed + p * 70 + j * 9 + q, taperIn: 0, taperOut: 0.8, wobble: 0 });
      }
    }
    inkLine(c, [px, py, px + rng.sym(4 * u), host.y - host.r * 0.6], { width: 2.4 * u, seed: seed + 99 + p, taperIn: 0, taperOut: 0.3 });
  }
  const yLow = Math.max(...crowns.map((k) => k.y));
  for (let i = 0; i < crowns.length; i++) {
    const { x, y, r } = crowns[i];
    const bumps = 5 + rng.int(3);
    const top: number[] = [];
    for (let j = 0; j <= 48; j++) {
      const t = j / 48; // 0 = left, 1 = right, over the top
      const a = 0.5 + t * 0.5;
      const f = t * bumps - Math.floor(t * bumps);
      const scal = 1 - (2 * f - 1) * (2 * f - 1);
      const rr = r * (0.86 + 0.14 * scal);
      top.push(x + cosT(a) * rr, y + sinT(a) * rr);
    }
    const under: number[] = [];
    for (let j = 0; j <= 16; j++) {
      const t = j / 16;
      const a = t * 0.5; // right .. left across the bottom, flattened
      under.push(x + cosT(a) * r * 0.86, y + sinT(a) * r * 0.42);
    }
    const body = c.body([...top, ...under.slice(2)], y, y + r * 0.45 + (yLow - y) * 0.2);
    c.occlude(body);
    c.washIn(body, (px, py) => smooth(x - r * 0.1, x + r * 0.85, px + (py - y) * 0.4) * 0.6);
    // leaf scallops inside, toward the upper left
    const marks = 3 + rng.int(4);
    for (let j = 0; j < marks; j++) {
      const a = rng.range(0.55, 0.95);
      const d = r * rng.range(0.25, 0.6);
      const mx = x + cosT(a) * d;
      const my = y + sinT(a) * d + r * 0.15;
      const w = r * rng.range(0.16, 0.26);
      inkLine(c, quad(mx - w, my, mx, my - w * 0.65, mx + w, my, 8), { width: 1.3 * u, seed: seed + i * 40 + j, clip: body, taperIn: 0.3, taperOut: 0.3 });
    }
    // curved shade strokes on the right
    for (let j = 0; j < 9; j++) {
      const a = 0.02 + j * 0.03 + rng.sym(0.01);
      const d0 = r * 0.55;
      const sx = x + cosT(-a + 0.04) * d0;
      const sy = y - sinT(a) * d0 * 0.9 + r * 0.05;
      inkLine(c, quad(sx, sy - r * 0.1, sx + r * 0.12, sy, sx + r * 0.05, sy + r * 0.18, 6), { width: 1.2 * u, seed: seed + i * 60 + j, clip: body, taperIn: 0.4, taperOut: 0.5 });
    }
    const half = (top.length >> 2) << 1; // an even index: points are (x, y) pairs
    inkLine(c, top.slice(0, half + 2), { width: 2 * u, seed: seed + i * 7, taperIn: 0.4, taperOut: 0 });
    inkLine(c, top.slice(half), { width: 3.2 * u, seed: seed + i * 7 + 1, taperIn: 0, taperOut: 0.05 });
    inkLine(c, under.slice(0, 18), { width: 2.4 * u, seed: seed + i * 7 + 2, taperIn: 0, taperOut: 0.8 });
  }
  return finish(c, 0.8);
}
