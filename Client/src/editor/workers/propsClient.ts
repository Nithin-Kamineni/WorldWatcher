/** Page-side wrapper for props.worker.ts (ART5): one lazily started worker, a page-lifetime
 * cache of ImageBitmaps per (generator, seed, params). A failed generation resolves to null and
 * is forgotten, so a later ask tries again (same contract as materialTextures.ts). Not wired into
 * objectTextures.ts yet - see the WIRING notes in core/props/index.ts. */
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
