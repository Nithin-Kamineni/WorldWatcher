/** Height-field writers for organic painted props (ART5): domes (leaf clumps, caps, droplets)
 * and tapered limbs (branches, fronds, needles). Both write "on top" by height: a point is
 * replaced when the new surface is higher there, so overlapping clumps stack like real foliage
 * and shadePainted's self-shadow / AO sees the layering. */
import { fbmField } from '../math';
import { strokeSegment } from '../raster';
import type { PaintedFields } from '../painted';

/** Colour callback: write albedo for pixel k (x, y) at surface height h and q = 0 centre .. 1 rim. */
export type AlbedoFn = (k: number, x: number, y: number, h: number, q: number) => void;

export function put(f: PaintedFields, k: number, h: number, c: number, x: number, y: number, q: number, col: AlbedoFn, always: boolean): void {
  const a0 = f.alpha[k];
  if (always || a0 < 0.01 || h >= f.height[k]) {
    if (c >= 1 || a0 < 0.01) {
      f.height[k] = a0 < 0.01 ? h : f.height[k] + (h - f.height[k]) * c;
      col(k, x, y, h, q);
    } else {
      f.height[k] += (h - f.height[k]) * c;
      const r0 = f.albedo[k * 3];
      const g0 = f.albedo[k * 3 + 1];
      const b0 = f.albedo[k * 3 + 2];
      col(k, x, y, h, q);
      f.albedo[k * 3] = r0 + (f.albedo[k * 3] - r0) * c;
      f.albedo[k * 3 + 1] = g0 + (f.albedo[k * 3 + 1] - g0) * c;
      f.albedo[k * 3 + 2] = b0 + (f.albedo[k * 3 + 2] - b0) * c;
    }
  }
  f.alpha[k] = a0 + c - a0 * c;
}

/** A dome of radius r on base height z0; `squash` = peak height / r. `always` paints over
 * regardless of height (decals on top of a cap); `ragged` wobbles the rim (raggedSeed is a fixed field salt, see fbmField); `parabolic` swaps the
 * hemisphere for a flatter cap; `profile(q)` (0 centre .. 1 rim, returns 0..1) overrides both. */
export function dome(f: PaintedFields, cx: number, cy: number, r: number, z0: number, squash: number, col: AlbedoFn, always = false, ragged = 0, raggedFreq = 0.2, raggedSeed = 0, parabolic = false, profile?: (q: number) => number): void {
  const S = f.size;
  const R = r * (1 + ragged);
  const rf = ragged > 0 ? fbmField(S, raggedFreq, 1, raggedSeed) : null;
  const x0 = Math.max(0, Math.floor(cx - R - 1));
  const x1 = Math.min(S - 1, Math.ceil(cx + R + 1));
  const y0 = Math.max(0, Math.floor(cy - R - 1));
  const y1 = Math.min(S - 1, Math.ceil(cy + R + 1));
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const d = Math.sqrt(dx * dx + dy * dy);
      // a ragged rim (leafy edge): the radius wobbles with position
      const rr = rf ? r * (1 + ragged * (rf[y * S + x] * 2 - 1)) : r;
      const c = rr - d + 0.5;
      if (c <= 0) continue;
      const q = d / Math.max(0.5, rr);
      const qq = q < 1 ? 1 - q * q : 0;
      // parabolic = a flatter cap with a finite slope at the rim (mushroom caps, droplets)
      const h = z0 + (profile ? profile(q < 1 ? q : 1) : parabolic ? qq : Math.sqrt(qq)) * r * squash;
      put(f, y * S + x, h, c > 1 ? 1 : c, x, y, q < 1 ? q : 1, col, always);
    }
  }
}

/** A tapered limb along a polyline: radius per point, height per point (centre line), round
 * cross-section scaled by `round` (height gain at the axis = r * round). */
export function limb(f: PaintedFields, pts: ArrayLike<number>, radii: ArrayLike<number>, heights: ArrayLike<number>, round: number, col: AlbedoFn, always = false): void {
  const S = f.size;
  const n = pts.length >> 1;
  for (let i = 0; i + 1 < n; i++) {
    const r0 = radii[i];
    const r1 = radii[i + 1];
    const h0 = heights[i];
    const h1 = heights[i + 1];
    strokeSegment(S, pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3], r0, r1, (x, y, c, t, q) => {
      const r = r0 + (r1 - r0) * t;
      const qq = q < 1 ? 1 - q * q : 0;
      const h = h0 + (h1 - h0) * t + Math.sqrt(qq) * r * round;
      put(f, y * S + x, h, c, x, y, q < 1 ? q : 1, col, always);
    });
  }
}

/** Flat decal: alpha + albedo only (no height change unless the pixel was empty). */
export function decal(f: PaintedFields, k: number, c: number, r: number, g: number, b: number): void {
  const i = k * 3;
  const a0 = f.alpha[k];
  if (a0 < 0.01) {
    f.albedo[i] = r;
    f.albedo[i + 1] = g;
    f.albedo[i + 2] = b;
  } else {
    f.albedo[i] += (r - f.albedo[i]) * c;
    f.albedo[i + 1] += (g - f.albedo[i + 1]) * c;
    f.albedo[i + 2] += (b - f.albedo[i + 2]) * c;
  }
  f.alpha[k] = a0 + c - a0 * c;
}

/** An oval dome: radii rx (along the unit axis ux, uy) and ry, peak height squash * min radius. */
export function ovalDome(f: PaintedFields, cx: number, cy: number, rx: number, ry: number, ux: number, uy: number, z0: number, squash: number, col: AlbedoFn, always = false): void {
  const S = f.size;
  const R = Math.max(rx, ry);
  const m = Math.min(rx, ry);
  const x0 = Math.max(0, Math.floor(cx - R - 1));
  const x1 = Math.min(S - 1, Math.ceil(cx + R + 1));
  const y0 = Math.max(0, Math.floor(cy - R - 1));
  const y1 = Math.min(S - 1, Math.ceil(cy + R + 1));
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const a = (dx * ux + dy * uy) / rx;
      const b = (-dx * uy + dy * ux) / ry;
      const q = Math.sqrt(a * a + b * b);
      const c = (1 - q) * m + 0.5;
      if (c <= 0) continue;
      const qq = q < 1 ? 1 - q * q : 0;
      put(f, y * S + x, z0 + Math.sqrt(qq) * m * squash, c > 1 ? 1 : c, x, y, q < 1 ? q : 1, col, always);
    }
  }
}
