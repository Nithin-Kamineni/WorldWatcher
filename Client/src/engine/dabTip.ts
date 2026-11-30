/** A custom brush tip (Phase 9): a square alpha mask the dab stampers (maskTiles `stampDab`, the
 * colour brush, the texture brush) sample instead of their round falloff. Pure; `dabTip.test.ts`.
 *
 * The tip covers the dab's radius: offset (nx, ny) = (pixel - centre) / radius in -1..1, rotated
 * by the dab's angle, then sampled bilinearly. Outside the inscribed circle nothing is painted,
 * so every stamper keeps its round bounds and row-chord loops. */
export interface DabTip {
  /** Mask side in texels. */
  size: number;
  /** size * size alpha, 0..1, row-major (y down). */
  alpha: Float32Array;
}

/** Tip alpha at a normalised offset; cos / sin rotate the tip clockwise by the dab angle. */
export function sampleDabTip(t: DabTip, nx: number, ny: number, cos = 1, sin = 0): number {
  if (nx * nx + ny * ny >= 1) return 0;
  const u = nx * cos + ny * sin;
  const v = -nx * sin + ny * cos;
  const n = t.size;
  const fx = ((u + 1) / 2) * n - 0.5;
  const fy = ((v + 1) / 2) * n - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = t.alpha;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : a[y * n + x]);
  const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
  const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
  return top * (1 - ty) + bottom * ty;
}

/** A tip from an image's RGBA (straight alpha): its alpha channel when it has transparency,
 * else its darkness (black paints, white doesn't - the usual brush-tip convention). Resampled
 * (box filter) into a `size`² square, the image centred and fitted. */
export function tipFromRgba(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, size = 128): DabTip {
  let hasAlpha = false;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 250) {
      hasAlpha = true;
      break;
    }
  }
  const value = (i: number) => (hasAlpha ? rgba[i + 3] / 255 : 1 - (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255);
  const alpha = new Float32Array(size * size);
  const long = Math.max(w, h);
  const k = long / size; // source px per tip texel
  const ox = (long - w) / 2;
  const oy = (long - h) / 2;
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      const sx0 = tx * k - ox;
      const sy0 = ty * k - oy;
      let sum = 0;
      let count = 0;
      const xs = Math.max(0, Math.floor(sx0));
      const ys = Math.max(0, Math.floor(sy0));
      const xe = Math.min(w, Math.max(xs + 1, Math.ceil(sx0 + k)));
      const ye = Math.min(h, Math.max(ys + 1, Math.ceil(sy0 + k)));
      for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) {
        sum += value((y * w + x) * 4);
        count++;
      }
      // Texels that fall outside the image (the padding of a non-square tip) stay 0.
      const inside = sx0 + k > 0 && sy0 + k > 0 && sx0 < w && sy0 < h;
      alpha[ty * size + tx] = inside && count ? sum / count : 0;
    }
  }
  return { size, alpha };
}
