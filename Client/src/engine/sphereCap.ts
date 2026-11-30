/** The exact spherical cap a round brush dab covers on a globe (equirect) map (Plan/10 §4.6,
 * GLB-S3). On the sphere a dab of radius r is a CAP: every point whose great-circle distance from
 * the centre is <= r (measured in vertical image px: H px = 180°). In the equirect image that is
 * an ellipse only near the equator; towards a pole it bulges poleward and, once it covers the
 * pole, spans every longitude. The latitude ellipse (rx = r / cos φ of the centre row) was close
 * enough at mid latitudes and visibly wrong past ~60°.
 *
 * `SphereCap` precomputes, for a dab centred at mask px (cx, cy), one value per row and per
 * column, so the per-pixel test is one multiply-add (the haversine):
 *     hav(px, py) = sin²(Δφ / 2) + cos φ0 cos φ sin²(Δλ / 2)
 * Callers compare it with `havOf(radius)` (monotonic in the distance) and only take the asin
 * (`distOfHav`) for pixels in a falloff band. `offset` gives the pixel's local (east, south)
 * position in px - the azimuthal-equidistant projection around the centre - for custom tips.
 *
 * Columns are a HALF-OPEN window of one period around the centre: pixels whose centre is in
 * [cx - Wm/2, cx + Wm/2). The haversine is periodic in x, so without the window a seam copy of a
 * dab (shifted by +-W) would write the same pixels as the original. Everything is in the store's
 * own mask px: `width` / `height` are the map's size in mask px (world px x scale, unrounded).
 *
 * Pure maths: no DOM, no Pixi. Uses Math.sin / cos / asin, so results are exact per engine - the
 * journal records a stroke's finished tiles, never its dabs, so replay doesn't depend on them. */

const HALF_PI = Math.PI / 2;

export class SphereCap {
  /** Pixel bounds (inclusive). x is NOT clipped to the canvas (a seam copy lies past it); y is. */
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  /** Mask px per radian (vertical): height / pi. */
  readonly pxPerRad: number;
  private readonly radPerPxX: number;
  private readonly sinLat0: number;
  private readonly cosLat0: number;
  private readonly rowA: Float64Array;
  private readonly rowB: Float64Array;
  private readonly rowSin: Float64Array;
  private readonly rowCos: Float64Array;
  private readonly colC: Float64Array;
  private readonly colSin: Float64Array;
  private readonly colCos: Float64Array;

  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;

  /** `reach`: the outermost distance (mask px) any caller will test - it sizes the bounds. */
  constructor(cx: number, cy: number, reach: number, width: number, height: number) {
    this.cx = cx;
    this.cy = cy;
    this.width = width;
    this.height = height;
    this.pxPerRad = height / Math.PI;
    this.radPerPxX = (2 * Math.PI) / width;
    const lat0 = HALF_PI - cy / this.pxPerRad;
    this.sinLat0 = Math.sin(lat0);
    this.cosLat0 = Math.cos(lat0);
    const hw = capHalfWidthMask(cy, reach, width, height);
    this.x0 = Math.floor(cx - hw);
    this.x1 = Math.ceil(cx + hw);
    this.y0 = Math.max(0, Math.floor(cy - reach - 1));
    this.y1 = Math.max(this.y0 - 1, Math.min(Math.ceil(height) - 1, Math.ceil(cy + reach + 1)));
    const nr = Math.max(0, this.y1 - this.y0 + 1);
    this.rowA = new Float64Array(nr);
    this.rowB = new Float64Array(nr);
    this.rowSin = new Float64Array(nr);
    this.rowCos = new Float64Array(nr);
    for (let j = 0; j < nr; j++) {
      const lat = HALF_PI - (this.y0 + j + 0.5) / this.pxPerRad;
      const s = Math.sin((lat - lat0) / 2);
      const c = Math.cos(lat);
      this.rowA[j] = s * s;
      this.rowB[j] = this.cosLat0 * c;
      this.rowSin[j] = Math.sin(lat);
      this.rowCos[j] = c;
    }
    const nc = this.x1 - this.x0 + 1;
    this.colC = new Float64Array(nc);
    this.colSin = new Float64Array(nc);
    this.colCos = new Float64Array(nc);
    const half = width / 2;
    for (let i = 0; i < nc; i++) {
      const dx = this.x0 + i + 0.5 - cx;
      if (dx < -half || dx >= half) {
        this.colC[i] = Infinity; // outside this copy's window: never inside
        continue;
      }
      const dl = dx * this.radPerPxX;
      const s = Math.sin(dl / 2);
      this.colC[i] = s * s;
      this.colSin[i] = Math.sin(dl);
      this.colCos[i] = Math.cos(dl);
    }
  }

