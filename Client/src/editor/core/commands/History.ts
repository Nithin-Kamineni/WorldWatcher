/** Undo history with a RAM cap that spills to disk (Plan/04 charter S6, Plan/05 §1.2).
 *
 * Commands are applied by whoever creates them and then pushed here; History only moves the
 * cursor and keeps memory in budget:
 *   - while the RAM held by undo data is over `ramCapBytes`, the OLDEST in-RAM entry that can
 *     spill is written to the SpillStore (OPFS in the browser) and freed;
 *   - while what has spilled is over `diskCapBytes`, the oldest entries are dropped - and
 *     `onDropped` says so. That is the only way an undo step ever disappears.
 * Undo/redo are async (a spilled entry has to be read back first) and run one at a time, in
 * order, however fast the keys are pressed.
 *
 * Pure apart from the injected SpillStore; `History.test.ts` covers spill and restore. */

export interface SpillStore {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
}

export interface Command<Ctx> {
  readonly label: string;
  /** Who made it, when not the user at the keyboard - 'automation' for the AI bridge (Plan/04
   * §2.3: automated steps show in the history tagged "via automation"). */
  readonly source?: string;
  /** Bytes this entry holds in RAM right now (undo + redo data). */
  ramBytes(): number;
  undo(ctx: Ctx): void | Promise<void>;
  redo(ctx: Ctx): void | Promise<void>;
  /** Move undo data to disk; returns the bytes now on disk. Absent = cannot spill (tiny). */
  spill?(store: SpillStore, key: string): Promise<number>;
  /** Bring spilled data back before undo/redo. */
  unspill?(store: SpillStore, key: string): Promise<void>;
  /** Called when the entry leaves history for good (dropped, or its redo branch discarded). */
  dispose?(store: SpillStore, key: string): void | Promise<void>;
}

interface Entry<Ctx> {
  key: string;
  cmd: Command<Ctx>;
  /** Bytes on disk while spilled; 0 when in RAM. */
  diskBytes: number;
  /** `Date.now()` when it was recorded - the History popover's "2 min" (Plan/11 W11). */
  at: number;
}

export interface HistoryOptions {
  ramCapBytes: number;
  diskCapBytes: number;
  spill: SpillStore;
  /** Steps dropped because the disk cap was reached (S6: never silently). */
  onDropped?: (count: number) => void;
}

export interface HistorySnapshot {
  labels: string[];
  /** Per entry, its `source` (null = the user). Same indexes as `labels`. */
  sources: Array<string | null>;
  /** Per entry, `Date.now()` when it was recorded. Same indexes as `labels`. */
  times: number[];
  /** Entries [0, cursor) are done; [cursor, end) can be redone. */
  cursor: number;
  ramBytes: number;
  diskBytes: number;
  spilled: number;
  busy: boolean;
}

let keySeq = 0;

