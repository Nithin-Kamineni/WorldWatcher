/** Triangle-strip geometry for a stroke along a polyline (Phase 5): paths, territory borders and
 * shape borders all draw as one of these, with a strip texture (WD path / border strips, or a
 * generated textured-path material) mapped u = arc length / period, v = 0..1 across.
 *
 * Miter joins, limited (a sharp turn bevels instead of spiking); butt caps. Pure (typed arrays
 * only, no Pixi) so it runs in node tests and could move to a worker. `strokeMesh.test.ts`. */

export interface StrokeMesh {
  /** x, y per vertex (2 per sample: left then right of the line). */
  positions: Float32Array;
  /** u = arc length in px (divide by the pattern period in the shader), v = 0 left .. 1 right. */
  uvs: Float32Array;
  indices: Uint32Array;
  /** Total arc length, px. */
  length: number;
}

export interface StrokeOptions {
  /** Offset of the strip's centre line from the polyline, px (+ = right of travel, y down). A
   * territory border with `inset = halfWidth` lies entirely inside its outline. Default 0. */
  inset?: number;
  /** Miter limit as a multiple of half width. Default 3. */
  miterLimit?: number;
}

/** Build the strip for `xy` (flat px, as drawn) with arc lengths `cum` (from cumulativeLengths -
 * closed lines carry one extra entry). Closed lines repeat the first sample at the end so the
 * texture's u runs continuously round to the total length. */
export function buildStrokeMesh(xy: readonly number[], cum: readonly number[], halfWidth: number, closed = false, opts: StrokeOptions = {}): StrokeMesh {
  const n = xy.length >> 1;
  const inset = opts.inset ?? 0;
  const limit = (opts.miterLimit ?? 3) * halfWidth;
  if (n < 2 || halfWidth <= 0) return { positions: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0), length: 0 };
  const count = closed ? n + 1 : n;
  const positions = new Float32Array(count * 4);
  const uvs = new Float32Array(count * 4);
  const at = (i: number) => (closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i)));
  for (let k = 0; k < count; k++) {
    const i = at(k);
    const p = at(k - 1);
    const q = at(k + 1);
    const x = xy[2 * i], y = xy[2 * i + 1];
    // Unit directions of the incoming and outgoing segments (falling back to the other at ends).
    let ax = x - xy[2 * p], ay = y - xy[2 * p + 1];
    let bx = xy[2 * q] - x, by = xy[2 * q + 1] - y;
    let la = Math.sqrt(ax * ax + ay * ay);
    let lb = Math.sqrt(bx * bx + by * by);
    if (la === 0) { ax = bx; ay = by; la = lb; }
    if (lb === 0) { bx = ax; by = ay; lb = la; }
    let nx = 0, ny = 0, scale = 1;
    if (la > 0) {
      ax /= la; ay /= la; bx /= lb; by /= lb;
      // Right-hand normals (y down): (-dy, dx).
      const n1x = -ay, n1y = ax, n2x = -by, n2y = bx;
      nx = n1x + n2x;
      ny = n1y + n2y;
      const ln = Math.sqrt(nx * nx + ny * ny);
      if (ln < 1e-6) { nx = n1x; ny = n1y; } else {
        nx /= ln; ny /= ln;
        const cos = nx * n1x + ny * n1y;
        scale = cos > 1e-3 ? Math.min(1 / cos, limit / Math.max(halfWidth, 1e-6)) : 1;
      }
    }
    const cx = x + nx * inset * scale, cy = y + ny * inset * scale;
    const ox = nx * halfWidth * scale, oy = ny * halfWidth * scale;
    positions[4 * k] = cx - ox;
    positions[4 * k + 1] = cy - oy;
    positions[4 * k + 2] = cx + ox;
    positions[4 * k + 3] = cy + oy;
    const s = closed && k === n ? cum[n] : cum[i];
    uvs[4 * k] = s;
    uvs[4 * k + 1] = 0;
    uvs[4 * k + 2] = s;
    uvs[4 * k + 3] = 1;
  }
  const indices = new Uint32Array((count - 1) * 6);
  for (let k = 0; k < count - 1; k++) {
    const a = 2 * k, b = a + 1, c = a + 2, d = a + 3;
    indices.set([a, b, c, b, d, c], 6 * k);
  }
  return { positions, uvs, indices, length: closed ? cum[n] : cum[n - 1] };
}
