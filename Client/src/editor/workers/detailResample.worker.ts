/** Detail-map terrain resampling off the main thread (Phase 8): runs `resampleTiles` - the exact
 * function the main thread runs for small crops - and transfers the finished tiles back. Plan 12
 * S5: a job with `rows` is a reprojected (globe) resample, `resampleRows`. */
import { resampleRows, resampleTiles, type ResampleJob, type RowResampleJob } from '../core/atlas/detailResample';

self.onmessage = (e: MessageEvent<{ id: number; job: ResampleJob | RowResampleJob }>) => {
  const { id, job } = e.data;
  try {
    const out = 'rows' in job ? resampleRows(job) : resampleTiles(job);
    (self as unknown as Worker).postMessage({ id, out }, out.map(([, t]) => t.buffer as ArrayBuffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
