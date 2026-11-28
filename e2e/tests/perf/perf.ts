import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Page } from '@playwright/test';

/** The perf harness (Plan/04 charter S8, Phase 0): frame times and memory, measured on the
 * production build that playwright.config.ts builds and previews.
 *
 * Page-agnostic on purpose - later phases (the Pixi play map, the editor) record with the same
 * helpers. `startFrames` installs a rAF recorder on whatever page is open; `stopFrames` returns
 * its summary. Pages that know their own per-frame CPU work (the spike's SpikeScene) report it
 * separately; rAF alone can only see intervals.
 *
 * Results land in e2e/perf-results/<name>.json (git-ignored), so a
 * run leaves numbers to compare against, not just a pass/fail. */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    /** Set by Client/src/pages/EditorSpikePage.tsx (scene, PixiHost). Typed loosely here: the
     * e2e project does not compile against the client's sources. */
    __wwSpike?: { ready: boolean; renderer: string; scene: any; host: any };
    /** Set by Client/src/components/editor/EditorCanvas.tsx. */
    __wwEditor?: { ready: boolean; editor: any; scene: any; host: any };
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
/** Outside results/, which Playwright empties at the start of every run. */
export const PERF_OUT = path.join(here, '..', '..', 'perf-results');

export interface FrameSummary {
  frames: number;
  fps: number;
  intervalP50: number;
  intervalP95: number;
  intervalP99: number;
  intervalMax: number;
  /** Intervals longer than 1.5x the display's own vsync interval (measured at idle). */
  dropped: number;
  /** Intervals longer than 1.5x a 60 Hz frame (25 ms) - what "no dropped frames" means on any display. */
  over25ms: number;
  vsyncMs: number;
}

export interface MemorySnapshot {
  jsHeapUsedMb: number;
  jsHeapTotalMb: number;
  domNodes: number;
  /** The page's own accounting of GPU bytes, when it exposes one. */
  gpuMb: number | null;
}

/** Measure the display's vsync interval: the median rAF interval while nothing happens. */
export async function measureVsync(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const t: number[] = [];
        let last = 0;
        const f = (now: number) => {
          if (last) t.push(now - last);
          last = now;
          if (t.length < 60) requestAnimationFrame(f);
          else resolve(t.sort((a, b) => a - b)[30]);
        };
        requestAnimationFrame(f);
      }),
  );
}

export async function startFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __perfFrames?: { t: number[]; last: number; on: boolean } };
    const rec = { t: [] as number[], last: 0, on: true };
    w.__perfFrames = rec;
    const f = (now: number) => {
      if (!rec.on) return;
      if (rec.last) rec.t.push(now - rec.last);
      rec.last = now;
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
}

export async function stopFrames(page: Page, vsyncMs: number): Promise<FrameSummary> {
  const t = await page.evaluate(() => {
    const w = window as unknown as { __perfFrames?: { t: number[]; on: boolean } };
    if (!w.__perfFrames) return [] as number[];
    w.__perfFrames.on = false;
    return w.__perfFrames.t;
  });
  return summarize(t, vsyncMs);
}

export function summarize(intervals: number[], vsyncMs: number): FrameSummary {
  const s = [...intervals].sort((a, b) => a - b);
  const pct = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] : 0);
  const total = intervals.reduce((a, b) => a + b, 0);
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    frames: intervals.length,
    fps: total ? r((intervals.length * 1000) / total) : 0,
    intervalP50: r(pct(50)),
    intervalP95: r(pct(95)),
    intervalP99: r(pct(99)),
    intervalMax: r(s[s.length - 1] ?? 0),
    dropped: intervals.filter((v) => v > vsyncMs * 1.5).length,
    over25ms: intervals.filter((v) => v > 25).length,
    vsyncMs: r(vsyncMs),
  };
}

export async function memory(page: Page, gpuBytes?: () => Promise<number | null>): Promise<MemorySnapshot> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> };
  const m = (name: string) => metrics.find((x) => x.name === name)?.value ?? 0;
  await cdp.detach();
  const gpu = gpuBytes ? await gpuBytes() : null;
  return {
    jsHeapUsedMb: Math.round(m('JSHeapUsedSize') / 1048576),
    jsHeapTotalMb: Math.round(m('JSHeapTotalSize') / 1048576),
    domNodes: m('Nodes'),
    gpuMb: gpu === null ? null : Math.round(gpu / 1048576),
  };
}

export function writePerf(name: string, data: unknown): string {
  mkdirSync(PERF_OUT, { recursive: true });
  const file = path.join(PERF_OUT, `${name}.json`);
  writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

/** Smooth pointer path: `steps` moves spaced ~one 60 Hz frame apart, so input arrives the way a
 * hand delivers it rather than as one teleport. */
export async function dragPath(
  page: Page,
  points: Array<[number, number]>,
  opts: { button?: 'left' | 'right' | 'middle'; stepMs?: number; stepsPerSegment?: number } = {},
): Promise<void> {
  const { button = 'left', stepMs = 16, stepsPerSegment = 30 } = opts;
  const [x0, y0] = points[0];
  await page.mouse.move(x0, y0);
  await page.mouse.down({ button });
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    for (let s = 1; s <= stepsPerSegment; s++) {
      await page.mouse.move(ax + ((bx - ax) * s) / stepsPerSegment, ay + ((by - ay) * s) / stepsPerSegment);
      await page.waitForTimeout(stepMs);
    }
  }
  await page.mouse.up({ button });
}
