/** Client helpers over the desktop shell (`shellApi.ts`), each with its browser fallback.
 * Nothing in the app may require the shell (Plan/04 §2.2): call these, never
 * `window.worldwatcherDesktop` directly. */
import { getDesktopShell, type AssetPackInfo, type DesktopSaveFileOptions } from './shellApi';

export { getDesktopShell } from './shellApi';

export function isDesktopShell(): boolean {
  return getDesktopShell() !== null;
}

// ---------------------------------------------------------------- saving

export type SaveOutcome = { saved: boolean; filePath?: string; via: 'shell' | 'file-picker' | 'download' };

interface FileSystemWritableLike {
  write(data: Blob | BufferSource): Promise<void>;
  close(): Promise<void>;
}
interface SaveFilePickerWindow {
  showSaveFilePicker?: (opts: { suggestedName?: string; types?: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<{ createWritable(): Promise<FileSystemWritableLike & WritableStream> }>;
}

const MIME_BY_EXT: Record<string, string> = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', json: 'application/json' };

function pickerTypes(options: DesktopSaveFileOptions) {
  return (options.filters ?? []).map((f) => ({
    description: f.name,
    accept: { [MIME_BY_EXT[f.extensions[0]?.toLowerCase() ?? ''] ?? 'application/octet-stream']: f.extensions.map((e) => `.${e}`) },
  }));
}

function anchorDownload(href: string, name: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** "Save as…" for a file the backend serves (an export's PNG at /assets/{id}/file).
 * Shell: native dialog, main downloads straight to disk - the bytes never enter this heap.
 * Browser: the File System Access save picker streaming the response to disk where supported
 * (Chrome/Edge), else a blob download with the suggested name (`<a download>` ignores the name
 * for a cross-origin URL, and the API is another origin). */
export async function saveUrlAs(url: string, options: DesktopSaveFileOptions): Promise<SaveOutcome> {
  const shell = getDesktopShell();
  if (shell?.capabilities.nativeSave) return { ...(await shell.saveUrl(url, options)), via: 'shell' };

  const picker = (window as Window & SaveFilePickerWindow).showSaveFilePicker;
  if (picker) {
    let handle;
    try {
      handle = await picker({ suggestedName: options.suggestedName, types: pickerTypes(options) });
    } catch (e) {
      if (isAbort(e)) return { saved: false, via: 'file-picker' };
      throw e;
    }
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
    await res.body.pipeTo(await handle.createWritable());
    return { saved: true, via: 'file-picker' };
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const href = URL.createObjectURL(await res.blob());
  anchorDownload(href, options.suggestedName);
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return { saved: true, via: 'download' };
}

/** "Save as…" for bytes the app already holds. */
export async function saveBytesAs(data: Uint8Array | ArrayBuffer, options: DesktopSaveFileOptions): Promise<SaveOutcome> {
  const shell = getDesktopShell();
  if (shell?.capabilities.nativeSave) return { ...(await shell.saveFile(data, options)), via: 'shell' };
  const blob = new Blob([data instanceof Uint8Array ? new Uint8Array(data) : data]);
  const picker = (window as Window & SaveFilePickerWindow).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: options.suggestedName, types: pickerTypes(options) });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return { saved: true, via: 'file-picker' };
    } catch (e) {
      if (isAbort(e)) return { saved: false, via: 'file-picker' };
      throw e;
    }
  }
  const href = URL.createObjectURL(blob);
  anchorDownload(href, options.suggestedName);
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return { saved: true, via: 'download' };
}

/** A file name from a map/project title: keeps letters, digits, spaces and a few marks. */
export function safeFileName(name: string, ext: string): string {
  const printable = Array.from(name, (c) => (c.charCodeAt(0) < 32 ? ' ' : c)).join('');
  const base = printable.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'map';
  return `${base}.${ext}`;
}

// ---------------------------------------------------------------- Wonderdraft assets

export type WonderdraftScan = { source: 'shell' | 'browser-picker'; root: string | null; packs: AssetPackInfo[] };

const IMAGE_RE = /\.(png|webp|jpe?g|gif|svg|bmp|tga|avif)$/i;
const BROWSER_SCAN_CAP = 20_000;

interface DirHandleLike {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<{ kind: 'file' | 'directory'; name: string }>;
}
interface DirectoryPickerWindow {
  showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' }) => Promise<DirHandleLike>;
}

/** True when the browser can at least let the DM pick the assets folder by hand. */
export function canPickAssetFolderInBrowser(): boolean {
  return typeof (window as Window & DirectoryPickerWindow).showDirectoryPicker === 'function';
}

async function countImagesInHandle(dir: DirHandleLike, cap: number): Promise<number> {
  let count = 0;
  const queue: DirHandleLike[] = [dir];
  while (queue.length && count < cap) {
    const d = queue.shift()!;
    for await (const entry of d.values()) {
      if (entry.kind === 'directory') queue.push(entry as unknown as DirHandleLike);
      else if (IMAGE_RE.test(entry.name) && ++count >= cap) break;
    }
  }
  return count;
}

/** The Wonderdraft asset packs. Shell: reads %APPDATA%\Wonderdraft\assets directly.
 * Browser: asks the DM to pick that folder (Chrome/Edge's directory picker); a browser can't
 * read %APPDATA% on its own. Null when neither is possible or the picker was cancelled. */
export async function scanWonderdraftAssets(): Promise<WonderdraftScan | null> {
  const shell = getDesktopShell();
  if (shell?.capabilities.wonderdraftAssets) return { source: 'shell', ...(await shell.wonderdraftAssets()) };
  const picker = (window as Window & DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) return null;
  let root: DirHandleLike;
  try {
    root = await picker({ id: 'wonderdraft-assets', mode: 'read' });
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
  const packs: AssetPackInfo[] = [];
  for await (const entry of root.values()) {
    if (entry.kind !== 'directory') continue;
    const dir = entry as unknown as DirHandleLike;
    packs.push({ name: dir.name, path: `${root.name}/${dir.name}`, fileCount: await countImagesInHandle(dir, BROWSER_SCAN_CAP) });
  }
  packs.sort((a, b) => a.name.localeCompare(b.name));
  return { source: 'browser-picker', root: root.name, packs };
}

// ---------------------------------------------------------------- GPU

export type GpuAdapterSummary = { webgpu: boolean; vendor: string | null; architecture: string | null; description: string | null; fallback: boolean; webglRenderer: string | null };

interface GpuNavigator {
  gpu?: { requestAdapter(opts?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<{ info?: { vendor?: string; architecture?: string; description?: string; device?: string; isFallbackAdapter?: boolean } } | null> };
}

/** Which GPU this page actually got: WebGPU's default adapter (no power hint - the shell forces the
 * discrete GPU; a browser picks for itself) and WebGL's unmasked renderer. */
export async function describeGpuAdapter(): Promise<GpuAdapterSummary> {
  let webglRenderer: string | null = null;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    webglRenderer = gl ? String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : null;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    /* no WebGL */
  }
  const gpu = (navigator as Navigator & GpuNavigator).gpu;
  const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null;
  const info = adapter?.info;
  return {
    webgpu: !!adapter,
    vendor: info?.vendor || null,
    architecture: info?.architecture || null,
    description: info?.description || info?.device || null,
    fallback: !!info?.isFallbackAdapter,
    webglRenderer,
  };
}
