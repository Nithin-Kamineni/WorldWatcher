/** Scatter area fills off the main thread (Plan/04 §3.5 `scatter`, charter S2). Eligibility is
 * `prepareScatter` - the function the brush runs on the main thread - then the selection runs
 * on the GPU (`GpuScatterSelector`, WebGL2 on an OffscreenCanvas in this worker) when it is big
 * enough to pay for the upload and the one-time self-test passed, else the CPU greedy
 * (`runScatterJobCpu`'s path). Both produce the same cells. Plain postMessage, one request type. */
import { GpuScatterSelector, scatterGpuSelfTest } from '../core/scatter/gpuSelect';
import { GPU_MIN_CELLS, prepareScatter, type ScatterWorkerRequest, type ScatterJobOutput } from '../core/scatter/job';
import { acceptedCells, greedyFinish } from '../core/scatter/placement';

let selector: GpuScatterSelector | null | undefined;
let selfTest: { ok: boolean; detail: string } | null = null;

function gpu(): GpuScatterSelector | null {
  if (selector !== undefined) return selector;
  selector = GpuScatterSelector.create();
  if (selector) {
    selfTest = scatterGpuSelfTest(selector);
    if (!selfTest.ok) {
      console.warn(`[scatter] GPU self-test failed (${selfTest.detail}); using the CPU.`);
      selector.dispose();
      selector = null;
    }
  } else selfTest = { ok: false, detail: 'no WebGL2' };
  return selector;
}

self.onmessage = (e: MessageEvent<ScatterWorkerRequest | { id: number; probe: true }>) => {
  const msg = e.data;
  const post = (data: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(data, transfer);
  if ('probe' in msg) {
    gpu();
    post({ id: msg.id, probe: selfTest });
    return;
  }
  const { id, input, backend } = msg;
  try {
    const t0 = performance.now();
    const p = prepareScatter(input);
    let out: ScatterJobOutput;
    if (!p) out = { cells: new Int32Array(0), candidates: 0, eligible: 0, ms: 0, backend: 'cpu' };
    else {
      const n = p.elig.length;
      // Globe maps (Plan/10 GLB-S3) select on the GPU too: the shader wraps the neighbourhood by
      // the same CandidateWrap rules as the CPU (and the self-test checks both wrap shapes).
      const sel = backend === 'cpu' || input.limit !== undefined ? null : backend === 'gpu' || n >= GPU_MIN_CELLS ? gpu() : null;
      if (sel && sel.fits(p.cand.rect.w, p.cand.rect.h)) {
        const r = sel.select(p.grid, p.cand, p.elig);
        out = { cells: acceptedCells(p.grid, p.cand.rect, r.state, p.cand.wrap), candidates: n, eligible: p.eligible, ms: performance.now() - t0, backend: 'gpu', gpuRounds: r.rounds, cpuFinished: r.cpuFinished };
      } else {
        const state = p.elig.slice();
        greedyFinish(p.grid, p.cand, state, input.limit ?? Infinity);
        out = { cells: acceptedCells(p.grid, p.cand.rect, state, p.cand.wrap), candidates: n, eligible: p.eligible, ms: performance.now() - t0, backend: 'cpu' };
      }
    }
    post({ id, out }, [out.cells.buffer as ArrayBuffer]);
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
