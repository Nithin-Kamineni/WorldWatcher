/** Colour-paint layers (Phase 3, Plan/03 §5 "Colour painter", Plan/04 §4.1).
 *
 * TWO STORAGE FORMATS, picked per layer by `params.format` (no schema bump):
 *
 *   - absent (every colourPaint layer made before Phase 3, and `addLayer('colourPaint')` with no
 *     format): an R8 mask x the flat `params.colour`, drawn by the Phase 1 tint shader. Loads,
 *     paints (generic brush) and draws exactly as before.
 *   - `'rgba'`: real per-pixel colour. A SparseMaskTiles with `channels: 4` at HALF the
 *     document's raster scale - 1:4 on the default 1:2 document (`COLOUR_SCALE_FACTOR`), so a
 *     512² tile covers 2048² world px and costs 1 MB. Bytes are **premultiplied** RGBA8:
 *     (r*a, g*a, b*a, a). Premultiplied because the GPU samples it with linear filtering (no
 *     dark fringes at soft edges), "over" and erase are plain per-channel arithmetic, and an
 *     all-zero pixel is "nothing painted" (so empty tiles still vanish).
 *
 * `params.target` says what the tint may cover, like Wonderdraft's ground vs water colour
 * painter: 'land' (default), 'water', or 'all'. A battlemap has no land, so it is 'all' there.
 * The clip is applied when drawing (the land can change later), never baked into the bytes.
 *
 * Pure: no React, no Pixi. */
import type { MaskTilesOptions } from '../../../engine/maskTiles';
import type { Layer, MapProjectDoc, RasterSpec } from '../document/types';
import { UNEXPLORED_SCALE_FACTOR } from '../document/unexplored';

/** Colour mask px per document mask px: 0.5 -> 1:4 on the default 1:2 raster (Plan/04 §4.1). */
export const COLOUR_SCALE_FACTOR = 0.5;

export type ColourTarget = 'land' | 'water' | 'all';
export const COLOUR_TARGETS: readonly ColourTarget[] = ['land', 'water', 'all'];

export function isRgbaColourLayer(layer: Pick<Layer, 'kind' | 'params'> | undefined | null): boolean {
  return !!layer && layer.kind === 'colourPaint' && layer.params.format === 'rgba';
}

/** Store geometry for a raster layer: the document's for R8 layers, half scale and 4 channels
 * for an RGBA colour layer. `Editor.rasterFor` spreads this into the SparseMaskTiles options. */
export function rasterStoreFormat(layer: Pick<Layer, 'kind' | 'params'> | undefined | null, raster: Pick<RasterSpec, 'scale' | 'tileSize'>): Pick<MaskTilesOptions, 'scale' | 'tileSize' | 'channels'> {
  if (isRgbaColourLayer(layer)) return { scale: raster.scale * COLOUR_SCALE_FACTOR, tileSize: raster.tileSize, channels: 4 };
  // Plan/10 GLB1: the Unexplored mask is R8 at half scale (1:4) - document/unexplored.ts.
  if (layer?.kind === 'unexplored') return { scale: raster.scale * UNEXPLORED_SCALE_FACTOR, tileSize: raster.tileSize, channels: 1 };
  return { scale: raster.scale, tileSize: raster.tileSize, channels: 1 };
}

/** What a colour layer tints. Battlemaps have no land: always 'all'. */
export function colourTarget(layer: Pick<Layer, 'params'>, doc: Pick<MapProjectDoc, 'mode'>): ColourTarget {
  if (doc.mode !== 'atlas') return 'all';
  const t = layer.params.target;
  return t === 'water' || t === 'all' ? t : 'land';
}

/** Params for a new RGBA colour layer. `colour` is kept for the layer swatch / legacy readers. */
export function rgbaColourParams(target: ColourTarget = 'land', colour = '#7a9a52'): Record<string, unknown> {
  return { format: 'rgba', target, colour };
}
