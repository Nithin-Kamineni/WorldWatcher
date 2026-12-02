/** Plan/11 UI9 (map chat goes live): the commands the chat needed that the editor did not have.
 *
 *   - `land.fromImage` - a land mask from a picture (the server's `sketch_to_land` traces a sketch
 *     into one), resampled onto the land layer as ONE raster step through `Editor.editRaster`.
 *   - `view.screenshot` - the whole map, small, as a PNG ("Let Claude look", §5.10b).
 *   - `doc.query` - the document query (`GET /automation/document`) as a command, so the chat's
 *     read-only `editor_query` can ask for counts / layers / canvas.
 *   - UI10 (Claude's own generators): `elevation.fromImage` (a grey height map, white = high) and
 *     `colour.fromImage` (an RGB(A) picture onto a colour layer) - how a script's output PNG
 *     reaches the map, as a plan step like any other.
 *
 * The browser parts (fetching and decoding the image, rendering the map) come in through
 * `AutomationHost.loadImageMask` / `loadImageRgba` / `screenshot`. Pure otherwise. */
import { ELEVATION_LAYER_ID, ensureElevationLayer } from '../document/elevation';
import { allLayers, findLayer } from '../document/createDocument';
import { colourLayerFor } from '../paint/colourActions';
import { COLOUR_TARGETS, colourTarget, isRgbaColourLayer, rgbaColourParams, type ColourTarget } from '../paint/colourLayer';
import { landLayerId } from '../procgen/applyLandmass';
import { describeEditorWorld } from '../chat/worldDescribe';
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

/** elevation.fromImage's defaults: threshold 128 + softness 255 make the ramp the identity, so
 * grey g (0..255) becomes height g - a straight grey -> height map. (`(g - 128) * 255/255 + 127.5`
 * rounds to g for every integer g.) */
export const ELEVATION_FROM_IMAGE_THRESHOLD = 128;
export const ELEVATION_FROM_IMAGE_SOFTNESS = 255;

export type ElevationFromImageMode = 'replace' | 'add' | 'subtract';

/** Combine new heights `src` with the old `dst` (same length): replace takes src, add sums,
 * subtract takes it away; both saturate at 0..255. Pure. */
export function combineHeights(dst: Uint8Array, src: Uint8Array, mode: ElevationFromImageMode): Uint8Array {
  if (mode === 'replace') return src;
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = mode === 'add' ? dst[i] + src[i] : dst[i] - src[i];
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}

export interface RgbaImage {
  width: number;
  height: number;
  /** Straight (not premultiplied) RGBA, 4 bytes per px, row-major - what getImageData gives. */
  data: Uint8Array | Uint8ClampedArray;
}

/** Premultiplied RGBA (4 bytes per mask px) of mask px [mx0, mx0+w) x [my0, my0+h) from `img`
 * stretched over the world-px `rect` at mask `scale`. Bilinear on PREMULTIPLIED values (so a
 * transparent edge doesn't fringe dark), times `alpha` (0..1). Pure - the test reference. */
export function rasterizeImageRgba(img: RgbaImage, rect: { x: number; y: number; width: number; height: number }, scale: number, mx0: number, my0: number, w: number, h: number, alpha = 1): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const iw = img.width;
  const ih = img.height;
  const src = img.data;
  const sx = iw / rect.width;
  const sy = ih / rect.height;
  const k = Math.min(1, Math.max(0, alpha));
  const px = new Float64Array(4);
  const acc = (i: number, wgt: number) => {
    const a = src[i + 3] / 255;
    px[0] += src[i] * a * wgt;
    px[1] += src[i + 1] * a * wgt;
    px[2] += src[i + 2] * a * wgt;
    px[3] += src[i + 3] * wgt;
  };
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
      px.fill(0);
      acc((y0 * iw + x0) * 4, (1 - fx) * (1 - fy));
      acc((y0 * iw + x1) * 4, fx * (1 - fy));
      acc((y1 * iw + x0) * 4, (1 - fx) * fy);
      acc((y1 * iw + x1) * 4, fx * fy);
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        const val = Math.round(px[c] * k);
        out[o + c] = val > 255 ? 255 : val;
      }
    }
  }
  return out;
}

/** Premultiplied `src` OVER premultiplied `dst` (same length, RGBA). Pure. */
export function compositeOver(dst: Uint8Array, src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const inv = 1 - src[i + 3] / 255;
    for (let c = 0; c < 4; c++) {
      const v = Math.round(src[i + c] + dst[i + c] * inv);
      out[i + c] = v > 255 ? 255 : v;
    }
  }
  return out;
}

const rectArg = S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 1 }), height: S.num('', { minimum: 1 }) }, ['x', 'y', 'width', 'height'], 'Image px; default the whole canvas.');

