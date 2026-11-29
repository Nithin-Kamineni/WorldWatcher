/** The crash-recovery journal (Plan/04 charter S5, Plan/05 §1.2).
 *
 * After every committed write the editor appends a record here (OPFS in the browser). A save
 * resets the journal to a `base` record naming the revision it saved. If the tab dies - killed,
 * crashed, power cut - reopening the project finds records after the base and offers "Recover
 * unsaved changes?"; replaying them onto the saved revision reproduces the state exactly.
 *
 * Records are state WRITES, not commands (see commands.ts EditorWrites): an undo journals the
 * writes it made, so replay needs no knowledge of history. Raster records carry the deflated
 * tile bytes they installed.
 *
 * Format: frames of [u32 frameLen][u32 headerLen][header JSON][payload]. A frame cut short by a
 * crash mid-append is ignored, never fatal. Pure except the stores; `journal.test.ts`. */
import type { DocWrite } from '../commands/commands';
import type { ObjectDelta } from '../document/objects';
import type { VectorCollection, VectorDelta } from '../document/vector';

export type JournalRecord =
  | { t: 'base'; projectId: string; revision: number; at: number }
  | { t: 'doc'; writes: DocWrite[] }
  | { t: 'raster'; layer: string; tiles: Array<{ key: number; bytes: Uint8Array | null }> }
  /** Phase 4: a placed-object delta on one stamps layer (Editor.writeObjects). */
  | { t: 'objects'; layer: string; delta: ObjectDelta }
  /** Phase 5: a path / territory / shape delta (Editor.writeVector). */
  | { t: 'vector'; coll: VectorCollection; delta: VectorDelta };

const enc = new TextEncoder();
const dec = new TextDecoder();

export function encodeRecord(rec: JournalRecord): Uint8Array {
  let header: unknown = rec;
  let payload: Uint8Array[] = [];
  if (rec.t === 'raster') {
    header = { t: 'raster', layer: rec.layer, tiles: rec.tiles.map((x) => ({ key: x.key, len: x.bytes ? x.bytes.length : -1 })) };
    payload = rec.tiles.flatMap((x) => (x.bytes ? [x.bytes] : []));
  }
  const h = enc.encode(JSON.stringify(header));
  const payloadLen = payload.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(8 + h.length + payloadLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, true);
  view.setUint32(4, h.length, true);
  out.set(h, 8);
  let o = 8 + h.length;
  for (const p of payload) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Every complete record in a journal file, in order. A torn last frame is dropped. */
export function decodeJournal(bytes: Uint8Array): JournalRecord[] {
  const out: JournalRecord[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  while (o + 8 <= bytes.length) {
    const frameLen = view.getUint32(o, true);
    const headerLen = view.getUint32(o + 4, true);
    if (frameLen < 8 + headerLen || o + frameLen > bytes.length) break; // torn tail
    let header: { t: string; layer?: string; tiles?: Array<{ key: number; len: number }> } & Record<string, unknown>;
    try {
      header = JSON.parse(dec.decode(bytes.subarray(o + 8, o + 8 + headerLen)));
    } catch {
      break;
    }
    if (header.t === 'raster' && Array.isArray(header.tiles)) {
      let p = o + 8 + headerLen;
      const tiles = header.tiles.map((x) => {
        if (x.len < 0) return { key: x.key, bytes: null };
        const b = bytes.slice(p, p + x.len);
        p += x.len;
        return { key: x.key, bytes: b };
      });
      out.push({ t: 'raster', layer: String(header.layer), tiles });
    } else if (header.t === 'doc' || header.t === 'base' || header.t === 'objects' || header.t === 'vector') {
      out.push(header as unknown as JournalRecord);
    }
    o += frameLen;
  }
  return out;
}

export interface JournalStore {
  append(projectId: string, frame: Uint8Array): Promise<void>;
  read(projectId: string): Promise<Uint8Array | null>;
  /** Replace the whole journal with these bytes. */
  write(projectId: string, bytes: Uint8Array): Promise<void>;
  remove(projectId: string): Promise<void>;
}

export class MemoryJournalStore implements JournalStore {
  readonly files = new Map<string, Uint8Array>();
  async append(id: string, frame: Uint8Array): Promise<void> {
    const prev = this.files.get(id) ?? new Uint8Array(0);
    const next = new Uint8Array(prev.length + frame.length);
    next.set(prev, 0);
    next.set(frame, prev.length);
    this.files.set(id, next);
  }
  async read(id: string): Promise<Uint8Array | null> {
    return this.files.get(id) ?? null;
  }
  async write(id: string, bytes: Uint8Array): Promise<void> {
    this.files.set(id, bytes.slice());
  }
  async remove(id: string): Promise<void> {
    this.files.delete(id);
  }
}

/** Serialises appends so records land in commit order, and counts what is unsaved. */
export class Journal {
  private chain: Promise<void> = Promise.resolve();
  private projectId = '';
  /** Records appended since the last base. */
  pending = 0;
  failed = false;
  private readonly store: JournalStore;

  constructor(store: JournalStore) {
    this.store = store;
  }

  /** Start fresh at a saved revision (open, or after each successful save). */
  reset(projectId: string, revision: number): Promise<void> {
    this.projectId = projectId;
    this.pending = 0;
    return this.enqueue(() => this.store.write(projectId, encodeRecord({ t: 'base', projectId, revision, at: Date.now() })));
  }

  append(rec: Exclude<JournalRecord, { t: 'base' }>): Promise<void> {
    if (!this.projectId) return Promise.resolve();
    this.pending++;
    const frame = encodeRecord(rec);
    const id = this.projectId;
    return this.enqueue(() => this.store.append(id, frame));
  }

  idle(): Promise<void> {
    return this.chain;
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.chain.then(fn).catch(() => {
      // OPFS refused (quota, private window). Editing goes on; the UI says crash recovery is off.
      this.failed = true;
    });
    this.chain = run;
    return run;
  }
}

export interface Recoverable {
  base: Extract<JournalRecord, { t: 'base' }>;
  records: Array<Exclude<JournalRecord, { t: 'base' }>>;
}

/** What a journal holds beyond its base, or null when there is nothing to recover. */
export async function readRecoverable(store: JournalStore, projectId: string): Promise<Recoverable | null> {
  let bytes: Uint8Array | null = null;
  try {
    bytes = await store.read(projectId);
  } catch {
    return null;
  }
  if (!bytes) return null;
  const recs = decodeJournal(bytes);
  const base = recs[0];
  if (!base || base.t !== 'base' || base.projectId !== projectId) return null;
  const records = recs.slice(1).filter((r): r is Exclude<JournalRecord, { t: 'base' }> => r.t !== 'base');
  return records.length ? { base, records } : null;
}
