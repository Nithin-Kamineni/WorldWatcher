/** Stamp art for the ObjectRenderer (Phase 4): atlas pages and single images, fetched by URL and
 * decoded off the main thread with createImageBitmap.
 *
 * The decoded bitmaps are the CPU copy and live for the page (like theme textures): after a lost
 * context the renderer makes new GPU sources from them without fetching again. A failed load
 * resolves to null (the object keeps its placeholder box) and may be retried after a while. */

const cache = new Map<string, Promise<ImageBitmap | null>>();
const RETRY_MS = 30_000;

export function loadObjectImage(url: string): Promise<ImageBitmap | null> {
  let p = cache.get(url);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        // Straight alpha in; Pixi premultiplies on upload (the batcher's sprites expect that).
        return await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      } catch {
        return null;
      }
    })();
    cache.set(url, p);
    void p.then((b) => {
      if (!b) setTimeout(() => cache.get(url) === p && cache.delete(url), RETRY_MS);
    });
  }
  return p;
}
