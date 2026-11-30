/** Bucket fill for RGBA colour layers (Plan/03 §5 "Bucket fill (within land, water, a region, or
 * a selection)"). Packaged as a job - plain data in, finished tiles out - so the same function
 * runs on the main thread for small fills and in `raster.worker` for big ones (identical bytes),
 * like the lasso's RegionJob.
 *
 * Modes (what gets filled, as a 0..255 coverage over the colour layer's mask px):
 *   land      - the land mask's coverage (soft along the coast). No land layer: everything.
 *   water     - 255 - land coverage.
 *   region    - flood fill from a point, 4-connected: pixels whose colour on THIS layer is within
 *               `tolerance` of the seed's (max channel difference, premultiplied) AND on the same
 *               side of the coast as the seed. On an empty layer that is the island (or sea)
 *               under the cursor; on a painted one, the patch of similar paint.
 *   selection - the lasso selection's coverage (antialiased).
 * Fill composites the colour over what is there at `opacity` x coverage (opacity 1 replaces).
 *
 * Pure: no DOM, no Pixi. */
import { tileKey } from '../../../engine/maskTiles';
import { rasterizePaths, type Paths } from '../raster/polygon';
import { unpackRgb } from './colourBlend';

export const FILL_MODES = ['land', 'water', 'region', 'selection'] as const;
export type FillMode = (typeof FILL_MODES)[number];

export interface FillRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FillJobInput {
  mode: FillMode;
  /** 0xRRGGBB */
  colour: number;
  /** 0..1 */
  opacity: number;
  /** 0..1, region mode: how different a pixel may be from the seed and still fill. */
  tolerance: number;
  /** Remove paint instead (lasso Erase on a colour layer): before x (1 - opacity x coverage). */
  erase?: boolean;
  /** The colour layer: mask px size, tile size, mask px per world px. */
  geometry: { maskWidth: number; maskHeight: number; tileSize: number; scale: number };
  /** Colour mask px the fill may touch (clipped to the canvas). */
  rect: FillRect;
  /** Copies of the colour tiles overlapping `rect`. */
  tiles: Array<[number, Uint8Array]>;
  /** The land mask (R8): `ratio` land mask px per colour mask px (2 at 1:2 land / 1:4 colour).
   * null = no land (battlemap). */
  land: { ratio: number; tileSize: number; tiles: Array<[number, Uint8Array]> } | null;
  /** Selection mode: the selection, world px. */
  selection: Paths | null;
  /** Region mode: the seed, colour mask px. */
  seed: { x: number; y: number } | null;
  /** Plan/10 GLB-S3: a globe (equirect) map - a region fill over the whole width floods across
   * the seam (column maskWidth - 1 touches column 0). Omitted = flat. */
  wrapX?: boolean;
}

export interface FillJobOutput {
  /** Changed tiles (null = now empty). */
  tiles: Array<[number, Uint8Array | null]>;
  /** Mask px the fill covered (coverage > 0). */
  pixels: number;
  ms: number;
}

/** Land coverage (0..255) over `rect` in colour mask px: the mean of the ratio x ratio land px
 * under each colour px. */
export function landCoverage(rect: FillRect, land: NonNullable<FillJobInput['land']>): Uint8Array {
  const out = new Uint8Array(rect.w * rect.h);
  const { ratio, tileSize: lts } = land;
  const map = new Map(land.tiles);
  const n = ratio * ratio;
  for (let y = 0; y < rect.h; y++) {
    const ly0 = (rect.y + y) * ratio;
    for (let x = 0; x < rect.w; x++) {
      const lx0 = (rect.x + x) * ratio;
      let sum = 0;
      for (let j = 0; j < ratio; j++) {
        const ly = ly0 + j;
        const ty = Math.floor(ly / lts);
        for (let i = 0; i < ratio; i++) {
          const lx = lx0 + i;
          const t = map.get(tileKey(Math.floor(lx / lts), ty));
          if (t) sum += t[(ly - ty * lts) * lts + (lx - Math.floor(lx / lts) * lts)];
        }
      }
      out[y * rect.w + x] = Math.round(sum / n);
    }
  }
  return out;
}

