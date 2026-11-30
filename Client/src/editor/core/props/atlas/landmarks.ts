/** Ink atlas landmarks (ART5, Plan/09 §6 gaps): standing stones and a portal arch.
 *
 * Same "generated-ink" rules as terrain.ts: side-on 3/4 symbols lit from the left (heavier lines,
 * wash and hatching on the right), an opaque white `sample_color` body, black ink only. */
import { cosT, Rng, sinT, smooth } from '../math';
import { InkCanvas, inkLine, jag, type Box } from '../ink';
import { num, sizeOf, str, type PropImage, type PropParams } from '../types';
import { bbox, finish, hatch, INK_BASE, stipple } from './terrain';

/** A few grass ticks on the ground (no body: they sit on whatever the map is). */
function grassTufts(c: InkCanvas, rng: Rng, x0: number, x1: number, y0: number, y1: number, count: number, u: number, seed: number): void {
  for (let i = 0; i < count; i++) {
    const x = rng.range(x0, x1);
    const y = rng.range(y0, y1);
    const n = 2 + rng.int(3);
    for (let j = 0; j < n; j++) {
      const dx = (j - (n - 1) / 2) * 2.4 * u;
      inkLine(c, [x + dx * 0.4, y, x + dx, y - rng.range(4, 8) * u], { width: 1 * u, seed: seed + i * 7 + j, wobble: 0.2 * u, taperIn: 0, taperOut: 0.85 });
    }
  }
}

// ------------------------------------------------------------------------------ standing stones

interface Stone {
  x: number;
  y: number;
  w: number;
  h: number;
  lean: number;
  fallen: boolean;
  lintel: number; // index of the partner stone a lintel joins this one to, or -1
}

/** A rough-hewn block, tapering a little, with a broken top: [outline, corner edge]. The corner
 * splits the lit front face from the shaded side face, which is what makes it read as a block. */
function stoneOutline(s: Stone, u: number, seed: number, rng: Rng): [number[], number[]] {
  const { x, y, w, h, lean } = s;
  const bl = x - w / 2;
  const br = x + w / 2;
  const tlx = bl + w * 0.12 + lean;
  const trx = br - w * 0.12 + lean;
  const tly = y - h * rng.range(0.86, 1);
  const try_ = y - h * rng.range(0.78, 0.94);
  const peakX = tlx + (trx - tlx) * rng.range(0.3, 0.6);
  const peakY = Math.min(tly, try_) - h * rng.range(0.02, 0.08);
  const left = jag([bl, y, bl + w * 0.05 + lean * 0.5, y - h * 0.5, tlx, tly], 2.4 * u, seed + 1, 2);
  const top = jag([tlx, tly, peakX, peakY, trx, try_], 1.6 * u, seed + 3, 2);
  const right = jag([trx, try_, br - w * 0.04 + lean * 0.5, y - h * 0.45, br, y], 2.4 * u, seed + 2, 2);
  const ex = x + w * rng.range(0.08, 0.2);
  const edge = jag([peakX + (ex - x) * 0.4 + lean * 0.9, peakY + h * 0.04, ex + lean * 0.45, y - h * 0.5, ex, y], 1.6 * u, seed + 4, 2);
  return [[...left, ...top.slice(2), ...right.slice(2)], edge];
}

/** A ring (or row) of menhirs in 3/4 view: back stones smaller, a fallen one or a gap, now and
 * then a trilithon (two uprights and a lintel) and a flat altar in the middle. */
