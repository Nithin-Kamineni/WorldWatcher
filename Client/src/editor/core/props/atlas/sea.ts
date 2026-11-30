/** Ink atlas sea symbols (ART5, Plan/09 §6 gaps): a reef and a whirlpool.
 *
 * These sit ON WATER, so unlike the land symbols they have no white `sample_color` body: the
 * output is black ink plus a translucent greyscale tint (`PropDef.paintable === false`; place
 * them with drawMode 'normal'). The only opaque fill is a reef's rocks, which are solid things
 * standing out of the sea - a light grey the recolour can tint. */
import { clamp01, cosT, Rng, sinT, smooth } from '../math';
import { InkCanvas, inkLine, jag, quad } from '../ink';
import { newMask, PropCanvas, type Mask } from '../raster';
import { num, sizeOf, type PropImage, type PropParams } from '../types';
import { bbox, hatch } from './terrain';

/** Rocks (c.fill, opaque light grey shaded by c.wash) + a translucent water tint + ink. `tint`
 * is coverage 0..1 of the tint; `tintLight` true = a pale shoal (white), false = deep water
 * (dark). */
function finishSea(c: InkCanvas, tint: Mask, tintLight: boolean, anchorY: number): PropImage {
  const S = c.size;
  const cv = new PropCanvas(S);
  const tg = tintLight ? 255 : 28;
  const ta = tintLight ? 0.42 : 0.5;
  for (let k = 0; k < S * S; k++) {
    const t = tint[k];
    if (t > 0) cv.over(k, tg, tg, tg, t * ta);
    const f = c.fill[k];
    if (f > 0) {
      const g = 236 * (1 - c.wash[k] * 0.55);
      cv.over(k, g, g, g, f);
    }
    const i = c.ink[k];
    if (i > 0) cv.over(k, 18, 16, 16, i);
  }
  return { width: S, height: S, rgba: cv.toRGBA8(), anchorX: 0.5, anchorY };
}

/** The engraver's wave mark: a little double arch, like a pair of gull wings. */
function waveMark(c: InkCanvas, x: number, y: number, w: number, u: number, seed: number): void {
  inkLine(c, quad(x - w, y, x - w * 0.5, y - w * 0.45, x, y, 6), { width: 1.1 * u, seed, wobble: 0.15 * u, taperIn: 0.3, taperOut: 0.1 });
  inkLine(c, quad(x, y, x + w * 0.5, y - w * 0.45, x + w, y, 6), { width: 1.1 * u, seed: seed + 1, wobble: 0.15 * u, taperIn: 0.1, taperOut: 0.3 });
}

// ------------------------------------------------------------------------------ reef

/** A chain of rocks and coral breaking the surface: jagged low rocks (shaded right, waterline
 * foam under each), coral sprigs between them, a pale shoal around the chain edged with the
 * chart-maker's dotted danger line, and wave marks in the open water round it. */
