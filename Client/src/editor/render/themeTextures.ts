/** Theme textures (water / ground / coastline patterns), fetched lazily by name from the local
 * backend (`GET /editor-textures/{kind}/{name}`, Server/app/api/routers/editor_textures.py) and
 * decoded off the main thread with createImageBitmap.
 *
 * The decoded bitmaps are the CPU copy and live for the page: after a lost context the scene
 * makes new GPU textures from them without fetching again. A texture that fails (art not
 * extracted, offline) resolves to null and the shader keeps drawing the flat colour. */
import { apiUrl } from '../../api/client';

/** paths / borders: Wonderdraft's path-style and territory-border strips (Phase 5). */
export type ThemeTextureKind = 'water' | 'ground' | 'patterns' | 'paths' | 'borders' | 'frames' | 'boxes';

const cache = new Map<string, Promise<ImageBitmap | null>>();

export function themeTextureUrl(kind: ThemeTextureKind, name: string): string {
  return apiUrl(`/editor-textures/${kind}/${encodeURIComponent(name)}`);
}

export function loadThemeTexture(kind: ThemeTextureKind, name: string): Promise<ImageBitmap | null> {
  const key = `${kind}/${name}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(themeTextureUrl(kind, name));
        if (!res.ok) return null;
        // Straight alpha, no colour management: the shaders read alpha as data (stains, hatching).
        return await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      } catch {
        return null;
      }
    })();
    cache.set(key, p);
    // A failure may be transient (backend restarting): let the next ask try again.
    void p.then((b) => {
      if (!b) cache.delete(key);
    });
  }
  return p;
}