  /** Haversine of the distance to pixel (px, py)'s centre; Infinity outside the bounds / window. */
  hav(px: number, py: number): number {
    const j = py - this.y0;
    const i = px - this.x0;
    if (j < 0 || i < 0 || j >= this.rowA.length || i >= this.colC.length) return Infinity;
    return this.rowA[j] + this.rowB[j] * this.colC[i];
  }

  /** The haversine of a distance in mask px (Infinity once it reaches the antipode). */
  havOf(d: number): number {
    if (d <= 0) return 0;
    const a = d / this.pxPerRad;
    if (a >= Math.PI) return Infinity;
    const s = Math.sin(a / 2);
    return s * s;
  }

  /** Distance in mask px from a haversine value. */
  distOfHav(h: number): number {
    return 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h)))) * this.pxPerRad;
  }

  /** Distance in mask px to pixel (px, py)'s centre (Infinity outside the bounds / window). */
  dist(px: number, py: number): number {
    const h = this.hav(px, py);
    return h === Infinity ? Infinity : this.distOfHav(h);
  }

  /** Pixel (px, py)'s local position around the centre, mask px: [east, south] on the tangent
   * plane (azimuthal equidistant - the length is the great-circle distance). [Infinity, ...]
   * outside the bounds / window. */
  offset(px: number, py: number): [number, number] {
    const j = py - this.y0;
    const i = px - this.x0;
    if (j < 0 || i < 0 || j >= this.rowA.length || i >= this.colC.length || this.colC[i] === Infinity) return [Infinity, Infinity];
    const sl = this.rowSin[j];
    const cl = this.rowCos[j];
    const cdl = this.colCos[i];
    const c = this.distOfHav(this.rowA[j] + this.rowB[j] * this.colC[i]) / this.pxPerRad;
    const k = c < 1e-9 ? 1 : c / Math.sin(c);
    const east = k * cl * this.colSin[i];
    const north = k * (this.cosLat0 * sl - this.sinLat0 * cl * cdl);
    return [east * this.pxPerRad, -north * this.pxPerRad];
  }
}

/** Half the x extent (mask px, <= width / 2) of a cap of radius `reach` mask px centred on row
 * `cy`, on a map `width` x `height` mask px. A cap over a pole spans every longitude. */
export function capHalfWidthMask(cy: number, reach: number, width: number, height: number): number {
  const half = width / 2;
  if (!(reach > 0)) return 0;
  const pxPerRad = height / Math.PI;
  const a = reach / pxPerRad;
  const lat0 = HALF_PI - cy / pxPerRad;
  if (Math.abs(lat0) + a >= HALF_PI || a >= Math.PI) return half;
  const s = Math.sin(a) / Math.cos(lat0);
  if (s >= 1) return half;
  // +1 px: a pixel whose centre is inside may start up to a pixel out.
  return Math.min(half, Math.asin(s) * (width / (2 * Math.PI)) + 1);
}

/** Great-circle distance between two image points, in vertical image px (H px = 180°), on a
 * `width` x `height` equirect map. */
export function sphereDistance(x0: number, y0: number, x1: number, y1: number, width: number, height: number): number {
  const pxPerRad = height / Math.PI;
  const la0 = HALF_PI - y0 / pxPerRad;
  const la1 = HALF_PI - y1 / pxPerRad;
  const dl = ((x1 - x0) * 2 * Math.PI) / width;
  const a = Math.sin((la1 - la0) / 2);
  const b = Math.sin(dl / 2);
  const h = a * a + Math.cos(la0) * Math.cos(la1) * b * b;
  return 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h)))) * pxPerRad;
}
