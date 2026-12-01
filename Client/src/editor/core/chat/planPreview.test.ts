import { describe, expect, it } from 'vitest';
import type { MapChatPlan } from '../../../components/editor/chat/mapChatProtocol';
import type { BatchResult, CommandCall } from '../automation/registry';
import { PlanPreview, planSeed, type PlanRunner } from './planPreview';

/** A map that is a list of applied commands, and a history stack over it (one entry per batch
 * that changed something), like registry.runBatch + History. Commands:
 *   'fail' throws; 'noop' changes nothing; 'gate' waits for `release()`; 'barrier' closes the
 *   step so far (an entry of its own); anything else appends "name:args" to the map. */
class FakeRunner implements PlanRunner {
  map: string[] = [];
  entries: Array<{ label: string; items: string[] }> = [];
  cursor = 0;
  labels: string[] = [];
  snapshots: string[] = [];
  runs = 0;
  private gate: (() => void) | null = null;
  gateReached: Promise<void> = Promise.resolve();
  private reached: (() => void) | null = null;

  armGate(): void {
    this.gateReached = new Promise((r) => (this.reached = r));
  }
  release(): void {
    this.gate?.();
  }

  record(label: string, items: string[]) {
    this.entries.splice(this.cursor);
    this.entries.push({ label, items });
    this.cursor = this.entries.length;
  }

  async run(calls: CommandCall[], opts: { label: string; signal?: AbortSignal }): Promise<BatchResult> {
    this.runs++;
    let open: string[] = [];
    let steps = 0;
    const rollback = () => {
      this.map.splice(this.map.length - open.length);
      open = [];
    };
    for (let i = 0; i < calls.length; i++) {
      if (opts.signal?.aborted) {
        rollback();
        return { ok: false, results: [], failedIndex: i, error: 'Stopped', stopped: true, rolledBack: true, steps };
      }
      const c = calls[i];
      if (c.name === 'fail') {
        rollback();
        return { ok: false, results: [], failedIndex: i, error: 'fail: nope', rolledBack: true, steps };
      }
      if (c.name === 'noop') continue;
      if (c.name === 'barrier') {
        if (open.length) {
          this.record(opts.label, open);
          steps++;
        }
        open = [];
        continue;
      }
      if (c.name === 'gate') {
        this.reached?.();
        await new Promise<void>((r) => (this.gate = r));
        continue;
      }
      const item = `${c.name}:${JSON.stringify(c.args ?? {})}`;
      this.map.push(item);
      open.push(item);
    }
    if (open.length) {
      this.record(opts.label, open);
      steps++;
    }
    this.labels.push(opts.label);
    return { ok: true, results: [], steps };
  }
  async undo() {
    if (!this.cursor) return false;
    const e = this.entries[--this.cursor];
    this.map.splice(this.map.length - e.items.length);
    return true;
  }
  async discardRedo() {
    return this.entries.splice(this.cursor).length;
  }
  async idle() {}
  async mergeLast(n: number, label: string) {
    const merged = this.entries.splice(this.cursor - n, n);
    this.entries.push({ label, items: merged.flatMap((e) => e.items) });
    this.cursor = this.entries.length;
  }
  async snapshot(name: string) {
    this.snapshots.push(name);
  }
  takesSeed(name: string) {
    return name === 'land' || name === 'landmass.generate';
  }
  historyCursor() {
    return this.cursor;
  }
}

const cmd = (name: string, args?: Record<string, unknown>) => ({ name, ...(args ? { args } : {}) });

function plan(...steps: Array<Array<{ name: string; args?: Record<string, unknown> }>>): MapChatPlan {
  return { planId: 'p1', title: 'Islands', steps: steps.map((commands, i) => ({ label: `S${i + 1}`, commands })) };
}

const names = (r: FakeRunner) => r.map.map((m) => m.split(':')[0]);

