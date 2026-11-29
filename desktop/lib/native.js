// Native file capabilities behind window.worldwatcherDesktop (Client/src/desktop/shellApi.ts).
import { createWriteStream, promises as fsp } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app, dialog, net } from 'electron';

const IMAGE_EXT = new Set(['.png', '.webp', '.jpg', '.jpeg', '.gif', '.svg', '.bmp', '.tga', '.avif']);
/** Per-pack scan cap: a Forgotten Adventures pack is ~40k files; the count is a hint, not an audit. */
const PACK_SCAN_CAP = 50_000;

/** @param {{ suggestedName?: string; filters?: Array<{ name: string; extensions: string[] }> } | undefined} options */
function dialogOptions(options) {
  const name = String(options?.suggestedName ?? 'download').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  /** @type {import('electron').SaveDialogOptions} */
  const o = { defaultPath: path.join(app.getPath('downloads'), name) };
  if (Array.isArray(options?.filters) && options.filters.length) o.filters = [...options.filters, { name: 'All files', extensions: ['*'] }];
  return o;
}

/** @param {import('electron').BrowserWindow | null} win @param {ArrayBuffer | Uint8Array} data @param {any} options */
export async function saveFile(win, data, options) {
  const o = dialogOptions(options);
  const r = win ? await dialog.showSaveDialog(win, o) : await dialog.showSaveDialog(o);
  if (r.canceled || !r.filePath) return { saved: false };
  const buf = data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(/** @type {ArrayBuffer} */ (data));
  await fsp.writeFile(r.filePath, buf);
  return { saved: true, filePath: r.filePath };
}

/** Only the local backend: this is "save an export the app made", not a general downloader. */
function assertLocalUrl(/** @type {string} */ raw) {
  const u = new URL(raw);
  if (!/^https?:$/.test(u.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
    throw new Error(`saveUrl only downloads from the local backend, not ${u.origin}`);
  }
  return u;
}

/** Download `url` straight to disk (streamed in main - the bytes never touch the renderer). */
export async function saveUrl(/** @type {import('electron').BrowserWindow | null} */ win, /** @type {string} */ url, /** @type {any} */ options) {
  const u = assertLocalUrl(url);
  const o = dialogOptions(options);
  const r = win ? await dialog.showSaveDialog(win, o) : await dialog.showSaveDialog(o);
  if (r.canceled || !r.filePath) return { saved: false };
  const res = await net.fetch(u.toString());
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status} from ${u.pathname}`);
  const tmp = `${r.filePath}.part`;
  try {
    await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), createWriteStream(tmp));
    await fsp.rm(r.filePath, { force: true });
    await fsp.rename(tmp, r.filePath);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  return { saved: true, filePath: r.filePath };
}

export async function pickFolder(/** @type {import('electron').BrowserWindow | null} */ win, /** @type {string | undefined} */ title) {
  /** @type {import('electron').OpenDialogOptions} */
  const o = { title: title || 'Choose a folder', properties: ['openDirectory'] };
  const r = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

/** Recursive image count, breadth-first, stopping at `cap`. */
async function countImages(/** @type {string} */ dir, cap = PACK_SCAN_CAP) {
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

/** `%APPDATA%\Wonderdraft\assets` and the packs inside it. */
export async function wonderdraftAssets() {
  const root = process.env.WW_WONDERDRAFT_ASSETS ?? path.join(app.getPath('appData'), 'Wonderdraft', 'assets');
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return { root: null, packs: [] };
  }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort((a, b) => a.localeCompare(b));
  const packs = await Promise.all(dirs.map(async (name) => ({ name, path: path.join(root, name), fileCount: await countImages(path.join(root, name)) })));
  return { root, packs };
}