/** The mask px a world-px rect covers on a store, clipped to it (null = none). */
function maskSpan(store: { scale: number; maskWidth: number; maskHeight: number }, rect: { x: number; y: number; width: number; height: number }) {
  const s = store.scale;
  const mx0 = Math.max(0, Math.floor(rect.x * s));
  const my0 = Math.max(0, Math.floor(rect.y * s));
  const mx1 = Math.min(store.maskWidth, Math.ceil((rect.x + rect.width) * s));
  const my1 = Math.min(store.maskHeight, Math.ceil((rect.y + rect.height) * s));
  return mx1 <= mx0 || my1 <= my0 ? null : { mx0, my0, w: mx1 - mx0, h: my1 - my0 };
}

function checkImage(img: { width: number; height: number; data: ArrayLike<number> } | null | undefined, channels: number): void {
  if (!img || img.width < 1 || img.height < 1 || img.data.length < img.width * img.height * channels) throw new AutomationError('The image is empty or could not be decoded.');
}

export interface ElevationFromImageArgs {
  url: string;
  mode?: ElevationFromImageMode;
  rect?: { x: number; y: number; width: number; height: number };
  threshold?: number;
  softness?: number;
  invert?: boolean;
}

export interface ColourFromImageArgs {
  url: string;
  rect?: { x: number; y: number; width: number; height: number };
  alpha?: number;
  mode?: 'over' | 'replace';
  layerId?: string;
  target?: ColourTarget;
}

