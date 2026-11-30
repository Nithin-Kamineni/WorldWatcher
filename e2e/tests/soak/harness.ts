/** The soak harness (Plan/07 Phase 9, the user's decision 10): an hour of real use with a sample
 * every 30 s, forced context losses with a pixel check, and a JSON + HTML report with the verdict.
 *
 * Specs (editor.soak.spec.ts, playmap.soak.spec.ts) drive the app; this file owns the clock, the
 * samples, the context-loss check and the report. Everything is read through the automation
 * registry's `soak.sample` / `debug.loseContext` (Client/src/editor/core/automation/soakCommands.ts)
 * so the desktop shell's bridge sees the same numbers.
 *
 * Environment:
 *   SOAK_MINUTES     run length (default 60; the release gate). 2 = a quick harness check.
 *   SOAK_SAMPLE_S    seconds between samples (default 30; 15 when SOAK_MINUTES <= 3)
 *   SOAK_WARMUP_MIN  minutes before the baseline (default 5; a quarter of the run when shorter than 20)
 * Every other interval scales with the run: 10-minute blocks, saves every 2 min, exports at 25 and
 * 55 min, a context loss every 10 min and a floor switch every 2 min are 60-minute numbers; a
 * 10-minute run does each 6x as often. Results: e2e/soak-results/<run>/soak.json + report.html. */
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CDPSession, Page, TestInfo } from '@playwright/test';
import { evaluate, type BlockKind, type ContextCheck, type SoakEvent, type SoakRow, type SoakRun } from './evaluate.ts';
import { renderReport } from './report.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
const here = path.dirname(fileURLToPath(import.meta.url));
export const SOAK_OUT = path.join(here, '..', '..', 'soak-results');

export interface SoakConfig {
  minutes: number;
  sampleS: number;
  warmupMin: number;
  /** minutes / 60: every 60-minute interval is multiplied by it. */
  scale: number;
  blockMin: number;
  saveEveryMin: number;
  exportsAtMin: number[];
  lossEveryMin: number;
  floorEveryMin: number;
}

export function soakConfig(): SoakConfig {
  const minutes = Number(process.env.SOAK_MINUTES ?? 60);
  const scale = minutes / 60;
  const sampleS = Number(process.env.SOAK_SAMPLE_S ?? (minutes <= 3 ? 15 : 30));
  const warmupMin = Number(process.env.SOAK_WARMUP_MIN ?? (minutes >= 20 ? 5 : minutes / 4));
  return {
    minutes,
    sampleS,
    warmupMin,
    scale,
    blockMin: Math.max(0.5, 10 * scale),
    saveEveryMin: Math.max(0.25, 2 * scale),
    exportsAtMin: minutes >= 60 ? [25, 55] : [25 * scale, 55 * scale],
    lossEveryMin: Math.max(0.5, 10 * scale),
    floorEveryMin: Math.max(0.25, 2 * scale),
  };
}

/** Only `--project=soak*` runs the soak specs (an hour inside `npx playwright test` would be a
 * nasty surprise). playwright*.config.ts sets this from argv in the main process; workers inherit. */
export function soakSelected(): boolean {
  return process.env.WW_SOAK_SELECTED === '1';
}

// ------------------------------------------------------------------------------ automation

type Batch = { ok: boolean; error?: string; results: Array<{ ok: boolean; result?: any; error?: string }> };

export async function waitForAutomation(page: Page): Promise<void> {
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 30_000 });
}

/** One command through the automation registry (the bridge's browser fallback). Throws on failure. */
export async function cmd<T = any>(page: Page, name: string, args?: unknown, label?: string): Promise<T> {
  const res: Batch = await page.evaluate(
    ([c, l]) => (window as any).worldwatcher.automation.command(c, l ? { label: l } : undefined).catch((e: any) => ({ ok: false, error: String(e?.message ?? e), results: [] })),
    [[{ name, args }], label] as const,
  );
  if (!res.ok) throw new Error(`${name}: ${res.error ?? JSON.stringify(res.results.find((r) => !r.ok))}`);
  return res.results[0]?.result as T;
}

