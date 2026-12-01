/** The browser half of `soak.sample` / `debug.loseContext` (Phase 9 soak, editor/core/automation/
 * soakCommands.ts): reads the surface on screen - the editor canvas published by EditorPage, else
 * the play map (PixiMapCanvas's `window.__wwPlayMap`) - and drops its GPU context on purpose.
 * Read-only apart from the deliberate context loss. */
import type { GovernorState, LoseContextResult, SoakSurfaceStats } from '../editor/core/automation/soakCommands';
import { AutomationError } from '../editor/core/automation';
import type { FrameRecorder } from '../engine/frameStats';
import type { MemoryGovernor } from '../engine/MemoryGovernor';
import { getActiveEditor } from './activeEditor';

interface Surface {
  kind: 'editor' | 'playMap';
  renderer(): string;
  gpuBytes(): number;
  gpuBudget: number;
  governor: MemoryGovernor;
  recorder: FrameRecorder;
  framesRendered(): number;
  loseContext(): void;
  /** Ask for a frame (the play map renders on demand; the editor draws every frame anyway). */
  kick(): void;
}

function currentSurface(): Surface | null {
  const active = getActiveEditor();
  if (active) {
    const scene = active.scene;
    return {
      kind: 'editor',
      renderer: () => scene.rendererName,
      gpuBytes: () => scene.gpuBytes(),
      gpuBudget: scene.gpuBudget,
      governor: scene.governor,
      recorder: scene.recorder,
      framesRendered: () => scene.framesRendered,
      loseContext: () => scene.forceContextLoss(),
      kick: () => undefined,
    };
  }
  const pm = window.__wwPlayMap;
  if (pm) {
    const view = pm.view;
    return {
      kind: 'playMap',
      renderer: () => view.rendererName,
      gpuBytes: () => view.gpuBytes(),
      gpuBudget: view.gpuBudget,
      governor: view.governor,
      recorder: view.recorder,
      framesRendered: () => view.framesRendered,
      loseContext: () => pm.host.forceContextLoss(),
      kick: () => view.invalidate(),
    };
  }
  return null;
}

type ChromeMemory = { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };

export async function soakSurface(opts: { gc: boolean; reset: boolean; uaMemory: boolean }): Promise<SoakSurfaceStats> {
  const gc = (window as unknown as { gc?: () => void }).gc;
  let afterGc = false;
  if (opts.gc && typeof gc === 'function') {
    gc();
    afterGc = true;
  }
  const mem = (performance as Performance & { memory?: ChromeMemory }).memory;
  let uaMemoryBytes: number | null = null;
  const measure = (performance as Performance & { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory;
  if (opts.uaMemory && typeof measure === 'function' && (window as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated) {
    try {
      uaMemoryBytes = (await measure.call(performance)).bytes;
    } catch {
      uaMemoryBytes = null;
    }
  }
  const s = currentSurface();
  let frames: SoakSurfaceStats['frames'] = null;
  if (s) {
    const f = s.recorder.summary();
    frames = { frames: f.frames, fps: f.fps, intervalP50: f.intervalP50, intervalP95: f.intervalP95, workP50: f.workP50, workP95: f.workP95, workMax: f.workMax };
    if (opts.reset) s.recorder.reset();
  }
  return {
    surface: s?.kind ?? 'none',
    renderer: s?.renderer() ?? 'none',
    heap: mem ? { usedBytes: mem.usedJSHeapSize, totalBytes: mem.totalJSHeapSize, limitBytes: mem.jsHeapSizeLimit, afterGc } : null,
    uaMemoryBytes,
    gpu: s ? { bytes: s.gpuBytes(), budget: s.gpuBudget } : null,
    governor: s ? { step: s.governor.step, maxStep: s.governor.stats.maxStep, reason: s.governor.reason, contextLosses: s.governor.stats.contextLosses, rebuilds: s.governor.stats.rebuilds } : null,
    frames,
    framesRendered: s?.framesRendered() ?? 0,
    domNodes: document.getElementsByTagName('*').length,
  };
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

export async function loseSurfaceContext(opts: { wait: boolean; timeoutMs: number }): Promise<LoseContextResult> {
  const s = currentSurface();
  if (!s) throw new AutomationError('Nothing is drawing: open a map in the editor or a play map first.');
  const rendererBefore = s.renderer();
  const rebuildsBefore = s.governor.stats.rebuilds;
  const t0 = performance.now();
  s.loseContext();
  let rebuildMs: number | null = null;
  if (opts.wait) {
    // Rebuilt = the governor counted it AND the new scene has drawn a frame after that.
    while (s.governor.stats.rebuilds <= rebuildsBefore) {
      if (performance.now() - t0 > opts.timeoutMs) throw new AutomationError(`The ${s.kind === 'editor' ? 'editor' : 'play map'} did not rebuild within ${Math.round(opts.timeoutMs / 1000)} s after the context loss.`);
      await new Promise((r) => setTimeout(r, 50));
    }
    const frames = s.framesRendered();
    s.kick();
    while (s.framesRendered() <= frames && performance.now() - t0 < opts.timeoutMs) await nextFrame();
    rebuildMs = Math.round(performance.now() - t0);
  }
  return {
    surface: s.kind,
    rendererBefore,
    rendererAfter: s.renderer(),
    contextLosses: s.governor.stats.contextLosses,
    rebuilds: s.governor.stats.rebuilds,
    rebuildMs,
  };
}

/** Plan/11 Session 10 (`quality.restore` / `debug.allocationFailure`). */
export function surfaceGovernor(action: 'get' | 'restore' | 'allocationFailure'): GovernorState {
  const s = currentSurface();
  if (!s) throw new AutomationError('Nothing is drawing: open a map in the editor or a play map first.');
  const now = performance.now();
  if (action === 'restore') s.governor.restore(now);
  else if (action === 'allocationFailure') s.governor.reportAllocationFailure(now);
  s.kick();
  return { step: s.governor.step, reason: s.governor.reason, holding: s.governor.holding(now) };
}