export function registerChatCommands(r: CommandRegistry): void {
  r.register<ElevationFromImageArgs>({
    name: 'elevation.fromImage',
    writes: ['elevation', 'layers'],
    title: 'Elevation from an image',
    description:
      "Load a grey height map (white = high, black = sea level) from an image URL onto the elevation layer, as one undo step; heights show on land only. By default grey maps to height linearly (0..255). mode 'replace' (default) replaces all heights (outside rect = flat), 'add' raises by the image, 'subtract' lowers. threshold / softness turn it into a ramp instead (as land.fromImage). Atlas maps only.",
    args: S.obj(
      {
        url: S.str('Image URL: an /api/... path, http(s) or a data: URL.', { minLength: 1 }),
        mode: S.oneOf(['replace', 'add', 'subtract'], "Default 'replace'."),
        rect: rectArg,
        threshold: S.int(`0..255: the grey that maps to mid height. Default ${ELEVATION_FROM_IMAGE_THRESHOLD}.`, { minimum: 0, maximum: 255 }),
        softness: S.int(`1..255: grey levels from lowest to highest. Default ${ELEVATION_FROM_IMAGE_SOFTNESS} (linear, grey = height); lower = steeper.`, { minimum: 1, maximum: 255 }),
        invert: S.bool('Black = high instead. Default false.'),
      },
      ['url'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'atlas') throw new AutomationError('elevation.fromImage works on atlas maps only (battlemaps have no elevation).');
      if (!ctx.host.loadImageMask) throw new AutomationError('This host cannot load images (no loadImageMask).');
      const t0 = performance.now();
      const img = await ctx.host.loadImageMask(a.url);
      checkImage(img, 1);
      const layerId = ensureElevationLayer(ed) ?? ELEVATION_LAYER_ID;
      const { width: cw, height: ch } = ed.doc.canvas;
      const rect = a.rect ?? { x: 0, y: 0, width: cw, height: ch };
      const mode = a.mode ?? 'replace';
      const opts = { threshold: a.threshold ?? ELEVATION_FROM_IMAGE_THRESHOLD, softness: a.softness ?? ELEVATION_FROM_IMAGE_SOFTNESS, invert: a.invert };
      const applied = await ed.editRaster(layerId, 'Elevation from image', (store) => {
        const MW = store.maskWidth;
        const MH = store.maskHeight;
        const span = maskSpan(store, rect);
        if (!span) {
          if (mode === 'replace') store.writeRegion(0, 0, MW, MH, new Uint8Array(MW * MH), 'set');
          return;
        }
        const { mx0, my0, w, h } = span;
        const heights = rasterizeImageMask(img, rect, store.scale, mx0, my0, w, h, opts);
        if (mode === 'replace') {
          const full = new Uint8Array(MW * MH);
          for (let y = 0; y < h; y++) full.set(heights.subarray(y * w, (y + 1) * w), (my0 + y) * MW + mx0);
          store.writeRegion(0, 0, MW, MH, full, 'set');
        } else store.writeRegion(mx0, my0, w, h, combineHeights(store.readRegion(mx0, my0, w, h), heights, mode), 'set');
      });
      if (!applied && ed.notice?.severity === 'warning') throw new AutomationError(ed.notice.message);
      const tiles = ed.raster.get(layerId)?.tileCount ?? 0;
      return { applied, mode, layerId, rect, image: { width: img.width, height: img.height }, tiles, ms: Math.round(performance.now() - t0) };
    },
  });

  r.register<ColourFromImageArgs>({
    name: 'colour.fromImage',
    writes: ['ground', 'layers'],
    title: 'Colour from an image',
    description:
      "Paint an RGB(A) picture (biomes, climate zones, a painted reference) onto a per-pixel colour layer, as one undo step. The picture's own transparency is kept; alpha (0..1, default 1) fades it all. mode 'over' (default) lays it over the paint already there, 'replace' replaces the paint inside rect. Uses layerId, else the active / first colour layer, else makes one (target land by default - the colour shows on land only; 'all' for land and sea). rect = where the image lands in image px (default the whole canvas).",
    args: S.obj(
      {
        url: S.str('Image URL: an /api/... path, http(s) or a data: URL.', { minLength: 1 }),
        rect: rectArg,
        alpha: S.num('0..1 opacity of the whole picture. Default 1.', { minimum: 0, maximum: 1 }),
        mode: S.oneOf(['over', 'replace'], "Default 'over'."),
        layerId: S.str('RGBA colour layer id (default: the active colour layer, else the first, else a new one).'),
        target: S.oneOf(COLOUR_TARGETS, 'For a NEW layer only: what it tints. Default land.'),
      },
      ['url'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!ctx.host.loadImageRgba) throw new AutomationError('This host cannot load images (no loadImageRgba).');
      const t0 = performance.now();
      // The picture first: a bad URL must not leave a new empty layer behind.
      const img = await ctx.host.loadImageRgba(a.url);
      checkImage(img, 4);
      let layerId: string;
      if (a.layerId) {
        const l = findLayer(ed.doc, a.layerId);
        if (!l) throw new AutomationError(`No layer "${a.layerId}". The document query lists the layers.`);
        if (!isRgbaColourLayer(l)) throw new AutomationError(`"${l.name}" is not a per-pixel colour layer. Leave layerId out to make one.`);
        layerId = l.id;
      } else {
        // A named target must be honoured: reuse a colour layer that tints exactly that, else make one.
        const l = a.target ? allLayers(ed.doc).find((x) => isRgbaColourLayer(x) && colourTarget(x, ed.doc) === a.target) : colourLayerFor(ed);
        layerId = l ? l.id : await ed.addLayer('colourPaint', 'Colour from image', rgbaColourParams(a.target ?? 'land'));
      }
      const { width: cw, height: ch } = ed.doc.canvas;
      const rect = a.rect ?? { x: 0, y: 0, width: cw, height: ch };
      const mode = a.mode ?? 'over';
      const applied = await ed.editRaster(layerId, 'Colour from image', (store) => {
        const span = maskSpan(store, rect);
        if (!span) return;
        const { mx0, my0, w, h } = span;
        const paint = rasterizeImageRgba(img, rect, store.scale, mx0, my0, w, h, a.alpha ?? 1);
        store.writeRegion(mx0, my0, w, h, mode === 'replace' ? paint : compositeOver(store.readRegion(mx0, my0, w, h), paint), 'set');
      });
      if (!applied && ed.notice?.severity === 'warning') throw new AutomationError(ed.notice.message);
      const tiles = ed.raster.get(layerId)?.tileCount ?? 0;
      return { applied, mode, layerId, rect, image: { width: img.width, height: img.height }, tiles, ms: Math.round(performance.now() - t0) };
    },
  });

  r.register<LandFromImageArgs>({
    name: 'land.fromImage',
    writes: ['land'],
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
    writes: [],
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
    writes: [],
    title: 'Describe the map',
    description: `The open map as data (what GET /automation/document serves): pick keys with select, e.g. ["canvas","theme","layers","counts"]. Keys: ${DOCUMENT_KEYS.join(', ')}. Changes nothing.`,
    args: S.obj({ select: S.arr(S.str(), 'Keys to return (default all).') }),
    needsEditor: false,
    run: (ctx, a) => queryDocument(ctx.host, a.select),
  });

  r.register<{ area?: { x: number; y: number; width: number; height: number } }>({
    name: 'world.describe',
    writes: [],
    title: 'Describe the world',
    description:
      'The map for planning, compact JSON (< 4 kB): canvas, landmasses L1.. (largest first: area in units², centre, bbox in image px; small islands summarised), elevation peaks, rivers, territories, pins and labels. Optional area {x, y, width, height} limits it to a rectangle. Changes nothing.',
    args: S.obj({
      area: S.obj({ x: S.num('Image px.'), y: S.num('Image px.'), width: S.num('Image px.', { minimum: 1 }), height: S.num('Image px.', { minimum: 1 }) }, ['x', 'y', 'width', 'height']),
    }),
    run: (ctx, a) => describeEditorWorld(ctx.editor(), a.area ?? null),
  });
}