export function generateInkStandingStones(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x57a1);
  const c = new InkCanvas(S);
  const kind = str(params, 'kind', ['ring', 'row'] as const, rng.chance(0.72) ? 'ring' : 'row');
  const yb = S * INK_BASE;
  const stones: Stone[] = [];
  let altar: { x: number; y: number; w: number } | null = null;
  if (kind === 'ring') {
    const cx = S / 2 + rng.sym(6 * u);
    const cy = yb - S * 0.13;
    const rx = S * rng.range(0.25, 0.3);
    const ry = rx * rng.range(0.28, 0.34);
    const n = Math.round(num(params, 'stones', 7 + rng.int(5), 3, 14));
    const a0 = rng.f();
    for (let i = 0; i < n; i++) {
      const a = a0 + i / n + rng.sym(0.2 / n);
      const depth = (sinT(a) + 1) / 2; // 0 back .. 1 front
      const sc = 0.72 + 0.32 * depth;
      if (n > 5 && rng.chance(0.1)) continue; // a gap where a stone was taken
      stones.push({ x: cx + cosT(a) * rx, y: cy + sinT(a) * ry, w: rng.range(28, 40) * u * sc, h: rng.range(52, 80) * u * sc, lean: rng.sym(5 * u), fallen: n > 5 && rng.chance(0.12), lintel: -1 });
    }
    // a trilithon on two neighbouring back stones
    if (stones.length > 4 && num(params, 'lintel', rng.chance(0.4) ? 1 : 0, 0, 1) > 0.5) {
      let best = -1;
      for (let i = 0; i < stones.length; i++) {
        const j = (i + 1) % stones.length;
        if (stones[i].fallen || stones[j].fallen) continue;
        if (best < 0 || stones[i].y + stones[j].y < stones[best].y + stones[(best + 1) % stones.length].y) best = i;
      }
      if (best >= 0) {
        const j = (best + 1) % stones.length;
        const h = Math.max(stones[best].h, stones[j].h) * 1.08;
        stones[best].h = h;
        stones[j].h = h;
        stones[best].lean = 0;
        stones[j].lean = 0;
        stones[best].lintel = j;
      }
    }
    if (rng.chance(0.5)) altar = { x: cx + rng.sym(10 * u), y: cy + rng.range(0, 6) * u, w: rng.range(34, 46) * u };
  } else {
    const n = Math.round(num(params, 'stones', 4 + rng.int(4), 2, 10));
    const dir = rng.chance(0.5) ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1);
      const sc = 0.7 + 0.35 * t;
      stones.push({
        x: S / 2 + dir * (t - 0.5) * S * 0.62 + rng.sym(6 * u),
        y: yb - S * 0.2 + t * S * 0.18 + rng.sym(3 * u),
        w: rng.range(28, 40) * u * sc,
        h: rng.range(60, 95) * u * sc * (1 - Math.abs(t - 0.5) * 0.3),
        lean: rng.sym(6 * u),
        fallen: n > 3 && rng.chance(0.12),
        lintel: -1,
      });
    }
  }
  // the worn ground the stones stand on: a low white mound (hides what is under the symbol) and a
  // broken ellipse round its edge
  {
    let gx0 = Infinity;
    let gx1 = -Infinity;
    let gy0 = Infinity;
    let gy1 = -Infinity;
    for (const st of stones) {
      gx0 = Math.min(gx0, st.x - st.w);
      gx1 = Math.max(gx1, st.x + st.w);
      gy0 = Math.min(gy0, st.y);
      gy1 = Math.max(gy1, st.y);
    }
    const gcx = (gx0 + gx1) / 2;
    const gcy = (gy0 + gy1) / 2 + 4 * u;
    const grx = (gx1 - gx0) / 2 + 12 * u;
    const gry = Math.max(14 * u, (gy1 - gy0) / 2 + 10 * u);
    const ring: number[] = [];
    for (let i = 0; i <= 40; i++) ring.push(gcx + cosT(i / 40) * grx, gcy + sinT(i / 40) * gry);
    const gb = c.body(ring, gcy, gcy + gry + 2 * u);
    c.occlude(gb);
    for (let i = 0; i < 9; i++) {
      if (rng.chance(0.35)) continue;
      const a0 = i / 9 + rng.sym(0.02);
      const a1 = a0 + rng.range(0.05, 0.09);
      const seg: number[] = [];
      for (let j = 0; j <= 6; j++) {
        const a = a0 + ((a1 - a0) * j) / 6;
        seg.push(gcx + cosT(a) * grx, gcy + sinT(a) * gry);
      }
      const front = sinT((a0 + a1) / 2) > 0;
      inkLine(c, seg, { width: (front ? 1.5 : 1) * u, seed: seed + 950 + i, taperIn: 0.4, taperOut: 0.4 });
    }
    grassTufts(c, rng, gx0, gx1, gcy - gry * 0.6, gcy + gry * 0.9, Math.round(8 * u * u + 4), u, seed + 900);
  }
  const order = stones.map((_, i) => i).sort((p, q) => stones[p].y - stones[q].y);
  const drawn = new Set<number>();
  const drawAltar = (): void => {
    if (!altar) return;
    const { x, y, w } = altar;
    const th = w * 0.22;
    const dz = w * 0.18;
    const front = [x - w / 2, y, x - w / 2, y - th, x + w / 2, y - th, x + w / 2, y];
    const top = [x - w / 2, y - th, x - w / 2 + dz, y - th - dz * 0.7, x + w / 2 + dz, y - th - dz * 0.7, x + w / 2, y - th];
    const side = [x + w / 2, y, x + w / 2, y - th, x + w / 2 + dz, y - th - dz * 0.7, x + w / 2 + dz, y - dz * 0.7];
    const b = c.body([...front.slice(0, 4), ...top.slice(2, 6), side[6], side[7], x + w / 2, y]);
    c.occlude(b);
    const sb = c.body(side);
    c.washIn(sb, () => 0.6);
    const fb = c.body(front);
    c.washIn(fb, () => 0.25);
    inkLine(c, [...front, x - w / 2, y], { width: 1.5 * u, seed: seed + 70, taperIn: 0, taperOut: 0 });
    inkLine(c, top.slice(2), { width: 1.4 * u, seed: seed + 71, taperIn: 0, taperOut: 0 });
    inkLine(c, [x + w / 2 + dz, y - th - dz * 0.7, x + w / 2 + dz, y - dz * 0.7, x + w / 2, y], { width: 2.4 * u, seed: seed + 72, taperIn: 0, taperOut: 0 });
    altar = null;
  };
  for (const i of order) {
    const s = stones[i];
    if (altar && altar.y < s.y) drawAltar();
    const sd = seed + i * 101;
    if (s.fallen) {
      // a toppled stone lying along the ground: a low slab with its end face toward us
      const L = s.h * 0.85;
      const th = s.w * 0.55;
      const x0 = s.x - L / 2;
      const outline = jag([x0, s.y, x0 + 2 * u, s.y - th, x0 + L * 0.5, s.y - th - 2 * u, x0 + L - 3 * u, s.y - th + 1 * u, x0 + L, s.y], 1.8 * u, sd + 3, 2);
      const b = c.body(outline);
      c.occlude(b);
      c.washIn(b, (x, y) => 0.15 + 0.45 * smooth(s.y - th, s.y, y) * smooth(x0, x0 + L, x));
      hatch(c, rng, b, bbox(outline), 0.15, 1, 3.2 * u, 7 * u, 0.9 * u, (_x, y) => smooth(s.y - th * 0.6, s.y, y), sd + 5);
      inkLine(c, outline, { width: 2 * u, seed: sd + 6, taperIn: 0, taperOut: 0 });
      inkLine(c, [x0 + L + 2 * u, s.y + 1 * u, x0 + L + rng.range(14, 22) * u, s.y + 1.5 * u], { width: 2 * u, seed: sd + 7, taperIn: 0, taperOut: 0.8 });
      continue;
    }
    const [outline, edge] = stoneOutline(s, u, sd, rng);
    const box = bbox(outline);
    const b = c.body(outline, s.y - s.h * 0.12, s.y + 2 * u);
    c.occlude(b, box);
    const ex = edge[edge.length - 2];
    c.washIn(b, (x, y) => (x > ex + (s.y - y) * (s.lean / Math.max(1, s.h)) ? 0.55 : 0.08 * smooth(s.y - s.h * 0.4, s.y, y)), box);
    hatch(c, rng, b, box, 0.06, 1, 2.8 * u, 12 * u, 1 * u, (x) => (x > ex ? 0.95 : 0.06), sd + 10);
    // lichen speckle and a crack or two on the lit face
    inkLine(c, edge, { width: 1.3 * u, seed: sd + 12, taperIn: 0.1, taperOut: 0.3, clip: b });
    if (rng.chance(0.6)) {
      const cy = s.y - s.h * rng.range(0.3, 0.7);
      inkLine(c, jag([s.x - s.w * 0.3, cy, s.x + s.w * 0.1, cy + rng.sym(6 * u)], 2 * u, sd + 20, 2), { width: 0.9 * u, seed: sd + 21, clip: b, taperIn: 0.3, taperOut: 0.6 });
    }
    // outline: thin left, heavy right
    const n = outline.length >> 1;
    const mid = Math.floor(n * 0.42) * 2;
    inkLine(c, outline.slice(0, mid + 2), { width: 1.6 * u, seed: sd + 30, taperIn: 0.1, taperOut: 0 });
    inkLine(c, outline.slice(mid), { width: 2.8 * u, seed: sd + 31, taperIn: 0, taperOut: 0.05 });
    // its cast shadow: a short stroke on the ground to the right
    inkLine(c, [s.x + s.w * 0.35, s.y + 0.5 * u, s.x + s.w * 0.5 + rng.range(10, 18) * u, s.y + 1.5 * u], { width: 2.2 * u, seed: sd + 32, taperIn: 0, taperOut: 0.9 });
    drawn.add(i);
    // the lintel, once both of its uprights are down
    for (let k = 0; k < stones.length; k++) {
      const j = stones[k].lintel;
      if (j < 0 || !drawn.has(k) || !drawn.has(j)) continue;
      const a = stones[k];
      const bS = stones[j];
      const L = a.x < bS.x ? a : bS;
      const R = a.x < bS.x ? bS : a;
      const th = Math.min(a.w, bS.w) * 0.55;
      const ly0 = L.y - L.h * 0.98;
      const ly1 = R.y - R.h * 0.98;
      const lx0 = L.x - L.w * 0.55;
      const lx1 = R.x + R.w * 0.55;
      const lo = jag([lx0, ly0, lx0 + 1 * u, ly0 - th, (lx0 + lx1) / 2, (ly0 + ly1) / 2 - th - 1.5 * u, lx1, ly1 - th, lx1 + 1 * u, ly1], 1.5 * u, seed + 400, 2);
      const lb = c.body([...lo, (lx0 + lx1) / 2, (ly0 + ly1) / 2 + 1.5 * u]);
      c.occlude(lb);
      c.washIn(lb, (x) => 0.12 + 0.4 * smooth(lx0, lx1, x));
      inkLine(c, [...lo, (lx0 + lx1) / 2, (ly0 + ly1) / 2 + 1.5 * u, lx0, ly0], { width: 2 * u, seed: seed + 401, taperIn: 0, taperOut: 0 });
      stones[k].lintel = -1;
    }
  }
  drawAltar();
  return finish(c);
}

