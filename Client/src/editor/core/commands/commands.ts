/** The command types the editor's bus carries (Plan/04 §2.3: every UI action is a typed command,
 * which is also what the AI automation bridge will dispatch in Phase 1b).
 *
 * Every command changes state ONLY through `EditorWrites` - `writeDoc` and `writeRaster`. That
 * one funnel is what makes the crash journal complete (S5): the editor journals each write as it
 * applies it, whether it came from a fresh action, an undo or a redo, so replaying the journal
 * reproduces the state exactly without knowing anything about commands. */
import { isZero } from '../../../engine/maskTiles';
import { deltaBytes, invertObjectDelta, type ObjectDelta, type PlacedObject } from '../document/objects';
import { invertVectorDelta, vectorDeltaBytes, type VectorCollection, type VectorDelta, type VectorItem } from '../document/vector';
import type { Command, SpillStore } from './History';

export type Path = Array<string | number>;

export interface DocWrite {
  path: Path;
  value: unknown;
}

/** A tile write: raw bytes to install (null = remove the tile), plus their deflated form so the
 * journal doesn't compress them a second time. */
export interface TileWrite {
  key: number;
  raw: Uint8Array | null;
  deflated: Uint8Array | null;
}

export interface EditorWrites {
  writeDoc(writes: DocWrite[]): void;
  writeRaster(layerId: string, tiles: TileWrite[]): void;
  /** Phase 4: put/remove placed objects on one stamps layer (document/objects.ts). */
  writeObjects(layerId: string, delta: ObjectDelta): void;
  /** Phase 5: put/remove paths, territories or shapes (document/vector.ts). */
  writeVector(coll: VectorCollection, delta: VectorDelta): void;
  /** Inflate deflated tiles off the main thread (the codec worker). */
  inflate(tiles: Array<Uint8Array | null>): Promise<Array<Uint8Array | null>>;
}

// ------------------------------------------------------------------------------ paths

export function getIn(obj: unknown, path: Path): unknown {
  let cur: unknown = obj;
  for (const p of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[p];
  }
  return cur;
}

/** Immutable set: copies only the containers along the path, so unchanged branches keep their
 * identity (S10 - renderers compare by reference). `undefined` deletes an object key. */
export function setIn<T>(obj: T, path: Path, value: unknown): T {
  if (path.length === 0) return value as T;
  const [head, ...rest] = path;
  const container = (obj ?? (typeof head === 'number' ? [] : {})) as Record<string | number, unknown> | unknown[];
  const child = (container as Record<string | number, unknown>)[head as string];
  const next = setIn(child, rest, value);
  if (Array.isArray(container)) {
    const copy = container.slice();
    copy[head as number] = next;
    return copy as T;
  }
  const copy = { ...(container as Record<string, unknown>) };
  if (next === undefined) delete copy[head as string];
  else copy[head as string] = next;
  return copy as T;
}

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

// ------------------------------------------------------------------------------ doc patch

export interface DocOp {
  path: Path;
  before: unknown;
  after: unknown;
}

/** Document edits as path/before/after triples. Layer add/remove/reorder/rename and every
 * setting change are this. */
export class DocPatchCommand implements Command<EditorWrites> {
  readonly label: string;
  readonly ops: DocOp[];
  private readonly bytes: number;

  constructor(label: string, ops: DocOp[]) {
    this.label = label;
    this.ops = ops.map((o) => ({ path: o.path, before: clone(o.before), after: clone(o.after) }));
    this.bytes = JSON.stringify(this.ops).length * 2;
  }

  /** Build from the current document: each path's `before` is read from `doc`. */
  static fromDoc(label: string, doc: unknown, changes: Array<{ path: Path; value: unknown }>): DocPatchCommand {
    return new DocPatchCommand(
      label,
      changes.map((c) => ({ path: c.path, before: getIn(doc, c.path), after: c.value })),
    );
  }

  ramBytes(): number {
    return this.bytes;
  }

  redo(ctx: EditorWrites): void {
    ctx.writeDoc(this.ops.map((o) => ({ path: o.path, value: clone(o.after) })));
  }

  undo(ctx: EditorWrites): void {
    ctx.writeDoc([...this.ops].reverse().map((o) => ({ path: o.path, value: clone(o.before) })));
  }
}

// ------------------------------------------------------------------------------ objects

/** A placed-object edit on one stamps layer: the delta and its inverse (computed against the
 * state before it applied). Small - a 1,000-tree scatter stroke is ~120 KB of undo. */
export class ObjectCommand implements Command<EditorWrites> {
  readonly label: string;
  readonly layerId: string;
  readonly forward: ObjectDelta;
  readonly inverse: ObjectDelta;

  constructor(label: string, layerId: string, forward: ObjectDelta, inverse: ObjectDelta) {
    this.label = label;
    this.layerId = layerId;
    this.forward = forward;
    this.inverse = inverse;
  }

