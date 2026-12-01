import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { ELEVATION_LAYER_ID } from '../document/elevation';
import { combineHeights, compositeOver, rasterizeImageMask, rasterizeImageRgba, type GrayImage, type RgbaImage } from './chatCommands';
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
const rgbaImages = new Map<string, RgbaImage>();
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
  // a left-to-right grey ramp 0..255 (256 x 4)
  images.set('/api/ramp', { width: 256, height: 4, data: Uint8Array.from({ length: 1024 }, (_, i) => i % 256) });
  // left half opaque red, right half fully transparent
  rgbaImages.set('/api/red-left', { width: 4, height: 2, data: Uint8Array.from([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 0]) });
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
    loadImageRgba: async (url) => {
      const img = rgbaImages.get(url);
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

describe('elevation.fromImage (UI10)', () => {
  const elev = () => editor.raster.get(ELEVATION_LAYER_ID)!;
  const h = (wx: number, wy: number) => elev().readRegion(Math.floor(wx * elev().scale), Math.floor(wy * elev().scale), 1, 1)[0];

  it('the defaults map grey to height linearly (the ramp is the identity)', () => {
    const img: GrayImage = { width: 256, height: 1, data: Uint8Array.from({ length: 256 }, (_, i) => i) };
    const out = rasterizeImageMask(img, { x: 0, y: 0, width: 256, height: 1 }, 1, 0, 0, 256, 1, { threshold: 128, softness: 255 });
    expect([...out]).toEqual([...img.data]);
  });

  it('makes the elevation layer, writes heights as ONE undo step; add / subtract saturate', async () => {
    expect(editor.doc.groups.flatMap((g) => g.layers).some((l) => l.kind === 'elevation')).toBe(false);
    const out = await run('elevation.fromImage', { url: '/api/ramp' });
    expect(out).toMatchObject({ applied: true, mode: 'replace', layerId: ELEVATION_LAYER_ID });
    // world x maps to grey x * 256 / 2048
    expect(Math.abs(h(1024, 500) - 128)).toBeLessThanOrEqual(2);
    expect(h(4, 500)).toBeLessThanOrEqual(2);
    expect(h(2044, 500)).toBeGreaterThanOrEqual(253);
    expect(editor.history.snapshot().labels).toEqual(['Elevation from image (via automation)']);
    await run('elevation.fromImage', { url: '/api/ramp', mode: 'add' });
    expect(h(2044, 500)).toBe(255);
    expect(Math.abs(h(512, 500) - 128)).toBeLessThanOrEqual(3);
    await run('elevation.fromImage', { url: '/api/all', mode: 'subtract', rect: { x: 0, y: 0, width: 1024, height: 1024 } });
    expect(h(512, 500)).toBe(0);
    expect(h(2044, 500)).toBe(255);
    await editor.undo();
    await editor.undo();
    await editor.undo();
    expect(elev().tileCount).toBe(0);
    expect(combineHeights(Uint8Array.from([200, 10]), Uint8Array.from([100, 30]), 'add')).toEqual(Uint8Array.from([255, 40]));
    expect(combineHeights(Uint8Array.from([200, 10]), Uint8Array.from([100, 30]), 'subtract')).toEqual(Uint8Array.from([100, 0]));
  });

  it('refuses battlemaps', async () => {
    editor = await open(createDocument({ mode: 'battlemap', width: 1024, height: 1024 }));
    const r = await registry.runBatch(host, [{ name: 'elevation.fromImage', args: { url: '/api/ramp' } }]);
    expect(r.error).toMatch(/atlas maps only/);
  });
});

describe('colour.fromImage (UI10)', () => {
  it('premultiplies, keeps the picture transparency, fades with alpha; over composites', () => {
    const img: RgbaImage = { width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 0]) };
    const out = rasterizeImageRgba(img, { x: 0, y: 0, width: 2, height: 1 }, 1, 0, 0, 2, 1);
    expect([...out]).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
    const half = rasterizeImageRgba(img, { x: 0, y: 0, width: 2, height: 1 }, 1, 0, 0, 2, 1, 0.5);
    expect([...half.subarray(0, 4)]).toEqual([128, 0, 0, 128]);
    // a transparent green px next to red must not bleed green in (premultiplied bilinear)
    const mid = rasterizeImageRgba(img, { x: 0, y: 0, width: 2, height: 1 }, 2, 1, 0, 2, 1);
    for (let i = 0; i < mid.length; i += 4) expect(mid[i + 1]).toBe(0);
    expect([...compositeOver(Uint8Array.from([0, 0, 200, 200]), Uint8Array.from([128, 0, 0, 128]))]).toEqual([128, 0, 100, 228]);
  });

  it('paints the existing colour layer by default; a named target without one makes a layer', async () => {
    const colourLayers = () => editor.doc.groups.flatMap((g) => g.layers).filter((l) => l.kind === 'colourPaint');
    const n0 = colourLayers().length;
    expect(n0).toBeGreaterThan(0); // a new atlas map starts with "Ground colour" (RGBA, land)
    const first = await run('colour.fromImage', { url: '/api/red-left', alpha: 0.5 });
    expect(colourLayers().length).toBe(n0);
    expect(first.layerId).toBe(colourLayers()[0].id);
    const out = await run('colour.fromImage', { url: '/api/red-left', target: 'all' });
    expect(colourLayers().length).toBe(n0 + 1);
    expect(out).toMatchObject({ applied: true, mode: 'over' });
    const id = out.layerId as string;
    const layer = editor.doc.groups.flatMap((g) => g.layers).find((l) => l.id === id)!;
    expect(layer.kind).toBe('colourPaint');
    expect(layer.params).toMatchObject({ format: 'rgba', target: 'all' });
    const store = editor.raster.get(id)!;
    const px = (wx: number, wy: number) => [...store.readRegion(Math.floor(wx * store.scale), Math.floor(wy * store.scale), 1, 1)];
    expect(px(200, 500)).toEqual([255, 0, 0, 255]);
    expect(px(1800, 500)).toEqual([0, 0, 0, 0]);
    const labels = editor.history.snapshot().labels;
    expect(labels[labels.length - 1]).toBe('Colour from image (via automation)');
    // a bad URL leaves no new layer
    const before = editor.doc.groups.flatMap((g) => g.layers).length;
    const r = await registry.runBatch(host, [{ name: 'colour.fromImage', args: { url: '/api/missing', layerId: undefined } }]);
    expect(r.ok).toBe(false);
    expect(editor.doc.groups.flatMap((g) => g.layers).length).toBe(before);
  });
});
