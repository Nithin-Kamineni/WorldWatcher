/** The Activity log (Plan/11 §5.6, W24, closes ED1ba 5): every automated batch that ran on a map -
 * from the command palette, the desktop bridge (AI agents), a template's recipe or, later, the map
 * chat - with each command's arguments, outcome and time.
 *
 * Recorded by `CommandRegistry.runBatch`, the one place every batch passes through, so no caller
 * can forget to log. One bounded ring buffer per editor (a WeakMap: closing the map frees it), so
 * a bridge agent polling for an hour cannot grow it. Pure - no React, no DOM; the dock's
 * Activity tab subscribes and re-renders once per batch, never per frame. */

/** How many batches a map keeps. */
export const ACTIVITY_CAPACITY = 100;
/** Commands kept per batch (a 5,000-command bridge batch keeps its first 200 and a count). */
export const ACTIVITY_MAX_CALLS = 200;
/** Each call's arguments are kept as JSON up to this many characters (a lasso's 10k points is not
 * worth a megabyte of log). */
export const ACTIVITY_MAX_ARGS_CHARS = 4000;

/** The source families the Activity tab filters by. `chat` is reserved for the map chat (UI9). */
export type ActivitySourceKind = 'chat' | 'palette' | 'bridge' | 'template';
export const ACTIVITY_SOURCE_KINDS: readonly ActivitySourceKind[] = ['chat', 'palette', 'bridge', 'template'];

/** A History / runBatch `source` string -> its family. Anything unknown is the bridge (the
 * registry's own default source is 'automation'). */
export function activitySourceKind(source: string | null | undefined): ActivitySourceKind {
  switch (source) {
    case 'chat':
      return 'chat';
    case 'palette':
      return 'palette';
    case 'template':
    case 'new-map':
      return 'template';
    default:
      return 'bridge';
  }
}

export interface ActivityCall {
  name: string;
  /** The arguments as JSON (truncated past ACTIVITY_MAX_ARGS_CHARS - see `argsTruncated`). */
  argsJson: string;
  argsTruncated?: boolean;
  ok: boolean;
  ms: number;
  error?: string;
}

/** The History entry a batch recorded, so the row can tell whether it is still the newest step. */
export interface ActivityHistoryRef {
  /** The history cursor right after it was recorded (the entry is at cursor - 1). */
  cursor: number;
  at: number;
  label: string;
}

export interface ActivityEntry {
  id: number;
  /** Date.now() when the batch finished. */
  at: number;
  /** The raw source string ('palette', 'automation', 'template', 'new-map', 'chat', ...). */
  source: string;
  kind: ActivitySourceKind;
  label: string;
  calls: ActivityCall[];
  /** Commands beyond ACTIVITY_MAX_CALLS that were run but not kept. */
  omittedCalls: number;
  ok: boolean;
  error?: string;
  /** Index (0-based) of the command that failed. */
  failedIndex?: number;
  rolledBack?: boolean;
  /** Undo steps the batch left in the history. */
  steps: number;
  ms: number;
  history?: ActivityHistoryRef;
  /** A read-only batch (nothing recorded, nothing failed) run again back to back: counted on the
   * newest row instead of a row each, so an agent polling `select.get` can't flush the log. */
  repeat: number;
}

export type ActivityInput = Omit<ActivityEntry, 'id' | 'kind' | 'repeat' | 'omittedCalls' | 'calls'> & {
  calls: Array<{ name: string; args?: unknown; ok: boolean; ms: number; error?: string }>;
};

/** JSON of one call's arguments, bounded. Never throws (a cycle or a BigInt becomes a note). */
export function argsToJson(args: unknown): { json: string; truncated: boolean } {
  let json: string;
  try {
    json = JSON.stringify(args ?? {}) ?? '{}';
  } catch {
    json = '"(arguments could not be shown)"';
  }
  if (json.length <= ACTIVITY_MAX_ARGS_CHARS) return { json, truncated: false };
  return { json: json.slice(0, ACTIVITY_MAX_ARGS_CHARS), truncated: true };
}

/** A fallback row label when the batch recorded no named history step: the first command and a
 * count ("label.add ×12", "scatter.fill and 2 more"). */
export function batchLabel(names: string[]): string {
  if (!names.length) return 'Empty batch';
  if (names.every((n) => n === names[0])) return names.length > 1 ? `${names[0]} ×${names.length}` : names[0];
  return `${names[0]} and ${names.length - 1} more`;
}

