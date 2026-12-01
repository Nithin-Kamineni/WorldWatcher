/** Phase 9 automation: the soak's probes (Plan/07 Phase 9, decision 10).
 *
 * `soak.sample` reads everything the soak judges - heap (after GC when the page can collect),
 * the GPU cache against its budget, the CPU tile cache, undo RAM / disk against their caps, the
 * Memory Governor's step and its context-loss / rebuild counters, frame times since the last
 * sample, DOM size - from whichever surface is up: the editor canvas, else the play map.
 * `debug.loseContext` drops that surface's GPU context on purpose (WEBGL_lose_context /
 * device.destroy()) and, by default, waits until the scene has rebuilt itself from its document.
 *
 * Nothing here writes: no undo step, no journal record. Browser-only numbers (heap, the Pixi
 * scene, the play map) come from the host (`AutomationHost.soakSurface` / `loseContext`,
 * Client/src/automation/soakProbe.ts); the editor-side numbers (tiles, undo) are read here from
 * the Editor so they stay testable in node. */
import type { Editor } from '../Editor';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

/** What the host reports about the surface on screen. */
export interface SoakSurfaceStats {
  surface: 'editor' | 'playMap' | 'none';
  /** 'webgl' | 'webgpu' | 'none'. */
  renderer: string;
  /** performance.memory (Chrome), after `gc()` when it was exposed and asked for. */
  heap: { usedBytes: number; totalBytes: number; limitBytes: number; afterGc: boolean } | null;
  /** performance.measureUserAgentSpecificMemory() - only in a cross-origin-isolated page. */
  uaMemoryBytes: number | null;
  /** The scene's own GPU accounting (browsers don't expose VRAM) and the profile's budget. */
  gpu: { bytes: number; budget: number } | null;
  governor: { step: number; maxStep: number; reason: string; contextLosses: number; rebuilds: number } | null;
  /** The scene's frame recorder since the previous `reset` (interval = between rendered frames,
   * work = CPU per frame). The play map renders on demand, so its count is frames DRAWN. */
  frames: { frames: number; fps: number; intervalP50: number; intervalP95: number; workP50: number; workP95: number; workMax: number } | null;
  framesRendered: number;
  domNodes: number;
}

/** Plan/11 Session 10: the governor as `quality.restore` / `debug.allocationFailure` report it. */
export interface GovernorState {
  step: number;
  reason: string;
  /** Whether a "Restore quality" hold is keeping performance mode away. */
  holding: boolean;
}

export interface SoakSample extends SoakSurfaceStats {
  /** ms since the page's time origin. */
  t: number;
  /** Editor only: the CPU copy of every raster store (the truth; GPU tiles are in `gpu`). */
  tiles: { stores: number; count: number; bytes: number } | null;
  undo: { steps: number; cursor: number; ramBytes: number; diskBytes: number; spilled: number; ramCapBytes: number | null; diskCapBytes: number | null } | null;
}

export interface LoseContextResult {
  surface: 'editor' | 'playMap';
  rendererBefore: string;
  rendererAfter: string;
  /** Governor rebuild counter after the rebuild (losses = rebuilds when everything recovered). */
  contextLosses: number;
  rebuilds: number;
  /** ms from the loss to the first frame of the rebuilt scene; null when not waited for. */
  rebuildMs: number | null;
}

/** Editor-side numbers, pure. */
export function editorSoakStats(ed: Editor): Pick<SoakSample, 'tiles' | 'undo'> {
  let count = 0;
  let bytes = 0;
  for (const store of ed.raster.values()) {
    count += store.tileCount;
    bytes += store.byteSize;
  }
  const h = ed.history.snapshot();
  const caps = ed.history.caps;
  return {
    tiles: { stores: ed.raster.size, count, bytes },
    undo: { steps: h.labels.length, cursor: h.cursor, ramBytes: h.ramBytes, diskBytes: h.diskBytes, spilled: h.spilled, ramCapBytes: caps.ramCapBytes, diskCapBytes: caps.diskCapBytes },
  };
}

