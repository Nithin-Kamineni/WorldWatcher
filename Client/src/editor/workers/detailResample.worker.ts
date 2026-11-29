/** Detail-map terrain resampling off the main thread (Phase 8): runs `resampleTiles` - the exact
 * function the main thread runs for small crops - and transfers the finished tiles back. */
import { resampleTiles, type ResampleJob } from '../core/atlas/detailResample';

self.onmessage = (e: MessageEvent<{ id: number; job: ResampleJob }>) => {
  const { id, job } = e.data;
  try {
    const out = resampleTiles(job);
    (self as unknown as Worker).postMessage({ id, out }, out.map(([, t]) => t.buffer as ArrayBuffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
