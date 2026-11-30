/** Generates procedural props (core/props, ART5) off the main thread, ~5-60 ms each at 512², and
 * hands them back as ImageBitmaps (straight alpha, like a decoded stamp PNG - Pixi premultiplies
 * on upload). Raw bytes are cached in OPFS under `ww-props/v<PROPS_VERSION>/` so a reload does not
 * regenerate; any OPFS failure just means generating again. */
import { expose, transfer } from 'comlink';
import { generateProp, propCacheKey, PROPS_VERSION, type PropParams } from '../core/props';

export interface PropResult {
  bitmap: ImageBitmap;
  anchorX: number;
  anchorY: number;
}

type Dir = FileSystemDirectoryHandle;
let dirP: Promise<Dir | null> | null = null;

function cacheDir(): Promise<Dir | null> {
  if (!dirP) {
    dirP = (async () => {
      try {
        if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
        const root = await navigator.storage.getDirectory();
        const top = await root.getDirectoryHandle('ww-props', { create: true });
        // older versions' folders are stale: drop them
        for await (const name of (top as unknown as { keys(): AsyncIterable<string> }).keys()) {
          if (name !== `v${PROPS_VERSION}`) await top.removeEntry(name, { recursive: true }).catch(() => undefined);
        }
        return await top.getDirectoryHandle(`v${PROPS_VERSION}`, { create: true });
      } catch {
        return null;
      }
    })();
  }
  return dirP;
}

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_.-]/g, '_');

/** File layout: u32 width, u32 height, f32 anchorX, f32 anchorY, then RGBA8. */
async function readCached(key: string): Promise<{ w: number; h: number; ax: number; ay: number; rgba: Uint8ClampedArray } | null> {
  const dir = await cacheDir();
  if (!dir) return null;
  try {
    const f = await (await dir.getFileHandle(safe(key) + '.rgba')).getFile();
    const buf = await f.arrayBuffer();
    const dv = new DataView(buf);
    const w = dv.getUint32(0, true);
    const h = dv.getUint32(4, true);
    if (buf.byteLength !== 16 + w * h * 4) return null;
    return { w, h, ax: dv.getFloat32(8, true), ay: dv.getFloat32(12, true), rgba: new Uint8ClampedArray(buf, 16) };
  } catch {
    return null;
  }
}

async function writeCached(key: string, w: number, h: number, ax: number, ay: number, rgba: Uint8ClampedArray): Promise<void> {
  const dir = await cacheDir();
  if (!dir) return;
  try {
    const out = new Uint8Array(16 + rgba.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, w, true);
    dv.setUint32(4, h, true);
    dv.setFloat32(8, ax, true);
    dv.setFloat32(12, ay, true);
    out.set(rgba, 16);
    const handle = await dir.getFileHandle(safe(key) + '.rgba', { create: true });
    const wr = await handle.createWritable();
    await wr.write(out);
    await wr.close();
  } catch {
    /* cache is best-effort */
  }
}

async function toBitmap(rgba: Uint8ClampedArray, w: number, h: number): Promise<ImageBitmap> {
  const data = new Uint8ClampedArray(rgba.length);
  data.set(rgba);
  // Premultiplied, like every stamp bitmap (render/objectTextures.ts explains why).
  return createImageBitmap(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, w, h), { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
}

const api = {
  async generate(id: string, seed: number, params?: PropParams): Promise<PropResult> {
    const key = propCacheKey(id, seed, params);
    const hit = await readCached(key);
    if (hit) {
      const bitmap = await toBitmap(hit.rgba, hit.w, hit.h);
      return transfer({ bitmap, anchorX: hit.ax, anchorY: hit.ay }, [bitmap]);
    }
    const img = generateProp(id, seed, params);
    void writeCached(key, img.width, img.height, img.anchorX, img.anchorY, img.rgba);
    const bitmap = await toBitmap(img.rgba, img.width, img.height);
    return transfer({ bitmap, anchorX: img.anchorX, anchorY: img.anchorY }, [bitmap]);
  },
};

export type PropsWorkerApi = typeof api;
expose(api);
