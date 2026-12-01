/** Plan/11 UI9 (map chat goes live): the commands the chat needed that the editor did not have.
 *
 *   - `land.fromImage` - a land mask from a picture (the server's `sketch_to_land` traces a sketch
 *     into one), resampled onto the land layer as ONE raster step through `Editor.editRaster`.
 *   - `view.screenshot` - the whole map, small, as a PNG ("Let Claude look", §5.10b).
 *   - `doc.query` - the document query (`GET /automation/document`) as a command, so the chat's
 *     read-only `editor_query` can ask for counts / layers / canvas.
 *
 * The browser parts (fetching and decoding the image, rendering the map) come in through
 * `AutomationHost.loadImageMask` / `screenshot`. Pure otherwise. */
import { landLayerId } from '../procgen/applyLandmass';
import { DOCUMENT_KEYS, queryDocument } from './query';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

export type LandFromImageMode = 'replace' | 'add' | 'subtract';

export interface LandFromImageArgs {
  url: string;
  mode?: LandFromImageMode;
  rect?: { x: number; y: number; width: number; height: number };
  threshold?: number;
  softness?: number;
  invert?: boolean;
}

export interface GrayImage {
  width: number;
  height: number;
  /** One byte per px, row-major. */
  data: Uint8Array;
}

/** Default edge softness: the grey levels over which coverage ramps 0 -> 255 around the threshold.
 * A hard black/white sketch still gets an anti-aliased coast from the bilinear resample; a soft
 * (blurred) mask gives a smooth one. */
export const LAND_FROM_IMAGE_SOFTNESS = 64;

/** Coverage (0..255) of mask px rows/cols [mx0, mx1) x [my0, my1) from `img` stretched over the
 * world-px `rect`, at mask `scale` (mask px = world px * scale). Bilinear, sampled at each mask
 * px centre; then the threshold ramp. Pure - the test reference. */
export function rasterizeImageMask(
  img: GrayImage,
  rect: { x: number; y: number; width: number; height: number },
  scale: number,
  mx0: number,
  my0: number,
  w: number,
  h: number,
  opts: { threshold?: number; softness?: number; invert?: boolean } = {},
): Uint8Array {
  const out = new Uint8Array(w * h);
  const threshold = opts.threshold ?? 128;
  const k = 255 / Math.max(1, opts.softness ?? LAND_FROM_IMAGE_SOFTNESS);
  const iw = img.width;
  const ih = img.height;
  const sx = iw / rect.width;
  const sy = ih / rect.height;
  for (let y = 0; y < h; y++) {
    const wy = (my0 + y + 0.5) / scale;
    const v = Math.min(ih - 1, Math.max(0, (wy - rect.y) * sy - 0.5));
    const y0 = Math.floor(v);
    const y1 = Math.min(ih - 1, y0 + 1);
    const fy = v - y0;
    for (let x = 0; x < w; x++) {
      const wx = (mx0 + x + 0.5) / scale;
      const u = Math.min(iw - 1, Math.max(0, (wx - rect.x) * sx - 0.5));
      const x0 = Math.floor(u);
      const x1 = Math.min(iw - 1, x0 + 1);
      const fx = u - x0;
      const a = img.data[y0 * iw + x0] + (img.data[y0 * iw + x1] - img.data[y0 * iw + x0]) * fx;
      const b = img.data[y1 * iw + x0] + (img.data[y1 * iw + x1] - img.data[y1 * iw + x0]) * fx;
      let g = a + (b - a) * fy;
      if (opts.invert) g = 255 - g;
      const c = Math.round((g - threshold) * k + 127.5);
      out[y * w + x] = c < 0 ? 0 : c > 255 ? 255 : c;
    }
  }
  return out;
}

