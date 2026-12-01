import { describe, expect, it } from 'vitest';
import { MemoryGovernor, RELAX_AFTER_MS, RESTORE_HOLD_MS, SLOW_FOR_MS, STEP_EFFECTS, type GovernorSample } from './MemoryGovernor';

const MB = 1024 * 1024;
const base: GovernorSample = { now: 0, gpuBytes: 100 * MB, gpuBudget: 768 * MB, frameMs: 8, interacting: false, heapUsed: 200 * MB, heapLimit: 4000 * MB };

describe('MemoryGovernor', () => {
  it('stays at step 0 when everything is in budget', () => {
    const g = new MemoryGovernor();
    expect(g.sample(base)).toBeNull();
    expect(g.step).toBe(0);
  });

  it('step 1 when the GPU cache passes 90% of its budget, back to 0 only after the relax delay', () => {
    const g = new MemoryGovernor();
    expect(g.sample({ ...base, gpuBytes: 700 * MB })?.step).toBe(1);
    expect(g.sample({ ...base, now: 100 })).toBeNull(); // cleared, but not long enough
    expect(g.step).toBe(1);
    expect(g.sample({ ...base, now: 100 + RELAX_AFTER_MS })?.step).toBe(0);
  });

  it('step 2 only after frames are slow for 2 s WHILE interacting, and ends with the interaction', () => {
    const g = new MemoryGovernor();
    for (let t = 0; t < SLOW_FOR_MS; t += 100) expect(g.sample({ ...base, now: t, frameMs: 30, interacting: true })).toBeNull();
    expect(g.sample({ ...base, now: SLOW_FOR_MS, frameMs: 30, interacting: true })?.step).toBe(2);
    // Stop interacting: quality comes straight back.
    expect(g.sample({ ...base, now: SLOW_FOR_MS + 16, interacting: false })?.step).toBe(0);
  });

  it('slow frames while idle never trigger performance mode', () => {
    const g = new MemoryGovernor();
    for (let t = 0; t <= SLOW_FOR_MS * 2; t += 100) g.sample({ ...base, now: t, frameMs: 40, interacting: false });
    expect(g.step).toBe(0);
  });

  it('one fast frame resets the slow timer', () => {
    const g = new MemoryGovernor();
    g.sample({ ...base, now: 0, frameMs: 30, interacting: true });
    g.sample({ ...base, now: 1500, frameMs: 5, interacting: true });
    g.sample({ ...base, now: 1600, frameMs: 30, interacting: true });
    expect(g.sample({ ...base, now: 2100, frameMs: 30, interacting: true })).toBeNull();
    expect(g.step).toBe(0);
  });

  it('step 3 on heap pressure or an allocation failure, and it outranks step 1', () => {
    const g = new MemoryGovernor();
    expect(g.sample({ ...base, gpuBytes: 760 * MB, heapUsed: 3100 * MB })?.step).toBe(3);
    const h = new MemoryGovernor();
    expect(h.reportAllocationFailure(0)?.step).toBe(3);
    expect(h.sample({ ...base, now: 10 })).toBeNull();
    expect(h.step).toBe(3);
  });

  it('missing heap numbers (non-Chrome) are not treated as pressure', () => {
    const g = new MemoryGovernor();
    expect(g.sample({ ...base, heapUsed: null, heapLimit: null })).toBeNull();
  });

  it('context loss is step 4 until rebuilt; samples are ignored meanwhile; counts are kept', () => {
    const g = new MemoryGovernor();
    const seen: number[] = [];
    g.subscribe((c) => seen.push(c.step));
    expect(g.contextLost().step).toBe(4);
    expect(g.sample({ ...base, gpuBytes: 760 * MB })).toBeNull();
    expect(g.step).toBe(4);
    expect(g.rebuilt().step).toBe(0);
    expect(seen).toEqual([4, 0]);
    expect(g.stats).toEqual({ contextLosses: 1, rebuilds: 1, maxStep: 4 });
  });
});

describe('MemoryGovernor.restore (Plan/11 §3.8 "Restore quality")', () => {
  const slowDrag = (g: MemoryGovernor, from: number) => {
    for (let t = from; t <= from + SLOW_FOR_MS; t += 100) g.sample({ ...base, now: t, frameMs: 30, interacting: true });
  };

  it('goes back to step 0 at once and keeps performance mode away for the hold', () => {
    const g = new MemoryGovernor();
    slowDrag(g, 0);
    expect(g.step).toBe(2);
    const c = g.restore(SLOW_FOR_MS + 10);
    expect(c).toEqual({ step: 0, previous: 2, reason: 'Quality restored' });
    expect(g.holding(SLOW_FOR_MS + 20)).toBe(true);
    // Still slow, still dragging - held off.
    slowDrag(g, SLOW_FOR_MS + 20);
    expect(g.step).toBe(0);
    // A full GPU cache (step 1) is held off too.
    expect(g.sample({ ...base, now: SLOW_FOR_MS * 3, gpuBytes: 760 * MB })).toBeNull();
    // After the hold the governor judges again.
    const after = SLOW_FOR_MS + 10 + RESTORE_HOLD_MS;
    expect(g.holding(after)).toBe(false);
    slowDrag(g, after);
    expect(g.step).toBe(2);
  });

  it('never holds off the crash guard: a full heap steps straight back to 3', () => {
    const g = new MemoryGovernor();
    expect(g.sample({ ...base, heapUsed: 3500 * MB })?.step).toBe(3);
    expect(g.restore(10)?.step).toBe(0);
    expect(g.sample({ ...base, now: 20, heapUsed: 3500 * MB })?.step).toBe(3);
  });

  it('clears a failed allocation, so step 3 from it ends on restore', () => {
    const g = new MemoryGovernor();
    g.reportAllocationFailure(0);
    expect(g.restore(100)?.step).toBe(0);
    expect(g.sample({ ...base, now: 200 })).toBeNull();
    expect(g.step).toBe(0);
  });

  it('does nothing while the context is lost, and reports no change at step 0', () => {
    const g = new MemoryGovernor();
    expect(g.restore(0)).toBeNull();
    g.contextLost();
    expect(g.restore(10)).toBeNull();
    expect(g.step).toBe(4);
  });

  it('says what every step does', () => {
    for (const step of [0, 1, 2, 3, 4] as const) expect(STEP_EFFECTS[step].length).toBeGreaterThan(10);
  });
});
