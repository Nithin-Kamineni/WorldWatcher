/** The soak's verdict (Plan/07 Phase 9, the user's decision 10) - PURE: no Playwright, no fs,
 * no imports, so `node --test tests/soak/evaluate.test.ts` runs it as is (`npm run soak:unit`).
 *
 * The rules, as decided:
 *   - heap (after GC): end <= warm baseline + max(10 %, 50 MB), and the least-squares slope over
 *     everything after the warm-up < 1 MB/min;
 *   - GPU cache, CPU tile cache and undo RAM inside the profile budget, with no steady climb;
 *   - frame p95 of the last 10 minutes within 10 % of the first 10 (charter S8);
 *   - 0 crashes (page crash / uncaught exception / a failed save or export);
 *   - every forced context loss recovered: the scene rebuilt and the pixel check passed.
 * "10 minutes" scales down in a short run: the comparison window is min(10 min, measured / 3).
 * The warm-up baseline is the mean of the first two samples after the warm-up (one sample is too
 * noisy - a GC can land between two edits), the end the mean of the last two. */

export type Phase = 'warmup' | 'measure';
export type BlockKind = 'atlas' | 'battlemap' | 'playmap';

/** One 30 s sample, as the harness records it. MB = 2^20 bytes. null = not available. */
export interface SoakRow {
  i: number;
  /** Minutes since the run started. */
  tMin: number;
  phase: Phase;
  block: BlockKind;
  /** Which occurrence of its block kind this is (1 = the first atlas block, ...). */
  blockRun: number;
  heapMb: number | null;
  heapAfterGc: boolean;
  heapLimitMb: number | null;
  uaMemoryMb: number | null;
  gpuMb: number | null;
  gpuBudgetMb: number | null;
  tileCacheMb: number | null;
  tiles: number | null;
  undoRamMb: number | null;
  undoRamCapMb: number | null;
  undoDiskMb: number | null;
  undoDiskCapMb: number | null;
  governorStep: number | null;
  governorMaxStep: number | null;
  contextLosses: number | null;
  rebuilds: number | null;
  /** Page rAF intervals over the whole 30 s window (everything that happened in it). */
  frameP50: number | null;
  frameP95: number | null;
  fps: number | null;
  /** The standard probe gesture (the same pan every sample): what S8 compares over time. */
  probeP95: number | null;
  probeP50: number | null;
  /** The scene's own CPU work per rendered frame, p95. */
  workP95: number | null;
  domNodes: number | null;
  /** Cumulative console errors so far. */
  consoleErrors: number;
  /** Actions driven in this window. */
  actions: number;
}

export interface SoakEvent {
  tMin: number;
  kind: 'block' | 'save' | 'export' | 'contextLoss' | 'floorSwitch' | 'undoBurst' | 'error' | 'crash' | 'note';
  ok: boolean;
  detail: string;
  ms?: number;
}

export interface ContextCheck {
  tMin: number;
  surface: string;
  recovered: boolean;
  rebuildMs: number | null;
  /** Share of pixels that differ by more than the tolerance between before and after. */
  diffFraction: number | null;
  pixelOk: boolean;
  detail: string;
}

export interface SoakRun {
  name: string;
  kind: 'editor' | 'playmap';
  project: string;
  startedAt: string;
  minutes: number;
  warmupMinutes: number;
  sampleSeconds: number;
  rows: SoakRow[];
  events: SoakEvent[];
  contextChecks: ContextCheck[];
  pageErrors: string[];
  consoleErrors: string[];
  crashed: boolean;
  env: Record<string, unknown>;
}

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  value: string;
  limit: string;
  detail?: string;
}

export interface Verdict {
  verdict: 'PASS' | 'FAIL';
  checks: Check[];
  /** The numbers behind the checks, for the report. */
  stats: {
    heapBaselineMb: number | null;
    heapEndMb: number | null;
    heapSlopeMbPerMin: number | null;
    frameFirstP95: number | null;
    frameLastP95: number | null;
    windowMinutes: number;
  };
}

