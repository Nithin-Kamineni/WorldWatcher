/** Painted floor edges -> wall candidates (Phase 7 auto-walls, decided 2026-11-29: "the edges of
 * painted floor material").
 *
 * The floor is texture paint: one R8 weight store per material slot (document/rasterIds.ts). The
 * union of a layer's slots (max weight) is "floor here"; where it drops below half is the floor's
 * edge. That is a marching-squares contour of `0.5 - coverage`, traced by the same code that traces
 * the coastline for territory snapping (vector/coastSnap.ts `traceContours`), then simplified
 * (Douglas-Peucker, a small tolerance) so a straight painted edge becomes one or two wall segments,
 * not one per sample.
 *
 * Contours that leave the canvas stay open (a floor painted to the map edge doesn't wall the map
 * edge); tiny contours (a stray dab) are dropped. Pure - samplers in, polylines out;
 * `autoWalls.test.ts`. */
import { traceContours } from '../vector/coastSnap';
import { simplifyPolyline } from '../vector/spline';

/** One store's value (0..255) at a world point - `SparseMaskTiles.sample`. */
export type CoverageSampler = (x: number, y: number) => number;

export interface FloorEdgeOptions {
  /** World px between samples (default 1/8 of a square, at least 8). */
  step: number;
  /** Douglas-Peucker tolerance, world px (default step / 2). */
  tolerance?: number;
  /** Contours shorter than this (world px) are dropped (default 2 steps x 4). */
  minLength?: number;
}

/** Floor-edge polylines (flat world px; a closed edge repeats its first point at the end, like a
 * room). `samplers` are ONE layer's stores - their max is the coverage. */
export function floorEdges(samplers: readonly CoverageSampler[], width: number, height: number, opts: FloorEdgeOptions): number[][] {
  if (!samplers.length || width <= 0 || height <= 0) return [];
  const step = Math.max(1, opts.step);
  const W = Math.max(2, Math.ceil(width / step));
  const H = Math.max(2, Math.ceil(height / step));
  const data = new Float32Array(W * H);
  let any = false;
  let all = true;
  for (let j = 0; j < H; j++) {
    const y = Math.min(height - 0.5, (j + 0.5) * step);
    for (let i = 0; i < W; i++) {
      const x = Math.min(width - 0.5, (i + 0.5) * step);
      let c = 0;
      for (const s of samplers) {
        const v = s(x, y);
        if (v > c) c = v;
        if (c >= 255) break;
      }
      // + = no floor (the contour code's "sea").
      data[j * W + i] = 0.5 - c / 255;
      if (c >= 128) any = true;
      else all = false;
    }
  }
  // Nothing painted, or painted everywhere: no edge.
  if (!any || all) return [];
  const tol = opts.tolerance ?? step / 2;
  const minLength = opts.minLength ?? step * 8;
  const out: number[][] = [];
  for (const c of traceContours({ data, width: W, height: H, worldPerTexel: step })) {
    if (c.length < minLength) continue;
    const xy = Array.from(c.xy);
    if (c.closed) xy.push(xy[0], xy[1]);
    const simple = simplifyPolyline(xy, tol);
    if (simple.length >= 4) out.push(simple.map((v) => Math.round(v * 100) / 100));
  }
  return out;
}
