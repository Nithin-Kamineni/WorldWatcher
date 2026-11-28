/** Frame-time recording for the perf harness and the HUD (charter S8).
 *
 * `FrameRecorder` is a fixed ring buffer filled from the render loop - no allocation per frame.
 * `summarizeFrames` turns samples into the numbers the budgets are written in. Pure;
 * `frameStats.test.ts`. */

export interface FrameSummary {
  frames: number;
  /** Mean frames per second over the window (from frame intervals). */
  fps: number;
  intervalP50: number;
  intervalP95: number;
  intervalP99: number;
  intervalMax: number;
  /** CPU work per frame (input + update + render submit), ms. */
  workP50: number;
  workP95: number;
  workMax: number;
  /** Intervals longer than 1.5x the expected vsync interval. */
  dropped: number;
}

export function percentile(sorted: ArrayLike<number>, p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function summarizeFrames(intervals: number[], work: number[], vsyncMs = 1000 / 60): FrameSummary {
  const iv = [...intervals].sort((a, b) => a - b);
  const wk = [...work].sort((a, b) => a - b);
  const total = intervals.reduce((s, v) => s + v, 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    frames: intervals.length,
    fps: total > 0 ? round((intervals.length * 1000) / total) : 0,
    intervalP50: round(percentile(iv, 50)),
    intervalP95: round(percentile(iv, 95)),
    intervalP99: round(percentile(iv, 99)),
    intervalMax: round(iv[iv.length - 1] ?? 0),
    workP50: round(percentile(wk, 50)),
    workP95: round(percentile(wk, 95)),
    workMax: round(wk[wk.length - 1] ?? 0),
    dropped: intervals.filter((v) => v > vsyncMs * 1.5).length,
  };
}

export class FrameRecorder {
  private readonly intervals: Float64Array;
  private readonly work: Float64Array;
  private count = 0;
  private head = 0;

  readonly capacity: number;

  constructor(capacity = 4096) {
    this.capacity = capacity;
    this.intervals = new Float64Array(capacity);
    this.work = new Float64Array(capacity);
  }

  push(intervalMs: number, workMs: number): void {
    this.intervals[this.head] = intervalMs;
    this.work[this.head] = workMs;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  reset(): void {
    this.count = 0;
    this.head = 0;
  }

  get size(): number {
    return this.count;
  }

  /** The last `n` samples (all, by default), oldest first. */
  snapshot(n = this.count): { intervals: number[]; work: number[] } {
    const take = Math.min(n, this.count);
    const intervals: number[] = [];
    const work: number[] = [];
    for (let i = take; i > 0; i--) {
      const idx = (this.head - i + this.capacity) % this.capacity;
      intervals.push(this.intervals[idx]);
      work.push(this.work[idx]);
    }
    return { intervals, work };
  }

  summary(n?: number, vsyncMs?: number): FrameSummary {
    const { intervals, work } = this.snapshot(n);
    return summarizeFrames(intervals, work, vsyncMs);
  }
}
