/** Page-side wrapper for props.worker.ts (ART5): one lazily started worker, a page-lifetime
 * cache of ImageBitmaps per (generator, seed, params). A failed generation resolves to null and
 * is forgotten, so a later ask tries again (same contract as materialTextures.ts). objectTextures.ts
 * routes `gen:` stamp urls here (Plan/09 ART5); the asset browser uses `propThumbUrl`. */
import { wrap, type Remote } from 'comlink';
import { propCacheKey, type PropParams } from '../core/props';
import type { PropResult, PropsWorkerApi } from './props.worker';

let remote: Remote<PropsWorkerApi> | null = null;
const cache = new Map<string, Promise<PropResult | null>>();

function worker(): Remote<PropsWorkerApi> {
  if (!remote) remote = wrap<PropsWorkerApi>(new Worker(new URL('./props.worker.ts', import.meta.url), { type: 'module' }));
  return remote;
}

export function loadPropBitmap(id: string, seed: number, params?: PropParams): Promise<PropResult | null> {
  const key = propCacheKey(id, seed, params);
  let p = cache.get(key);
  if (p) return p;
  p = worker()
    .generate(id, seed, params)
    .catch(() => null);
  cache.set(key, p);
  void p.then((r) => {
    if (!r) cache.delete(key);
  });
  return p;
}

const thumbs = new Map<string, Promise<string | null>>();

/** A small PNG object URL of a prop for the asset browser grid (the bitmap downscaled to `edge`;
 * cached for the page's lifetime - ~200 variants at most). */
export function propThumbUrl(id: string, seed: number, edge = 192): Promise<string | null> {
  const key = `${propCacheKey(id, seed)}@${edge}`;
  let p = thumbs.get(key);
  if (p) return p;
  p = loadPropBitmap(id, seed).then(async (r) => {
    if (!r) return null;
    const k = Math.min(1, edge / Math.max(r.bitmap.width, r.bitmap.height));
    const w = Math.max(1, Math.round(r.bitmap.width * k));
    const h = Math.max(1, Math.round(r.bitmap.height * k));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(r.bitmap, 0, 0, w, h);
    return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }));
  });
  p.catch(() => thumbs.delete(key));
  thumbs.set(key, p);
  return p;
}