/** Read the colour layer's pixels over `rect` (premultiplied RGBA, w*h*4) from tile copies. */
export function readColourRect(rect: FillRect, tileSize: number, tiles: Array<[number, Uint8Array]>): Uint8Array {
  const out = new Uint8Array(rect.w * rect.h * 4);
  const ts = tileSize;
  for (const [key, tile] of tiles) {
    const tx = key % 65536;
    const ty = Math.floor(key / 65536);
    const ox = tx * ts;
    const oy = ty * ts;
    const ax = Math.max(rect.x, ox);
    const bx = Math.min(rect.x + rect.w, ox + ts);
    const ay = Math.max(rect.y, oy);
    const by = Math.min(rect.y + rect.h, oy + ts);
    if (bx <= ax || by <= ay) continue;
    for (let y = ay; y < by; y++) {
      const src = ((y - oy) * ts + (ax - ox)) * 4;
      out.set(tile.subarray(src, src + (bx - ax) * 4), ((y - rect.y) * rect.w + (ax - rect.x)) * 4);
    }
  }
  return out;
}

/** 4-connected flood from `seed` (rect-local px). `same(i)` says whether pixel i belongs. */
export function floodFill(w: number, h: number, seed: { x: number; y: number }, same: (i: number) => boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  if (seed.x < 0 || seed.y < 0 || seed.x >= w || seed.y >= h) return out;
  const start = seed.y * w + seed.x;
  if (!same(start)) return out;
  // Scanline fill: push spans, not pixels.
  const stack: number[] = [seed.x, seed.y];
  while (stack.length) {
    const y = stack.pop()!;
    let x = stack.pop()!;
    let i = y * w + x;
    while (x > 0 && !out[i - 1] && same(i - 1)) {
      x--;
      i--;
    }
    let upOpen = false;
    let downOpen = false;
    for (; x < w && !out[i] && same(i); x++, i++) {
      out[i] = 255;
      if (y > 0) {
        const u = i - w;
        const ok = !out[u] && same(u);
        if (ok && !upOpen) stack.push(x, y - 1);
        upOpen = ok;
      }
      if (y < h - 1) {
        const d = i + w;
        const ok = !out[d] && same(d);
        if (ok && !downOpen) stack.push(x, y + 1);
        downOpen = ok;
      }
    }
  }
  return out;
}

/** 4-connected flood fill whose first `period` columns wrap (column period-1 touches column 0);
 * columns past the period (off the canvas) never fill. 255 = filled, like colourFill's floodFill. */
export function floodFillWrapX(w: number, h: number, period: number, seed: { x: number; y: number }, same: (i: number) => boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  if (seed.x < 0 || seed.y < 0 || seed.x >= period || seed.y >= h) return out;
  const start = seed.y * w + seed.x;
  if (!same(start)) return out;
  // Each pixel is pushed at most once (marked when pushed), so a w*h stack never overflows; no
  // per-pixel allocation (a whole-globe bucket fill is millions of pixels).
  const stack = new Int32Array(w * h);
  let top = 0;
  stack[top++] = start;
  out[start] = 255;
  const visit = (n: number) => {
    if (out[n] || !same(n)) return;
    out[n] = 255;
    stack[top++] = n;
  };
  while (top) {
    const i = stack[--top];
    const x = i % w;
    const row = i - x;
    visit(row + (x === 0 ? period - 1 : x - 1));
    visit(row + (x + 1 >= period ? 0 : x + 1));
    if (row > 0) visit(i - w);
    if (row < (h - 1) * w) visit(i + w);
  }
  return out;
}

