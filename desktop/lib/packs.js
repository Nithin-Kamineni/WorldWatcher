// The Wonderdraft community-pack listing behind window.worldwatcherDesktop.wonderdraftAssets().
// Pure node (no Electron) so it is testable: `node --test lib/packs.test.js`.
// A pack is a folder or a .zip in the assets root - the same rule the importer uses
// (Database/Maintainance/importer/wonderdraft/community.py); a folder wins over a zip of the same name.
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export const IMAGE_EXT = new Set(['.png', '.webp', '.jpg', '.jpeg', '.gif', '.svg', '.bmp', '.tga', '.avif']);
/** Per-pack scan cap: a Forgotten Adventures pack is ~40k files; the count is a hint, not an audit. */
export const PACK_SCAN_CAP = 50_000;

/** Recursive image count, breadth-first, stopping at `cap`. */
export async function countImages(/** @type {string} */ dir, cap = PACK_SCAN_CAP) {
  let count = 0;
  const queue = [dir];
  while (queue.length && count < cap) {
    const d = /** @type {string} */ (queue.shift());
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) queue.push(path.join(d, e.name));
      else if (IMAGE_EXT.has(path.extname(e.name).toLowerCase()) && ++count >= cap) break;
    }
  }
  return count;
}

/** Image entries in a zip, from its central directory (no decompression). -1 if unreadable. */
export async function countZipImages(/** @type {string} */ file, cap = PACK_SCAN_CAP) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return -1;
    const entries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    let p = 0;
    let count = 0;
    for (let n = 0; n < entries && p + 46 <= cd.length && count < cap; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) return -1;
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (!name.endsWith('/') && !name.includes('__MACOSX') && IMAGE_EXT.has(path.extname(name).toLowerCase())) count++;
      p += 46 + nameLen + extraLen + commentLen;
    }
    return count;
  } catch {
    return -1;
  } finally {
    await fh?.close();
  }
}

/**
 * Packs in a Wonderdraft assets root: `{ root, packs: [{ name, path, fileCount, kind }] }`, or
 * `{ root: null, packs: [] }` when the folder does not exist.
 * @param {string} root
 */
export async function listWonderdraftPacks(root) {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return { root: null, packs: [] };
  }
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const taken = new Set(folders.map((n) => n.toLowerCase()));
  const zips = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.zip'))
    .map((e) => e.name)
    .filter((n) => !taken.has(n.slice(0, -4).toLowerCase()));
  const packs = await Promise.all([
    ...folders.map(async (name) => ({ name, path: path.join(root, name), fileCount: await countImages(path.join(root, name)), kind: /** @type {const} */ ('folder') })),
    ...zips.map(async (file) => ({ name: file.slice(0, -4), path: path.join(root, file), fileCount: await countZipImages(path.join(root, file)), kind: /** @type {const} */ ('zip') })),
  ]);
  packs.sort((a, b) => a.name.localeCompare(b.name));
  return { root, packs };
}
