/** Export chunk uploads (Plan/04 §4.4), off the main thread.
 *
 * Chromium moves a Blob's bytes from the renderer to the network process with help from the
 * thread that made it. With the main thread busy the way an export keeps it (render + readback
 * of the next chunk, then a frame), a 16 MB upload made there took ~140 ms; made here, on an
 * idle thread, ~40 ms (measured, Chromium, local uvicorn). The pixel buffer is transferred in,
 * so the main thread does not copy it either. */
import { expose } from 'comlink';
import { putExportChunk } from '../../api/resources/exportJobs';

const controllers = new Set<AbortController>();

const api = {
  async put(jobId: string, cx: number, cy: number, pixels: ArrayBuffer): Promise<void> {
    const ctl = new AbortController();
    controllers.add(ctl);
    try {
      await putExportChunk(jobId, cx, cy, new Blob([pixels]), ctl.signal);
    } finally {
      controllers.delete(ctl);
    }
  },
  /** Abort every upload in flight (export cancelled). */
  cancel(): void {
    for (const c of controllers) c.abort();
  },
};

export type ExportUploadWorkerApi = typeof api;
expose(api);
