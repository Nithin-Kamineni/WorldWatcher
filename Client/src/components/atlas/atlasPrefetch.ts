/** First-frame prefetch for the Atlas viewer (ED8 perf: first frame <= 1.5 s on an 8K render).
 *
 * The viewer is a lazy chunk (Pixi + the play map's pyramid streamer). Without help its data
 * requests could only start once that chunk had loaded and mounted. The Atlas page imports THIS
 * light module statically and calls `prefetchAtlasView` as soon as it knows which map it shows,
 * so the light read and then the render's pyramid metadata are in flight while the chunk loads.
 * The viewer `take`s each promise once (later loads, e.g. live updates, fetch fresh).
 *
 * No Pixi, no React: api/resources only. */
import { assetFileUrl } from '../../api/client';
import { getAssetPyramid, requestAssetPyramid } from '../../api/resources/assets';
import { getAtlasView } from '../../api/resources/atlas';
import type { BackgroundSource } from '../../map/render/background';
import type { AtlasView } from '../../types/atlas';

interface Entry {
  promise: Promise<AtlasView>;
  at: number;
  taken: boolean;
}
/** Safe to call from render: an entry is reused for `FRESH_MS`, and taken at most once. */
const FRESH_MS = 10_000;
const views = new Map<string, Entry>();
const backgrounds = new Map<string, Promise<BackgroundSource | null>>();
const viewKey = (projectId: string, player: boolean) => `${projectId}:${player ? 'p' : 'gm'}`;

/** The asset's pyramid, or the decoded image when it has none yet (and ask for one). */
export async function loadBackground(assetId: string): Promise<BackgroundSource | null> {
  const meta = await getAssetPyramid(assetId).catch(() => null);
  if (meta) return { kind: 'pyramid', assetId, width: meta.width, height: meta.height, levels: meta.levels, tileSize: meta.tile_size };
  void requestAssetPyramid(assetId);
  const r = await fetch(assetFileUrl(assetId));
  if (!r.ok) return null;
  const bmp = await createImageBitmap(await r.blob());
  return { kind: 'image', bitmap: bmp, width: bmp.width, height: bmp.height };
}

/** Start loading a map's light read and, chained, its render's pyramid metadata. Idempotent
 * (and cheap), so the page may call it while rendering - before any effect or lazy chunk. */
export function prefetchAtlasView(projectId: string, player: boolean): void {
  const k = viewKey(projectId, player);
  const now = performance.now();
  const cur = views.get(k);
  if (cur && now - cur.at < FRESH_MS) return;
  const p = getAtlasView(projectId, { player });
  views.set(k, { promise: p, at: now, taken: false });
  p.then((v) => {
    const asset = player ? v.playerAssetId : v.renderedAssetId;
    if (asset && !backgrounds.has(asset)) backgrounds.set(asset, loadBackground(asset));
  }).catch(() => views.delete(k));
}

/** The prefetched light read (once, while fresh), else a fresh request. */
export function takeAtlasView(projectId: string, player: boolean): Promise<AtlasView> {
  const e = views.get(viewKey(projectId, player));
  if (e && !e.taken && performance.now() - e.at < FRESH_MS) {
    e.taken = true;
    return e.promise;
  }
  return getAtlasView(projectId, { player });
}

/** The prefetched background (once), else a fresh load. */
export function takeBackground(assetId: string): Promise<BackgroundSource | null> {
  const p = backgrounds.get(assetId);
  backgrounds.delete(assetId);
  return p ?? loadBackground(assetId);
}
