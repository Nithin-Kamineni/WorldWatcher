/** The map chat's plan preview (Plan/11 §5.4, §5.5, §5.5b - D20): a plan applied step by step,
 * each ticked step its OWN history entry ("Map chat: <title> · <step>"), so any step can be taken
 * back locally - no model call, no tokens.
 *
 * The preview = the base state + the ticked steps, in order. A change at step i (untick, new
 * arguments, re-roll, "keep up to here") REWINDS: it undoes every applied step from i on (newest
 * first, each by exactly the number of history entries it recorded), drops the redo branch, and
 * REPLAYS the ticked steps from i. Every command is deterministic (integer-hash noise, fixed
 * seeds), so a replay lands the same bytes. Keep folds the applied entries into one step
 * (`mergeLast`) or leaves them separate; Discard undoes them all.
 *
 * Operations are serialized (one queue), so a click during a replay waits for it. `stop()` aborts
 * the replay in flight: `runBatch` lets the running command finish, rolls that step back, and the
 * earlier steps stay applied (status 'stopped').
 *
 * Pure: no React, no DOM. The editor side comes in through a `PlanRunner`;
 * `registryPlanRunner` builds the real one. */
import type { MapChatPlan, PlanCommand } from '../../../components/editor/chat/mapChatProtocol';
import type { Editor } from '../Editor';
import type { AutomationHost, BatchResult, CommandCall, CommandRegistry } from '../automation/registry';

export interface PlanRunner {
  /** Runs via `registry.runBatch(host, calls, { label, source: 'chat', signal })`. */
  run(calls: CommandCall[], opts: { label: string; signal?: AbortSignal }): Promise<BatchResult>;
  undo(): Promise<boolean>;
  discardRedo(): Promise<number>;
  idle(): Promise<void>;
  mergeLast(n: number, label: string): Promise<void>;
  /** Optional automatic safety snapshot before a plan of more than 5 steps. */
  snapshot?(name: string): Promise<void>;
  /** Optional: whether a command takes a `seed` argument (re-roll eligibility). Without it, a
   * command is re-rollable only when its args already carry a seed. */
  takesSeed?(name: string): boolean;
  /** Optional: the history cursor, so the preview can tell when the map was changed outside it
   * (then it refuses to rewind rather than undo the DM's own work). */
  historyCursor?(): number;
}

export type StepRunState = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'unticked';

export interface StepView {
  index: number;
  label: string;
  commands: PlanCommand[];
  ticked: boolean;
  state: StepRunState;
  ms?: number;
  error?: string;
  rerollable: boolean;
  /** Plan 12 S1: what the step changes ("territories (new layer)"); '' = nothing on the map. */
  effects?: string;
  /** Plan 12 S1: the step writes something the DM did not ask for (it started unticked). */
  scopeWarning?: string;
  /** Plan 12 S1: why the step can't be ticked right now (Protect land, a locked layer). */
  blocked?: string;
}

/** Plan 12 S1 (planScope.ts `createPlanGuard`): what each step writes, whether that is in the DM's
 * request, and whether it is allowed at all. `effects` / `warning` are read when the card renders;
 * the INITIAL ticks are decided once, at construction: a warned or blocked step starts unticked.
 * `blocked` is also read live - a blocked step can't be ticked (the runner refuses it too). */
export interface PlanGuard {
  effects?(commands: PlanCommand[]): string;
  /** The sum over several steps (the card header: what the ticked steps change together). */
  planEffects?(steps: PlanCommand[][]): string;
  warning?(commands: PlanCommand[]): string | null;
  blocked?(commands: PlanCommand[]): string | null;
}

export type PreviewStatus = 'ready' | 'applying' | 'previewing' | 'failed' | 'kept' | 'discarded' | 'stopped';

/** Plans with more steps than this get an automatic snapshot first (§5.4). */
export const SNAPSHOT_OVER_STEPS = 5;

/** Commands that pick a RANDOM seed when none is given: the preview pins one so a replay is exact. */
const RANDOM_WHEN_UNSEEDED: ReadonlySet<string> = new Set(['landmass.generate']);

