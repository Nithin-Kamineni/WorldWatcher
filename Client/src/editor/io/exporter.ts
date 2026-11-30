/** Export v1 (Plan/04 §4.4): render the map in 2048² chunks on the GPU, stream each chunk to a
 * backend job, let the backend stitch + encode the PNG + build the play-map pyramid.
 *
 * The browser never holds the whole 8K bitmap - one 16 MB chunk rendering plus IN_FLIGHT
 * uploading - which is
 * what keeps a big export from crashing the tab. Between chunks it yields a frame so the page
 * stays interactive (U8), and an AbortSignal cancels both halves. */
import { transfer, wrap, type Remote } from 'comlink';
import { cancelExportJob, createExportJob, finishExportJob, getExportJob } from '../../api/resources/exportJobs';
import type { EditorScene } from '../render/EditorScene';
import type { ExportUploadWorkerApi } from '../workers/exportUpload.worker';

export const EXPORT_CHUNK = 2048;

export interface ExportProgress {
  phase: 'rendering' | 'encoding' | 'pyramid' | 'done';
  /** 0..1 over the whole export. */
  progress: number;
  message: string;
}

export interface ExportResult {
  assetId: string;
  width: number;
  height: number;
  pyramidLevels: number;
  ms: number;
  /** Where the time went (perf harness): GPU render + readback, chunk uploads, backend encode. */
  timings: { prepareMs: number; renderMs: number; uploadWaitMs: number; serverMs: number; uploadsMs?: number[]; server?: Record<string, number> };
  /** The backend job (Phase 8: a publish that doesn't wait polls it - or forgets it - itself). */
  jobId?: string;
  /** `waitForServer: false`: every chunk is up and the job finishing; `assetId` is '' until it does. */
  pending?: boolean;
}

