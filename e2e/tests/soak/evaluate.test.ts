// node --test tests/soak/evaluate.test.ts  (npm run soak:unit) - Node 22 strips the types.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, median, slope, steadyClimb, type SoakRow, type SoakRun } from './evaluate.ts';
import { renderReport } from './report.ts';

function row(i: number, over: Partial<SoakRow> = {}): SoakRow {
  const tMin = i * 0.5;
  return {
    i,
    tMin,
    phase: tMin < 5 ? 'warmup' : 'measure',
    block: 'atlas',
    blockRun: 1,
    heapMb: 300,
    heapAfterGc: true,
    heapLimitMb: 4096,
    uaMemoryMb: null,
    gpuMb: 200,
    gpuBudgetMb: 1536,
    tileCacheMb: 40,
    tiles: 160,
    undoRamMb: 50,
    undoRamCapMb: 512,
    undoDiskMb: 0,
    undoDiskCapMb: 4096,
    governorStep: 0,
    governorMaxStep: 0,
    contextLosses: 0,
    rebuilds: 0,
    frameP50: 4.2,
    frameP95: 4.6,
    fps: 238,
    probeP95: 4.6,
    probeP50: 4.2,
    workP95: 1.2,
    domNodes: 2000,
    consoleErrors: 0,
    actions: 10,
    ...over,
  };
}

function run(rows: SoakRow[], over: Partial<SoakRun> = {}): SoakRun {
  return {
    name: 'test',
    kind: 'editor',
    project: 'soak',
    startedAt: '2026-11-29T12:00:00Z',
    minutes: 60,
    warmupMinutes: 5,
    sampleSeconds: 30,
    rows,
    events: [],
    contextChecks: [{ tMin: 10, surface: 'editor', recovered: true, rebuildMs: 300, diffFraction: 0, pixelOk: true, detail: 'ok' }],
    pageErrors: [],
    consoleErrors: [],
    crashed: false,
    env: {},
    ...over,
  };
}

const hour = (f: (i: number) => Partial<SoakRow> = () => ({})) => Array.from({ length: 121 }, (_, i) => row(i, f(i)));
const status = (v: ReturnType<typeof evaluate>, id: string) => v.checks.find((c) => c.id === id)?.status;