  /** Build from the layer's current objects (before applying). */
  static fromState(label: string, layerId: string, before: readonly PlacedObject[] | undefined, delta: ObjectDelta): ObjectCommand {
    return new ObjectCommand(label, layerId, delta, invertObjectDelta(before, delta));
  }

  get empty(): boolean {
    return this.forward.put.length === 0 && this.forward.remove.length === 0;
  }

  ramBytes(): number {
    return deltaBytes(this.forward) + deltaBytes(this.inverse) + 64;
  }

  redo(ctx: EditorWrites): void {
    ctx.writeObjects(this.layerId, this.forward);
  }

  undo(ctx: EditorWrites): void {
    ctx.writeObjects(this.layerId, this.inverse);
  }
}

// ------------------------------------------------------------------------------ vector

/** A path / territory / shape edit: the delta on one collection and its inverse (computed
 * against the collection before it applied). */
export class VectorCommand implements Command<EditorWrites> {
  readonly label: string;
  readonly coll: VectorCollection;
  readonly forward: VectorDelta;
  readonly inverse: VectorDelta;

  constructor(label: string, coll: VectorCollection, forward: VectorDelta, inverse: VectorDelta) {
    this.label = label;
    this.coll = coll;
    this.forward = forward;
    this.inverse = inverse;
  }

  static fromState(label: string, coll: VectorCollection, before: readonly VectorItem[] | undefined, delta: VectorDelta): VectorCommand {
    return new VectorCommand(label, coll, delta, invertVectorDelta(before, delta));
  }

  get empty(): boolean {
    return this.forward.put.length === 0 && this.forward.remove.length === 0;
  }

  ramBytes(): number {
    return vectorDeltaBytes(this.forward) + vectorDeltaBytes(this.inverse) + 64;
  }

  redo(ctx: EditorWrites): void {
    ctx.writeVector(this.coll, this.forward);
  }

  undo(ctx: EditorWrites): void {
    ctx.writeVector(this.coll, this.inverse);
  }
}

// ------------------------------------------------------------------------------ raster

interface TileChange {
  key: number;
  /** Raw while the stroke is open; deflated (or null = no tile) after `seal()`. */
  beforeRaw?: Uint8Array | null;
  afterRaw?: Uint8Array | null;
  before?: Uint8Array | null;
  after?: Uint8Array | null;
}

export type Deflater = (tiles: Array<Uint8Array | null>) => Promise<Array<Uint8Array | null>>;

/** A brush stroke (or any raster edit) on one layer: the before/after of every tile it touched.
 *
 * Lifecycle: `captureBefore` on first touch of each tile (engine/maskTiles `beforeWrite` hook),
 * `seal(currentTiles)` at pointer-up records the afters and drops tiles that ended unchanged,
 * then `compress()` deflates both sides off-thread. In RAM a sealed stroke costs its deflated
 * bytes; past the profile's cap History spills it to OPFS as one blob. */
export class RasterCommand implements Command<EditorWrites> {
  readonly label: string;
  readonly layerId: string;
  private changes = new Map<number, TileChange>();
  private state: 'open' | 'raw' | 'deflated' | 'spilled' = 'open';

  constructor(label: string, layerId: string) {
    this.label = label;
    this.layerId = layerId;
  }

  get size(): number {
    return this.changes.size;
  }

  get keys(): number[] {
    return [...this.changes.keys()];
  }

  captureBefore(key: number, existing: Uint8Array | undefined): void {
    if (this.state !== 'open' || this.changes.has(key)) return;
    this.changes.set(key, { key, beforeRaw: existing ? existing.slice() : null });
  }

  /** Record afters from the live tiles. Returns false when nothing actually changed. */
  seal(read: (key: number) => Uint8Array | undefined): boolean {
    for (const [key, c] of this.changes) {
      const now = read(key);
      c.afterRaw = now ? now.slice() : null;
      if (sameBytes(c.beforeRaw ?? null, c.afterRaw)) this.changes.delete(key);
    }
    this.state = 'raw';
    return this.changes.size > 0;
  }

  /** Deflate befores and afters (worker). Also hands back the afters for the journal. */
  async compress(deflate: Deflater): Promise<TileWrite[]> {
    if (this.state !== 'raw') throw new Error(`compress() in state ${this.state}`);
    const list = [...this.changes.values()];
    const out = await deflate(list.flatMap((c) => [c.beforeRaw ?? null, c.afterRaw ?? null]));
    const writes: TileWrite[] = [];
    list.forEach((c, i) => {
      c.before = out[i * 2];
      c.after = out[i * 2 + 1];
      writes.push({ key: c.key, raw: c.afterRaw ?? null, deflated: c.after });
      c.beforeRaw = undefined;
      c.afterRaw = undefined;
    });
    this.state = 'deflated';
    return writes;
  }