/** Phase 8 publish (editor/io/publisher.ts). A plain export passes none of these. */
export interface ExportOptions {
  /** 'file' (Phase 7 VTT export): just the PNG - no project column, no pyramid. */
  variant?: 'gm' | 'player' | 'both' | 'file' | 'floor';
  publish?: { revision: number; renderKey: string; playerRenderKey?: string };
  /** Layers drawn as hidden (the player render's GM-only layers, EditorScene.exportHiddenLayers). */
  hiddenLayers?: ReadonlySet<string>;
  /** Plan/10 GLB2: how the Unexplored layer renders - 'player' = opaque in its style (the player
   * render), 'hidden' / omitted = left out (the GM render and every plain export). */
  unexplored?: 'hidden' | 'player';
  /** false: resolve once every chunk is uploaded and the job finishing - the backend encodes and
   * builds the pyramid on its own (leaving the editor must not wait for that). Default true. */
  waitForServer?: boolean;
  /** Phase 9 export options (core/export/exportPlan.ts): output px per image px (`size` is then
   * the OUTPUT size) and where the output starts in the scaled world (a region's offset x scale). */
  scale?: number;
  origin?: { x: number; y: number };
  /** null / omitted: the map's own "include grid in exports". */
  includeGrid?: boolean | null;
  /** Battlemaps: render this floor, whichever one is shown. */
  floorId?: string | null;
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
  /** null / omitted: the variant's default (yes for a project render, no for `file`). */
  pyramid?: boolean | null;
  /** A credit line the backend draws bottom-right (CC BY icons, ED8a 5). */
  attribution?: string | null;
  /** The 16K switch (the backend checks free disk and refuses a second job). */
  experimental?: boolean;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Uploads in flight while the next chunk renders. Each holds one 16 MB chunk (S3); a raw chunk
 * uploads in ~40 ms to the local backend, so two is already enough to never wait on it. */
const IN_FLIGHT = 2;

/** One upload worker per export, so an export never shares it and a finished one leaves no thread. */
function createUploader(): { remote: Remote<ExportUploadWorkerApi>; dispose(): void } {
  const worker = new Worker(new URL('../workers/exportUpload.worker.ts', import.meta.url), { type: 'module' });
  return { remote: wrap<ExportUploadWorkerApi>(worker), dispose: () => worker.terminate() };
}

/** The readback as a whole ArrayBuffer of its own, so it can be transferred, not copied. Pixi's
 * extract hands back a fresh buffer on both WebGL and WebGPU, so this normally copies nothing. */
function ownBuffer(pixels: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = pixels;
  if (buffer instanceof ArrayBuffer && byteOffset === 0 && byteLength === buffer.byteLength) return buffer;
  return pixels.slice().buffer;
}

export async function exportMap(
  scene: EditorScene,
  projectId: string,
  size: { width: number; height: number },
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
  opts: ExportOptions = {},
): Promise<ExportResult> {
  const t0 = performance.now();
  const { width, height } = size;
  const cols = Math.ceil(width / EXPORT_CHUNK);
  const rows = Math.ceil(height / EXPORT_CHUNK);
  const total = cols * rows;
  // Rendering is ~60% of the work, encoding/pyramid the rest.
  const report = (phase: ExportProgress['phase'], progress: number, message: string) => onProgress({ phase, progress, message });

  report('rendering', 0, 'Preparing…');
  await scene.fieldSettled();
  await scene.look?.settled(); // theme textures, so no chunk captures the flat-colour stand-in
  await scene.texturePaint.settled(); // material textures, likewise
  const tPrep = performance.now();
  let renderMs = 0;
  let uploadWaitMs = 0;
  const uploads: number[] = [];
  const { job_id: jobId } = await createExportJob({
    project_id: projectId,
    width,
    height,
    chunk_size: EXPORT_CHUNK,
    ...(opts.variant ? { variant: opts.variant } : {}),
    ...(opts.publish ? { revision: opts.publish.revision, render_key: opts.publish.renderKey, player_render_key: opts.publish.playerRenderKey } : {}),
    ...(opts.format && opts.format !== 'png' ? { format: opts.format, quality: opts.quality ?? 92 } : {}),
    ...(opts.pyramid != null ? { pyramid: opts.pyramid } : {}),
    ...(opts.attribution ? { attribution: opts.attribution } : {}),
    ...(opts.experimental ? { experimental: true } : {}),
  });
  const uploader = createUploader();
  const abort = () => {
    void uploader.remote.cancel();
    void cancelExportJob(jobId).catch(() => undefined);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const inFlight = new Set<Promise<void>>();
    let done = 0;
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
        const x = cx * EXPORT_CHUNK;
        const y = cy * EXPORT_CHUNK;
        const w = Math.min(EXPORT_CHUNK, width - x);
        const h = Math.min(EXPORT_CHUNK, height - y);
        const r0 = performance.now();
        // Raw RGBA, transferred to the upload worker (see exportUpload.worker.ts and
        // putExportChunk). No compression - it cost ~14 s of an 8K export to save upload time a
        // local backend never needed.
        scene.exportHiddenLayers = opts.hiddenLayers ?? null;
        scene.exportUnexplored = opts.unexplored ?? 'hidden';
        if (opts.floorId) scene.exportFloorId = opts.floorId;
        const savedGrid = scene.exportGrid;
        if (opts.includeGrid != null) scene.exportGrid = opts.includeGrid;
        let rendered: Uint8Array;
        try {
          rendered = scene.renderRegion((opts.origin?.x ?? 0) + x, (opts.origin?.y ?? 0) + y, w, h, opts.scale ?? 1);
        } finally {
          scene.exportHiddenLayers = null;
          scene.exportUnexplored = 'hidden';
          if (opts.floorId) scene.exportFloorId = null;
          scene.exportGrid = savedGrid;
        }
        const pixels = ownBuffer(rendered);
        const r1 = performance.now();
        renderMs += r1 - r0;
        while (inFlight.size >= IN_FLIGHT) await Promise.race(inFlight);
        uploadWaitMs += performance.now() - r1;
        const p0 = performance.now();
        const job: Promise<void> = uploader.remote.put(jobId, cx, cy, transfer(pixels, [pixels]))
          .then(() => {
            uploads.push(Math.round(performance.now() - p0));
            done++;
            report('rendering', (done / total) * 0.6, `Rendering ${done} / ${total}`);
          })
          .finally(() => inFlight.delete(job));
        inFlight.add(job);
        await nextFrame();
      }
    }
    const u0 = performance.now();
    await Promise.all(inFlight);
    uploadWaitMs += performance.now() - u0;
    const s0 = performance.now();
    await finishExportJob(jobId);
    if (opts.waitForServer === false) {
      report('done', 1, 'Uploaded - the server is finishing it');
      return {
        assetId: '',
        width,
        height,
        pyramidLevels: 0,
        ms: performance.now() - t0,
        timings: { prepareMs: tPrep - t0, renderMs, uploadWaitMs, serverMs: 0, uploadsMs: uploads },
        jobId,
        pending: true,
      };
    }
    for (;;) {
      if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
      const job = await getExportJob(jobId);
      if (job.status === 'done' && job.result) {
        report('done', 1, 'Exported');
        return {
          assetId: job.result.asset_id,
          width: job.result.width,
          height: job.result.height,
          pyramidLevels: job.result.pyramid_levels,
          ms: performance.now() - t0,
          timings: { prepareMs: tPrep - t0, renderMs, uploadWaitMs, serverMs: performance.now() - s0, uploadsMs: uploads, server: job.result.timings_ms },
          jobId,
        };
      }
      if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.message || `Export ${job.status}`);
      const phase = job.status === 'pyramid' ? 'pyramid' : 'encoding';
      report(phase, 0.6 + job.progress * 0.4, job.message || (phase === 'pyramid' ? 'Building play-map tiles…' : 'Encoding PNG…'));
      await new Promise((r) => setTimeout(r, 50));
    }
  } catch (e) {
    abort();
    throw e;
  } finally {
    signal.removeEventListener('abort', abort);
    uploader.dispose();
  }
}