export function registerSoakCommands(r: CommandRegistry): void {
  r.register<{ gc?: boolean; reset?: boolean; uaMemory?: boolean }>({
    name: 'soak.sample',
    title: 'Soak sample (memory, GPU, frames)',
    description:
      'Soak sample (read-only): JS heap (after a full GC when the page exposes gc(), e.g. the desktop shell with WW_EXPOSE_GC=1), GPU cache bytes vs the profile budget, CPU tile cache, undo RAM / disk vs their caps, Memory Governor step + context losses / rebuilds, frame times since the last reset, DOM node count. Works on the editor or, with no map open, the play map. `reset` (default true) restarts the frame window.',
    args: S.obj({
      gc: S.bool('Run a full GC first when window.gc exists (default true).'),
      reset: S.bool('Reset the frame recorder after reading it, so the next sample covers only its own window (default true).'),
      uaMemory: S.bool('Also call performance.measureUserAgentSpecificMemory() (cross-origin-isolated pages only; slow - default false).'),
    }),
    needsEditor: false,
    run: async (ctx, a) => {
      if (!ctx.host.soakSurface) throw new AutomationError('This host cannot sample the page (soak.sample needs the browser host).');
      const surface = await ctx.host.soakSurface({ gc: a.gc !== false, reset: a.reset !== false, uaMemory: !!a.uaMemory });
      const ed = surface.surface === 'editor' ? ctx.host.editor() : null;
      const sample: SoakSample = { t: Date.now(), ...surface, ...(ed ? editorSoakStats(ed) : { tiles: null, undo: null }) };
      return sample;
    },
  });

  r.register<{ wait?: boolean; timeoutMs?: number }>({
    name: 'debug.loseContext',
    title: 'Debug: drop the GPU context',
    description:
      'Drop the GPU context of the editor canvas (or, with no map open, the play map) on purpose - WEBGL_lose_context on WebGL, device.destroy() on WebGPU - the way a driver reset would. The scene rebuilds itself from its document ("Graphics restarted, nothing was lost"). By default waits for the rebuilt scene\'s first frame. Nothing in the document changes.',
    args: S.obj({
      wait: S.bool('Wait until the scene has rebuilt and drawn (default true).'),
      timeoutMs: S.int('How long to wait for the rebuild (default 20000).', { minimum: 1000, maximum: 120000 }),
    }),
    needsEditor: false,
    run: async (ctx, a) => {
      if (!ctx.host.loseContext) throw new AutomationError('This host cannot drop the GPU context (debug.loseContext needs the browser host).');
      return ctx.host.loseContext({ wait: a.wait !== false, timeoutMs: a.timeoutMs ?? 20_000 });
    },
  });

  // Plan/11 Session 10 (§3.8): the status bar's "Restore quality", and the way to get there in a
  // test without filling the GPU for real.
  r.register<Record<string, never>>({
    name: 'quality.restore',
    title: 'Restore full quality',
    description:
      'Undo the Memory Governor step-down ("Performance mode" / "Reduced quality to stay smooth" in the status bar) right now. Slow frames and a full GPU cache are then ignored for a minute; a full JS heap still steps down again, since that guards against a crash. Nothing in the document changes.',
    args: S.obj({}),
    needsEditor: false,
    run: (ctx) => {
      if (!ctx.host.governor) throw new AutomationError('This host has no Memory Governor (quality.restore needs the browser host).');
      return ctx.host.governor('restore');
    },
  });

  r.register<Record<string, never>>({
    name: 'debug.allocationFailure',
    title: 'Debug: report a failed GPU allocation',
    description:
      'Tell the Memory Governor a GPU allocation failed, the way running out of graphics memory would: the map steps down to "Reduced quality to stay smooth" for a few seconds. For testing the status bar warning and quality.restore. Nothing in the document changes.',
    args: S.obj({}),
    needsEditor: false,
    run: (ctx) => {
      if (!ctx.host.governor) throw new AutomationError('This host has no Memory Governor (debug.allocationFailure needs the browser host).');
      return ctx.host.governor('allocationFailure');
    },
  });
}
