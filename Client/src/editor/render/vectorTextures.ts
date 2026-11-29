/** Strip textures for strokes along a curve (Phase 5): Wonderdraft's 10 path-style strips and 4
 * territory-border strips (served by GET /editor-textures/{paths|borders}/{name}), plus the 5
 * generated textured path styles (road, cobble, stream, cliff, wall).
 *
 * SHARED by the path, territory and shape renderers: ask for a style's bitmap; null means "not
 * loaded yet" (a load is started) - draw the flat fallback (vector/dash.ts) and redraw when
 * `vectorTexturesVersion()` changes. Bitmaps are the CPU copy and live for the page, so a
 * context-loss rebuild makes GPU textures from them without refetching.
 *
 * The generated styles are registered by the path renderer's generator via
 * `registerGeneratedStrip` (render/pathTextureGen or similar; integer-hash noise, golden hashes),
 * so this module doesn't depend on it. */
import { BORDER_TEXTURE, PATH_STYLE_INFO, type BorderStyle, type PathStyle } from '../core/document/vector';
import { loadThemeTexture } from './themeTextures';

let version = 0;
const bitmaps = new Map<string, ImageBitmap>();
const pending = new Set<string>();
type Generator = (style: PathStyle) => Promise<ImageBitmap | null>;
let generator: Generator | null = null;

/** Bumped whenever a strip arrives. */
export function vectorTexturesVersion(): number {
  return version;
}

function want(key: string, load: () => Promise<ImageBitmap | null>): ImageBitmap | null {
  const have = bitmaps.get(key);
  if (have) return have;
  if (!pending.has(key)) {
    pending.add(key);
    void load().then((b) => {
      pending.delete(key);
      if (b) {
        bitmaps.set(key, b);
        version++;
      }
    });
  }
  return null;
}

/** The strip for a path style, or null while it loads (or when the art isn't available). */
export function pathStripBitmap(style: PathStyle): ImageBitmap | null {
  const info = PATH_STYLE_INFO[style];
  if (info.wdTexture) return want(`p:${style}`, () => loadThemeTexture('paths', info.wdTexture!));
  if (!generator) return null;
  const gen = generator;
  return want(`g:${style}`, () => gen(style));
}

/** The strip for a territory border style. */
export function borderStripBitmap(style: BorderStyle): ImageBitmap | null {
  return want(`b:${style}`, () => loadThemeTexture('borders', BORDER_TEXTURE[style]));
}

/** Install the generator for the textured path styles (road, cobble, stream, cliff, wall). */
export function registerGeneratedStrip(gen: Generator): void {
  generator = gen;
  version++;
}

/** Every requested strip has arrived (or failed) - for pixel tests (`settled()`). */
export async function vectorTexturesSettled(): Promise<void> {
  while (pending.size) await new Promise((r) => setTimeout(r, 16));
}
