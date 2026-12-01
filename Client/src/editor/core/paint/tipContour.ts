/** The outline of a custom brush tip, for the on-canvas cursor (Plan/11 UI4, W14; ED9a 4).
 *
 * A round brush can show a ring, but a custom tip can be any shape, and until now the cursor
 * still drew a circle - so you could not see what the next dab would cover. This traces the
 * tip's alpha at the 50 % level with marching squares, in UNIT coordinates (-1..1 across the
 * dab's diameter, the same frame `sampleDabTip` samples in), so one contour serves every brush
 * size: the cursor just scales it. Cached per tip (WeakMap), so a pointer move costs a draw and
 * nothing else.
 *
 * The result is flat segment pairs [x0, y0, x1, y1, ...], not stitched loops - one Graphics path
 * of subpaths draws them in a single stroke, and stitching would buy nothing. Pure;
 * `tipContour.test.ts`. */
import { sampleDabTip, type DabTip } from '../../../engine/dabTip';

/** Alpha at which the outline is drawn. */
export const TIP_CONTOUR_LEVEL = 0.5;
/** Samples across the dab. 96 keeps a 128-texel tip's shape without crowding the screen. */
const GRID = 96;

const cache = new WeakMap<DabTip, Float32Array>();

/** The tip's 50 % alpha outline in unit coordinates, cached per tip. */
export function tipContour(tip: DabTip): Float32Array {
  let c = cache.get(tip);
  if (!c) {
    c = traceTip(tip, TIP_CONTOUR_LEVEL);
    cache.set(tip, c);
  }
  return c;
}

/** Marching squares over the tip's alpha. Exported for the test; use `tipContour` elsewhere. */
export function traceTip(tip: DabTip, level: number): Float32Array {
  const n = GRID;
  const step = 2 / n;
  // Sample once into a grid; `sampleDabTip` already returns 0 outside the inscribed circle, so
  // a tip that fills its square closes on the circle, as the dab does.
  const a = new Float32Array((n + 1) * (n + 1));
  for (let j = 0; j <= n; j++) {
    const ny = -1 + j * step;
    for (let i = 0; i <= n; i++) a[j * (n + 1) + i] = sampleDabTip(tip, -1 + i * step, ny);
  }
  const out: number[] = [];
  const at = (i: number, j: number) => a[j * (n + 1) + i];
  const lerp = (v0: number, v1: number) => (Math.abs(v1 - v0) < 1e-9 ? 0.5 : (level - v0) / (v1 - v0));
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const tl = at(i, j);
      const tr = at(i + 1, j);
      const br = at(i + 1, j + 1);
      const bl = at(i, j + 1);
      const code = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const x0 = -1 + i * step;
      const y0 = -1 + j * step;
      // Crossing points on the four edges, in unit coordinates.
      const top = { x: x0 + lerp(tl, tr) * step, y: y0 };
      const right = { x: x0 + step, y: y0 + lerp(tr, br) * step };
      const bottom = { x: x0 + lerp(bl, br) * step, y: y0 + step };
      const left = { x: x0, y: y0 + lerp(tl, bl) * step };
      const seg = (p: { x: number; y: number }, q: { x: number; y: number }) => out.push(p.x, p.y, q.x, q.y);
      switch (code) {
        case 1: case 14: seg(left, bottom); break;
        case 2: case 13: seg(bottom, right); break;
        case 3: case 12: seg(left, right); break;
        case 4: case 11: seg(top, right); break;
        case 6: case 9: seg(top, bottom); break;
        case 7: case 8: seg(left, top); break;
        // The two saddles: the centre decides which way the contour turns.
        case 5:
          if ((tl + tr + br + bl) / 4 >= level) {
            seg(left, top);
            seg(bottom, right);
          } else {
            seg(left, bottom);
            seg(top, right);
          }
          break;
        case 10:
          if ((tl + tr + br + bl) / 4 >= level) {
            seg(left, bottom);
            seg(top, right);
          } else {
            seg(left, top);
            seg(bottom, right);
          }
          break;
      }
    }
  }
  return Float32Array.from(out);
}
