/** OPFS (the browser's private file system) backends for the crash journal and the undo spill
 * (Plan/04 §2: "Disk - OPFS for undo spill, crash-recovery journal and the asset cache").
 *
 * Both fall back to memory when OPFS is missing (old browser, some private windows); the editor
 * shows that crash recovery is off rather than pretending. */
import type { SpillStore } from '../commands/History';
import { MemorySpillStore } from '../commands/History';
import { MemoryJournalStore, type JournalStore } from './journal';

type Dir = FileSystemDirectoryHandle;

export function opfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.storage && typeof navigator.storage.getDirectory === 'function';
}

async function subdir(name: string): Promise<Dir> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(name, { create: true });
}

const safe = (name: string) => name.replace(/[^a-zA-Z0-9_.-]/g, '_');

async function readFile(dir: Dir, name: string): Promise<Uint8Array | null> {
  try {
    const handle = await dir.getFileHandle(safe(name));
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  } catch {
    return null;
  }
}

async function writeFile(dir: Dir, name: string, bytes: Uint8Array, append: boolean): Promise<void> {
  const handle = await dir.getFileHandle(safe(name), { create: true });
  const w = await handle.createWritable({ keepExistingData: append });
  if (append) await w.seek((await handle.getFile()).size);
  await w.write(bytes as Uint8Array<ArrayBuffer>);
  await w.close();
}

export class OpfsJournalStore implements JournalStore {
  private dir: Promise<Dir> = subdir('ww-journal');
  async append(id: string, frame: Uint8Array): Promise<void> {
    await writeFile(await this.dir, `${id}.bin`, frame, true);
  }
  async read(id: string): Promise<Uint8Array | null> {
    return readFile(await this.dir, `${id}.bin`);
  }
  async write(id: string, bytes: Uint8Array): Promise<void> {
    await writeFile(await this.dir, `${id}.bin`, bytes, false);
  }
  async remove(id: string): Promise<void> {
    try {
      await (await this.dir).removeEntry(safe(`${id}.bin`));
    } catch {
      /* already gone */
    }
  }
}

/** One directory per editor session under `ww-undo/`; sessions older than a day (a crash left
 * them behind) are swept when a new one starts. */
export class OpfsSpillStore implements SpillStore {
  private readonly name = `${Date.now()}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  private dir: Promise<Dir>;

  constructor() {
    this.dir = (async () => {
      const root = await subdir('ww-undo');
      const cutoff = Date.now() - 24 * 3600 * 1000;
      for await (const [entry] of (root as unknown as { entries(): AsyncIterable<[string, unknown]> }).entries()) {
        const born = Number(entry.split('-')[0]);
        if (Number.isFinite(born) && born < cutoff) await root.removeEntry(entry, { recursive: true }).catch(() => undefined);
      }
      return root.getDirectoryHandle(this.name, { create: true });
    })();
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    await writeFile(await this.dir, key, data, false);
  }
  async get(key: string): Promise<Uint8Array> {
    const d = await readFile(await this.dir, key);
    if (!d) throw new Error(`undo spill ${key} missing`);
    return d;
  }
  async delete(key: string): Promise<void> {
    try {
      await (await this.dir).removeEntry(safe(key));
    } catch {
      /* already gone */
    }
  }
  /** Remove this session's directory (editor closed cleanly). */
  async destroy(): Promise<void> {
    try {
      const root = await subdir('ww-undo');
      await root.removeEntry(this.name, { recursive: true });
    } catch {
      /* nothing to remove */
    }
  }
}

export function createJournalStore(): JournalStore {
  return opfsAvailable() ? new OpfsJournalStore() : new MemoryJournalStore();
}

export function createSpillStore(): SpillStore & { destroy?: () => Promise<void> } {
  return opfsAvailable() ? new OpfsSpillStore() : new MemorySpillStore();
}
