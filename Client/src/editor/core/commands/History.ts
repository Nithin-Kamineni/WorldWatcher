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
    return { labels: this.entries.map((e) => e.cmd.label), cursor: this.cursor, ramBytes: ram, diskBytes: disk, spilled, busy: this.pending > 0 };
  }

  /** Record an already-applied command. Discards the redo branch. Resolves once caps are met. */
  push(cmd: Command<Ctx>): Promise<void> {
    return this.enqueue(async () => {
      const discarded = this.entries.splice(this.cursor);
      for (const e of discarded) await e.cmd.dispose?.(this.opts.spill, e.key);
      this.entries.push({ key: `${this.prefix}-${++keySeq}`, cmd, diskBytes: 0 });
      this.cursor = this.entries.length;
      await this.enforceCaps();
    });
  }

  undo(ctx: Ctx): Promise<boolean> {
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