describe('PlanPreview', () => {
  it('start applies every ticked step as its own history entry, labelled per step', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b'), cmd('c')], [cmd('d')]), r);
    const seen: string[] = [];
    p.subscribe(() => seen.push(p.status));
    expect(p.status).toBe('ready');
    await p.start();
    expect(p.status).toBe('previewing');
    expect(names(r)).toEqual(['a', 'b', 'c', 'd']);
    expect(r.entries.map((e) => e.label)).toEqual(['Map chat: Islands · S1', 'Map chat: Islands · S2', 'Map chat: Islands · S3']);
    expect(p.steps().map((s) => s.state)).toEqual(['done', 'done', 'done']);
    expect(p.appliedEntries).toBe(3);
    expect(seen).toContain('applying');
    expect(r.snapshots).toEqual([]);
  });

  it('a plan of more than 5 steps takes a safety snapshot first', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan(...['a', 'b', 'c', 'd', 'e', 'f'].map((n) => [cmd(n)])), r);
    await p.start();
    expect(r.snapshots).toEqual(['Before map chat: Islands']);
  });

  it('untick rewinds to just before that step and replays the ticked steps after it', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b')], [cmd('c')], [cmd('d')]), r);
    await p.start();
    r.runs = 0;
    await p.setTicked(1, false);
    expect(names(r)).toEqual(['a', 'c', 'd']);
    expect(r.runs).toBe(2); // c and d re-run, a untouched
    expect(r.entries).toHaveLength(3);
    expect(p.steps()[1].state).toBe('unticked');
    await p.setTicked(1, true);
    expect(names(r)).toEqual(['a', 'b', 'c', 'd']);
    // Unticking the last step re-runs nothing.
    r.runs = 0;
    await p.setTicked(3, false);
    expect(names(r)).toEqual(['a', 'b', 'c']);
    expect(r.runs).toBe(0);
    expect(r.cursor).toBe(r.entries.length);
  });

  it('a step that records nothing counts as applied but undoes nothing on rewind', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('noop')], [cmd('c')]), r);
    await p.start();
    expect(p.appliedEntries).toBe(2);
    expect(p.appliedSteps()).toEqual([0, 1, 2]);
    await p.setTicked(1, false);
    expect(names(r)).toEqual(['a', 'c']);
    expect(r.entries).toHaveLength(2);
  });

  it('setArgs re-runs that step and the ones after it with the new arguments', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b', { n: 1 })], [cmd('c')]), r);
    await p.start();
    await p.setArgs(1, 0, { n: 2 });
    expect(r.map).toEqual(['a:{}', 'b:{"n":2}', 'c:{}']);
    await expect(p.setArgs(1, 5, {})).rejects.toThrow(/no command/);
  });

  it('pins a seed on unseeded random commands, and re-roll picks a new deterministic one', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('landmass.generate', { pattern: 'island' })], [cmd('forest')]), r);
    const first = p.steps()[0].commands[0].args!.seed;
    expect(first).toBe(planSeed('p1', 0, 0, 0));
    expect(p.steps()[0].rerollable).toBe(true);
    expect(p.steps()[1].rerollable).toBe(false);
    await p.start();
    await p.reroll(0);
    const second = p.steps()[0].commands[0].args!.seed;
    expect(second).toBe(planSeed('p1', 0, 0, 1));
    expect(second).not.toBe(first);
    expect(r.map[0]).toContain(`"seed":${second}`);
    expect(names(r)).toEqual(['landmass.generate', 'forest']);
    expect(p.dependentsOf(0)).toEqual([1]);
    // Same plan, same seeds - on any machine.
    expect(new PlanPreview(plan([cmd('landmass.generate')]), r).steps()[0].commands[0].args!.seed).toBe(first);
    // A command with a seed in its args is re-rollable without the runner's hint.
    expect(new PlanPreview(plan([cmd('thing', { seed: 3 })]), { ...r, takesSeed: undefined } as unknown as PlanRunner).steps()[0].rerollable).toBe(true);
  });

  it('keepUpTo drops everything after the step', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b')], [cmd('c')], [cmd('d')]), r);
    await p.start();
    await p.keepUpTo(1);
    expect(names(r)).toEqual(['a', 'b']);
    expect(p.steps().map((s) => s.ticked)).toEqual([true, true, false, false]);
    expect(p.dependentsOf(0)).toEqual([1]);
  });

  it('keep merges into ONE step "Map chat: <title>", or leaves them separate', async () => {
    const r = new FakeRunner();
    r.record('before', ['x']);
    r.map.push('x');
    const p = new PlanPreview(plan([cmd('a')], [cmd('b')], [cmd('c')]), r);
    await p.start();
    await p.setTicked(1, false);
    await p.keep();
    expect(p.status).toBe('kept');
    expect(r.entries.map((e) => e.label)).toEqual(['before', 'Map chat: Islands']);
    await expect(p.setTicked(0, false)).rejects.toThrow(/already kept/);

    const r2 = new FakeRunner();
    const p2 = new PlanPreview(plan([cmd('a')], [cmd('b')]), r2);
    await p2.start();
    await p2.keep({ separate: true });
    expect(r2.entries.map((e) => e.label)).toEqual(['Map chat: Islands · S1', 'Map chat: Islands · S2']);
  });

  it('discard undoes every applied step and leaves nothing redoable', async () => {
    const r = new FakeRunner();
    r.record('before', ['x']);
    r.map.push('x');
    const p = new PlanPreview(plan([cmd('a')], [cmd('b')]), r);
    await p.start();
    await p.discard();
    expect(p.status).toBe('discarded');
    expect(r.map).toEqual(['x']);
    expect(r.entries.map((e) => e.label)).toEqual(['before']);
  });

  it('a failed step stops the run (W22); skip continues, retry re-runs it', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b'), cmd('fail')], [cmd('c')]), r);
    await p.start();
    expect(p.status).toBe('failed');
    expect(p.failedStep).toBe(1);
    expect(p.error).toMatch(/nope/);
    expect(p.steps().map((s) => s.state)).toEqual(['done', 'failed', 'pending']);
    expect(names(r)).toEqual(['a']);
    await p.retry();
    expect(p.status).toBe('failed');
    expect(names(r)).toEqual(['a']);
    await p.setArgs(1, 1, {}); // still 'fail' - fixing it means editing the command
    await p.skipFailed();
    expect(p.status).toBe('previewing');
    expect(p.steps().map((s) => s.state)).toEqual(['done', 'skipped', 'done']);
    expect(names(r)).toEqual(['a', 'c']);
  });

  it('a barrier inside a failing step leaves nothing behind', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b'), cmd('barrier'), cmd('fail')]), r);
    await p.start();
    expect(p.status).toBe('failed');
    expect(names(r)).toEqual(['a']);
    expect(r.entries).toHaveLength(1);
    expect(r.cursor).toBe(1);
  });

  it('stop aborts the replay: the running step rolls back, earlier steps stay', async () => {
    const r = new FakeRunner();
    r.armGate();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b'), cmd('gate'), cmd('b2')], [cmd('c')]), r);
    const started = p.start();
    await r.gateReached;
    p.stop();
    r.release();
    await started;
    expect(p.status).toBe('stopped');
    expect(names(r)).toEqual(['a']);
    expect(p.steps().map((s) => s.state)).toEqual(['done', 'pending', 'pending']);
    // Retry continues from where it stopped.
    r.armGate();
    const again = p.retry();
    await r.gateReached;
    r.release();
    await again;
    expect(p.status).toBe('previewing');
    expect(names(r)).toEqual(['a', 'b', 'b2', 'c']);
  });

  it('operations are serialized: a change during a run waits for it', async () => {
    const r = new FakeRunner();
    r.armGate();
    const p = new PlanPreview(plan([cmd('a')], [cmd('gate'), cmd('b')], [cmd('c')]), r);
    const started = p.start();
    const untick = p.setTicked(2, false);
    await r.gateReached;
    r.release();
    await Promise.all([started, untick]);
    expect(names(r)).toEqual(['a', 'b']);
    expect(p.status).toBe('previewing');
  });

  it('refuses to rewind when the map was changed outside the preview', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b')]), r);
    await p.start();
    r.record('DM edit', ['y']);
    r.map.push('y');
    await expect(p.setTicked(0, false)).rejects.toThrow(/changed outside/);
    expect(names(r)).toEqual(['a', 'b', 'y']);
    await p.keep();
    // Not merged: the newest entries are not the preview's.
    expect(r.entries.map((e) => e.label)).toEqual(['Map chat: Islands · S1', 'Map chat: Islands · S2', 'DM edit']);
  });

  it('ticks before start only change the plan', async () => {
    const r = new FakeRunner();
    const p = new PlanPreview(plan([cmd('a')], [cmd('b')]), r);
    await p.setTicked(0, false);
    expect(r.runs).toBe(0);
    await p.start();
    expect(names(r)).toEqual(['b']);
  });
});