test('slope is least squares', () => {
  assert.equal(slope([[0, 1], [1, 3], [2, 5]]), 2);
  assert.equal(slope([[0, 1]]), null);
  assert.equal(slope([[1, 1], [1, 2]]), null);
  // noise around a flat line
  const s = slope([[0, 10], [1, 12], [2, 9], [3, 11], [4, 10]])!;
  assert.ok(Math.abs(s) < 0.3);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test('a flat hour passes', () => {
  const v = evaluate(run(hour()));
  assert.equal(v.verdict, 'PASS', JSON.stringify(v.checks.filter((c) => c.status === 'fail')));
  assert.equal(v.stats.windowMinutes, 10);
});

test('a heap leak of 1.5 MB/min fails the slope, a fast leak fails the end too', () => {
  const slow = evaluate(run(hour((i) => ({ heapMb: 300 + i * 0.75 }))));
  assert.equal(status(slow, 'heap-slope'), 'fail');
  // 55 min x 1.5 = 82 MB > 50 MB allowance
  assert.equal(status(slow, 'heap-end'), 'fail');
  assert.equal(slow.verdict, 'FAIL');
  // 0.5 MB/min: under the slope limit, and 27 MB < 50 MB
  const fine = evaluate(run(hour((i) => ({ heapMb: 300 + i * 0.25 }))));
  assert.equal(status(fine, 'heap-slope'), 'pass');
  assert.equal(status(fine, 'heap-end'), 'pass');
});

test('the heap allowance is the larger of 10 % and 50 MB', () => {
  // baseline 1000 MB: allowance 100 MB; +80 MB as a step late in the run passes the end check
  const v = evaluate(run(hour((i) => ({ heapMb: i > 115 ? 1080 : 1000 }))));
  assert.equal(status(v, 'heap-end'), 'pass');
  const w = evaluate(run(hour((i) => ({ heapMb: i > 115 ? 1120 : 1000 }))));
  assert.equal(status(w, 'heap-end'), 'fail');
});

test('warm-up samples are ignored', () => {
  const v = evaluate(run(hour((i) => (i < 10 ? { heapMb: 100 + i * 20 } : {}))));
  assert.equal(v.stats.heapBaselineMb, 300);
  assert.equal(v.verdict, 'PASS');
});

test('frame p95: the last 10 min within 10 % of the first 10', () => {
  const ok = evaluate(run(hour((i) => ({ probeP95: i > 100 ? 4.9 : 4.6 }))));
  assert.equal(status(ok, 'frames'), 'pass');
  const bad = evaluate(run(hour((i) => ({ probeP95: i > 100 ? 6 : 4.6 }))));
  assert.equal(status(bad, 'frames'), 'fail');
  // the absolute floor: 0.2 ms on a 1 ms p95 is 20 % but below timer resolution
  const tiny = evaluate(run(hour((i) => ({ probeP95: i > 100 ? 1.2 : 1 }))));
  assert.equal(status(tiny, 'frames'), 'pass');
});

test('the comparison window scales down in a short run', () => {
  // 2-minute run, no warm-up: 5 samples over 2 min -> window 2/3 min
  const rows = Array.from({ length: 5 }, (_, i) => row(i, { phase: 'measure' }));
  const v = evaluate(run(rows, { minutes: 2, warmupMinutes: 0 }));
  assert.ok(Math.abs(v.stats.windowMinutes - 2 / 3) < 1e-9);
  assert.equal(v.verdict, 'PASS');
});

test('GPU over budget fails; a steady climb across blocks fails; undo climbing is only a warning', () => {
  const over = evaluate(run(hour((i) => ({ gpuMb: i === 60 ? 1600 : 200 }))));
  assert.equal(status(over, 'gpu'), 'fail');
  // 5 atlas blocks of 12 samples, each block's peak 30 MB higher
  const climbing = hour((i) => ({ blockRun: Math.floor(i / 24) + 1, gpuMb: 200 + Math.floor(i / 24) * 30 + (i % 24), undoRamMb: 20 + i * 3 }));
  const v = evaluate(run(climbing));
  assert.equal(status(v, 'gpu'), 'fail');
  assert.equal(status(v, 'undo'), 'warn');
  // peaks that wobble are not a climb
  const wobble = steadyClimb(
    hour((i) => ({ blockRun: Math.floor(i / 24) + 1, gpuMb: [200, 260, 230, 270, 240][Math.floor(i / 24) % 5] })).filter((r) => r.phase === 'measure'),
    (r) => r.gpuMb,
  );
  assert.equal(wobble.climbing, false);
});

test('a context loss that did not recover, or a failed pixel check, fails', () => {
  const v = evaluate(run(hour(), { contextChecks: [{ tMin: 10, surface: 'editor', recovered: true, rebuildMs: 200, diffFraction: 0.4, pixelOk: false, detail: '40 % of pixels changed' }] }));
  assert.equal(status(v, 'context'), 'fail');
  const counters = evaluate(run(hour((i) => (i === 120 ? { contextLosses: 6, rebuilds: 5 } : {}))));
  assert.equal(status(counters, 'context'), 'fail');
});

test('crashes, uncaught errors and failed exports fail; console errors only warn', () => {
  assert.equal(status(evaluate(run(hour(), { crashed: true })), 'crashes'), 'fail');
  assert.equal(status(evaluate(run(hour(), { pageErrors: ['uncaught: boom'] })), 'crashes'), 'fail');
  assert.equal(status(evaluate(run(hour(), { events: [{ tMin: 25, kind: 'export', ok: false, detail: 'timeout' }] })), 'crashes'), 'fail');
  const v = evaluate(run(hour(), { consoleErrors: ['x'] }));
  assert.equal(status(v, 'console'), 'warn');
  assert.equal(v.verdict, 'PASS');
});

test('the HTML report is self-contained and carries the verdict', () => {
  const r = run(hour());
  const html = renderReport(r, evaluate(r));
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /PASS/);
  assert.match(html, /<svg/);
  assert.match(html, /prefers-color-scheme:\s*dark/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet/);
});

test('frames compare like with like: each block kind against its own first block', () => {
  // 10-minute blocks alternating atlas (probe 4.6 ms) and battlemap (probe 8 ms): stable = pass,
  // even though the last 10 minutes (battlemap) are far slower than the first (atlas).
  const alt = (slowLast: boolean) =>
    hour((i) => {
      const b = Math.floor((i * 0.5) / 10);
      const block = b % 2 ? 'battlemap' : 'atlas';
      return { block, blockRun: Math.floor(b / 2) + 1, probeP95: block === 'atlas' ? 4.6 : slowLast && b === 5 ? 9.5 : 8 };
    });
  const stable = evaluate(run(alt(false)));
  assert.equal(status(stable, 'frames-atlas'), 'pass');
  assert.equal(status(stable, 'frames-battlemap'), 'pass');
  const slower = evaluate(run(alt(true)));
  assert.equal(status(slower, 'frames-battlemap'), 'fail');
  assert.equal(status(slower, 'frames-atlas'), 'pass');
});

test('a short run reports heap growth as a warning, never a failure', () => {
  const rows = Array.from({ length: 9 }, (_, i) => row(i, { phase: i < 1 ? 'warmup' : 'measure', heapMb: 60 + i * 10 }));
  const v = evaluate(run(rows, { minutes: 2, warmupMinutes: 0.5 }));
  assert.equal(status(v, 'heap-slope'), 'warn');
  assert.equal(v.verdict, 'PASS');
});

test('a frame comparison over a handful of samples warns, never fails', () => {
  const rows = Array.from({ length: 12 }, (_, i) => row(i, { phase: i < 1 ? 'warmup' : 'measure', blockRun: Math.floor(i / 2) + 1, probeP95: i > 9 ? 12.5 : 4.3 }));
  const v = evaluate(run(rows, { minutes: 3, warmupMinutes: 0.5 }));
  assert.equal(status(v, 'frames'), 'warn');
});

// Alternating 10-minute blocks (the editor run): block index b = floor(tMin / 10), atlas on even.
const blocks = (heap: (tMin: number, inBlock: number, b: number) => number) =>
  hour((i) => {
    const t = i * 0.5;
    const b = Math.floor(t / 10);
    return { block: b % 2 ? 'battlemap' : 'atlas', blockRun: Math.floor(b / 2) + 1, heapMb: heap(t, t - b * 10, b) };
  });

test('alternating blocks: a working set that grows inside each block and is freed at the switch passes', () => {
  // +20 MB/min inside every block (undo, tile copies), back to the same floor at every switch.
  const v = evaluate(run(blocks((_t, inBlock, b) => (b % 2 ? 160 : 90) + inBlock * 20)));
  assert.equal(status(v, 'heap-end'), 'pass');
  assert.equal(status(v, 'heap-slope'), 'pass');
});

test('alternating blocks: a floor that rises block after block (a leak per switch) fails', () => {
  // Each block starts 80 MB higher than the last block of its kind: what Editor.dispose leaked.
  const v = evaluate(run(blocks((_t, inBlock, b) => 90 + b * 40 + inBlock * 5)));
  assert.equal(status(v, 'heap-end'), 'fail');
  assert.equal(status(v, 'heap-slope'), 'fail');
});
