/** Brushes on the globe (Plan/10 §4.6, GLB6 second half): the rules every globe-capable brush
 * (land / coast / colour / texture / freshwater / unexplored / scatter) applies to its dabs while
 * the Globe view shows. Pure maths plus one switch (`globeBrushActive`); no React, no Pixi.
 *
 *   - Ellipse by latitude. At latitude φ one degree of longitude is cos φ as wide on the sphere,
 *     so a round dab of radius r on the globe is an ellipse in the equirect image: rx = r / cos φ,
 *     ry = r. The stretch is clamped at |φ| = 85° (x 11.5) and so that rx never passes W / 2.
 *   - The seam. A dab whose ellipse crosses x = 0 or x = W is written again shifted by +-W, inside
 *     the same open stroke, so both edges land in the same RasterCommand (one undo step). A copy
 *     samples its edge noise at the ORIGINAL dab's coordinates (`seamNoise`), so a rough edge runs
 *     across the seam unbroken.
 *   - Spacing on the sphere. `SphereStrokeSampler` measures a stroke's length as the sphere does
 *     (dx x cos φ, dy) and always goes the short way round in x: a drag across the seam steps
 *     across it, never back over the whole map.
 *
 * Flat view (and flat maps) are untouched: `brushDabs` returns the one dab with stretch 1 and
 * `strokeSamplerFor` the plain StrokeSampler, so every flat stroke is byte-identical. */
import { StrokeSampler } from '../../../engine/maskTiles';
import { capHalfWidthMask } from '../../../engine/sphereCap';
import type { Editor } from '../Editor';
import { globeShown } from './globeState';

/** Past this latitude the stretch stops growing (Plan/10 §4.6). */
export const GLOBE_DAB_MAX_LAT = 85;
const DEG = Math.PI / 180;
const MIN_COS = Math.cos(GLOBE_DAB_MAX_LAT * DEG);

/** cos φ of an image row on a W x H equirect map, clamped at 85°. */
export function rowCos(y: number, height: number): number {
  const lat = 90 - (y / height) * 180;
  return Math.max(MIN_COS, Math.cos(Math.max(-90, Math.min(90, lat)) * DEG));
}

/** rx / ry of a round globe dab of radius `radius` (image px) centred on row y. */
export function dabStretch(y: number, radius: number, width: number, height: number): number {
  const s = 1 / rowCos(y, height);
  // rx <= W / 2: a wider ellipse would overlap its own seam copy.
  const cap = radius > 0 ? Math.max(1, width / 2 / radius) : s;
  return Math.min(s, cap);
}

export interface GlobeDab {
  /** Image px (the copy's x may be outside [0, W): it is the original shifted by +-W). */
  x: number;
  y: number;
  /** rx / ry, >= 1 (1 = round). */
  stretch: number;
  /** World px this copy is shifted by (0 for the original, +-W for a seam copy). */
  shift: number;
  /** GLB-S3: write the exact spherical cap (engine/sphereCap.ts) rather than the latitude
   * ellipse. Every globe dab sets it; a flat dab never has it. */
  sphere?: true;
}

/** The dab(s) to write for one globe dab at (x, y): the original with x wrapped into [0, W) and
 * its latitude stretch, plus a copy at x +- W when the ellipse (and `margin`, a fraction of the
 * radius for ragged edges) crosses the seam. */
export function globeDabCopies(x: number, y: number, radius: number, width: number, height: number, margin = 0.4): GlobeDab[] {
  const wx = ((x % width) + width) % width;
  const stretch = dabStretch(y, radius, width, height);
  // GLB-S3: the exact cap's x extent (it bulges poleward, and spans every longitude over a pole).
  const ext = Math.max(radius * (1 + margin) * stretch, capHalfWidthMask(y, radius * (1 + margin), width, height));
  const out: GlobeDab[] = [{ x: wx, y, stretch, shift: 0, sphere: true }];
  if (wx - ext < 0) out.push({ x: wx + width, y, stretch, shift: width, sphere: true });
  if (wx + ext > width) out.push({ x: wx - width, y, stretch, shift: -width, sphere: true });
  return out;
}

/** The Dab fields a globe dab adds (the exact cap), or none for a flat one - spread into a Dab /
 * SplatDab / CoastDab. Flat dabs get nothing, so their bytes are unchanged. */
export function dabShape(g: GlobeDab): { sphere?: true; stretchX?: number } {
  if (g.sphere) return { sphere: true };
  return g.stretch !== 1 ? { stretchX: g.stretch } : {};
}

/** True while brush dabs follow the globe rules: the Globe view shows on a globe map. */
export function globeBrushActive(editor: Editor): boolean {
  return globeShown(editor);
}

