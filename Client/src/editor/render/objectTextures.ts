/** Stamp art for the ObjectRenderer (Phase 4): atlas pages and single images, fetched by URL and
 * decoded off the main thread with createImageBitmap.
 *
 * The decoded bitmaps are the CPU copy: after a lost context the renderer makes new GPU sources
 * from them without fetching again. A failed load resolves to null (the object keeps its
 * placeholder box) and may be retried after a while.
 *
 * ED4a 3: the cache is budgeted. A renderer `retainObjectImage`s each page it has on the GPU and
 * releases it when it drops that page; after every load, unretained bitmaps beyond
 * CPU_ART_BUDGET leave the cache, least recently used first (artLru.ts). Nothing is `close()`d -
 * a bitmap some other renderer still holds stays alive; the cache just forgets it, and asking
 * again decodes afresh. */
import { chooseArtEvictions, type ArtPage } from './artLru';

interface Entry {
  p: Promise<ImageBitmap | null>;
  bytes: number;
  lastUsed: number;
}

const cache = new Map<string, Entry>();
const retained = new Map<string, number>();
const RETRY_MS = 30_000;
/** Decoded stamp art kept for re-use beyond what the renderers hold (RGBA8 bytes). */
export const CPU_ART_BUDGET = 768 << 20;

export function loadObjectImage(url: string): Promise<ImageBitmap | null> {
  const now = performance.now();
  const have = cache.get(url);
  if (have) {
    have.lastUsed = now;
    return have.p;
  }
  const p = (async () => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      // Straight alpha in; Pixi premultiplies on upload (the batcher's sprites expect that).
      return await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch {
      return null;
    }
  })();
  const entry: Entry = { p, bytes: 0, lastUsed: now };
  cache.set(url, entry);
  void p.then((b) => {
    if (!b) {
      setTimeout(() => cache.get(url) === entry && cache.delete(url), RETRY_MS);
      return;
    }
    entry.bytes = b.width * b.height * 4;
    trimObjectImages();
  });
  return p;
}

/** A renderer holds this page on the GPU: keep its bitmap (context-loss rebuilds re-use it). */
export function retainObjectImage(url: string): void {
  retained.set(url, (retained.get(url) ?? 0) + 1);
}

export function releaseObjectImage(url: string): void {
  const n = (retained.get(url) ?? 0) - 1;
  if (n > 0) retained.set(url, n);
  else retained.delete(url);
}

/** Forget unretained decoded bitmaps beyond `budget`, least recently used first. */
export function trimObjectImages(budget = CPU_ART_BUDGET): number {
  const pages: ArtPage[] = [];
  for (const [key, e] of cache) if (e.bytes > 0) pages.push({ key, bytes: e.bytes, lastUsed: e.lastUsed, inUse: retained.has(key) });
  const drop = chooseArtEvictions(pages, budget, 0, performance.now());
  for (const key of drop) cache.delete(key);
  return drop.length;
}

/** Decoded bytes the cache holds (soak / stats). */
export function objectImageBytes(): number {
  let n = 0;
  for (const e of cache.values()) n += e.bytes;
  return n;
}