export function generateInkReef(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x7eef);
  const c = new InkCanvas(S);
  const tint = newMask(S);
  // the chain: a gentle curve across the stamp
  const ax = S * rng.range(0.2, 0.26);
  const bx = S * rng.range(0.74, 0.8);
  const ay = S * 0.5 + rng.sym(S * 0.08);
  const by = S * 0.5 + rng.sym(S * 0.08);
  const chain = quad(ax, ay, S * 0.5 + rng.sym(S * 0.08), S * 0.5 + rng.sym(S * 0.14), bx, by, 24);
  const n = Math.round(num(params, 'rocks', 6 + rng.int(5), 2, 14));
  type Rock = { x: number; y: number; r: number };
  const rocks: Rock[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n + rng.sym(0.3 / n);
    const k = Math.min(chain.length / 2 - 1, Math.max(0, Math.round(t * (chain.length / 2 - 1))));
    const mid = 1 - Math.abs(t - 0.5) * 1.3;
    rocks.push({ x: chain[k * 2] + rng.sym(8 * u), y: chain[k * 2 + 1] + rng.sym(10 * u), r: rng.range(11, 18) * u + 16 * u * mid * rng.f() });
  }
  rocks.sort((p, q) => p.y - q.y);
  // the shoal: union of soft discs around the rocks
  const shoalR = (r: Rock): number => r.r * 2.1 + 14 * u;
  const field = newMask(S);
  for (const r of rocks) {
    const R = shoalR(r);
    for (let y = Math.max(0, Math.floor(r.y - R)); y <= Math.min(S - 1, Math.ceil(r.y + R)); y++)
      for (let x = Math.max(0, Math.floor(r.x - R)); x <= Math.min(S - 1, Math.ceil(r.x + R)); x++) {
        const ex = x + 0.5 - r.x;
        const ey = (y + 0.5 - r.y) * 1.35;
        const d = Math.sqrt(ex * ex + ey * ey) / R;
        if (d < 1) field[y * S + x] += (1 - d * d) * (1 - d * d);
      }
  }
  for (let k = 0; k < S * S; k++) tint[k] = smooth(0.25, 0.6, field[k]);
  // dotted danger line: dots where the field crosses its edge level
  {
    const lvl = 0.25;
    let dots = 0;
    for (let y = 2; y < S - 2; y += 3)
      for (let x = 2; x < S - 2; x += 3) {
        const k = y * S + x;
        const v = field[k] - lvl;
        const vx = field[k + 3] - lvl;
        const vy = field[k + 3 * S] - lvl;
        if ((v > 0) === (vx > 0) && (v > 0) === (vy > 0)) continue;
        if (((x * 7 + y * 13) >> 2) % 3 !== 0) continue; // thin them to a dotted line
        inkLine(c, [x, y, x + 0.6 * u, y + 0.3 * u], { width: 2.2 * u, seed: dots++, wobble: 0, pressure: 0, taperIn: 0, taperOut: 0 });
      }
  }
  // open-water wave marks outside the shoal
  const wm = Math.round(num(params, 'waves', 7 + rng.int(6), 0, 20));
  let placed = 0;
  for (let tries = 0; tries < 200 && placed < wm; tries++) {
    const x = rng.range(S * 0.1, S * 0.9);
    const y = rng.range(S * 0.18, S * 0.82);
    const k = Math.floor(y) * S + Math.floor(x);
    if (field[k] > 0.05) continue;
    waveMark(c, x, y, rng.range(7, 11) * u, u, seed + 300 + placed * 3);
    placed++;
  }
  // coral sprigs between the rocks
  const corals = 3 + rng.int(4);
  for (let i = 0; i < corals; i++) {
    const k = 1 + rng.int(chain.length / 2 - 2);
    const x = chain[k * 2] + rng.sym(10 * u);
    const y = chain[k * 2 + 1] + rng.range(4, 16) * u;
    const h = rng.range(9, 16) * u;
    const sd = seed + 500 + i * 13;
    inkLine(c, [x, y, x + rng.sym(2 * u), y - h], { width: 1.4 * u, seed: sd, taperIn: 0, taperOut: 0.5 });
    for (let j = 0; j < 3; j++) {
      const s = rng.range(0.3, 0.75);
      const side = j % 2 ? 1 : -1;
      const bxx = x;
      const byy = y - h * s;
      inkLine(c, quad(bxx, byy, bxx + side * h * 0.3, byy - h * 0.1, bxx + side * h * 0.38, byy - h * 0.42, 5), { width: 1.1 * u, seed: sd + 1 + j, taperIn: 0, taperOut: 0.6 });
    }
    inkLine(c, [x - h * 0.5, y + 1 * u, x + h * 0.5, y + 1 * u], { width: 1 * u, seed: sd + 9, taperIn: 0.4, taperOut: 0.4 });
  }
  // the rocks, back to front
  for (let i = 0; i < rocks.length; i++) {
    const { x, y, r } = rocks[i];
    const sd = seed + 1000 + i * 37;
    const H = r * rng.range(0.55, 1.05);
    const px = x + rng.sym(r * 0.3);
    const outline = jag([x - r, y, x - r * 0.55, y - H * 0.6, px, y - H, x + r * 0.5, y - H * 0.55, x + r, y], 2.2 * u * (r / (16 * u)), sd, 2);
    const b = c.body(outline);
    c.occlude(b, bbox(outline));
    c.washIn(b, (xx, yy) => clamp01(smooth(px - r * 0.1, x + r, xx) * 0.75 + smooth(y - H * 0.3, y, yy) * 0.25), bbox(outline));
    hatch(c, rng, b, bbox(outline), 0.35, 0.94, 2.8 * u, 7 * u, 0.9 * u, (xx) => smooth(px, x + r, xx), sd + 3);
    // the ridge from the peak down toward the right
    inkLine(c, [px, y - H, px + r * 0.15, y - H * 0.5, px + r * 0.1, y - H * 0.1], { width: 1 * u, seed: sd + 4, clip: b, taperIn: 0, taperOut: 0.8 });
    const nn = outline.length >> 1;
    const mid = Math.floor(nn * 0.45) * 2;
    inkLine(c, outline.slice(0, mid + 2), { width: 1.5 * u, seed: sd + 5, taperIn: 0.3, taperOut: 0 });
    inkLine(c, outline.slice(mid), { width: 2.6 * u, seed: sd + 6, taperIn: 0, taperOut: 0.2 });
    // waterline foam: broken strokes under the rock, and splash ticks at its sides
    for (let j = 0; j < 3; j++) {
      const yy = y + (1.5 + j * 3.6) * u;
      const w = r * (1.35 - j * 0.3) * rng.range(0.9, 1.1);
      const ox = rng.sym(3 * u) + j * 2 * u;
      if (j === 2 && rng.chance(0.5)) continue;
      inkLine(c, [x - w + ox, yy, x + ox, yy + rng.sym(0.8 * u), x + w + ox, yy], { width: (1.5 - j * 0.3) * u, seed: sd + 10 + j, taperIn: 0.35, taperOut: 0.35 });
    }
    for (const side of [-1, 1]) {
      if (rng.chance(0.4)) continue;
      const sx = x + side * r * 1.05;
      inkLine(c, [sx, y - 1 * u, sx + side * 4 * u, y - rng.range(4, 8) * u], { width: 0.9 * u, seed: sd + 20 + side, taperIn: 0, taperOut: 0.8 });
      inkLine(c, [sx + side * 3 * u, y, sx + side * 8 * u, y - rng.range(2, 5) * u], { width: 0.8 * u, seed: sd + 30 + side, taperIn: 0, taperOut: 0.8 });
    }
  }
  return finishSea(c, tint, true, 0.5);
}