  ramBytes(): number {
    let n = 64;
    for (const c of this.changes.values()) {
      n += (c.beforeRaw?.length ?? 0) + (c.afterRaw?.length ?? 0) + (c.before?.length ?? 0) + (c.after?.length ?? 0) + 32;
    }
    return n;
  }

  private async apply(ctx: EditorWrites, side: 'before' | 'after'): Promise<void> {
    if (this.state !== 'deflated') throw new Error(`apply in state ${this.state}`);
    const list = [...this.changes.values()];
    const deflated = list.map((c) => c[side] ?? null);
    const raws = await ctx.inflate(deflated);
    ctx.writeRaster(
      this.layerId,
      list.map((c, i) => ({ key: c.key, raw: raws[i], deflated: deflated[i] })),
    );
  }

  undo(ctx: EditorWrites): Promise<void> {
    return this.apply(ctx, 'before');
  }

  redo(ctx: EditorWrites): Promise<void> {
    return this.apply(ctx, 'after');
  }

  async spill(store: SpillStore, key: string): Promise<number> {
    if (this.state !== 'deflated') return 0; // still compressing: try again next time
    const blob = packChanges([...this.changes.values()]);
    await store.put(key, blob);
    for (const c of this.changes.values()) {
      c.before = undefined;
      c.after = undefined;
    }
    this.state = 'spilled';
    return blob.length;
  }

  async unspill(store: SpillStore, key: string): Promise<void> {
    if (this.state !== 'spilled') return;
    const restored = unpackChanges(await store.get(key));
    for (const r of restored) {
      const c = this.changes.get(r.key);
      if (c) {
        c.before = r.before;
        c.after = r.after;
      }
    }
    await store.delete(key);
    this.state = 'deflated';
  }

  async dispose(store: SpillStore, key: string): Promise<void> {
    if (this.state === 'spilled') await store.delete(key);
    this.changes.clear();
  }
}

/** Several commands as one undo step ("Delete layer" = its tiles + the document edit). Applied
 * in order; undone in reverse. */
export class CompositeCommand implements Command<EditorWrites> {
  readonly label: string;
  readonly parts: Command<EditorWrites>[];
  constructor(label: string, parts: Command<EditorWrites>[]) {
    this.label = label;
    this.parts = parts;
  }
  ramBytes(): number {
    return this.parts.reduce((s, p) => s + p.ramBytes(), 0);
  }
  async undo(ctx: EditorWrites): Promise<void> {
    for (const p of [...this.parts].reverse()) await p.undo(ctx);
  }
  async redo(ctx: EditorWrites): Promise<void> {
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

// ------------------------------------------------------------------------------ helpers

/** Byte equality where null means "no tile", which equals an all-zero tile. */
export function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === b) return true;
  if (!a || !b) return isAllZero(a) && isAllZero(b);
  if (a.length !== b.length) return false;
  // Word-at-a-time when both are aligned (tiles always are): sealing a big lasso edit compares
  // dozens of 256 kB tiles on the main thread.
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0 && a.length % 4 === 0) {
    const wa = new Uint32Array(a.buffer, a.byteOffset, a.length / 4);
    const wb = new Uint32Array(b.buffer, b.byteOffset, b.length / 4);
    for (let i = 0; i < wa.length; i++) if (wa[i] !== wb[i]) return false;
    return true;
  }
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function isAllZero(x: Uint8Array | null): boolean {
  return !x || isZero(x);
}

/** [u32 count] then per change [u32 key][i32 beforeLen (-1 = null)][bytes][i32 afterLen][bytes]. */
function packChanges(changes: TileChange[]): Uint8Array {
  const size = 4 + changes.reduce((s, c) => s + 12 + (c.before?.length ?? 0) + (c.after?.length ?? 0), 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, changes.length, true);
  let o = 4;
  const put = (b: Uint8Array | null | undefined) => {
    view.setInt32(o, b ? b.length : -1, true);
    o += 4;
    if (b) {
      out.set(b, o);
      o += b.length;
    }
  };
  for (const c of changes) {
    view.setUint32(o, c.key, true);
    o += 4;
    put(c.before);
    put(c.after);
  }
  return out;
}

function unpackChanges(blob: Uint8Array): Array<{ key: number; before: Uint8Array | null; after: Uint8Array | null }> {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const count = view.getUint32(0, true);
  let o = 4;
  const take = () => {
    const len = view.getInt32(o, true);
    o += 4;
    if (len < 0) return null;
    const b = blob.slice(o, o + len);
    o += len;
    return b;
  };
  const out = [];
  for (let i = 0; i < count; i++) {
    const key = view.getUint32(o, true);
    o += 4;
    const before = take();
    const after = take();
    out.push({ key, before, after });
  }
  return out;
}