export const RULES = {
  heapGrowthFraction: 0.1,
  heapGrowthMb: 50,
  heapSlopeMbPerMin: 1,
  frameP95Growth: 0.1,
  /** performance.now() is coarsened (100 µs) and a 240 Hz frame is 4.2 ms: below this absolute
   * difference two p95s are the same number. */
  frameP95FloorMs: 0.25,
  compareWindowMin: 10,
  /** Below this many measured minutes the heap is reported, never failed. */
  minHeapJudgeMin: 10,
  /** Fewer samples than this in either compared window: the frame check warns instead of failing. */
  minFrameSamples: 6,
  /** A climb is "steady" when the per-block peaks rise every time, by more than this in total. */
  climbMinMb: 16,
  climbMinFraction: 0.1,
};

// ------------------------------------------------------------------------------------ maths

/** Least-squares slope of y over x; null with fewer than 2 points or no spread in x. */
export function slope(points: Array<[number, number]>): number | null {
  const n = points.length;
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of points) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of points) {
    num += (x - mx) * (y - my);
    den += (x - mx) * (x - mx);
  }
  return den === 0 ? null : num / den;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const nums = (v: Array<number | null>) => v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
const f1 = (v: number | null, unit = '') => (v === null ? 'n/a' : `${Math.round(v * 10) / 10}${unit}`);
const f2 = (v: number | null, unit = '') => (v === null ? 'n/a' : `${Math.round(v * 100) / 100}${unit}`);

/** A steady climb: within each block kind, the peak of each occurrence (block run) rises every
 * time over at least 3 occurrences, and the total rise is > climbMinMb and > climbMinFraction.
 * Peaks, not samples: inside one block memory legitimately grows as the block paints. */
export function steadyClimb(rows: SoakRow[], pick: (r: SoakRow) => number | null): { climbing: boolean; detail: string } {
  const kinds = [...new Set(rows.map((r) => r.block))];
  const parts: string[] = [];
  let climbing = false;
  for (const kind of kinds) {
    const runs = new Map<number, number>();
    for (const r of rows) {
      if (r.block !== kind) continue;
      const v = pick(r);
      if (v === null || !Number.isFinite(v)) continue;
      runs.set(r.blockRun, Math.max(runs.get(r.blockRun) ?? -Infinity, v));
    }
    const peaks = [...runs.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    if (peaks.length < 3) {
      parts.push(`${kind}: ${peaks.map((p) => f1(p)).join(' -> ') || 'no data'} (needs 3 blocks to judge)`);
      continue;
    }
    const rising = peaks.every((p, i) => i === 0 || p > peaks[i - 1]);
    const rise = peaks[peaks.length - 1] - peaks[0];
    const kindClimbs = rising && rise > RULES.climbMinMb && rise > Math.abs(peaks[0]) * RULES.climbMinFraction;
    climbing ||= kindClimbs;
    parts.push(`${kind} block peaks ${peaks.map((p) => f1(p)).join(' -> ')} MB${kindClimbs ? ' (climbing)' : ''}`);
  }
  return { climbing, detail: parts.join('; ') };
}

/** Per block kind with >= 2 measured blocks: each block's floor (min after-GC heap) at the block's
 * mid time; baseline = first floor, end = last floor, slope = least squares over the floors.
 * Empty when the run has no alternating blocks (the play map: one long block). */
export function blockFloors(heap: Array<SoakRow & { heapMb: number }>): Array<{ kind: BlockKind; series: number[]; baseline: number; end: number; slope: number }> {
  const out: Array<{ kind: BlockKind; series: number[]; baseline: number; end: number; slope: number }> = [];
  const kinds = [...new Set(heap.map((r) => r.block))];
  for (const kind of kinds) {
    const byRun = new Map<number, Array<SoakRow & { heapMb: number }>>();
    for (const r of heap) if (r.block === kind) byRun.set(r.blockRun, [...(byRun.get(r.blockRun) ?? []), r]);
    if (byRun.size < 2) continue;
    const pts = [...byRun.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, rs]) => [(rs[0].tMin + rs[rs.length - 1].tMin) / 2, Math.min(...rs.map((r) => r.heapMb))] as [number, number]);
    out.push({ kind, series: pts.map((p) => p[1]), baseline: pts[0][1], end: pts[pts.length - 1][1], slope: slope(pts) ?? 0 });
  }
  return out;
}

