/** Theme textures (water / ground / coastline patterns), fetched lazily by name from the local
 * backend (`GET /editor-textures/{kind}/{name}`, Server/app/api/routers/editor_textures.py) and
 * decoded off the main thread with createImageBitmap.
 *
 * The decoded bitmaps are the CPU copy and live for the page: after a lost context the scene
 * makes new GPU textures from them without fetching again. A texture that fails (art not
 * extracted, offline) resolves to null and the shader keeps drawing the flat colour. */
import { apiUrl } from '../../api/client';
import { bankThemeFallback } from '../core/paint/bankMaterials';

/** paths / borders: Wonderdraft's path-style and territory-border strips (Phase 5).
 * bank (Phase 8): the asset bank's CC0 textures (paint/bankMaterials.ts). */
export type ThemeTextureKind = 'water' | 'ground' | 'patterns' | 'paths' | 'borders' | 'frames' | 'boxes' | 'bank';

const cache = new Map<string, Promise<ImageBitmap | null>>();

export function themeTextureUrl(kind: ThemeTextureKind, name: string): string {
  return apiUrl(`/editor-textures/${kind}/${encodeURIComponent(name)}`);
}

/** The 128 px preview of a bank texture (material picker swatches). */
export function bankTextureThumbUrl(name: string): string {
  return apiUrl(`/editor-textures/bank/${encodeURIComponent(name)}/thumb`);
}

async function fetchBitmap(kind: ThemeTextureKind, name: string): Promise<ImageBitmap | null> {
  try {
    const res = await fetch(themeTextureUrl(kind, name));
    if (!res.ok) return null;
    // Straight alpha, no colour management: the shaders read alpha as data (stains, hatching).
    return await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  } catch {
    return null;
  }
}

const smallCache = new Map<string, Promise<{ bitmap: ImageBitmap; fullWidth: number; fullHeight: number } | null>>();

/** ED2L 2 (low-res first): the 1/8 preview of a water / ground / pattern texture
 * (`?small=1`) and the ORIGINAL's size (`X-Full-Size`), so it can be sampled in its place. Null
 * when the server has none (then the flat colour shows until the original lands, as before). */
export function loadThemeTextureSmall(kind: 'water' | 'ground' | 'patterns', name: string): Promise<{ bitmap: ImageBitmap; fullWidth: number; fullHeight: number } | null> {
  const key = `${kind}/${name}`;
  let p = smallCache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(`${themeTextureUrl(kind, name)}?small=1`);
        const m = /^(\d+)x(\d+)$/.exec(res.headers.get('X-Full-Size') ?? '');
        if (!res.ok || !m) return null;
        const bitmap = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        return { bitmap, fullWidth: Number(m[1]), fullHeight: Number(m[2]) };
      } catch {
        return null;
      }
    })();
    smallCache.set(key, p);
    void p.then((b) => {
      if (!b) smallCache.delete(key);
    });
  }
  return p;
}

export function loadThemeTexture(kind: ThemeTextureKind, name: string): Promise<ImageBitmap | null> {
  const key = `${kind}/${name}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const bitmap = await fetchBitmap(kind, name);
      if (bitmap || (kind !== 'ground' && kind !== 'water')) return bitmap;
      // Wonderdraft's art isn't on this machine: a bank parchment stands in (Phase 8).
      const fallback = bankThemeFallback(kind, name);
      return fallback ? fetchBitmap('bank', fallback) : null;
    })();
    cache.set(key, p);
    // A failure may be transient (backend restarting): let the next ask try again.
    void p.then((b) => {
      if (!b) cache.delete(key);
    });
  }
  return p;
}
