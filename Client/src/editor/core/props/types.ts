/** Shared shapes for the procedural props (ART5). */

/** One generated prop: STRAIGHT (not premultiplied) RGBA8, like a decoded stamp PNG - Pixi
 * premultiplies on upload (objectTextures.ts loads stamps with premultiplyAlpha 'none'). */
export interface PropImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** Placement point as a fraction of width / height (EditorAssetInfo.anchorX / anchorY). */
  anchorX: number;
  anchorY: number;
}

/** Colours: hex strings so a theme palette or JSON params pass straight through. */
export interface PropPalette {
  base: string;
  shade: string;
  highlight: string;
}

export interface PropParams {
  /** Output edge, px (square). Default 512. Geometry scales with it. */
  size?: number;
  palette?: Partial<PropPalette>;
  /** Generator-specific knobs (counts, densities...). Unknown keys are ignored. */
  [key: string]: unknown;
}

export type PropGenerator = (seed: number, params?: PropParams) => PropImage;

/** Read a numeric param with a default and clamp. */
export function num(params: PropParams | undefined, key: string, def: number, min = -Infinity, max = Infinity): number {
  const v = params?.[key];
  const n = typeof v === 'number' && Number.isFinite(v) ? v : def;
  return n < min ? min : n > max ? max : n;
}

export function str<T extends string>(params: PropParams | undefined, key: string, allowed: readonly T[], def: T): T {
  const v = params?.[key];
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def;
}

export function palette(params: PropParams | undefined, def: PropPalette): PropPalette {
  const p = params?.palette;
  return {
    base: typeof p?.base === 'string' ? p.base : def.base,
    shade: typeof p?.shade === 'string' ? p.shade : def.shade,
    highlight: typeof p?.highlight === 'string' ? p.highlight : def.highlight,
  };
}

export function sizeOf(params: PropParams | undefined): number {
  return Math.round(num(params, 'size', 512, 64, 2048));
}