// ------------------------------------------------------------------------------ whirlpool

/** A spiral vortex in 3/4 view: engraved spiral arms (some broken into dashes) tightening into a
 * dark throat, a translucent deep-water tint deepening to the centre, short shading strokes on
 * the far inner wall, and a ring of wave marks and drag streaks round the rim. */
export function generateInkWhirlpool(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x3d1f);
  const c = new InkCanvas(S);
  const tint = newMask(S);
  const cx = S / 2 + rng.sym(6 * u);
  const cy = S / 2 + rng.sym(6 * u);
  const R = S * rng.range(0.3, 0.35);
  const sq = rng.range(0.55, 0.65);
  const spin = rng.chance(0.5) ? 1 : -1;
  // the throat sits a little below centre (we look down into the far wall)
  const tx = cx + rng.sym(4 * u);
  const ty = cy + R * sq * 0.12;
  for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(S - 1, Math.ceil(cy + R)); y++)
    for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(S - 1, Math.ceil(cx + R)); x++) {
      const ex = (x + 0.5 - cx) / R;
      const ey = (y + 0.5 - cy) / (R * sq);
      const d = Math.sqrt(ex * ex + ey * ey);
      if (d >= 1.05) continue;
      const fx = (x + 0.5 - tx) / R;
      const fy = (y + 0.5 - ty) / (R * sq);
      const dt = Math.sqrt(fx * fx + fy * fy);
      tint[y * S + x] = (1 - smooth(0.75, 1.05, d)) * (0.25 + 0.75 * (1 - smooth(0.02, 0.8, dt)));
    }
  // spiral arms: from the rim inward, each starting at its own phase
  const arms = Math.round(num(params, 'arms', 7 + rng.int(4), 3, 14));
  const turns = rng.range(1.1, 1.5);
  for (let k = 0; k < arms; k++) {
    const p0 = k / arms + rng.sym(0.25 / arms);
    const r0 = R * rng.range(0.82, 1.0);
    const N = 80;
    const pts: number[] = [];
    for (let i = 0; i <= N; i++) {
      const s = i / N;
      const a = p0 + spin * s * turns;
      const f = (1 - s) * (0.4 + 0.6 * (1 - s));
      const r = r0 * f;
      if (r < R * 0.045) break;
      // the spiral's centre drifts from the rim's centre to the throat as it tightens
      const ox = cx + (tx - cx) * s;
      const oy = cy + (ty - cy) * s;
      pts.push(ox + cosT(a) * r, oy + sinT(a) * r * sq);
    }
    // break the arm into two or three dashes (engraved lines rarely run unbroken)
    const m = pts.length >> 1;
    let i0 = 0;
    let dash = 0;
    while (i0 < m - 2) {
      const len = Math.round(m * rng.range(0.3, 0.6));
      const i1 = Math.min(m - 1, i0 + len);
      const seg = pts.slice(i0 * 2, i1 * 2 + 2);
      const inner = i0 / m;
      inkLine(c, seg, { width: (1.1 + 1.2 * inner) * u * rng.range(0.85, 1.15), seed: seed + 40 + k * 7 + dash, wobble: 0.35 * u, taperIn: 0.25, taperOut: 0.35 });
      i0 = i1 + Math.round(m * rng.range(0.04, 0.1));
      dash++;
    }
  }
  // the throat: a dark eye
  {
    const er = R * rng.range(0.06, 0.08);
    const eye: number[] = [];
    for (let i = 0; i <= 20; i++) {
      const a = i / 20;
      eye.push(tx + cosT(a) * er, ty + sinT(a) * er * sq);
    }
    for (let i = 0; i < 3; i++) inkLine(c, eye.map((v, j) => (j % 2 ? ty + (v - ty) * (1 - i * 0.3) : tx + (v - tx) * (1 - i * 0.3))), { width: 2.2 * u, seed: seed + 90 + i, wobble: 0.2 * u, taperIn: 0, taperOut: 0 });
  }
  // the far inner wall: short downward strokes on the upper half near the throat
  const walls = 16;
  for (let i = 0; i < walls; i++) {
    const a = 0.55 + (i / walls) * 0.4 + rng.sym(0.01);
    const r = R * rng.range(0.14, 0.3);
    const x = tx + cosT(a) * r;
    const y = ty + sinT(a) * r * sq;
    const L = rng.range(3, 6) * u * (1 - Math.abs(cosT(a)) * 0.5);
    inkLine(c, [x, y, x + (tx - x) * 0.15, y + L], { width: 0.9 * u, seed: seed + 120 + i, wobble: 0.1 * u, taperIn: 0, taperOut: 0.8 });
  }
  // round the rim: drag streaks (short arcs along the flow) and wave marks
  const streaks = 14 + rng.int(8);
  for (let i = 0; i < streaks; i++) {
    const a = rng.f();
    const r = R * rng.range(1.02, 1.14);
    const l = rng.range(0.03, 0.06);
    const pts: number[] = [];
    for (let j = 0; j <= 6; j++) {
      const aa = a + spin * l * (j / 6);
      const rr = r * (1 - 0.06 * (j / 6));
      pts.push(cx + cosT(aa) * rr, cy + sinT(aa) * rr * sq);
    }
    inkLine(c, pts, { width: 1 * u, seed: seed + 200 + i, taperIn: 0.4, taperOut: 0.4 });
  }
  const wm = Math.round(num(params, 'waves', 6 + rng.int(5), 0, 16));
  for (let i = 0; i < wm; i++) {
    const a = (i + rng.f() * 0.6) / wm;
    const r = R * rng.range(1.16, 1.24);
    const x = cx + cosT(a) * r;
    const y = cy + sinT(a) * r * sq + R * 0.06;
    waveMark(c, x, y, rng.range(6, 9) * u, u, seed + 300 + i * 3);
  }
  return finishSea(c, tint, false, 0.5);
}
