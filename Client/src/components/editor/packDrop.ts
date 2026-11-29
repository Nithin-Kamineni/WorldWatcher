/** Files from a drop or a folder picker, with their paths relative to what was dropped - the
 * input of `planPackUpload` (editor/core/assets/packUpload.ts). A dropped FOLDER is walked
 * recursively through the File and Directory Entries API (Chromium/Edge/Firefox); loose files
 * come back with just their names. */
import type { PackFile } from '../../editor/core/assets/packUpload';

interface EntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?(ok: (f: File) => void, fail: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (entries: EntryLike[]) => void, fail: (e: unknown) => void): void };
}

/** Folder walks stop here (a dropped drive root must not hang the tab). */
const MAX_FILES = 5000;

async function walk(entry: EntryLike, out: PackFile[]): Promise<void> {
  if (out.length >= MAX_FILES) return;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, fail) => entry.file!(ok, fail));
    out.push({ file, path: entry.fullPath.replace(/^\/+/, '') || file.name });
    return;
  }
  if (!entry.isDirectory || !entry.createReader) return;
  const reader = entry.createReader();
  // readEntries returns batches (~100 in Chromium) until an empty one.
  for (;;) {
    const batch = await new Promise<EntryLike[]>((ok, fail) => reader.readEntries(ok, fail));
    if (!batch.length) break;
    for (const e of batch) await walk(e, out);
  }
}

export async function filesFromDrop(dt: DataTransfer): Promise<PackFile[]> {
  const entries: EntryLike[] = [];
  for (const item of [...dt.items]) {
    const getEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry;
    const e = item.kind === 'file' && getEntry ? getEntry.call(item) : null;
    if (e) entries.push(e);
  }
  if (!entries.length) return [...dt.files].map((file) => ({ file, path: file.name }));
  const out: PackFile[] = [];
  for (const e of entries) await walk(e, out);
  return out;
}

/** An `<input webkitdirectory>` pick: each file carries `webkitRelativePath` ("Pack/Sub/x.png"). */
export function filesFromInput(list: FileList | null): PackFile[] {
  return [...(list ?? [])].map((file) => ({ file, path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));
}