function isQuietRepeat(prev: ActivityEntry | undefined, next: ActivityEntry): boolean {
  if (!prev || !next.ok || next.steps || !prev.ok || prev.steps) return false;
  if (prev.source !== next.source || prev.calls.length !== next.calls.length) return false;
  return prev.calls.every((c, i) => c.name === next.calls[i].name && c.argsJson === next.calls[i].argsJson);
}

export class ActivityLog {
  readonly capacity: number;
  private readonly ring: ActivityEntry[] = [];
  private seq = 0;
  private listeners = new Set<() => void>();
  /** Bumped on every change - a cheap snapshot key for useSyncExternalStore. */
  version = 0;

  constructor(capacity = ACTIVITY_CAPACITY) {
    this.capacity = Math.max(1, capacity);
  }

  add(input: ActivityInput): ActivityEntry {
    const kept = input.calls.slice(0, ACTIVITY_MAX_CALLS).map((c): ActivityCall => {
      const { json, truncated } = argsToJson(c.args);
      return { name: c.name, argsJson: json, ...(truncated ? { argsTruncated: true } : {}), ok: c.ok, ms: Math.max(0, Math.round(c.ms)), ...(c.error ? { error: c.error } : {}) };
    });
    const entry: ActivityEntry = {
      ...input,
      id: ++this.seq,
      kind: activitySourceKind(input.source),
      calls: kept,
      omittedCalls: Math.max(0, input.calls.length - kept.length),
      ms: Math.max(0, Math.round(input.ms)),
      repeat: 1,
    };
    const prev = this.ring[this.ring.length - 1];
    if (isQuietRepeat(prev, entry)) {
      // Same row, newer time: replaced (not mutated) so a reader's memo sees a new identity.
      this.ring[this.ring.length - 1] = { ...prev, at: entry.at, ms: entry.ms, repeat: prev.repeat + 1 };
    } else {
      this.ring.push(entry);
      if (this.ring.length > this.capacity) this.ring.splice(0, this.ring.length - this.capacity);
    }
    this.changed();
    return this.ring[this.ring.length - 1];
  }

  /** Newest first. A fresh array each call - read it through `version`. */
  list(): ActivityEntry[] {
    return [...this.ring].reverse();
  }

  get size(): number {
    return this.ring.length;
  }

  clear(): void {
    if (!this.ring.length) return;
    this.ring.length = 0;
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private changed(): void {
    this.version++;
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        /* a listener's problem, not the batch's */
      }
    }
  }
}

const logs = new WeakMap<object, ActivityLog>();

/** The log of one open editor (made on first use). Keyed by the Editor object: a reopened map
 * starts a new log, like its undo history does. */
export function activityLogFor(editor: object): ActivityLog {
  let log = logs.get(editor);
  if (!log) {
    log = new ActivityLog();
    logs.set(editor, log);
  }
  return log;
}

/** Whether a row's history step is still the newest done step - the only time its "Undo" is the
 * same thing as Ctrl+Z (anything else would rewind the DM's later work too). */
export function isLatestStep(entry: Pick<ActivityEntry, 'history' | 'steps' | 'ok'>, snap: { labels: string[]; times: number[]; cursor: number }): boolean {
  const h = entry.history;
  if (!h || entry.steps !== 1 || !entry.ok) return false;
  if (snap.cursor !== h.cursor || snap.cursor < 1) return false;
  return snap.times[h.cursor - 1] === h.at && snap.labels[h.cursor - 1] === h.label;
}

/** The whole batch as JSON the DM can copy back into the bridge (`POST /automation/command`). */
export function entryCommandsJson(entry: Pick<ActivityEntry, 'calls' | 'label'>): string {
  const commands = entry.calls.map((c) => {
    let args: unknown;
    try {
      args = c.argsTruncated ? `(truncated) ${c.argsJson}` : JSON.parse(c.argsJson);
    } catch {
      args = c.argsJson;
    }
    return { name: c.name, args };
  });
  return JSON.stringify({ label: entry.label, commands }, null, 2);
}

/** Filter newest-first rows by source family (an empty set = all). */
export function filterActivity(entries: ActivityEntry[], kinds: ReadonlySet<ActivitySourceKind>): ActivityEntry[] {
  return kinds.size ? entries.filter((e) => kinds.has(e.kind)) : entries;
}