export function registerChatCommands(r: CommandRegistry): void {
  r.register<LandFromImageArgs>({
    name: 'land.fromImage',
    title: 'Land from an image',
    description:
      "Load a grayscale land mask (white = land) from an image URL onto the land layer, as one undo step. mode 'replace' (default) replaces all land, 'add' unions, 'subtract' removes. rect = where the image lands in image px (default the whole canvas). Atlas maps only.",
    args: S.obj(
      {
        url: S.str('Image URL: an /api/... path, http(s) or a data: URL.', { minLength: 1 }),
        mode: S.oneOf(['replace', 'add', 'subtract'], "Default 'replace'."),
        rect: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 1 }), height: S.num('', { minimum: 1 }) }, ['x', 'y', 'width', 'height'], 'Image px; default the whole canvas.'),
        threshold: S.int('0..255: grey level of the coastline. Default 128.', { minimum: 0, maximum: 255 }),
        softness: S.int(`1..255: grey levels the coast fades over (smooth edge). Default ${LAND_FROM_IMAGE_SOFTNESS}.`, { minimum: 1, maximum: 255 }),
        invert: S.bool('Black = land instead. Default false.'),
      },
      ['url'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'atlas') throw new AutomationError('land.fromImage works on atlas maps only (battlemaps have no land layer).');
      const layerId = landLayerId(ed);
      if (!layerId) throw new AutomationError('This map has no land layer.');
      if (!ctx.host.loadImageMask) throw new AutomationError('This host cannot load images (no loadImageMask).');
      const t0 = performance.now();
      const img = await ctx.host.loadImageMask(a.url);
      if (!img || img.width < 1 || img.height < 1 || img.data.length < img.width * img.height) throw new AutomationError('The image is empty or could not be decoded.');
      const { width: cw, height: ch } = ed.doc.canvas;
      const rect = a.rect ?? { x: 0, y: 0, width: cw, height: ch };
      const mode = a.mode ?? 'replace';
      const applied = await ed.editRaster(layerId, 'Land from image', (store) => {
        const s = store.scale;
        const MW = store.maskWidth;
        const MH = store.maskHeight;
        const mx0 = Math.max(0, Math.floor(rect.x * s));
        const my0 = Math.max(0, Math.floor(rect.y * s));
        const mx1 = Math.min(MW, Math.ceil((rect.x + rect.width) * s));
        const my1 = Math.min(MH, Math.ceil((rect.y + rect.height) * s));
        if (mx1 <= mx0 || my1 <= my0) {
          if (mode === 'replace') store.writeRegion(0, 0, MW, MH, new Uint8Array(MW * MH), 'set');
          return;
        }
        const w = mx1 - mx0;
        const h = my1 - my0;
        const cov = rasterizeImageMask(img, rect, s, mx0, my0, w, h, a);
        if (mode === 'replace') {
          // Everything outside the rect becomes sea.
          const full = new Uint8Array(MW * MH);
          for (let y = 0; y < h; y++) full.set(cov.subarray(y * w, (y + 1) * w), (my0 + y) * MW + mx0);
          store.writeRegion(0, 0, MW, MH, full, 'set');
        } else if (mode === 'add') store.writeRegion(mx0, my0, w, h, cov, 'max');
        else {
          for (let i = 0; i < cov.length; i++) cov[i] = 255 - cov[i];
          store.writeRegion(mx0, my0, w, h, cov, 'min');
        }
      });
      if (!applied && ed.notice?.severity === 'warning') throw new AutomationError(ed.notice.message);
      const tiles = ed.raster.get(layerId)?.tileCount ?? 0;
      return { applied, mode, layerId, rect, image: { width: img.width, height: img.height }, tiles, ms: Math.round(performance.now() - t0) };
    },
  });

  r.register<{ size?: number }>({
    name: 'view.screenshot',
    title: 'Screenshot the map',
    description: 'The whole map rendered small (long edge `size` px, default 512) as a PNG: { mediaType, data (base64), width, height }. Changes nothing.',
    args: S.obj({ size: S.int('Long edge in px, 128..1024. Default 512.', { minimum: 128, maximum: 1024 }) }),
    run: async (ctx, a) => {
      ctx.editor();
      if (!ctx.host.screenshot) throw new AutomationError('This host cannot render screenshots.');
      return ctx.host.screenshot(a.size ?? 512);
    },
  });

  r.register<{ select?: string[] }>({
    name: 'doc.query',
    title: 'Describe the map',
    description: `The open map as data (what GET /automation/document serves): pick keys with select, e.g. ["canvas","theme","layers","counts"]. Keys: ${DOCUMENT_KEYS.join(', ')}. Changes nothing.`,
    args: S.obj({ select: S.arr(S.str(), 'Keys to return (default all).') }),
    needsEditor: false,
    run: (ctx, a) => queryDocument(ctx.host, a.select),
  });
}
