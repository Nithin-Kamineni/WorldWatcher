/** Material textures for the splat shader, as page-lifetime ImageBitmaps (the CPU copy: after a
 * lost context the atlas is redrawn from these without regenerating or refetching).
 *
 *   generated  -> workers/materials.worker.ts (one worker, lazily started, jobs queued)
 *   wonderdraft -> GET /editor-textures/ground/{name} via themeTextures.ts (never bundled)
 *   bank        -> GET /editor-textures/bank/{name} (Phase 8 asset bank, CC0 JPEGs)
 *
 * A material that fails (art not extracted, worker error) resolves to null and the shader keeps
 * drawing its flat colour; a later ask tries again. */
import { wrap, type Remote } from 'comlink';
import { getMaterial, type GeneratedMaterialId } from '../core/paint/materials';
import type { MaterialsWorkerApi } from '../workers/materials.worker';
import { loadThemeTexture } from './themeTextures';

const cache = new Map<string, Promise<ImageBitmap | null>>();
let remote: Remote<MaterialsWorkerApi> | null = null;

function worker(): Remote<MaterialsWorkerApi> {
  if (!remote) remote = wrap<MaterialsWorkerApi>(new Worker(new URL('../workers/materials.worker.ts', import.meta.url), { type: 'module' }));
  return remote;
}

export function loadMaterialBitmap(id: string): Promise<ImageBitmap | null> {
  let p = cache.get(id);
  if (p) return p;
  const def = getMaterial(id);
  if (!def) return Promise.resolve(null);
  p =
    def.source === 'wonderdraft'
      ? loadThemeTexture('ground', def.textureName ?? def.name)
      : def.source === 'bank'
        ? loadThemeTexture('bank', def.textureName ?? def.name)
        : worker()
          .generate(def.id as GeneratedMaterialId)
          .catch(() => null);
  cache.set(id, p);
  void p.then((b) => {
    if (!b) cache.delete(id);
  });
  return p;
}