/** A batch (one undo step). */
export async function batch(page: Page, commands: Array<{ name: string; args?: unknown }>, label?: string): Promise<any[]> {
  const res: Batch = await page.evaluate(
    ([c, l]) => (window as any).worldwatcher.automation.command(c, l ? { label: l } : undefined).catch((e: any) => ({ ok: false, error: String(e?.message ?? e), results: [] })),
    [commands, label] as const,
  );
  if (!res.ok) throw new Error(`batch ${label ?? ''}: ${res.error ?? JSON.stringify(res.results.find((r) => !r.ok))}`);
  return res.results.map((r) => r.result);
}

/** Deterministic 0..1 (mulberry32), so every soak drives the same session. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------------------ the session

const MB = 1048576;
const toMb = (v: number | null | undefined) => (typeof v === 'number' ? Math.round((v / MB) * 100) / 100 : null);
const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : null);

export class SoakSession {
  readonly cfg = soakConfig();
  readonly run: SoakRun;
  private readonly page: Page;
  private readonly t0 = Date.now();
  private cdp: CDPSession | null = null;
  private hasGc = false;
  private nextSampleAt: number;
  private actionsInWindow = 0;
  private sampleIndex = 0;
  private readonly out: string;
  block: BlockKind;
  blockRun = 1;
  private readonly blockRuns = new Map<BlockKind, number>();

  constructor(page: Page, kind: 'editor' | 'playmap', info: TestInfo, firstBlock: BlockKind) {
    this.page = page;
    this.block = firstBlock;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const name = `${stamp}-${kind}-${info.project.name}-${this.cfg.minutes}min`;
    this.out = path.join(SOAK_OUT, name);
    this.run = {
      name,
      kind,
      project: info.project.name,
      startedAt: new Date().toISOString(),
      minutes: this.cfg.minutes,
      warmupMinutes: this.cfg.warmupMin,
      sampleSeconds: this.cfg.sampleS,
      rows: [],
      events: [],
      contextChecks: [],
      pageErrors: [],
      consoleErrors: [],
      crashed: false,
      env: { host: os.hostname(), cpus: os.cpus()[0]?.model ?? '', ram: `${Math.round(os.totalmem() / 1024 ** 3)} GB`, config: this.cfg },
    };
    this.nextSampleAt = this.t0;
    page.on('pageerror', (e) => this.run.pageErrors.push(`${this.min().toFixed(1)} min: ${e.message}`));
    page.on('crash', () => {
      this.run.crashed = true;
      this.event('crash', false, 'the page crashed');
    });
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const text = m.text();
      if (/Download the React DevTools|favicon\.ico/.test(text)) return;
      this.run.consoleErrors.push(`${this.min().toFixed(1)} min: ${text.slice(0, 400)}`);
    });
  }

  /** Minutes since the start. */
  min(): number {
    return (Date.now() - this.t0) / 60_000;
  }

  done(): boolean {
    return this.min() >= this.cfg.minutes;
  }

  event(kind: SoakEvent['kind'], ok: boolean, detail: string, ms?: number): void {
    this.run.events.push({ tMin: Math.round(this.min() * 100) / 100, kind, ok, detail, ...(ms !== undefined ? { ms: Math.round(ms) } : {}) });
  }

  /** Time something and record it as an event; a failure is recorded, not thrown (the soak goes on). */
  async timed<T>(kind: SoakEvent['kind'], detail: string, fn: () => Promise<T>, describe?: (r: T) => string): Promise<T | null> {
    const t = Date.now();
    try {
      const r = await fn();
      this.event(kind, true, describe ? `${detail}: ${describe(r)}` : detail, Date.now() - t);
      return r;
    } catch (e) {
      this.event(kind, false, `${detail}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`, Date.now() - t);
      return null;
    }
  }

  action(): void {
    this.actionsInWindow++;
  }

  /** SOAK_DEBUG=1: one line per step on stdout (where a run hangs). */
  debug(message: string): void {
    if (process.env.SOAK_DEBUG) console.log(`[soak ${this.min().toFixed(2)} min] ${message}`);
  }

  setBlock(kind: BlockKind): void {
    this.block = kind;
    this.blockRun = (this.blockRuns.get(kind) ?? 0) + 1;
    this.blockRuns.set(kind, this.blockRun);
    this.event('block', true, `${kind} block ${this.blockRun}`);
  }

  async start(env: Record<string, unknown> = {}): Promise<void> {
    Object.assign(this.run.env, env);
    this.hasGc = await this.page.evaluate(() => typeof (window as any).gc === 'function');
    if (!this.hasGc) {
      try {
        this.cdp = await this.page.context().newCDPSession(this.page);
        await this.cdp.send('HeapProfiler.enable');
      } catch {
        this.cdp = null;
      }
    }
    this.run.env.gc = this.hasGc ? 'window.gc (--expose-gc)' : this.cdp ? 'CDP HeapProfiler.collectGarbage' : 'none - heap samples are not after GC';
    this.run.env.userAgent = await this.page.evaluate(() => navigator.userAgent);
    await this.installFrameRecorder();
    this.nextSampleAt = Date.now() + this.cfg.sampleS * 1000;
    mkdirSync(this.out, { recursive: true });
  }

  /** rAF intervals for the whole window, kept in the page; survives nothing but a reload, so it is
   * re-installed when missing. */
  private async installFrameRecorder(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as any;
      if (w.__soakFrames) return;
      const rec = { t: [] as number[], last: 0 };
      w.__soakFrames = rec;
      const f = (now: number) => {
        if (rec.last) rec.t.push(now - rec.last);
        rec.last = now;
        if (rec.t.length > 200_000) rec.t.splice(0, 100_000);
        requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
  }

  sampleDue(): boolean {
    return Date.now() >= this.nextSampleAt;
  }

  /** Take one sample: the probe gesture, a GC, soak.sample, the window's frame times. */
  async sample(probe: () => Promise<number[]>): Promise<void> {
    this.nextSampleAt += this.cfg.sampleS * 1000;
    if (this.nextSampleAt < Date.now()) this.nextSampleAt = Date.now() + this.cfg.sampleS * 1000;
    let probeIntervals: number[] = [];
    this.debug('sample: probe');
    // SOAK_PROFILE=1: a CPU profile of every probe, next to the report (sample-<i>.cpuprofile) -
    // open the slow one in Chrome DevTools > Performance.
    const prof = process.env.SOAK_PROFILE ? await this.page.context().newCDPSession(this.page).catch(() => null) : null;
    if (prof) {
      await prof.send('Profiler.enable');
      await prof.send('Profiler.start');
    }
    try {
      probeIntervals = await probe();
      if (prof) {
        const { profile } = await prof.send('Profiler.stop');
        mkdirSync(this.out, { recursive: true });
        writeFileSync(path.join(this.out, `sample-${this.sampleIndex}.cpuprofile`), JSON.stringify(profile));
        await prof.detach();
      }
    } catch (e) {
      this.event('note', true, `probe skipped: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
    }
    await this.installFrameRecorder().catch(() => undefined);
    const window = await this.page.evaluate(() => {
      const rec = (window as any).__soakFrames as { t: number[] } | undefined;
      if (!rec) return [] as number[];
      const t = rec.t;
      rec.t = [];
      return t;
    });
    let afterGc = this.hasGc;
    if (!this.hasGc && this.cdp) {
      try {
        await this.cdp.send('HeapProfiler.collectGarbage');
        afterGc = true;
      } catch {
        afterGc = false;
      }
    }
    let s: any = null;
    this.debug('sample: soak.sample');
    try {
      s = await cmd(this.page, 'soak.sample', { gc: true, reset: true });
    } catch (e) {
      this.event('error', false, `soak.sample: ${e instanceof Error ? e.message : String(e)}`);
    }
    const ws = [...window].sort((a, b) => a - b);
    const ps = [...probeIntervals].sort((a, b) => a - b);
    const total = window.reduce((a, b) => a + b, 0);
    const tMin = Math.round(this.min() * 100) / 100;
    const row: SoakRow = {
      i: this.sampleIndex++,
      tMin,
      phase: tMin < this.cfg.warmupMin ? 'warmup' : 'measure',
      block: this.block,
      blockRun: this.blockRun,
      heapMb: toMb(s?.heap?.usedBytes),
      heapAfterGc: !!(s?.heap?.afterGc || afterGc),
      heapLimitMb: toMb(s?.heap?.limitBytes),
      uaMemoryMb: toMb(s?.uaMemoryBytes),
      gpuMb: toMb(s?.gpu?.bytes),
      gpuBudgetMb: toMb(s?.gpu?.budget),
      tileCacheMb: toMb(s?.tiles?.bytes),
      tiles: s?.tiles?.count ?? null,
      undoRamMb: toMb(s?.undo?.ramBytes),
      undoRamCapMb: toMb(s?.undo?.ramCapBytes),
      undoDiskMb: toMb(s?.undo?.diskBytes),
      undoDiskCapMb: toMb(s?.undo?.diskCapBytes),
      governorStep: s?.governor?.step ?? null,
      governorMaxStep: s?.governor?.maxStep ?? null,
      contextLosses: s?.governor?.contextLosses ?? null,
      rebuilds: s?.governor?.rebuilds ?? null,
      frameP50: pct(ws, 50),
      frameP95: pct(ws, 95),
      fps: total ? Math.round((window.length * 1000) / total) : null,
      probeP95: pct(ps, 95),
      probeP50: pct(ps, 50),
      workP95: s?.frames?.workP95 ?? null,
      domNodes: s?.domNodes ?? null,
      consoleErrors: this.run.consoleErrors.length,
      actions: this.actionsInWindow,
    };
    if (s?.renderer && s.renderer !== 'none') this.run.env.renderer = `${s.renderer} (${s.surface})`;
    this.actionsInWindow = 0;
    this.run.rows.push(row);
    this.flush();
  }

  /** A forced context loss on whatever is drawing, then a pixel check. `before` / `after` capture
   * the same pixels; `compare` says how many differ. */
  async contextLoss(check: { surface: string; capture: (tag: 'before' | 'after') => Promise<void>; compare: () => Promise<{ diffFraction: number; ok: boolean; detail: string }> }): Promise<void> {
    const tMin = Math.round(this.min() * 100) / 100;
    let recovered = false;
    let rebuildMs: number | null = null;
    let diffFraction: number | null = null;
    let pixelOk = false;
    let detail = '';
    try {
      this.debug('context loss: capture before');
      await check.capture('before');
      this.debug('context loss: debug.loseContext');
      const r = await cmd(this.page, 'debug.loseContext', { wait: true, timeoutMs: 30_000 });
      recovered = true;
      rebuildMs = r.rebuildMs;
      this.debug('context loss: capture after');
      await check.capture('after');
      const c = await check.compare();
      diffFraction = c.diffFraction;
      pixelOk = c.ok;
      detail = `${r.rendererBefore} -> ${r.rendererAfter}, rebuilt in ${r.rebuildMs} ms; ${c.detail}`;
    } catch (e) {
      detail = e instanceof Error ? e.message.split('\n')[0] : String(e);
    }
    const cc: ContextCheck = { tMin, surface: check.surface, recovered, rebuildMs, diffFraction, pixelOk, detail };
    this.run.contextChecks.push(cc);
    this.event('contextLoss', recovered && pixelOk, detail, rebuildMs ?? undefined);
  }

  /** Write soak.json + report.html now (called after every sample, so a killed run still leaves a report). */
  flush(): { json: string; html: string; verdict: ReturnType<typeof evaluate> } {
    mkdirSync(this.out, { recursive: true });
    const verdict = evaluate(this.run);
    const json = path.join(this.out, 'soak.json');
    const html = path.join(this.out, 'report.html');
    writeFileSync(json, JSON.stringify({ ...this.run, verdict }, null, 2));
    writeFileSync(html, renderReport(this.run, verdict));
    return { json, html, verdict };
  }

  async finish(): Promise<ReturnType<SoakSession['flush']>> {
    this.run.env.endedAt = new Date().toISOString();
    if (this.cdp) await this.cdp.detach().catch(() => undefined);
    const r = this.flush();
    console.log(`[soak] ${this.run.name}: ${r.verdict.verdict}\n  ${r.verdict.checks.map((c) => `${c.status.toUpperCase().padEnd(4)} ${c.label}: ${c.value}`).join('\n  ')}\n  report: ${r.html}`);
    return r;
  }
}

// ------------------------------------------------------------------------------ pixel checks

/** Editor: the same world region through the export path (scene.renderRegion), before vs after.
 * Exact up to a channel rounding of 2 (WebGL has rounded one texel by 1 between renders). */
export function editorPixelCheck(page: Page, region: () => Promise<{ x: number; y: number; w: number; h: number }>) {
  let r: { x: number; y: number; w: number; h: number } | null = null;
  return {
    surface: 'editor',
    capture: async (tag: 'before' | 'after') => {
      if (tag === 'before') r = await region();
      if (tag === 'after') await page.waitForFunction(() => (window as any).__wwEditor?.scene.framesRendered > 0, null, { timeout: 30_000 });
      await page.evaluate(
        async ([t, rr]) => {
          const { editor, scene } = (window as any).__wwEditor;
          await editor.idle();
          for (const k of ['look', 'texturePaint', 'objects', 'paths', 'shapes', 'regions', 'labels', 'overlays', 'grid', 'lights', 'filters']) await scene[k]?.settled?.();
          await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
          (window as any)[`__soakPx_${t}`] = scene.renderRegion(rr.x, rr.y, rr.w, rr.h) as Uint8Array;
        },
        [tag, r!] as const,
      );
    },
    compare: () =>
      page.evaluate(() => {
        const a = (window as any).__soakPx_before as Uint8Array;
        const b = (window as any).__soakPx_after as Uint8Array;
        delete (window as any).__soakPx_before;
        delete (window as any).__soakPx_after;
        if (!a || !b || a.length !== b.length) return { diffFraction: 1, ok: false, detail: 'pixel buffers missing or different sizes' };
        let differ = 0;
        let max = 0;
        let alpha = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
          if (d > 2) differ++;
          if (d > max) max = d;
          alpha += b[i + 3];
        }
        const n = a.length / 4;
        const drew = alpha > 0;
        const diffFraction = differ / n;
        return { diffFraction, ok: drew && diffFraction <= 0.001, detail: `${n} px compared via renderRegion, ${differ} differ (max channel diff ${max})${drew ? '' : ', nothing drawn after the rebuild'}` };
      }),
  };
}

/** Play map: a screenshot of the canvas before vs after. Flickering lights change some pixels
 * every frame, so the rule is loose per pixel (> 40 of 255) and on the share (< 8 %), and the
 * after image must not be flat (a blank canvas would also "match" a blank before). */
export function playMapPixelCheck(page: Page) {
  const shots: Record<string, Buffer> = {};
  let clip: { x: number; y: number; width: number; height: number } | null = null;
  return {
    surface: 'playMap',
    capture: async (tag: 'before' | 'after') => {
      if (tag === 'after') {
        await page.waitForFunction(() => (window as any).__wwPlayMap?.view.backgroundReady(), null, { timeout: 30_000 });
        await page.waitForTimeout(800);
      }
      // The same page rectangle both times (the canvas's box before the loss): the rebuilt canvas
      // is a new element that may not have its final size on its first frames.
      clip ??= await page.evaluate(() => {
        const r = document.querySelector('[data-testid="play-map-canvas"]')!.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      });
      shots[tag] = await page.screenshot({ clip });
    },
    compare: () =>
      page.evaluate(
        async ([x, y]) => {
          const decode = async (b64: string) => {
            const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
            const c = new OffscreenCanvas(bmp.width, bmp.height);
            const g = c.getContext('2d')!;
            g.drawImage(bmp, 0, 0);
            return g.getImageData(0, 0, bmp.width, bmp.height).data;
          };
          const [p, q] = await Promise.all([decode(x), decode(y)]);
          if (p.length !== q.length) return { diffFraction: 1, ok: false, detail: 'screenshots differ in size' };
          let differ = 0;
          let sum = 0;
          let sum2 = 0;
          const n = p.length / 4;
          for (let i = 0; i < p.length; i += 4) {
            const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
            if (d > 40) differ++;
            const l = 0.299 * q[i] + 0.587 * q[i + 1] + 0.114 * q[i + 2];
            sum += l;
            sum2 += l * l;
          }
          const sd = Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2));
          const diffFraction = differ / n;
          return { diffFraction, ok: diffFraction < 0.08 && sd > 2, detail: `${n} px screenshot, ${(diffFraction * 100).toFixed(2)} % changed by > 40; after-image luminance sd ${sd.toFixed(1)}` };
        },
        [shots.before.toString('base64'), shots.after.toString('base64')] as const,
      ),
  };
}

/** rAF intervals while `during` runs (the probe gesture). */
export async function recordFrames(page: Page, during: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = window as any;
    const rec = { t: [] as number[], last: 0, on: true };
    w.__soakProbe = rec;
    const f = (now: number) => {
      if (!rec.on) return;
      if (rec.last) rec.t.push(now - rec.last);
      rec.last = now;
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await during();
  return page.evaluate(() => {
    const rec = (window as any).__soakProbe;
    if (!rec) return [];
    rec.on = false;
    return rec.t.slice(2) as number[];
  });
}