/** What to fill: a 0..255 coverage over `rect`. */
export function fillCoverage(input: FillJobInput): Uint8Array {
  const { rect, mode } = input;
  const n = rect.w * rect.h;
  if (mode === 'selection') {
    if (!input.selection || !input.selection.length) return new Uint8Array(n);
    return rasterizePaths(input.selection, input.geometry.scale, rect);
  }
  const land = input.land ? landCoverage(rect, input.land) : null;
  if (mode === 'land') return land ?? new Uint8Array(n).fill(255);
  if (mode === 'water') {
    if (!land) return new Uint8Array(n);
    for (let i = 0; i < n; i++) land[i] = 255 - land[i];
    return land;
  }
  // region
  const seed = input.seed ? { x: Math.floor(input.seed.x - rect.x), y: Math.floor(input.seed.y - rect.y) } : null;
  if (!seed) return new Uint8Array(n);
  const px = readColourRect(rect, input.geometry.tileSize, input.tiles);
  const s = (seed.y * rect.w + seed.x) * 4;
  if (s < 0 || s >= px.length) return new Uint8Array(n);
  const ref = [px[s], px[s + 1], px[s + 2], px[s + 3]];
  const tol = Math.round(Math.min(1, Math.max(0, input.tolerance)) * 255);
  const seedLand = land ? land[seed.y * rect.w + seed.x] >= 128 : false;
  const same = (i: number) => {
    if (land && land[i] >= 128 !== seedLand) return false;
    const j = i * 4;
    return Math.abs(px[j] - ref[0]) <= tol && Math.abs(px[j + 1] - ref[1]) <= tol && Math.abs(px[j + 2] - ref[2]) <= tol && Math.abs(px[j + 3] - ref[3]) <= tol;
  };
  if (input.wrapX && rect.x === 0 && rect.w >= input.geometry.maskWidth) return floodFillWrapX(rect.w, rect.h, input.geometry.maskWidth, seed, same);
  return floodFill(rect.w, rect.h, seed, same);
}

/** Run a fill job: coverage, then composite into finished tiles. */
export function runFillJob(input: FillJobInput): FillJobOutput {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const cov = fillCoverage(input);
  const { rect } = input;
  const ts = input.geometry.tileSize;
  const existing = new Map(input.tiles);
  const [cr, cg, cb] = unpackRgb(input.colour);
  const opacity = Math.min(1, Math.max(0, input.opacity));
  const erase = !!input.erase;
  const out: Array<[number, Uint8Array | null]> = [];
  let pixels = 0;
  for (let i = 0; i < cov.length; i++) if (cov[i]) pixels++;
  if (pixels && opacity > 0) {
    for (let ty = Math.floor(rect.y / ts); ty <= Math.floor((rect.y + rect.h - 1) / ts); ty++) {
      for (let tx = Math.floor(rect.x / ts); tx <= Math.floor((rect.x + rect.w - 1) / ts); tx++) {
        const key = tileKey(tx, ty);
        const before = existing.get(key);
        if (erase && !before) continue; // nothing to erase
        let tile: Uint8Array | null = null;
        let empty = true;
        const ox = tx * ts;
        const oy = ty * ts;
        const ax = Math.max(rect.x, ox);
        const bx = Math.min(rect.x + rect.w, ox + ts);
        const ay = Math.max(rect.y, oy);
        const by = Math.min(rect.y + rect.h, oy + ts);
        for (let y = ay; y < by; y++) {
          const crow = (y - rect.y) * rect.w - rect.x;
          const trow = (y - oy) * ts - ox;
          for (let x = ax; x < bx; x++) {
            const c = cov[crow + x];
            if (!c) continue;
            const k = (opacity * c) / 255;
            const keep = 1 - k;
            const j = (trow + x) * 4;
            const br = before ? before[j] : 0;
            const bg = before ? before[j + 1] : 0;
            const bb = before ? before[j + 2] : 0;
            const ba = before ? before[j + 3] : 0;
            const add = erase ? 0 : k;
            const nr = Math.round(cr * add + br * keep);
            const ng = Math.round(cg * add + bg * keep);
            const nb = Math.round(cb * add + bb * keep);
            const na = Math.round(255 * add + ba * keep);
            if (nr === br && ng === bg && nb === bb && na === ba) continue;
            if (!tile) tile = before ? before.slice() : new Uint8Array(ts * ts * 4);
            tile[j] = nr;
            tile[j + 1] = ng;
            tile[j + 2] = nb;
            tile[j + 3] = na;
            if (na) empty = false;
          }
        }
        if (tile) out.push([key, empty && isAllZero(tile) ? null : tile]);
      }
    }
  }
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { tiles: out, pixels, ms: t1 - t0 };
}

function isAllZero(a: Uint8Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i]) return false;
  return true;
}