// ------------------------------------------------------------------------------ portal

/** A free-standing stone arch with a swirl in its mouth: voussoirs and a keystone, coursed
 * pillars, the arch's thickness showing on the shaded right, a step under it, rubble at its
 * feet. The swirl is spiral arms of ink over a wash that deepens to the centre. */
export function generateInkPortal(seed: number, params?: PropParams): PropImage {
  const S = sizeOf(params);
  const u = S / 512;
  const rng = new Rng(seed, 0x9047);
  const c = new InkCanvas(S);
  const cx = S / 2 + rng.sym(6 * u);
  const yb = S * INK_BASE - 8 * u; // the step sits under it
  const W = S * rng.range(0.42, 0.5);
  const pw = W * rng.range(0.17, 0.21);
  const ro = W / 2;
  const ri = ro - pw;
  const ys = yb - S * rng.range(0.27, 0.33);
  const dx = pw * 0.5;
  const dy = -pw * 0.32;
  const ARC = 20;
  const horseshoe = (ox: number, oy: number): number[] => {
    const pts: number[] = [cx - ro + ox, yb + oy];
    for (let i = 0; i <= ARC; i++) {
      const a = 0.5 + (i / ARC) * 0.5;
      pts.push(cx + cosT(a) * ro + ox, ys + sinT(a) * ro + oy);
    }
    pts.push(cx + ro + ox, yb + oy, cx + ri + ox, yb + oy);
    for (let i = 0; i <= ARC; i++) {
      const a = 1 - (i / ARC) * 0.5;
      pts.push(cx + cosT(a) * ri + ox, ys + sinT(a) * ri + oy);
    }
    pts.push(cx - ri + ox, yb + oy);
    return pts;
  };
  const box: Box = [cx - ro - 30 * u, ys - ro - 30 * u, cx + ro + dx + 30 * u, yb + 20 * u];
  // the step: a low slab under the arch
  {
    const sw = ro + 14 * u;
    const th = 9 * u;
    const front = [cx - sw, yb + th, cx - sw, yb, cx + sw, yb, cx + sw, yb + th];
    const top = [cx - sw, yb, cx - sw + dx, yb + dy, cx + sw + dx, yb + dy, cx + sw, yb];
    const all = [cx - sw, yb + th, cx - sw, yb, cx - sw + dx, yb + dy, cx + sw + dx, yb + dy, cx + sw + dx, yb + dy + th, cx + sw, yb + th];
    const b = c.body(all);
    c.occlude(b, box);
    const fb = c.body(front);
    c.washIn(fb, () => 0.35, box);
    inkLine(c, all.concat(all.slice(0, 2)), { width: 1.6 * u, seed: seed + 1, taperIn: 0, taperOut: 0 });
    inkLine(c, top.slice(0, 2).concat(top.slice(6, 8)), { width: 1.2 * u, seed: seed + 2, taperIn: 0, taperOut: 0 });
    inkLine(c, [cx + sw, yb, cx + sw, yb + th], { width: 2.4 * u, seed: seed + 3, taperIn: 0, taperOut: 0 });
  }
  // the arch's thickness (its back copy, offset up-right), shaded
  const back = horseshoe(dx, dy);
  const bb = c.body(back);
  c.occlude(bb, box);
  c.washIn(bb, () => 0.6, box);
  // the mouth: wash deepening to the centre, and the swirl
  const my0 = ys - ri;
  const oy = (my0 + yb) / 2 + (yb - my0) * 0.04;
  const rr = Math.min(ri, (yb - my0) / 2) * 0.95;
  const mouthPts: number[] = [cx - ri, yb];
  for (let i = 0; i <= ARC; i++) {
    const a = 0.5 + (i / ARC) * 0.5;
    mouthPts.push(cx + cosT(a) * ri, ys + sinT(a) * ri);
  }
  mouthPts.push(cx + ri, yb);
  const mouth = c.body(mouthPts);
  c.occlude(mouth, box);
  c.washIn(
    mouth,
    (x, y) => {
      const ex = (x - cx) / rr;
      const ey = (y - oy) / rr;
      const d = Math.sqrt(ex * ex + ey * ey);
      return 0.2 + 0.6 * (1 - smooth(0, 1.1, d));
    },
    box,
  );
  const arms = Math.round(num(params, 'arms', 4 + rng.int(3), 2, 8));
  const turns = rng.range(0.9, 1.3);
  const spin = rng.chance(0.5) ? 1 : -1;
  for (let k = 0; k < arms; k++) {
    const p0 = k / arms + rng.sym(0.03);
    const pts: number[] = [];
    const N = 48;
    for (let i = 0; i <= N; i++) {
      const s = i / N;
      const a = p0 + spin * s * turns;
      const r = rr * (1 - s) * (0.55 + 0.45 * (1 - s)) * 1.02;
      if (r < rr * 0.05) break;
      pts.push(cx + cosT(a) * r, oy + sinT(a) * r);
    }
    inkLine(c, pts, { width: rng.range(1.6, 2.4) * u, seed: seed + 50 + k, taperIn: 0.35, taperOut: 0.6, clip: mouth, wobble: 0.4 * u });
    // a thinner companion line inside each arm
    const pts2: number[] = [];
    for (let i = 0; i <= N; i++) {
      const s = i / N;
      const a = p0 + spin * (s * turns + 0.05);
      const r = rr * (1 - s) * (0.55 + 0.45 * (1 - s)) * 0.9;
      if (r < rr * 0.08) break;
      pts2.push(cx + cosT(a) * r, oy + sinT(a) * r);
    }
    inkLine(c, pts2, { width: 0.9 * u, seed: seed + 60 + k, taperIn: 0.5, taperOut: 0.5, clip: mouth, wobble: 0.3 * u });
  }
  // a few motes flung out of the swirl
  stipple(c, rng, mouth, [cx - rr, oy - rr, cx + rr, oy + rr], Math.round(40 * u * u), 1 * u, (x, y) => {
    const ex = (x - cx) / rr;
    const ey = (y - oy) / rr;
    return smooth(0.3, 0.8, Math.sqrt(ex * ex + ey * ey)) * 0.6;
  });
  // the front face of the arch
  const front = horseshoe(0, 0);
  const fb = c.body(front);
  c.occlude(fb, box);
  c.washIn(fb, (x) => smooth(cx + ri * 0.2, cx + ro, x) * 0.3, box);
  hatch(c, rng, fb, box, 0.05, 1, 3.4 * u, 10 * u, 0.9 * u, (x) => smooth(cx + ri, cx + ro, x) * 0.8, seed + 100);
  // voussoirs: radial joints, an odd count so a keystone sits at the crown
  const vn = 2 * (3 + rng.int(2)) + 1;
  for (let i = 1; i < vn; i++) {
    const a = 0.5 + (i / vn) * 0.5;
    const j = rng.sym(0.004);
    inkLine(c, [cx + cosT(a + j) * ri, ys + sinT(a + j) * ri, cx + cosT(a + j) * ro, ys + sinT(a + j) * ro], { width: 1.1 * u, seed: seed + 120 + i, wobble: 0.25 * u, taperIn: 0, taperOut: 0, clip: fb });
  }
  // pillar courses, staggered joints
  const bh = pw * rng.range(0.6, 0.8);
  let row = 0;
  for (let y = ys - bh * 0.1; y < yb - bh * 0.5; y += bh, row++) {
    for (const side of [-1, 1]) {
      const xa = side < 0 ? cx - ro : cx + ri;
      const xb = side < 0 ? cx - ri : cx + ro;
      inkLine(c, [xa, y + rng.sym(0.8 * u), xb, y + rng.sym(0.8 * u)], { width: 1.1 * u, seed: seed + 200 + row * 2 + (side > 0 ? 1 : 0), wobble: 0.3 * u, taperIn: 0, taperOut: 0, clip: fb });
      const jx = xa + (xb - xa) * (row % 2 ? 0.35 : 0.68) + rng.sym(2 * u);
      inkLine(c, [jx, y, jx, Math.min(yb, y + bh)], { width: 1 * u, seed: seed + 260 + row * 2 + (side > 0 ? 1 : 0), wobble: 0.2 * u, taperIn: 0, taperOut: 0, clip: fb });
    }
  }
  // outlines: the back copy's visible edges, then the front (thin lit left, heavy right)
  const outer: number[] = [];
  for (let i = 0; i <= ARC; i++) {
    const a = 0.5 + (i / ARC) * 0.5;
    outer.push(cx + cosT(a) * ro, ys + sinT(a) * ro);
  }
  const backOuter = outer.map((v, i) => (i % 2 ? v + dy : v + dx));
  inkLine(c, [cx - ro + dx * 0.3, ys + dy, ...backOuter.slice(Math.floor(ARC * 0.15) * 2), cx + ro + dx, yb + dy, cx + ro, yb], { width: 2.2 * u, seed: seed + 300, taperIn: 0.4, taperOut: 0 });
  inkLine(c, [cx - ro, yb, ...outer, cx + ro, yb], { width: 2 * u, seed: seed + 301, taperIn: 0, taperOut: 0 });
  inkLine(c, [cx + ro, ys, cx + ro, yb], { width: 3 * u, seed: seed + 302, taperIn: 0, taperOut: 0 });
  const inner: number[] = [];
  for (let i = 0; i <= ARC; i++) {
    const a = 0.5 + (i / ARC) * 0.5;
    inner.push(cx + cosT(a) * ri, ys + sinT(a) * ri);
  }
  inkLine(c, [cx - ri, yb, ...inner, cx + ri, yb], { width: 2.4 * u, seed: seed + 303, taperIn: 0, taperOut: 0 });
  // the back edge seen through the mouth, along the inner right pillar
  inkLine(c, [cx - ri + dx * 0.9, yb + dy * 0.5, cx - ri + dx * 0.9, ys + dy * 0.6], { width: 1 * u, seed: seed + 304, clip: bb, taperIn: 0, taperOut: 0 });
  // rubble at the feet
  const nr = 2 + rng.int(4);
  for (let i = 0; i < nr; i++) {
    const side = rng.chance(0.5) ? -1 : 1;
    const x = cx + side * (ro + rng.range(14, 40) * u);
    const y = yb + 9 * u + rng.range(-2, 8) * u;
    const r = rng.range(5, 10) * u;
    const pts = jag([x - r, y, x - r * 0.6, y - r * 0.8, x + r * 0.3, y - r, x + r, y], 1.2 * u, seed + 500 + i, 1);
    const b = c.body(pts);
    c.occlude(b, bbox(pts));
    c.washIn(b, (xx) => smooth(x - r * 0.2, x + r, xx) * 0.5, bbox(pts));
    inkLine(c, pts, { width: 1.6 * u, seed: seed + 520 + i, taperIn: 0, taperOut: 0 });
  }
  grassTufts(c, rng, cx - ro - 50 * u, cx + ro + 50 * u, yb + 10 * u, yb + 22 * u, 5, u, seed + 700);
  return finish(c);
}