/** FNV-1a over a string, then a murmur finaliser - a 31-bit seed (fits every seed schema). */
export function planSeed(planId: string, step: number, command: number, count: number): number {
  let h = 0x811c9dc5;
  const s = `${planId}|${step}|${command}|${count}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) & 0x7fffffff;
}

export const stepHistoryLabel = (title: string, step: string): string => `Map chat: ${title} · ${step}`;
export const planHistoryLabel = (title: string): string => `Map chat: ${title}`;

interface StepState {
  label: string;
  commands: PlanCommand[];
  ticked: boolean;
  state: StepRunState;
  ms?: number;
  error?: string;
  rerolls: number;
}

interface Applied {
  index: number;
  /** History entries this step recorded (0 for a step that changed nothing). */
  entries: number;
}

const cloneCommands = (cmds: PlanCommand[]): PlanCommand[] => cmds.map((c) => ({ name: c.name, ...(c.args ? { args: structuredClone(c.args) } : {}) }));

export class PlanPreview {
  readonly plan: MapChatPlan;
  status: PreviewStatus = 'ready';
  version = 0;
  error?: string;
  failedStep?: number;

  private readonly runner: PlanRunner;
  private readonly state: StepState[];
  private readonly applied: Applied[] = [];
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private controller: AbortController | null = null;
  /** History cursor before the first step (when the runner reports it). */
  private baseCursor: number | null = null;

  private readonly guard: PlanGuard | null;

  constructor(plan: MapChatPlan, runner: PlanRunner, opts: { guard?: PlanGuard | null } = {}) {
    this.plan = plan;
    this.runner = runner;
    this.guard = opts.guard ?? null;
    this.state = plan.steps.map((s, i) => {
      const commands = cloneCommands(s.commands).map((c, j) => (RANDOM_WHEN_UNSEEDED.has(c.name) && (c.args?.seed === undefined || c.args?.seed === null) ? { ...c, args: { ...c.args, seed: planSeed(plan.planId, i, j, 0) } } : c));
      return { label: s.label, commands, ticked: !this.guardSays(commands, 'blocked') && !this.guardSays(commands, 'warning'), state: 'pending' as StepRunState, rerolls: 0 };
    });
  }

  private guardSays(commands: PlanCommand[], what: 'warning' | 'blocked'): string | null {
    try {
      return this.guard?.[what]?.(commands) ?? null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------- reading

  steps(): StepView[] {
    return this.state.map((s, index) => {
      let effects: string | undefined;
      try {
        effects = this.guard?.effects?.(s.commands);
      } catch {
        effects = undefined;
      }
      const scopeWarning = this.guardSays(s.commands, 'warning');
      const blocked = this.guardSays(s.commands, 'blocked');
      return {
        index,
        label: s.label,
        commands: s.commands,
        ticked: s.ticked,
        state: s.ticked ? s.state : s.state === 'skipped' ? 'skipped' : 'unticked',
        ...(s.ms !== undefined ? { ms: s.ms } : {}),
        ...(s.error ? { error: s.error } : {}),
        rerollable: this.rerollable(s),
        ...(effects !== undefined ? { effects } : {}),
        ...(scopeWarning ? { scopeWarning } : {}),
        ...(blocked ? { blocked } : {}),
      };
    });
  }

  /** What the ticked steps change together ("land, territories (new layer)"); undefined without
   * a guard (Plan 12 S1). */
  effectsSummary(): string | undefined {
    try {
      return this.guard?.planEffects?.(this.state.filter((s) => s.ticked).map((s) => s.commands));
    } catch {
      return undefined;
    }
  }

  /** Why step i can't be ticked right now, or null (Plan 12 S1). */
  blockedReason(i: number): string | null {
    const s = this.state[i];
    return s ? this.guardSays(s.commands, 'blocked') : null;
  }

  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Ticked steps after `i` that a change to step i would re-run ("Steps 3-9 use this land"). */
  dependentsOf(i: number): number[] {
    const out: number[] = [];
    for (let j = i + 1; j < this.state.length; j++) if (this.state[j].ticked) out.push(j);
    return out;
  }

  /** The indexes of the steps applied right now, in order (what Keep would keep). */
  appliedSteps(): number[] {
    return this.applied.map((a) => a.index);
  }

  /** History entries the preview holds right now. */
  get appliedEntries(): number {
    return this.applied.reduce((s, a) => s + a.entries, 0);
  }

  // ---------------------------------------------------------------------------- actions

  /** Apply every ticked step (each its own history entry). */
  start(): Promise<void> {
    return this.enqueue(async () => {
      if (this.status !== 'ready') return;
      if (this.state.filter((s) => s.ticked).length > SNAPSHOT_OVER_STEPS && this.runner.snapshot) {
        try {
          await this.runner.snapshot(`Before map chat: ${this.plan.title}`);
        } catch {
          // A snapshot is a safety net, not a precondition: Discard still undoes the plan.
        }
      }
      this.baseCursor = this.runner.historyCursor?.() ?? null;
      await this.replayFrom(0);
    });
  }

  setTicked(i: number, on: boolean): Promise<void> {
    return this.enqueue(async () => {
      const s = this.step(i);
      if (s.ticked === on) return;
      // A blocked step (Protect land, a locked layer) can't be ticked; the runner would refuse it.
      if (on && this.guardSays(s.commands, 'blocked')) return;
      s.ticked = on;
      s.state = 'pending';
      this.bump();
      if (this.started()) await this.rewindAndReplay(i);
    });
  }

  setArgs(i: number, cmd: number, args: Record<string, unknown>): Promise<void> {
    return this.enqueue(async () => {
      const s = this.step(i);
      if (!s.commands[cmd]) throw new Error(`Step ${i + 1} has no command ${cmd}`);
      s.commands = s.commands.map((c, j) => (j === cmd ? { ...c, args: structuredClone(args) } : c));
      this.bump();
      if (this.started() && (s.ticked || this.isApplied(i))) await this.rewindAndReplay(i);
    });
  }

  /** New seed(s) for the step's commands that take `seed`, then rewind + replay. */
  reroll(i: number): Promise<void> {
    return this.enqueue(async () => {
      const s = this.step(i);
      if (!this.rerollable(s)) return;
      s.rerolls++;
      s.commands = s.commands.map((c, j) => (this.takesSeed(c) ? { ...c, args: { ...c.args, seed: planSeed(this.plan.planId, i, j, s.rerolls) } } : c));
      this.bump();
      if (this.started() && s.ticked) await this.rewindAndReplay(i);
    });
  }

  /** Keep steps 0..i: untick everything after i, then rewind what was applied after it. */
  keepUpTo(i: number): Promise<void> {
    return this.enqueue(async () => {
      this.step(i);
      let changed = false;
      for (let j = i + 1; j < this.state.length; j++) {
        if (this.state[j].ticked) {
          this.state[j].ticked = false;
          changed = true;
        }
      }
      if (!changed) return;
      this.bump();
      if (this.started()) await this.rewindAndReplay(i + 1);
    });
  }

  /** Abort the replay in flight. The step in progress rolls back; earlier steps stay applied. */
  stop(): void {
    this.controller?.abort();
  }

  /** One undo step "Map chat: <title>" (default) or one per step (`separate`). */
  keep(opts: { separate?: boolean } = {}): Promise<void> {
    return this.enqueue(async () => {
      this.assertOpen();
      const n = this.appliedEntries;
      // Something else was recorded or undone meanwhile: merging would fold the wrong entries.
      const intact = this.baseCursor === null || !this.runner.historyCursor || this.runner.historyCursor() === this.baseCursor + n;
      if (!opts.separate && n > 0 && intact) await this.runner.mergeLast(n, planHistoryLabel(this.plan.title));
      this.status = 'kept';
      this.error = undefined;
      this.bump();
    });
  }

  /** Undo every applied step and drop the redo branch. */
  discard(): Promise<void> {
    return this.enqueue(async () => {
      this.assertOpen();
      if (this.applied.length) await this.rewindTo(0);
      for (const s of this.state) if (s.state !== 'failed') s.state = 'pending';
      this.status = 'discarded';
      this.bump();
    });
  }

  /** Untick the failed step and continue with the rest. */
  skipFailed(): Promise<void> {
    return this.enqueue(async () => {
      const f = this.failedStep;
      if (f === undefined || this.status !== 'failed') return;
      this.state[f].ticked = false;
      this.state[f].state = 'skipped';
      this.bump();
      await this.rewindAndReplay(f);
    });
  }

  /** Re-run from the failed (or stopped) step on, with its arguments as they are now. */
  retry(): Promise<void> {
    return this.enqueue(async () => {
      if (this.status !== 'failed' && this.status !== 'stopped') return;
      const from = this.failedStep ?? this.nextUnapplied();
      await this.rewindAndReplay(from);
    });
  }

  // ---------------------------------------------------------------------------- internals

  private step(i: number): StepState {
    const s = this.state[i];
    if (!s) throw new Error(`No step ${i + 1}`);
    if (this.status === 'kept' || this.status === 'discarded') throw new Error(`The plan was already ${this.status}`);
    return s;
  }

  private assertOpen(): void {
    if (this.status === 'kept' || this.status === 'discarded') throw new Error(`The plan was already ${this.status}`);
  }

  private started(): boolean {
    return this.status !== 'ready';
  }

  private isApplied(i: number): boolean {
    return this.applied.some((a) => a.index === i);
  }

  private takesSeed(c: PlanCommand): boolean {
    if (c.args && typeof c.args.seed === 'number') return true;
    return this.runner.takesSeed?.(c.name) ?? false;
  }

  private rerollable(s: StepState): boolean {
    return s.commands.some((c) => this.takesSeed(c));
  }

  /** The first index after the last applied step. */
  private nextUnapplied(): number {
    return this.applied.length ? this.applied[this.applied.length - 1].index + 1 : 0;
  }

  private async rewindAndReplay(from: number): Promise<void> {
    await this.rewindTo(from);
    await this.replayFrom(Math.min(from, this.nextUnapplied()));
  }

  /** Undo every applied step with index >= `from`, newest first, then drop the redo branch. */
  private async rewindTo(from: number): Promise<void> {
    if (!this.applied.some((a) => a.index >= from)) return;
    await this.runner.idle();
    if (this.baseCursor !== null && this.runner.historyCursor) {
      const want = this.baseCursor + this.appliedEntries;
      if (this.runner.historyCursor() !== want) {
        this.status = 'failed';
        this.error = 'The map was changed outside the preview, so its steps can no longer be taken back one by one. Keep or undo with Ctrl+Z.';
        this.bump();
        throw new Error(this.error);
      }
    }
    while (this.applied.length && this.applied[this.applied.length - 1].index >= from) {
      const a = this.applied.pop()!;
      for (let k = 0; k < a.entries; k++) await this.runner.undo();
      const s = this.state[a.index];
      s.state = 'pending';
      s.ms = undefined;
      this.bump();
    }
    await this.runner.discardRedo();
  }

  /** Apply the ticked steps from `from` on (none of them is applied). */
  private async replayFrom(from: number): Promise<void> {
    this.status = 'applying';
    this.error = undefined;
    this.failedStep = undefined;
    for (let j = from; j < this.state.length; j++) {
      const s = this.state[j];
      if (s.ticked && s.state !== 'skipped') {
        s.state = 'pending';
        s.error = undefined;
        s.ms = undefined;
      }
    }
    this.bump();
    const controller = new AbortController();
    this.controller = controller;
    try {
      for (let i = from; i < this.state.length; i++) {
        const s = this.state[i];
        if (!s.ticked) continue;
        if (controller.signal.aborted) {
          this.status = 'stopped';
          this.bump();
          return;
        }
        if (!s.commands.length) {
          s.state = 'done';
          s.ms = 0;
          this.applied.push({ index: i, entries: 0 });
          this.bump();
          continue;
        }
        s.state = 'running';
        this.bump();
        const t0 = Date.now();
        let res: BatchResult;
        try {
          res = await this.runner.run(s.commands as CommandCall[], { label: stepHistoryLabel(this.plan.title, s.label), signal: controller.signal });
        } catch (e) {
          // Rejected before anything ran (an invalid batch).
          res = { ok: false, results: [], error: e instanceof Error ? e.message : String(e), steps: 0 };
        }
        if (res.ok) {
          s.state = 'done';
          s.ms = Date.now() - t0;
          this.applied.push({ index: i, entries: res.steps });
          this.bump();
          continue;
        }
        // The batch rolled its unfinished step back; a barrier inside it may have left earlier
        // steps recorded - take those back too, so a failed or stopped step leaves nothing.
        for (let k = 0; k < res.steps; k++) await this.runner.undo();
        if (res.steps > 0) await this.runner.discardRedo();
        if (res.stopped || controller.signal.aborted) {
          s.state = 'pending';
          this.status = 'stopped';
          this.bump();
          return;
        }
        s.state = 'failed';
        s.error = res.error ?? 'Failed';
        s.ms = Date.now() - t0;
        this.status = 'failed';
        this.failedStep = i;
        this.error = s.error;
        this.bump();
        return;
      }
      this.status = 'previewing';
      this.bump();
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  private bump(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** The real runner: the registry against the open editor. `editor()` is read per call, so a
 * remount of the canvas (chat layout change) doesn't strand the preview on a disposed editor. */
export function registryPlanRunner(registry: CommandRegistry, host: AutomationHost, editor: () => Editor | null = () => host.editor()): PlanRunner {
  const ed = (): Editor => {
    const e = editor();
    if (!e) throw new Error('No map is open in the editor.');
    return e;
  };
  const seeded = new Set(registry.schema().filter((c) => !!c.args.properties?.seed).map((c) => c.name));
  return {
    run: (calls, opts) => registry.runBatch(host, calls, { label: opts.label, source: 'chat', signal: opts.signal }),
    undo: async () => {
      const e = ed();
      const before = e.history.snapshot().cursor;
      await e.undo();
      return e.history.snapshot().cursor < before;
    },
    discardRedo: () => ed().history.discardRedo(),
    idle: () => ed().idle(),
    mergeLast: async (n, label) => {
      await ed().history.mergeLast(n, { label, source: 'chat' });
    },
    snapshot: async (name) => {
      if (!registry.has('snapshot.create')) return;
      // Kept out of the Activity log: it is the chat's own safety net, not a step the DM took.
      const res = await registry.runBatch(host, [{ name: 'snapshot.create', args: { name, auto: true } }], { source: 'chat', log: false });
      if (!res.ok) throw new Error(res.error);
    },
    takesSeed: (name) => seeded.has(name),
    historyCursor: () => ed().history.snapshot().cursor,
  };
}
