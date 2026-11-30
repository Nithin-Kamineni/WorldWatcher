/** The Atlas viewer's globe texture (Plan/10 §4.9, GLB8): the published render's 512² WebP
 * pyramid, at the level that fits the texture, drawn into ONE equirectangular canvas that the
 * globe shader (engine/shaders/globe.ts) samples with mipmaps.
 *
 * PURE maths here (texture size by device, which level, where each tile lands) - tested in
 * globeTexture.test.ts - plus the small loader that fetches the tiles. No editor imports: the
 * viewer chunk must stay light. */
import { assetPyramidTileUrl } from '../../../api/client';
import type { BackgroundSource } from '../../../map/render/background';

/** Widths the viewer uses (Plan/10 §2: 8192 on a discrete GPU, 4096 on an iGPU / CPU renderer). */
export const GLOBE_TEX_HIGH = 8192;
export const GLOBE_TEX_LOW = 4096;
/** The quick first picture: a few tiles, up in a fraction of a second. */
export const GLOBE_TEX_PREVIEW = 1024;

/** Renderer strings that mean "integrated / software": they get the 4096 texture. */
const LOW_GPU = /swiftshader|llvmpipe|software|intel|mali|adreno|powervr|videocore|microsoft basic/i;

/** The globe texture width for this device and render (a power of two, 2:1 maps -> W x W/2).
 * Never wider than the render needs (the next power of two above its width), never past the
 * GPU's max texture size. */
export function globeTextureWidth(opts: { maxTexture: number; renderer?: string; deviceMemoryGb?: number; renderWidth: number }): number {
  const strong = !LOW_GPU.test(opts.renderer ?? '') && (opts.deviceMemoryGb === undefined || opts.deviceMemoryGb >= 8);
  let w = strong ? GLOBE_TEX_HIGH : GLOBE_TEX_LOW;
  const need = 2 ** Math.ceil(Math.log2(Math.max(256, opts.renderWidth)));
  w = Math.min(w, need);
  while (w > 256 && w > opts.maxTexture) w /= 2;
  return w;
}

/** Width (px) of a pyramid level. Level 0 = the full render. */
export function levelSize(renderW: number, renderH: number, level: number): { width: number; height: number } {
  const f = 2 ** level;
  return { width: Math.max(1, Math.ceil(renderW / f)), height: Math.max(1, Math.ceil(renderH / f)) };
}

/** The finest pyramid level that fits `targetW` (its width <= targetW), clamped to the pyramid. */
export function pyramidLevelForWidth(renderW: number, levels: number, targetW: number): number {
  for (let l = 0; l < levels; l++) if (Math.ceil(renderW / 2 ** l) <= targetW) return l;
  return Math.max(0, levels - 1);
}

export interface TilePlacement {
  tx: number;
  ty: number;
  /** Destination rect in the canvas (integer px; neighbours abut exactly, so no seams). */
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/** Every tile of `level` and where it lands in a canvasW x canvasH canvas. */
export function tilePlacements(renderW: number, renderH: number, level: number, tileSize: number, canvasW: number, canvasH: number): TilePlacement[] {
  const { width: lw, height: lh } = levelSize(renderW, renderH, level);
  const kx = canvasW / lw;
  const ky = canvasH / lh;
  const cols = Math.ceil(lw / tileSize);
  const rows = Math.ceil(lh / tileSize);
  const out: TilePlacement[] = [];
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      const x0 = Math.round(tx * tileSize * kx);
      const y0 = Math.round(ty * tileSize * ky);
      const x1 = Math.round(Math.min(lw, (tx + 1) * tileSize) * kx);
      const y1 = Math.round(Math.min(lh, (ty + 1) * tileSize) * ky);
      out.push({ tx, ty, dx: x0, dy: y0, dw: x1 - x0, dh: y1 - y0 });
    }
  return out;
}

/** Tiles nearest the canvas point first (the side of the globe you look at fills in first). */
export function nearestFirst(tiles: TilePlacement[], cx: number, cy: number, canvasW: number): TilePlacement[] {
  const d = (t: TilePlacement) => {
    let dx = Math.abs(t.dx + t.dw / 2 - cx);
    dx = Math.min(dx, canvasW - dx); // the map wraps left-right
    const dy = t.dy + t.dh / 2 - cy;
    return dx * dx + dy * dy;
  };
  return tiles.slice().sort((a, b) => d(a) - d(b));
}

const MAX_IN_FLIGHT = 6;

/** Fetch a level's tiles into a new canvas. `onProgress` fires as tiles land (throttling the
 * upload is the caller's business). Resolves with the canvas, or null when cancelled. */
export async function loadGlobeCanvas(
  src: BackgroundSource,
  canvasW: number,
  opts: { signal: { cancelled: boolean }; centre?: { x: number; y: number }; underlay?: CanvasImageSource | null; onProgress?: (done: number, total: number) => void },
): Promise<HTMLCanvasElement | null> {
  const canvasH = Math.max(1, Math.round((canvasW * src.height) / src.width));
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (src.kind === 'image') {
    ctx.drawImage(src.bitmap, 0, 0, canvasW, canvasH);
    return canvas;
  }
  // The preview stretched underneath: a tile that fails (or hasn't landed) shows it, not a hole.
  if (opts.underlay) ctx.drawImage(opts.underlay, 0, 0, canvasW, canvasH);
  const level = pyramidLevelForWidth(src.width, src.levels, canvasW);
  let tiles = tilePlacements(src.width, src.height, level, src.tileSize, canvasW, canvasH);
  if (opts.centre) tiles = nearestFirst(tiles, (opts.centre.x / src.width) * canvasW, (opts.centre.y / src.height) * canvasH, canvasW);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < tiles.length && !opts.signal.cancelled) {
      const t = tiles[next++];
      try {
        const r = await fetch(assetPyramidTileUrl(src.assetId, level, t.tx, t.ty), { cache: 'no-cache' });
        if (!r.ok) continue;
        const bmp = await createImageBitmap(await r.blob());
        if (!opts.signal.cancelled) ctx.drawImage(bmp, t.dx, t.dy, t.dw, t.dh);
        bmp.close();
      } catch {
        /* a missing tile leaves the preview's pixels there */
      }
      done++;
      opts.onProgress?.(done, tiles.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, tiles.length) }, worker));
  return opts.signal.cancelled ? null : canvas;
}