// ------------------------------------------------------------------------------------ verdict

export function evaluate(run: SoakRun): Verdict {
  const checks: Check[] = [];
  const measured = run.rows.filter((r) => r.phase === 'measure');
  const measuredMin = measured.length ? measured[measured.length - 1].tMin - measured[0].tMin : 0;
  const windowMin = Math.max(run.sampleSeconds / 60, Math.min(RULES.compareWindowMin, measuredMin / 3));

  // ---- heap
  const heap = measured.filter((r) => r.heapMb !== null) as Array<SoakRow & { heapMb: number }>;
  let baseline = mean(heap.slice(0, 2).map((r) => r.heapMb));
  let end = mean(heap.slice(-2).map((r) => r.heapMb));
  let heapSlope = slope(heap.map((r) => [r.tMin, r.heapMb]));
  let heapBasis = 'first two vs last two samples';
  // Alternating blocks (the editor run): within a block the working set grows by design (undo,
  // tile copies - budgeted on their own) and is freed at the switch, so "first sample vs last
  // sample" compares a block's start with another block's full end (lead, 2026-11-29: that read a
  // flat run as +64 MB). Like-for-like instead: each block's FLOOR (its lowest after-GC sample),
  // per block kind - the last block vs the first, and the slope over the floors. Same limits.
  const floors = blockFloors(heap);
  if (floors.length) {
    const worst = floors.reduce((a, b) => (b.end - b.baseline > a.end - a.baseline ? b : a));
    baseline = worst.baseline;
    end = worst.end;
    heapSlope = Math.max(...floors.map((f) => f.slope));
    heapBasis = `block floors (lowest after-GC sample per block), per kind: ${floors.map((f) => `${f.kind} ${f.series.map((v) => f1(v)).join(' -> ')} MB`).join('; ')}`;
  }
  if (heap.length < 3 || baseline === null || end === null) {
    checks.push({ id: 'heap-end', label: 'Heap at the end vs the warm baseline', status: 'skip', value: `${heap.length} samples`, limit: '>= 3 samples after the warm-up' });
    checks.push({ id: 'heap-slope', label: 'Heap slope (least squares)', status: 'skip', value: 'n/a', limit: `< ${RULES.heapSlopeMbPerMin} MB/min` });
  } else {
    const allowance = Math.max(baseline * RULES.heapGrowthFraction, RULES.heapGrowthMb);
    const gcNote = heap.every((r) => r.heapAfterGc) ? 'after GC' : 'NOT after GC (gc() not exposed) - noisier';
    // A slope over a couple of minutes is the app loading its catalogues, not a leak: a short run
    // (the harness check) reports the heap but cannot fail on it.
    const short = measuredMin < RULES.minHeapJudgeMin;
    const judge = (ok: boolean): CheckStatus => (ok ? 'pass' : short ? 'warn' : 'fail');
    const note = `${short ? `${gcNote}; run too short to judge (needs >= ${RULES.minHeapJudgeMin} min after the warm-up)` : gcNote}; ${heapBasis}`;
    checks.push({
      id: 'heap-end',
      label: 'Heap at the end vs the warm baseline',
      status: judge(end <= baseline + allowance),
      value: `${f1(end)} MB (baseline ${f1(baseline)} MB, ${end >= baseline ? '+' : ''}${f1(end - baseline)} MB)`,
      limit: `<= baseline + ${f1(allowance)} MB (max of 10 % / 50 MB)`,
      detail: note,
    });
    checks.push({
      id: 'heap-slope',
      label: 'Heap slope (least squares)',
      status: judge(heapSlope !== null && heapSlope < RULES.heapSlopeMbPerMin),
      value: `${f2(heapSlope)} MB/min over ${f1(measuredMin)} min`,
      limit: `< ${RULES.heapSlopeMbPerMin} MB/min`,
      detail: note,
    });
  }

  // ---- budgets + climbs
  const budget = (id: string, label: string, pick: (r: SoakRow) => number | null, cap: (r: SoakRow) => number | null, climbIsFail: boolean) => {
    const vals = measured.map((r) => [pick(r), cap(r)] as const).filter(([v]) => v !== null) as Array<readonly [number, number | null]>;
    if (!vals.length) {
      checks.push({ id, label, status: 'skip', value: 'not reported', limit: 'inside the profile budget' });
      return;
    }
    const peak = Math.max(...vals.map(([v]) => v));
    const caps = nums(vals.map(([, c]) => c));
    const capMb = caps.length ? Math.min(...caps) : null;
    const over = vals.filter(([v, c]) => c !== null && v > c).length;
    const climb = steadyClimb(measured, pick);
    const status: CheckStatus = over ? 'fail' : climb.climbing ? (climbIsFail ? 'fail' : 'warn') : 'pass';
    checks.push({
      id,
      label,
      status,
      value: `peak ${f1(peak)} MB${capMb !== null ? ` of ${f1(capMb)} MB` : ''}${over ? `, over budget in ${over} samples` : ''}`,
      limit: capMb !== null ? `<= ${f1(capMb)} MB, no steady climb` : 'no steady climb',
      detail: climb.detail,
    });
  };
  budget('gpu', 'GPU cache (scene accounting)', (r) => r.gpuMb, (r) => r.gpuBudgetMb, true);
  budget('tiles', 'CPU tile cache', (r) => r.tileCacheMb, () => null, true);
  // Undo RAM grows by design until its cap, then spills: inside the cap is the rule; a climb is
  // reported, not failed.
  budget('undo', 'Undo RAM', (r) => r.undoRamMb, (r) => r.undoRamCapMb, false);
  const disk = nums(measured.map((r) => r.undoDiskMb));
  const diskCap = nums(measured.map((r) => r.undoDiskCapMb));
  if (disk.length) {
    const peak = Math.max(...disk);
    const cap = diskCap.length ? Math.min(...diskCap) : null;
    checks.push({ id: 'undo-disk', label: 'Undo spilled to disk', status: cap !== null && peak > cap ? 'fail' : 'pass', value: `peak ${f1(peak)} MB`, limit: cap !== null ? `<= ${f1(cap)} MB` : 'n/a' });
  }

  // ---- frames (S8). Like with like: per block kind (an atlas probe is not a battlemap probe),
  // the first block of that kind vs its last; a kind seen in one block only compares the first
  // and last `windowMin` minutes of it.
  const probe = (r: SoakRow) => r.probeP95 ?? r.frameP95;
  const kinds = [...new Set(measured.map((r) => r.block))];
  let firstP95: number | null = null;
  let lastP95: number | null = null;
  let worst = -Infinity;
  for (const kind of kinds) {
    const rk = measured.filter((r) => r.block === kind);
    const runs = [...new Set(rk.map((r) => r.blockRun))].sort((a, b) => a - b);
    let first: number[];
    let last: number[];
    let what: string;
    if (runs.length >= 2) {
      first = nums(rk.filter((r) => r.blockRun === runs[0]).map(probe));
      last = nums(rk.filter((r) => r.blockRun === runs[runs.length - 1]).map(probe));
      what = `${kind}: block ${runs[runs.length - 1]} vs block ${runs[0]}`;
    } else {
      const k0 = rk[0]?.tMin ?? 0;
      const k1 = rk[rk.length - 1]?.tMin ?? 0;
      first = nums(rk.filter((r) => r.tMin <= k0 + windowMin).map(probe));
      last = nums(rk.filter((r) => r.tMin >= k1 - windowMin).map(probe));
      what = `${kind}: last ${f1(windowMin)} min vs first ${f1(windowMin)} min`;
    }
    const a = median(first);
    const b = median(last);
    const id = kinds.length > 1 ? `frames-${kind}` : 'frames';
    if (a === null || b === null || rk.length < 3) {
      checks.push({ id, label: `Frame p95 (probe), ${what}`, status: 'skip', value: 'n/a', limit: 'within 10 %' });
      continue;
    }
    const ratio = b / a;
    if (ratio > worst) {
      worst = ratio;
      firstP95 = a;
      lastP95 = b;
    }
    const ok = b <= a * (1 + RULES.frameP95Growth) || b - a <= RULES.frameP95FloorMs;
    // rAF intervals are whole vsyncs (4.2 ms steps at 240 Hz): a median of two or three samples
    // flips between steps. A short run reports the comparison; it takes enough samples to fail.
    const few = Math.min(first.length, last.length) < RULES.minFrameSamples;
    checks.push({
      id,
      label: `Frame p95 (probe), ${what}`,
      status: ok ? 'pass' : few ? 'warn' : 'fail',
      value: `${f2(b)} ms vs ${f2(a)} ms (${b >= a ? '+' : ''}${f1((ratio - 1) * 100)} %)`,
      limit: `<= +10 % (or +${RULES.frameP95FloorMs} ms)`,
      detail: `median of the per-sample probe p95s (${first.length} / ${last.length} samples)${few && !ok ? `; too few samples to fail (needs ${RULES.minFrameSamples} per window)` : ''}`,
    });
  }

  // ---- crashes
  const failedActions = run.events.filter((e) => !e.ok && (e.kind === 'save' || e.kind === 'export' || e.kind === 'crash' || e.kind === 'error'));
  const crashCount = (run.crashed ? 1 : 0) + run.pageErrors.length + failedActions.length;
  checks.push({
    id: 'crashes',
    label: 'Crashes, uncaught errors, failed saves / exports',
    status: crashCount ? 'fail' : 'pass',
    value: String(crashCount),
    limit: '0',
    detail: [run.crashed ? 'the page crashed' : '', ...run.pageErrors.slice(0, 5), ...failedActions.slice(0, 5).map((e) => `${e.kind}: ${e.detail}`)].filter(Boolean).join(' | ') || undefined,
  });
  checks.push({
    id: 'console',
    label: 'Console errors',
    status: run.consoleErrors.length ? 'warn' : 'pass',
    value: String(run.consoleErrors.length),
    limit: '0 (reported, not a gate)',
    detail: run.consoleErrors.slice(0, 5).join(' | ') || undefined,
  });

  // ---- context losses
  const cc = run.contextChecks;
  const bad = cc.filter((c) => !c.recovered || !c.pixelOk);
  const lastRow = run.rows[run.rows.length - 1];
  const counterMismatch = lastRow && lastRow.contextLosses !== null && lastRow.rebuilds !== null && lastRow.contextLosses !== lastRow.rebuilds;
  checks.push({
    id: 'context',
    label: 'Forced context losses recovered (rebuilt + pixel check)',
    status: !cc.length ? 'skip' : bad.length || counterMismatch ? 'fail' : 'pass',
    value: `${cc.length - bad.length} / ${cc.length}`,
    limit: 'all',
    detail: [
      ...bad.map((c) => `${f1(c.tMin)} min: ${c.detail}`),
      counterMismatch ? `governor: ${lastRow.contextLosses} losses but ${lastRow.rebuilds} rebuilds` : '',
      cc.length ? `rebuild ${f1(median(nums(cc.map((c) => c.rebuildMs))))} ms median` : '',
    ]
      .filter(Boolean)
      .join(' | ') || undefined,
  });

  const verdict = checks.some((c) => c.status === 'fail') ? 'FAIL' : 'PASS';
  return { verdict, checks, stats: { heapBaselineMb: baseline, heapEndMb: end, heapSlopeMbPerMin: heapSlope, frameFirstP95: firstP95, frameLastP95: lastP95, windowMinutes: windowMin } };
}
