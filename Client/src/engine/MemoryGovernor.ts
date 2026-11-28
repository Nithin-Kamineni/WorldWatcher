/** Memory Governor v0 - degrade before crashing (Plan/04 §4.2, charter S3/S4).
 *
 * It watches the GPU cache against the profile's budget, the JS heap, and frame time, and
 * picks a degrade step:
 *
 *   0  normal
 *   1  cache > 90% of budget             -> evict far tiles harder, shrink the margin ring
 *   2  frame > 20 ms for 2 s, interacting -> drop live-effect quality while interacting
 *   3  heap > 75%, or an allocation failed -> flush caches, spill undo, ½-res while panning
 *   4  context / device lost              -> rebuild the scene from the document
 *
 * The governor only DECIDES. The scene owns the actions and subscribes to step changes, so
 * this file stays pure and testable (`MemoryGovernor.test.ts`) with an injected clock.
 *
 * Steps go up immediately and come down only after the trigger has been clear for
 * `RELAX_AFTER_MS`, so a single slow frame can't make quality flap. Step 2 is special: it is
 * "while interacting", so it ends as soon as interaction does (Plan: "restore when idle"). */

export type GovernorStep = 0 | 1 | 2 | 3 | 4;

export const STEP_LABELS: Record<GovernorStep, string> = {
  0: 'Normal',
  1: 'Evicting far tiles',
  2: 'Performance mode',
  3: 'Reduced quality to stay smooth',
  4: 'Graphics restarting',
};

export const CACHE_PRESSURE = 0.9;
export const HEAP_PRESSURE = 0.75;
export const SLOW_FRAME_MS = 20;
export const SLOW_FOR_MS = 2000;
export const RELAX_AFTER_MS = 3000;

export interface GovernorSample {
  /** ms timestamp (performance.now()). */
  now: number;
  /** Bytes the GPU cache currently holds (our own accounting - browsers don't expose VRAM). */
  gpuBytes: number;
  gpuBudget: number;
  /** Duration of the last frame in ms. */
  frameMs: number;
  /** Whether the user is panning, zooming or drawing right now. */
  interacting: boolean;
  heapUsed?: number | null;
  heapLimit?: number | null;
}

export interface GovernorChange {
  step: GovernorStep;
  previous: GovernorStep;
  reason: string;
}

type Listener = (change: GovernorChange) => void;

export class MemoryGovernor {
  step: GovernorStep = 0;
  reason = '';
  private slowSince: number | null = null;
  private clearSince: number | null = null;
  private allocationFailedAt: number | null = null;
  private lost = false;
  private readonly listeners = new Set<Listener>();
  /** Counters the perf harness and HUD read. */
  readonly stats = { contextLosses: 0, rebuilds: 0, maxStep: 0 as GovernorStep };

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Feed one frame's numbers; returns the change if the step moved. */
  sample(s: GovernorSample): GovernorChange | null {
    if (this.lost) return null;

    // Sustained slow frames while interacting.
    if (s.interacting && s.frameMs > SLOW_FRAME_MS) {
      if (this.slowSince === null) this.slowSince = s.now;
    } else {
      this.slowSince = null;
    }

    let target: GovernorStep = 0;
    let reason = '';
    const heapRatio = s.heapUsed && s.heapLimit ? s.heapUsed / s.heapLimit : 0;
    const allocRecent = this.allocationFailedAt !== null && s.now - this.allocationFailedAt < RELAX_AFTER_MS;
    if (heapRatio > HEAP_PRESSURE || allocRecent) {
      target = 3;
      reason = allocRecent ? 'A GPU allocation failed' : `JS heap at ${Math.round(heapRatio * 100)}%`;
    } else if (this.slowSince !== null && s.now - this.slowSince >= SLOW_FOR_MS) {
      target = 2;
      reason = `Frames over ${SLOW_FRAME_MS} ms for ${SLOW_FOR_MS / 1000} s`;
    } else if (s.gpuBudget > 0 && s.gpuBytes > s.gpuBudget * CACHE_PRESSURE) {
      target = 1;
      reason = `GPU cache at ${Math.round((s.gpuBytes / s.gpuBudget) * 100)}% of budget`;
    }

    if (target > this.step) {
      this.clearSince = null;
      return this.change(target, reason);
    }
    if (target < this.step) {
      // Performance mode is "while interacting": it ends with the interaction.
      if (this.step === 2 && !s.interacting) {
        this.clearSince = null;
        return this.change(target, reason || 'Idle - quality restored');
      }
      if (this.clearSince === null) this.clearSince = s.now;
      if (s.now - this.clearSince >= RELAX_AFTER_MS) {
        this.clearSince = null;
        return this.change(target, reason || 'Back to normal');
      }
      return null;
    }
    this.clearSince = null;
    return null;
  }

  /** A GPU allocation threw (out of memory). Holds step 3 for RELAX_AFTER_MS. */
  reportAllocationFailure(now: number): GovernorChange | null {
    this.allocationFailedAt = now;
    if (this.step >= 3 || this.lost) return null;
    return this.change(3, 'A GPU allocation failed');
  }

  /** `webglcontextlost` or WebGPU `device.lost`. */
  contextLost(reason = 'Graphics context lost'): GovernorChange {
    this.lost = true;
    this.stats.contextLosses++;
    this.slowSince = null;
    this.clearSince = null;
    return this.change(4, reason);
  }

  /** The scene has been rebuilt from the document. */
  rebuilt(): GovernorChange {
    this.lost = false;
    this.stats.rebuilds++;
    return this.change(0, 'Graphics restarted, nothing was lost');
  }

  private change(step: GovernorStep, reason: string): GovernorChange {
    const previous = this.step;
    this.step = step;
    this.reason = reason;
    if (step > this.stats.maxStep) this.stats.maxStep = step;
    const change = { step, previous, reason };
    for (const l of this.listeners) l(change);
    return change;
  }
}

/** Chrome's non-standard heap numbers, when present. */
export function readHeap(): { used: number; limit: number } | null {
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  return mem ? { used: mem.usedJSHeapSize, limit: mem.jsHeapSizeLimit } : null;
}
