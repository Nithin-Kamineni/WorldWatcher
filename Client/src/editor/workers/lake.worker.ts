/** Big lakes (over LAKE_WORKER_PX mask px) off the main thread (charter S2). Runs `lakeJob` - the
 * exact function the main thread runs for small lakes - on the copied tiles it is sent, and
 * transfers the finished tiles back. Plain postMessage: one request type, no comlink needed. */
import { lakeJob, type LakeJobInput } from '../core/procgen/applyLake';

self.onmessage = (e: MessageEvent<{ id: number; input: LakeJobInput }>) => {
  const { id, input } = e.data;
  try {
    const out = lakeJob(input);
    const buffers = out.tiles.flatMap(([, t]) => (t ? [t.buffer as ArrayBuffer] : []));
    (self as unknown as Worker).postMessage({ id, out }, buffers);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
