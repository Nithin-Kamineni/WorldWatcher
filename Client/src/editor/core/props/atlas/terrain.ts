/** Ink atlas terrain (ART5) - the gaps KMA and Wonderdraft's inked sets leave: volcano, mesa /
 * butte, canyon segment, glacier / ice field, dunes, swamp tufts, jungle canopy clump.
 *
 * Side-on 3/4 symbols like WD's inked mountains: light from the left, so the right-hand lines are
 * heavier and the right flank carries wash and hatching; an opaque white body fading toward the
 * base (sample_color takes the land colour). Black ink only - the existing recolour tints it. */
import { clamp, clamp01, cosT, noise1, noise1p, Rng, sinT, smooth } from '../math';
import { along, InkCanvas, inkLine, jag, quad, type Box } from '../ink';
import { fillPolygon, newMask, strokePolyline, type Mask } from '../raster';
import { num, sizeOf, str, type PropImage, type PropParams } from '../types';

/** Ground line as a fraction of the height: where the anchor sits (symbols stand on it). */
export const INK_BASE = 0.86;

export function finish(c: InkCanvas, anchorY = INK_BASE): PropImage {
  return { width: c.size, height: c.size, rgba: c.toRGBA8(), anchorX: 0.5, anchorY };
}

/** Short parallel strokes along (dx, dy), inside `body` (> 0.5), where `want(x, y)` passes. */
export function hatch(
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

export function stipple(c: InkCanvas, rng: Rng, body: Mask, box: [number, number, number, number], count: number, r: number, want: (x: number, y: number) => number): void {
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

export const bbox = (pts: ArrayLike<number>): [number, number, number, number] => {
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

export const rev = (pts: number[]): number[] => {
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

/** A gorge running left-right, seen from above and in front. The FAR wall is the visible cliff:
 * its rim is notched by gullies, and engraved hachures fall from the rim down the face - long,
 * heavy and dense on the shaded right side of each buttress, short and sparse on the lit side,
 * leaning into the nearest gully. At its foot a river threads the floor; the NEAR rim is a heavy
 * edge with short hachures hanging from it into the cut. Both ends fade so segments chain. */
export function generateInkCanyon(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0xca9f);
  const c = new InkCanvas(S);
  const x0 = S * 0.04;
  const x1 = S * 0.96;
  const yMid = S * 0.5 + rng.sym(8 * u);
  const D = S * rng.range(0.17, 0.22); // far-face height
  const bend = rng.sym(S * 0.05);
  const ph = rng.sym(0.1);
  const centre = (x: number): number => yMid + bend * sinT(((x - x0) / (x1 - x0)) * 0.5 + ph);
  // gully notches across the rim
  const ng = Math.round(num(params, 'gullies', 4 + rng.int(3), 2, 9));
  const notch: number[] = [];
  for (let i = 0; i < ng; i++) notch.push(x0 + ((x1 - x0) * (i + 0.5 + rng.sym(0.28))) / ng);
  const notchDepth = notch.map(() => D * rng.range(0.06, 0.13));
  const notchW = notch.map(() => ((x1 - x0) / ng) * rng.range(0.1, 0.18));
  const rimAt = (x: number): number => {
    let y = centre(x) - D * 0.55 + noise1(x / (90 * u), seed + 1) * 13 * u + noise1(x / (16 * u), seed + 8) * 3 * u + noise1(x / (6 * u), seed + 2) * 1.2 * u;
    for (let i = 0; i < ng; i++) {
      const d = Math.abs(x - notch[i]) / notchW[i];
      if (d < 1) y += notchDepth[i] * (1 - d) * (1 - d * 0.5);
    }
    return y;
  };
  const floorAt = (x: number): number => centre(x) + D * 0.45 + noise1(x / (40 * u), seed + 3) * 3 * u;
  const nearAt = (x: number): number => floorAt(x) + S * 0.045 + noise1(x / (30 * u), seed + 4) * 4 * u + noise1(x / (8 * u), seed + 5) * 1.5 * u;
  const N = 96;
  const far: number[] = [];
  const floor: number[] = [];
  const near: number[] = [];
  for (let i = 0; i <= N; i++) {
    const x = x0 + ((x1 - x0) * i) / N;
    far.push(x, rimAt(x));
    floor.push(x, floorAt(x));
    near.push(x, nearAt(x));
  }
  // body: a strip of plateau above the far rim down to below the near rim, ends faded
  const top = far.map((v, i) => (i % 2 ? v - 16 * u : v));
  const bot = near.map((v, i) => (i % 2 ? v + 14 * u : v));
  const body = c.body([...top, ...rev(bot)]);
  const endFade = (x: number): number => smooth(x0, x0 + S * 0.1, x) * (1 - smooth(x1 - S * 0.1, x1, x));
  // per-column caches (the body / wash loops would otherwise re-evaluate the rim noise per pixel)
  const colRim = new Float32Array(S);
  const colNear = new Float32Array(S);
  const colFloor = new Float32Array(S);
  const colFade = new Float32Array(S);
  for (let x = 0; x < S; x++) {
    colRim[x] = rimAt(x + 0.5);
    colNear[x] = nearAt(x + 0.5);
    colFloor[x] = floorAt(x + 0.5);
    colFade[x] = endFade(x + 0.5);
  }
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const k = y * S + x;
      if (body[k] <= 0) continue;
      // soft plateau edges above and below: the cut matters, not the strip
      const yf = colRim[x];
      const yn = colNear[x];
      const v = y < yf ? smooth(yf - 16 * u, yf - 4 * u, y) : y > yn ? 1 - smooth(yn + 3 * u, yn + 14 * u, y) : 1;
      body[k] *= colFade[x] * v;
    }
  c.occlude(body);
  const face = c.body([...far, ...rev(floor)]);
  const cut = c.body([...floor, ...rev(near)]);
  // gully phase: where x sits between its left and right notch (0 = just right of a gully)
  const phase = (x: number): number => {
    let l = x0 - (x1 - x0) / ng;
    let r = x1 + (x1 - x0) / ng;
    for (const n of notch) {
      if (n <= x && n > l) l = n;
      if (n > x && n < r) r = n;
    }
    return (x - l) / Math.max(1, r - l);
  };
  const nearestGully = (x: number): number => {
    let b = notch[0];
    for (const n of notch) if (Math.abs(n - x) < Math.abs(b - x)) b = n;
    return b;
  };
  c.washIn(face, (x, y) => {
    const yf = colRim[x];
    const yb = colFloor[x];
    const down = clamp01((y - yf) / Math.max(1, yb - yf));
    // the shade ramps in softly after each gully and its edge wanders down the face, so the
    // buttresses don't read as straight-sided panels
    const p = phase(x + (y - yf) * 0.08 + noise1(y / (9 * u), seed + 21) * 7 * u);
    return (0.1 + 0.28 * smooth(0.3, 0.95, p) * smooth(0, 0.32, p) + 0.25 * down) * colFade[x];
  });
  c.washIn(cut, (x) => 0.7 * colFade[x]);
  // Two cliff tiers (Holmes' canyon engravings): rim -> a broken ledge -> floor. Hachures fall
  // down each tier: long, heavy and dense on the shaded side of a buttress, short and thin on
  // the lit side, leaning into the nearest gully.
  const ledgeAt = (x: number): number => rimAt(x) + (floorAt(x) - rimAt(x)) * (0.5 + 0.17 * noise1(x / (34 * u), seed + 7) + 0.05 * noise1(x / (9 * u), seed + 17));
  const tier = (yTop: (x: number) => number, yBot: (x: number) => number, salt: number, gain: number): void => {
    const step = 3.2 * u;
    let i = 0;
    for (let x = x0 + rng.f() * step; x < x1; x += step * rng.range(0.75, 1.25), i++) {
      const e = endFade(x);
      if (e < 0.05 || rng.f() > 0.3 + 0.7 * e) continue;
      const shade = smooth(0.35, 0.95, phase(x));
      const yf = yTop(x) + 1.2 * u;
      const H = yBot(x) - yf;
      if (H < 4 * u) continue;
      if (rng.f() > 0.6 + 0.4 * shade) continue;
      const L = H * (0.3 + 0.7 * shade) * rng.range(0.55, 1.0) * gain;
      const g = nearestGully(x);
      const lean = clamp((g - x) * 0.12, -7 * u, 7 * u);
      const w = (0.7 + 0.9 * shade) * u;
      inkLine(c, [x, yf, x + lean * 0.4 + rng.sym(0.8 * u), yf + L * 0.5, x + lean, yf + L], { width: w, seed: seed + salt + i, wobble: 0.6 * u, wave: 14 * u, taperIn: 0.05, taperOut: 0.85, clip: face, opacity: e });
    }
  };
  tier(rimAt, ledgeAt, 100, 1);
  tier(ledgeAt, floorAt, 700, 0.95);
  // the ledge itself: broken, following the rim's shape
  {
    let x = x0 + rng.range(4, 20) * u;
    let li = 0;
    while (x < x1) {
      const l = rng.range(22, 70) * u;
      if (rng.chance(0.55)) {
        const pts: number[] = [];
        for (let j = 0; j <= 10; j++) {
          const xx = Math.min(x1, x + (l * j) / 10);
          pts.push(xx, ledgeAt(xx));
        }
        inkLine(c, pts, { width: 1.3 * u, seed: seed + 50 + li, taperIn: 0.25, taperOut: 0.25, clip: face, opacity: endFade(x + l / 2) });
      }
      x += l + rng.range(6, 24) * u;
      li++;
    }
  }
  // gullies: from each notch partway down the face, wobbling
  for (let gi = 0; gi < ng; gi++) {
    const gx = notch[gi];
    const e = endFade(gx);
    if (e < 0.1) continue;
    const yf = rimAt(gx);
    const yb = floorAt(gx);
    const L = (yb - yf) * rng.range(0.32, 0.68);
    const drift = rng.sym(10 * u);
    const pts = jag([gx, yf, gx + drift * 0.3 + rng.sym(4 * u), yf + L * 0.5, gx + drift + rng.sym(5 * u), yf + L], 4 * u, seed + 30 + gi, 2);
    inkLine(c, pts, { width: 1.35 * u, seed: seed + 40 + gi, taperIn: 0, taperOut: 0.9, clip: face, opacity: e });
  }
  // the river threading the floor
  const riv: number[] = [];
  const riv2: number[] = [];
  for (let j = 0; j <= 48; j++) {
    const x = x0 + ((x1 - x0) * j) / 48;
    const yb = floorAt(x);
    const yn = nearAt(x);
    const y = yb + (yn - yb) * (0.45 + 0.18 * sinT(j / 13 + ph));
    riv.push(x, y - 1.6 * u);
    riv2.push(x, y + 1.6 * u);
  }
  const fadeClip = newMask(S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) fadeClip[y * S + x] = colFade[x] > 0.5 ? 1 : 0;
  inkLine(c, riv, { width: 1 * u, seed: seed + 60, clip: fadeClip, wobble: 1 * u, wave: 24 * u });
  inkLine(c, riv2, { width: 1 * u, seed: seed + 61, clip: fadeClip, wobble: 1 * u, wave: 24 * u });
  // the rims: far rim medium, near rim heavy (it overhangs the cut)
  inkLine(c, floor, { width: 1.3 * u, seed: seed + 62, clip: fadeClip, opacity: 0.8 });
  inkLine(c, far, { width: 2.4 * u, seed: seed + 63, clip: fadeClip, wobble: 0.5 * u });
  inkLine(c, near, { width: 3 * u, seed: seed + 64, clip: fadeClip, wobble: 0.5 * u });
  // short hachures hanging from the near rim into the cut, and a few on the far plateau edge
  let j = 0;
  for (let x = x0 + 6 * u; x < x1 - 6 * u; x += rng.range(3, 10) * u, j++) {
    const e = endFade(x);
    if (rng.f() > e) continue;
    const yn = nearAt(x);
    const L = rng.range(4, 14) * u;
    inkLine(c, [x, yn - 1 * u, x + rng.sym(1.2 * u), yn - L], { width: 1.2 * u, seed: seed + 200 + j, taperIn: 0, taperOut: 0.8, wobble: 0.2 * u });
  }
  j = 0;
  for (let x = x0 + 8 * u; x < x1 - 8 * u; x += rng.range(8, 16) * u, j++) {
    const e = endFade(x);
    if (rng.f() > e * 0.7) continue;
    const yf = rimAt(x);
    inkLine(c, [x, yf - rng.range(4, 9) * u, x + rng.sym(1 * u), yf - 1.5 * u], { width: 0.9 * u, seed: seed + 400 + j, taperIn: 0.6, taperOut: 0.1, wobble: 0.2 * u });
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

/** One arching frond / leaf: a quadratic midrib from the crown out and down. */
function frondRib(px: number, py: number, a: number, L: number, droop: number): number[] {
  const ex = px + cosT(a) * L;
  const ey = py + sinT(a) * L * 0.55 + L * droop;
  const cx = px + cosT(a) * L * 0.55;
  const cy = py + sinT(a) * L * 0.55 - L * 0.22;
  return quad(px, py, cx, cy, ex, ey, 14);
}

/** A dense tropical stand, side-on like Blaeu's palm groves: rows of palms (feathered fronds
 * arching out of a crown, ringed trunks) and broad-leaf "banana" crowns (long split leaves with
 * a midrib) over a band of low scalloped undergrowth. Back rows first, each tree's silhouette
 * hides what is behind it; shade and hatching on the right. Distinct from WD's round forest
 * trees on purpose. */
export function generateInkJungle(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x1a9f);
  const c = new InkCanvas(S);
  const yBase = S * 0.8;
  const n = Math.round(num(params, 'trees', 7 + rng.int(4), 2, 12));
  type Tree = { x: number; y: number; h: number; kind: 'palm' | 'broad'; s: number };
  const trees: Tree[] = [];
  for (let i = 0; i < n; i++) {
    const row = i % 3; // 0 back .. 2 front
    const y = yBase - (2 - row) * 16 * u + rng.sym(4 * u);
    const x = S * 0.5 + ((i + 0.5) / n - 0.5) * S * 0.64 + rng.sym(14 * u);
    const s = rng.range(0.8, 1.1) * (0.82 + row * 0.1);
    const kind = rng.chance(0.55) ? 'palm' : 'broad';
    trees.push({ x, y, s, kind, h: (kind === 'palm' ? rng.range(120, 178) : rng.range(48, 86)) * u * s });
  }
  trees.sort((p, q) => p.y - q.y);
  const strokeBody = (m: Mask, pts: number[], r0: number, r1: number): Mask => {
    const np = pts.length >> 1;
    const radii: number[] = [];
    for (let j = 0; j < np; j++) radii.push(r0 + ((r1 - r0) * j) / Math.max(1, np - 1));
    strokePolyline(S, m, pts, radii);
    return m;
  };
  for (let ti = 0; ti < trees.length; ti++) {
    const t = trees[ti];
    const sd = seed + ti * 977;
    const lean = rng.sym(0.12) * t.h;
    const topX = t.x + lean;
    const topY = t.y - t.h;
    const trunk = quad(t.x, t.y, t.x + lean * 0.2, t.y - t.h * 0.5, topX, topY, 12);
    const tw = (t.kind === 'palm' ? 4.2 : 5) * u * t.s;
    const body = strokeBody(newMask(S), trunk, tw * 1.25, tw * 0.75);
    const fronds: number[][] = [];
    const leafW: number[] = [];
    if (t.kind === 'palm') {
      const nf = 7 + rng.int(3);
      for (let j = 0; j < nf; j++) {
        // fan across the top: left .. up .. right, the outer ones droop most
        const a = 0.5 + (j / (nf - 1)) * 0.5 + rng.sym(0.025);
        const side = Math.abs(j / (nf - 1) - 0.5) * 2;
        const L = rng.range(48, 66) * u * t.s * (0.75 + 0.25 * side);
        fronds.push(frondRib(topX, topY, a, L, 0.15 + 0.45 * side));
        leafW.push(9 * u * t.s);
      }
    } else {
      // an uneven fan: skewed to one side, irregular gaps, each leaf its own length and droop
      // (an evenly spaced, mirror-image fan read as a stencil)
      const nl = 4 + rng.int(4);
      const skew = rng.sym(0.08);
      const a0 = 0.52 + Math.max(0, skew);
      const a1 = 0.98 + Math.min(0, skew);
      const gaps: number[] = [];
      let total = 0;
      for (let j = 0; j < nl - 1; j++) {
        const g = rng.range(0.55, 1.45);
        gaps.push(g);
        total += g;
      }
      let acc = 0;
      for (let j = 0; j < nl; j++) {
        const pos = j === 0 ? 0 : (acc += gaps[j - 1]) / total;
        const a = a0 + pos * (a1 - a0) + rng.sym(0.02);
        const side = Math.abs(pos - 0.5) * 2;
        const L = rng.range(40, 68) * u * t.s * (1 - side * rng.range(0, 0.25));
        fronds.push(frondRib(topX, topY, a, L, (0.15 + 0.55 * side) * rng.range(0.7, 1.3)));
        leafW.push(rng.range(8, 13) * u * t.s);
      }
    }
    // the crown's silhouette: each frond as a thick stroke, tapering to the tip
    for (let j = 0; j < fronds.length; j++) strokeBody(body, fronds[j], leafW[j] * 0.75, leafW[j] * 0.35);
    const R = 90 * u * t.s;
    const tb: Box = [Math.min(t.x, topX) - R, topY - R, Math.max(t.x, topX) + R, t.y + tw * 2];
    c.occlude(body, tb);
    c.washIn(body, (x, y) => smooth(topX - 10 * u, topX + 50 * u * t.s, x + (y - topY) * 0.3) * 0.45, tb);
    // trunk: two sides (heavy right) and ring ticks (palms) / a few bark strokes
    const tl = trunk.map((v, k) => (k % 2 ? v : v - tw * 0.75));
    const tr = trunk.map((v, k) => (k % 2 ? v : v + tw * 0.75));
    inkLine(c, tl, { width: 1.2 * u, seed: sd + 1, taperIn: 0, taperOut: 0.2 });
    inkLine(c, tr, { width: 2 * u, seed: sd + 2, taperIn: 0, taperOut: 0.2 });
    const rings = Math.round(t.h / (9 * u));
    for (let r = 1; r < rings; r++) {
      const [rx, ry] = along(trunk, r / rings);
      if (t.kind === 'palm') inkLine(c, [rx - tw * 0.7, ry - 1 * u, rx, ry + 1.2 * u, rx + tw * 0.75, ry - 0.5 * u], { width: 0.9 * u, seed: sd + 10 + r, wobble: 0.2 * u, taperIn: 0.2, taperOut: 0.1, clip: body });
      else if (r % 2 === 0) inkLine(c, [rx + tw * 0.2, ry - 3 * u, rx + tw * 0.3, ry + 3 * u], { width: 0.8 * u, seed: sd + 10 + r, wobble: 0.2 * u, clip: body });
    }
    // fronds / leaves
    for (let j = 0; j < fronds.length; j++) {
      const rib = fronds[j];
      const right = rib[rib.length - 2] > topX;
      if (t.kind === 'palm') {
        inkLine(c, rib, { width: (right ? 1.9 : 1.4) * u, seed: sd + 30 + j, taperIn: 0, taperOut: 0.7 });
        // leaflets: drooping strokes off both sides of the rib, shorter toward the tip
        const nl = 11;
        for (let q = 1; q < nl; q++) {
          const tt = q / nl;
          const [lx, ly] = along(rib, tt);
          const [mx, my] = along(rib, Math.min(1, tt + 0.03));
          let dx = mx - lx;
          let dy = my - ly;
          const dl = Math.sqrt(dx * dx + dy * dy) || 1;
          dx /= dl;
          dy /= dl;
          const ll = leafW[j] * (1 - tt * 0.6) * rng.range(0.8, 1.1);
          for (const sgn of [-1, 1]) {
            // perpendicular, pulled down and forward (the leaflets hang)
            const ex = lx + (-dy * sgn + dx * 0.6) * ll;
            const ey = ly + (dx * sgn + dy * 0.6) * ll + ll * 0.55;
            inkLine(c, [lx, ly, ex, ey], { width: (right ? 1.1 : 0.85) * u, seed: sd + 100 + j * 31 + q * 2 + (sgn > 0 ? 1 : 0), wobble: 0.15 * u, taperIn: 0, taperOut: 0.8 });
          }
        }
      } else {
        // a long leaf: two outline edges bulging from the rib, split here and there
        const left: number[] = [];
        const rgt: number[] = [];
        const np = rib.length >> 1;
        for (let q = 0; q < np; q++) {
          const tt = q / (np - 1);
          const i0 = Math.max(0, q - 1);
          const i1 = Math.min(np - 1, q + 1);
          let dx = rib[i1 * 2] - rib[i0 * 2];
          let dy = rib[i1 * 2 + 1] - rib[i0 * 2 + 1];
          const dl = Math.sqrt(dx * dx + dy * dy) || 1;
          dx /= dl;
          dy /= dl;
          const w = leafW[j] * sinT(tt * 0.5) * (tt < 0.12 ? tt / 0.12 : 1) * 0.9;
          left.push(rib[q * 2] + dy * w, rib[q * 2 + 1] - dx * w);
          rgt.push(rib[q * 2] - dy * w, rib[q * 2 + 1] + dx * w);
        }
        const lt = right ? 0.35 : 0.08;
        fillPolygon(S, [...left, ...rev(rgt)], (x, y, cc) => {
          const k = y * S + x;
          const v = lt * cc;
          if (v > c.wash[k]) c.wash[k] = v;
        });
        inkLine(c, left, { width: (right ? 1.6 : 1.2) * u, seed: sd + 40 + j, taperIn: 0.1, taperOut: 0.3 });
        inkLine(c, rgt, { width: (right ? 2.2 : 1.6) * u, seed: sd + 50 + j, taperIn: 0.1, taperOut: 0.3 });
        inkLine(c, rib, { width: 0.9 * u, seed: sd + 60 + j, taperIn: 0, taperOut: 0.6 });
        // side veins / tears
        for (let q = 2; q < np - 2; q += 2) {
          const sgn = q % 4 === 0 ? 1 : -1;
          const ex = (sgn > 0 ? left : rgt)[q * 2 + 2];
          const ey = (sgn > 0 ? left : rgt)[q * 2 + 3];
          inkLine(c, [rib[q * 2], rib[q * 2 + 1], ex, ey], { width: 0.7 * u, seed: sd + 70 + j * 17 + q, wobble: 0, taperIn: 0.2, taperOut: 0.4 });
        }
      }
    }
  }
  // undergrowth: a band of low scalloped bushes and fern tufts across the feet
  const ux0 = S * 0.5 - S * 0.36;
  const ux1 = S * 0.5 + S * 0.36;
  let bx = ux0;
  let bi = 0;
  let brow = 0;
  while (brow < 2) {
    if (bx >= ux1 - (brow === 0 ? 20 * u : 0)) {
      brow++;
      bx = ux0 - rng.range(4, 14) * u;
      continue;
    }
    const r = rng.range(16, 28) * u * (brow === 0 ? 0.9 : 1);
    const cx = bx + r;
    const cy = yBase + rng.sym(4 * u) + (brow === 0 ? -10 : 5) * u;
    const top: number[] = [];
    const lobes = 3 + rng.int(2);
    for (let j = 0; j <= 30; j++) {
      const tt = j / 30;
      const a = 0.5 + tt * 0.5;
      const f = tt * lobes - Math.floor(tt * lobes);
      const rr = r * (0.82 + 0.18 * (1 - (2 * f - 1) * (2 * f - 1)));
      top.push(cx + cosT(a) * rr, cy + sinT(a) * rr * 0.75);
    }
    const b = c.body([...top, cx + r * 0.9, cy + 6 * u, cx - r * 0.9, cy + 6 * u], cy, cy + 8 * u);
    c.occlude(b);
    c.washIn(b, (x) => smooth(cx - r * 0.2, cx + r, x) * 0.4);
    const half = (top.length >> 2) << 1;
    inkLine(c, top.slice(0, half + 2), { width: 1.3 * u, seed: seed + 500 + bi, taperIn: 0.5, taperOut: 0 });
    inkLine(c, top.slice(half), { width: 2.2 * u, seed: seed + 600 + bi, taperIn: 0, taperOut: 0.3 });
    for (let j = 0; j < 3; j++) {
      const sx = cx + rng.range(0.05, 0.6) * r;
      const sy = cy - rng.range(0.1, 0.5) * r * 0.75;
      inkLine(c, quad(sx - 3 * u, sy - 3 * u, sx, sy, sx + 2 * u, sy + 4 * u, 4), { width: 0.9 * u, seed: seed + 700 + bi * 5 + j, clip: b, taperIn: 0.3, taperOut: 0.5 });
    }
    bx += r * rng.range(1.3, 1.7);
    bi++;
  }
  // the ground line under it all, broken
  for (let j = 0; j < 4; j++) {
    const x = ux0 + ((ux1 - ux0) * j) / 4 + rng.sym(10 * u);
    const l = rng.range(30, 60) * u;
    const y = yBase + 12 * u + rng.sym(2 * u);
    inkLine(c, [x, y, x + l * 0.5, y + rng.sym(1.5 * u), x + l, y], { width: 1.2 * u, seed: seed + 800 + j, taperIn: 0.4, taperOut: 0.4 });
  }
  return finish(c, 0.8);
}
