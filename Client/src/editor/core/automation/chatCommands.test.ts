import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { rasterizeImageMask, type GrayImage } from './chatCommands';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;
const images = new Map<string, GrayImage>();
let shots: number[] = [];

async function open(doc: MapProjectDoc): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

/** A w x h image: white (land) where `inside(x, y)`. */
function image(w: number, h: number, inside: (x: number, y: number) => boolean): GrayImage {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = inside(x, y) ? 255 : 0;
  return { width: w, height: h, data };
}

beforeEach(async () => {
  // 2048x1024 world -> the land store at 1:2 = 1024x512 mask px.
  editor = await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }));
  registry = createAutomationRegistry();
  shots = [];
  images.clear();
  images.set('/api/left', image(64, 32, (x) => x < 32));
  images.set('/api/all', image(8, 8, () => true));
  host = {
    editor: () => editor,
    viewSize: () => ({ width: 800, height: 600 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('n/a');
    },
    openProject: async () => editor,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('n/a');
    },
    loadImageMask: async (url) => {
      const img = images.get(url);
      if (!img) throw new Error('404');
      return img;
    },
    screenshot: async (size) => {
      shots.push(size);
      return { mediaType: 'image/png', data: 'iVBORw0KGgo=', width: size, height: size / 2 };
    },
  };
});

const run = async (name: string, args: unknown) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};

const land = () => editor.raster.get('land')!;
const at = (wx: number, wy: number) => land().readRegion(Math.floor(wx * land().scale), Math.floor(wy * land().scale), 1, 1)[0];

describe('rasterizeImageMask', () => {
  it('stretches the image over the rect, bilinear, with a soft ramp at the threshold', () => {
    const img: GrayImage = { width: 2, height: 1, data: new Uint8Array([0, 255]) };
    const out = rasterizeImageMask(img, { x: 0, y: 0, width: 8, height: 1 }, 1, 0, 0, 8, 1);
    // Monotonic from sea to land, all sea at the left edge and all land at the right.
    expect(out[0]).toBe(0);
    expect(out[7]).toBe(255);
    for (let i = 1; i < 8; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1]);
    expect(out.some((v) => v > 0 && v < 255)).toBe(true);
    const inv = rasterizeImageMask(img, { x: 0, y: 0, width: 8, height: 1 }, 1, 0, 0, 8, 1, { invert: true });
    expect(inv[0]).toBe(255);
    expect(inv[7]).toBe(0);
  });
});

describe('land.fromImage', () => {
  it('replaces the land with the mask as ONE undo step, with a soft coast', async () => {
    const out = await run('land.fromImage', { url: '/api/left' });
    expect(out).toMatchObject({ applied: true, mode: 'replace', image: { width: 64, height: 32 } });
    expect(at(100, 500)).toBe(255);
    expect(at(1900, 500)).toBe(0);
    // Around x = 1024 the coast ramps (anti-aliased), not a hard step.
    const row = land().readRegion(500, 200, 24, 1);
    expect([...row].some((v) => v > 0 && v < 255)).toBe(true);
    expect(editor.history.snapshot().labels).toEqual(['Land from image (via automation)']);
    await editor.undo();
    expect(land().tileCount).toBe(0);
  });

  it('add unions inside the rect only; subtract removes; replace clears outside the rect', async () => {
    await run('land.fromImage', { url: '/api/left' });
    await run('land.fromImage', { url: '/api/all', mode: 'add', rect: { x: 1536, y: 0, width: 256, height: 256 } });
    expect(at(1600, 100)).toBe(255);
    expect(at(1600, 600)).toBe(0);
    expect(at(100, 500)).toBe(255);
    await run('land.fromImage', { url: '/api/all', mode: 'subtract', rect: { x: 0, y: 0, width: 512, height: 512 } });
    expect(at(100, 100)).toBe(0);
    expect(at(100, 800)).toBe(255);
    await run('land.fromImage', { url: '/api/all', rect: { x: 0, y: 0, width: 512, height: 512 } });
    expect(at(100, 100)).toBe(255);
    expect(at(100, 800)).toBe(0);
    expect(at(1600, 100)).toBe(0);
  });

  it('refuses battlemaps, a missing host hook and a bad schema', async () => {
    expect(registry.check([{ name: 'land.fromImage', args: { url: '', mode: 'xor', threshold: 300 } }]).length).toBe(3);
    const noHook = { ...host, loadImageMask: undefined };
    const r1 = await registry.runBatch(noHook, [{ name: 'land.fromImage', args: { url: '/api/left' } }]);
    expect(r1.error).toMatch(/cannot load images/);
    editor = await open(createDocument({ mode: 'battlemap', width: 1024, height: 1024 }));
    const r2 = await registry.runBatch(host, [{ name: 'land.fromImage', args: { url: '/api/left' } }]);
    expect(r2.error).toMatch(/atlas maps only/);
  });
});

describe('view.screenshot and doc.query', () => {
  it('view.screenshot asks the host for the size and records nothing', async () => {
    expect(await run('view.screenshot', {})).toMatchObject({ mediaType: 'image/png', width: 512 });
    await run('view.screenshot', { size: 256 });
    expect(shots).toEqual([512, 256]);
    expect(registry.check([{ name: 'view.screenshot', args: { size: 4096 } }]).length).toBe(1);
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('doc.query returns the selected document keys', async () => {
    const out = await run('doc.query', { select: ['canvas', 'counts'] });
    expect(Object.keys(out)).toEqual(['canvas', 'counts']);
    expect(out.canvas).toMatchObject({ width: 2048, height: 1024 });
  });
});