export class History<Ctx> {
  private entries: Entry<Ctx>[] = [];
  private cursor = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private readonly listeners = new Set<() => void>();
  private readonly opts: HistoryOptions;
  /** Prefix for spill keys, so two editors in one tab can't collide. */
  private readonly prefix = `h${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

  constructor(opts: HistoryOptions) {
    this.opts = opts;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** The RAM / disk caps this history enforces (read-only; the soak checks undo memory against them). */
  get caps(): { ramCapBytes: number; diskCapBytes: number } {
    return { ramCapBytes: this.opts.ramCapBytes, diskCapBytes: this.opts.diskCapBytes };
  }

  get canUndo(): boolean {
    return this.cursor > 0;
  }

  get canRedo(): boolean {
    return this.cursor < this.entries.length;
  }

  snapshot(): HistorySnapshot {
    let ram = 0;
    let disk = 0;
    let spilled = 0;
    for (const e of this.entries) {
      if (e.diskBytes) {
        disk += e.diskBytes;
        spilled++;
      } else ram += e.cmd.ramBytes();
    }
    return {
      labels: this.entries.map((e) => e.cmd.label),
      sources: this.entries.map((e) => e.cmd.source ?? null),
      times: this.entries.map((e) => e.at),
      cursor: this.cursor,
      ramBytes: ram,
      diskBytes: disk,
      spilled,
      busy: this.pending > 0,
    };
  }

  /** Record an already-applied command. Discards the redo branch. Resolves once caps are met.
   * While a group is open the command joins the group instead (decided now, at call time, so
   * a push queued before `endGroup` lands in the group even if it runs later). */
  push(cmd: Command<Ctx>): Promise<void> {
    const group = this.group;
    if (group) return this.enqueue(async () => void group.parts.push(cmd));
    return this.enqueue(() => this.record(cmd));
  }

  /** Record an already-applied command as part of the step that recorded `into`, when that step is
   * still the newest one and nothing has been undone since (place pin -> link pin, ED8a 3: one
   * step). Otherwise - something else was done or undone in between - it is a step of its own, like
   * `push`. Inside a group it simply joins the group. Only the recording changes. */
  pushFolded(cmd: Command<Ctx>, into: Command<Ctx>, label?: string): Promise<void> {
    if (this.group) return this.push(cmd);
    return this.enqueue(async () => {
      const last = this.entries[this.entries.length - 1];
      if (!last || this.cursor !== this.entries.length || last.cmd !== into) return this.record(cmd);
      await this.restore(last);
      last.cmd = new GroupCommand<Ctx>(label ?? into.label, [into, cmd], into.source);
      await this.enforceCaps();
    });
  }

  private async record(cmd: Command<Ctx>): Promise<void> {
    const discarded = this.entries.splice(this.cursor);
    for (const e of discarded) await e.cmd.dispose?.(this.opts.spill, e.key);
    this.entries.push({ key: `${this.prefix}-${++keySeq}`, cmd, diskBytes: 0, at: Date.now() });
    this.cursor = this.entries.length;
    await this.enforceCaps();
  }

  // ---------------------------------------------------------------------------- groups

  private group: { parts: Command<Ctx>[]; label?: string; source?: string } | null = null;

  /** Everything pushed until `endGroup` becomes ONE undo step (an automation batch). Commands
   * are still applied the moment they are made - only the recording is deferred - so the
   * writeDoc/writeRaster funnel, and with it the journal, is untouched. Undo/redo are refused
   * while a group is open: they would rewind steps underneath the half-built group. */
  beginGroup(opts: { label?: string; source?: string } = {}): void {
    if (this.group) throw new Error('A history group is already open');
    this.group = { parts: [], label: opts.label, source: opts.source };
  }

  get grouping(): boolean {
    return !!this.group;
  }

  /** Close the group. Resolves true when it recorded a step (false when nothing was pushed). */
  endGroup(): Promise<boolean> {
    const group = this.group;
    if (!group) return Promise.resolve(false);
    this.group = null;
    return this.enqueue(async () => {
      if (!group.parts.length) return false;
      await this.record(new GroupCommand<Ctx>(group.label ?? groupLabel(group.parts), group.parts, group.source));
      return true;
    });
  }

  undo(ctx: Ctx): Promise<boolean> {
    if (this.group) return Promise.resolve(false);
    return this.enqueue(async () => {
      if (this.cursor === 0) return false;
      const e = this.entries[this.cursor - 1];
      await this.restore(e);
      await e.cmd.undo(ctx);
      this.cursor--;
      await this.enforceCaps();
      return true;
    });
  }

  redo(ctx: Ctx): Promise<boolean> {
    if (this.group) return Promise.resolve(false);
    return this.enqueue(async () => {
      if (this.cursor >= this.entries.length) return false;
      const e = this.entries[this.cursor];
      await this.restore(e);
      await e.cmd.redo(ctx);
      this.cursor++;
      await this.enforceCaps();
      return true;
    });
  }

  /** Drop every step after the cursor (the redo branch) for good. A failed automation batch's
   * rolled-back step must not stay redoable (ED1ba 8): redoing it would re-apply half a batch. */
  discardRedo(): Promise<number> {
    if (this.group) return Promise.resolve(0);
    return this.enqueue(async () => {
      const discarded = this.entries.splice(this.cursor);
      for (const e of discarded) await e.cmd.dispose?.(this.opts.spill, e.key);
      return discarded.length;
    });
  }

  /** Fold the newest `n` steps - entries [cursor - n, cursor) - into ONE step labelled `label`
   * (Plan/11 §5.5b: a map-chat preview applies one step per plan step, and "Keep" makes them one
   * "Map chat: <title>" step). Only the recording changes: nothing is undone or re-applied.
   * Spilled entries are read back first (a group spills part by part under its own key), then
   * the caps are enforced again. Refused (rejects) while a group is open or when there is a redo
   * branch; `n` is clamped to the steps that exist. Resolves true when it merged anything. */
  mergeLast(n: number, opts: { label: string; source?: string }): Promise<boolean> {
    if (this.group) return Promise.reject(new Error('mergeLast: a history group is open'));
    return this.enqueue(async () => {
      if (this.cursor !== this.entries.length) throw new Error('mergeLast: there is a redo branch - the steps to merge must be the newest');
      const count = Math.min(Math.max(0, Math.floor(n)), this.cursor);
      if (count < 1) return false;
      const merged = this.entries.slice(this.cursor - count, this.cursor);
      for (const e of merged) await this.restore(e);
      const cmd = new GroupCommand<Ctx>(
        opts.label,
        merged.map((e) => e.cmd),
        opts.source,
      );
      this.entries.splice(this.cursor - count, count, { key: `${this.prefix}-${++keySeq}`, cmd, diskBytes: 0, at: merged[merged.length - 1].at });
      this.cursor = this.entries.length;
      await this.enforceCaps();
      return true;
    });
  }

  /** Undo or redo until the cursor sits at `target` (the history panel's "rewind to here"). */
  async goTo(ctx: Ctx, target: number): Promise<void> {
    const t = Math.max(0, Math.min(this.entries.length, target));
    while (this.cursor > t) if (!(await this.undo(ctx))) break;
    while (this.cursor < t) if (!(await this.redo(ctx))) break;
  }

  /** Wait for every queued operation. */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  async clear(): Promise<void> {
    await this.enqueue(async () => {
      for (const e of this.entries) await e.cmd.dispose?.(this.opts.spill, e.key);
      this.entries = [];
      this.cursor = 0;
    });
  }

  private async restore(e: Entry<Ctx>): Promise<void> {
    if (!e.diskBytes) return;
    await e.cmd.unspill?.(this.opts.spill, e.key);
    e.diskBytes = 0;
  }

  private async enforceCaps(): Promise<void> {
    const { ramCapBytes, diskCapBytes, spill } = this.opts;
    let ram = 0;
    for (const e of this.entries) if (!e.diskBytes) ram += e.cmd.ramBytes();
    // Spill oldest first; the newest entry is the likeliest undo, so it goes last.
    for (let i = 0; i < this.entries.length && ram > ramCapBytes; i++) {
      const e = this.entries[i];
      if (e.diskBytes || !e.cmd.spill) continue;
      const before = e.cmd.ramBytes();
      e.diskBytes = Math.max(1, await e.cmd.spill(spill, e.key));
      ram -= before - e.cmd.ramBytes();
    }
    let disk = this.entries.reduce((s, e) => s + e.diskBytes, 0);
    let dropped = 0;
    while (disk > diskCapBytes && this.entries.length > 1) {
      const e = this.entries.shift()!;
      disk -= e.diskBytes;
      await e.cmd.dispose?.(spill, e.key);
      if (this.cursor > 0) this.cursor--;
      dropped++;
    }
    if (dropped) this.opts.onDropped?.(dropped);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    this.pending++;
    this.emit();
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run.finally(() => {
      this.pending--;
      this.emit();
    });
  }
}

/** A group's default label, readable in an undo tooltip (ED5a 10): repeats collapse ("Add path
 * ×3"), the layer a step had to create is implied by the step ("Add frame", not "Add layer
 * "Overlays", Add frame"), two steps read "A and B", more read "A and 3 more steps". */
export function groupLabel(parts: Array<{ label: string }>): string {
  const runs: Array<{ label: string; n: number }> = [];
  for (const p of parts) {
    const last = runs[runs.length - 1];
    if (last && last.label === p.label) last.n++;
    else runs.push({ label: p.label, n: 1 });
  }
  const main = runs.filter((r) => !/^Add layer\b/.test(r.label));
  const shown = (main.length ? main : runs).map((r) => (r.n > 1 ? `${r.label} ×${r.n}` : r.label));
  if (shown.length <= 1) return shown[0] ?? '';
  if (shown.length === 2) return `${shown[0]} and ${shown[1]}`;
  return `${shown[0]} and ${shown.length - 1} more steps`;
}

/** How a map-chat step's label starts (Plan/11 §5.4). */
export const CHAT_LABEL_PREFIX = 'Map chat: ';

/** Several recorded commands as one undo step (History groups). Applied in order, undone in
 * reverse; spills part by part. Generic twin of commands.ts's CompositeCommand, which History
 * can't import (it doesn't know the editor's context type). */
export class GroupCommand<Ctx> implements Command<Ctx> {
  readonly label: string;
  readonly parts: Command<Ctx>[];
  readonly source?: string;
  constructor(label: string, parts: Command<Ctx>[], source?: string) {
    // Plan/11 §5.4: an automation batch reads "… (via automation)"; a map-chat one reads
    // "Map chat: …" (the History popover adds ✦ for source 'chat').
    this.label = source === 'automation' ? `${label} (via automation)` : source === 'chat' && !label.startsWith(CHAT_LABEL_PREFIX) ? `${CHAT_LABEL_PREFIX}${label}` : label;
    this.parts = parts;
    this.source = source;
  }
  ramBytes(): number {
    return this.parts.reduce((s, p) => s + p.ramBytes(), 0);
  }
  async undo(ctx: Ctx): Promise<void> {
    for (const p of [...this.parts].reverse()) await p.undo(ctx);
  }
  async redo(ctx: Ctx): Promise<void> {
    for (const p of this.parts) await p.redo(ctx);
  }
  async spill(store: SpillStore, key: string): Promise<number> {
    let n = 0;
    for (let i = 0; i < this.parts.length; i++) n += (await this.parts[i].spill?.(store, `${key}.${i}`)) ?? 0;
    return n;
  }
  async unspill(store: SpillStore, key: string): Promise<void> {
    for (let i = 0; i < this.parts.length; i++) await this.parts[i].unspill?.(store, `${key}.${i}`);
  }
  async dispose(store: SpillStore, key: string): Promise<void> {
    for (let i = 0; i < this.parts.length; i++) await this.parts[i].dispose?.(store, `${key}.${i}`);
  }
}

/** In-memory SpillStore for tests (and the fallback when OPFS is unavailable). */
export class MemorySpillStore implements SpillStore {
  readonly data = new Map<string, Uint8Array>();
  async put(key: string, data: Uint8Array): Promise<void> {
    this.data.set(key, data.slice());
  }
  async get(key: string): Promise<Uint8Array> {
    const d = this.data.get(key);
    if (!d) throw new Error(`spill key ${key} missing`);
    return d;
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}