/** The dabs a brush writes for a dab at (x, y): on the globe `globeDabCopies`, flat the one round
 * dab where it is. */
export function brushDabs(editor: Editor, x: number, y: number, radius: number, margin = 0.4): GlobeDab[] {
  if (!globeBrushActive(editor)) return [{ x, y, stretch: 1, shift: 0 }];
  const { width, height } = editor.doc.canvas;
  return globeDabCopies(x, y, radius, width, height, margin);
}

/** A seam copy's noise: sampled at the original dab's coordinates, so the edge is continuous. */
export function seamNoise<N extends (wx: number, wy: number) => number>(noise: N, shift: number): N {
  if (!shift) return noise;
  return ((wx: number, wy: number) => noise(wx - shift, wy)) as N;
}

/** What a brush tool needs from a sampler (StrokeSampler's surface). */
export interface DabSampler {
  begin(x: number, y: number): Array<{ x: number; y: number }>;
  move(x: number, y: number): Array<{ x: number; y: number }>;
  end(): void;
}

/** `StrokeSampler` measured on the sphere: the length of a move is hypot(dx cos φ, dy) at the
 * move's mean latitude, dx is the SHORT way round (|dx| <= W / 2), and every dab comes back with
 * x wrapped into [0, W). Carries the leftover distance between calls like StrokeSampler. */
export class SphereStrokeSampler implements DabSampler {
  private last: { x: number; y: number } | null = null;
  private carry = 0;
  radius: number;
  spacing: number;
  readonly width: number;
  readonly height: number;

  constructor(radius: number, spacing: number, width: number, height: number) {
    this.radius = radius;
    this.spacing = spacing;
    this.width = width;
    this.height = height;
  }

  private wrap(x: number): number {
    const w = ((x % this.width) + this.width) % this.width;
    return w >= this.width ? 0 : w;
  }

  begin(x: number, y: number): Array<{ x: number; y: number }> {
    const p = { x: this.wrap(x), y };
    this.last = p;
    this.carry = 0;
    return [p];
  }

  move(x: number, y: number): Array<{ x: number; y: number }> {
    if (!this.last) return this.begin(x, y);
    const W = this.width;
    const step = Math.max(0.5, this.radius * this.spacing);
    let dx = this.wrap(x) - this.last.x;
    if (dx > W / 2) dx -= W;
    else if (dx < -W / 2) dx += W;
    const dy = y - this.last.y;
    const c = rowCos(this.last.y + dy / 2, this.height);
    const len = Math.hypot(dx * c, dy);
    const out: Array<{ x: number; y: number }> = [];
    if (len === 0) return out;
    let t = step - this.carry;
    while (t <= len) {
      out.push({ x: this.wrap(this.last.x + (dx * t) / len), y: this.last.y + (dy * t) / len });
      t += step;
    }
    this.carry = len - (t - step);
    this.last = { x: this.wrap(this.last.x + dx), y };
    return out;
  }

  end(): void {
    this.last = null;
    this.carry = 0;
  }
}

/** The sampler a brush stroke uses: on the globe `SphereStrokeSampler`, else the flat one. Picked
 * once at pointer-down (a stroke never changes view mid-drag). */
export function strokeSamplerFor(editor: Editor, radius: number, spacing: number): DabSampler {
  if (!globeBrushActive(editor)) return new StrokeSampler(radius, spacing);
  const { width, height } = editor.doc.canvas;
  return new SphereStrokeSampler(radius, spacing, width, height);
}

/** The globe brush cursor: the outline of a sphere circle of radius `radius` image px (vertical)
 * around image point (x, y), as `segments` image points (x unwrapped around the centre, so the
 * caller can project each one). The circle's angular radius is radius x pi / H. */
export function sphereCircleImage(x: number, y: number, radius: number, width: number, height: number, segments = 64): Array<{ x: number; y: number }> {
  const lon0 = ((x / width) * 360 - 180) * DEG;
  const lat0 = (90 - (y / height) * 180) * DEG;
  const a = (radius / height) * Math.PI;
  const sinA = Math.sin(a);
  const cosA = Math.cos(a);
  const sinL = Math.sin(lat0);
  const cosL = Math.cos(lat0);
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= segments; i++) {
    const b = (i / segments) * Math.PI * 2;
    // Destination point at angular distance a, bearing b.
    const lat = Math.asin(Math.max(-1, Math.min(1, sinL * cosA + cosL * sinA * Math.cos(b))));
    const lon = lon0 + Math.atan2(Math.sin(b) * sinA * cosL, cosA - sinL * Math.sin(lat));
    out.push({ x: ((lon / DEG + 180) / 360) * width, y: ((90 - lat / DEG) / 180) * height });
  }
  return out;
}
