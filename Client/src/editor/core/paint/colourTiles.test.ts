/** RGBA colour-paint storage end to end: the 4-channel tile store, the tile codec's size
 * detection, and an RGBA layer through undo / redo, save -> reload, and crash-journal replay.
 * Also pins that R8 layers (land, pre-Phase-3 colour layers) are untouched. */
import { beforeEach, describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { ConflictError, Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, findLayer } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { RGBA_TILE_BYTES, TILE_BYTES, deflateTile, encodeTile, inflateTile, sha256Hex } from '../raster/tileCodec';
import { registerBuiltinTools } from '../tools/builtinTools';
import type { PointerSample } from '../tools/types';
import { COLOUR_BRUSH_ID, colourFill, estimateColour, pickColour, setBrushColour } from './colourActions';
import { COLOUR_SCALE_FACTOR, isRgbaColourLayer, rasterStoreFormat, rgbaColourParams } from './colourLayer';

class FakeServer implements ProjectApi {
  revision = 1;
  document: MapProjectDoc;
  tiles = new Map<string, Uint8Array>();
  constructor(doc: MapProjectDoc) {
    this.document = doc;
  }
  async saveDocument(_id: string, revision: number, document: MapProjectDoc) {
    if (revision !== this.revision) throw new ConflictError(this.revision);
    for (const t of document.raster.tiles) if (!this.tiles.has(t.hash)) throw new Error(`422 missing ${t.hash}`);
    this.document = structuredClone(document);
    return { revision: ++this.revision };
  }
  async missingTiles(_id: string, hashes: string[]) {
    return hashes.filter((h) => !this.tiles.has(h));
  }
  async putTile(_id: string, hash: string, bytes: Uint8Array) {
    if ((await sha256Hex(bytes)) !== hash) throw new Error('hash mismatch');
    this.tiles.set(hash, bytes.slice());
  }
  async fetchTiles(_id: string, hashes: string[]) {
    return new Map(hashes.filter((h) => this.tiles.has(h)).map((h) => [h, this.tiles.get(h)!]));
  }
}

let server: FakeServer;
let journal: MemoryJournalStore;

async function open() {
  const editor = await Editor.open(
    { id: 'p1', name: 'Test', revision: server.revision, document: server.document },
    { api: server, codec: syncCodec, journalStore: journal, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  return editor;
}

const sample = (x: number, y: number, time = 0, alt = false): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time, button: 0, shift: false, alt, ctrl: false });

async function paint(editor: Editor, pts: Array<[number, number]>) {
  editor.setTool(COLOUR_BRUSH_ID);
  editor.pointerDown(sample(pts[0][0], pts[0][1], 0));
  pts.slice(1).forEach(([x, y], i) => editor.pointerMove(sample(x, y, (i + 1) * 16)));
  const last = pts[pts.length - 1];
  editor.pointerUp(sample(last[0], last[1], pts.length * 16));
  await editor.idle();
}

const groundId = (e: Editor) => e.doc.groups.flatMap((g) => g.layers).find(isRgbaColourLayer)!.id;

beforeEach(() => {
  server = new FakeServer(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
  journal = new MemoryJournalStore();
});

describe('RGBA tile store', () => {
  it('readRegion / writeRegion move 4 bytes per px; all-zero tiles vanish', () => {
    const s = new SparseMaskTiles({ width: 4096, height: 2048, scale: 0.25, tileSize: 512, channels: 4 });
    expect(s.tileBytes).toBe(RGBA_TILE_BYTES);
    const src = new Uint8Array(3 * 2 * 4).map((_, i) => i + 1);
    s.writeRegion(510, 100, 3, 2, src, 'set'); // straddles tiles 0 and 1
    expect(s.tileCount).toBe(2);
    expect([...s.readRegion(510, 100, 3, 2)]).toEqual([...src]);
    s.writeRegion(510, 100, 3, 2, new Uint8Array(24), 'set');
    expect(s.tileCount).toBe(0);
    expect(() => s.setTile(0, 0, new Uint8Array(TILE_BYTES))).toThrow();
    expect(s.stampDab({ x: 10, y: 10, radius: 50, hardness: 1, mode: 'add', strength: 1 })).toEqual([]);
  });

  it('the codec detects R8 vs RGBA tiles and hashes are stable', async () => {
    const r8 = new Uint8Array(TILE_BYTES).map((_, i) => i % 7);
    const rgba = new Uint8Array(RGBA_TILE_BYTES).map((_, i) => (i * 13) % 251);
    expect([...inflateTile(deflateTile(r8))]).toEqual([...r8]);
    const back = inflateTile(deflateTile(rgba));
    expect(back.length).toBe(RGBA_TILE_BYTES);
    expect(back.every((v, i) => v === rgba[i])).toBe(true);
    expect(inflateTile(deflateTile(r8), TILE_BYTES).length).toBe(TILE_BYTES);
    const e1 = await encodeTile(rgba);
    const e2 = await encodeTile(rgba.slice());
    expect(e1.hash).toBe(e2.hash);
    expect((await syncCodec.inflate([e1.bytes]))[0]!.length).toBe(RGBA_TILE_BYTES);
  });
});

describe('RGBA colour layers in the editor', () => {
  it('new atlas maps get an RGBA ground colour layer at half the raster scale; legacy layers stay R8', async () => {
    const editor = await open();
    const ground = findLayer(editor.doc, groundId(editor))!;
    expect(ground.params.format).toBe('rgba');
    const store = editor.rasterFor(ground.id);
    expect(store.channels).toBe(4);
    expect(store.scale).toBe(editor.doc.raster.scale * COLOUR_SCALE_FACTOR);
    expect(editor.rasterFor('land').channels).toBe(1);
    const legacy = await editor.addLayer('colourPaint', 'Old tint', { colour: '#336633' });
    expect(editor.rasterFor(legacy).channels).toBe(1);
    expect(editor.rasterFor(legacy).scale).toBe(editor.doc.raster.scale);
    expect(rasterStoreFormat(undefined, editor.doc.raster).channels).toBe(1);
  });

  it('a colour stroke is one undo step; undo / redo restore the bytes exactly', async () => {
    const editor = await open();
    editor.setActiveLayer(groundId(editor));
    setBrushColour(editor, '#aa3311');
    const store = editor.rasterFor(groundId(editor));
    await paint(editor, [
      [500, 500],
      [900, 520],
      [1400, 700],
    ]);
    expect(store.tileCount).toBeGreaterThan(0);
    const painted = store.checksum();
    expect(editor.history.snapshot().labels.at(-1)).toMatch(/Paint colour/);
    await editor.undo();
    expect(store.tileCount).toBe(0);
    await editor.redo();
    expect(store.checksum()).toBe(painted);
  });

  it('Alt+click with the colour brush picks a colour instead of painting', async () => {
    const editor = await open();
    editor.setActiveLayer(groundId(editor));
    editor.setTool(COLOUR_BRUSH_ID);
    editor.pointerDown(sample(3000, 1500, 0, true));
    editor.pointerUp(sample(3000, 1500, 0, true));
    await editor.idle();
    expect(editor.rasterFor(groundId(editor)).tileCount).toBe(0);
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('save -> reload brings back identical RGBA tiles (and the R8 land)', async () => {
    const editor = await open();
    editor.setActiveLayer(groundId(editor));
    await paint(editor, [
      [100, 100],
      [2000, 1000],
    ]);
    const id = groundId(editor);
    const sum = editor.rasterFor(id).checksum();
    expect(await editor.save()).toBe(true);
    expect(server.document.raster.tiles.some((t) => t.layer === id)).toBe(true);
    const reopened = await open();
    expect(reopened.rasterFor(id).channels).toBe(4);
    expect(reopened.rasterFor(id).checksum()).toBe(sum);
  });

  it('crash journal replays RGBA strokes and fills exactly', async () => {
    const editor = await open();
    await editor.save();
    editor.setActiveLayer(groundId(editor));
    await paint(editor, [
      [300, 300],
      [800, 900],
    ]);
    const r = await colourFill(editor, { mode: 'land', colour: 0x00ff00, opacity: 0.5 });
    expect(r.changed).toBe(false); // no land yet: nothing to fill... on an empty atlas
    await colourFill(editor, { mode: 'water', colour: 0x0000ff, opacity: 0.25 });
    const sum = editor.rasterFor(groundId(editor)).checksum();
    const reopened = await open();
    expect(reopened.recoverable).not.toBeNull();
    await reopened.recover();
    expect(reopened.rasterFor(groundId(reopened)).checksum()).toBe(sum);
  });

  it('bucket fill is one undo step and the CPU eyedropper sees the result', async () => {
    const editor = await open();
    const id = groundId(editor);
    await editor.setLayer(id, { params: rgbaColourParams('all') });
    const res = await colourFill(editor, { layerId: id, mode: 'region', x: 1000, y: 1000, colour: 0xff0000, opacity: 1 });
    expect(res.changed).toBe(true);
    expect(res.pixels).toBe(editor.rasterFor(id).maskWidth * editor.rasterFor(id).maskHeight);
    expect(editor.history.snapshot().labels.at(-1)).toMatch(/Fill area/);
    const pick = pickColour(editor, 1000, 1000);
    expect(pick.source).toBe('cpu');
    expect(pick.hex).toBe('#ff0000');
    await editor.undo();
    expect(editor.rasterFor(id).tileCount).toBe(0);
    // blend modes reach the estimate: multiply red over the base
    await editor.redo();
    await editor.setLayer(id, { blend: 'multiply', opacity: 1 });
    const [r, g, b] = estimateColour(editor, 1000, 1000);
    expect(g).toBe(0);
    expect(b).toBe(0);
    expect(r).toBeGreaterThan(0);
    expect(r).toBeLessThan(1);
  });

  it('the lasso fills / erases a colour layer through the colour fill, and refuses cut', async () => {
    const { lassoSelect, lassoFill, lassoErase, lassoCut } = await import('../tools/lassoActions');
    const editor = await open();
    const id = groundId(editor);
    editor.setActiveLayer(id);
    lassoSelect(editor, [
      { x: 100, y: 100 },
      { x: 900, y: 100 },
      { x: 900, y: 900 },
      { x: 100, y: 900 },
    ]);
    expect((await lassoFill(editor)).changed).toBe(true);
    expect(editor.rasterFor(id).tileCount).toBe(1);
    expect((await lassoCut(editor)).changed).toBe(false);
    expect(editor.notice?.message).toMatch(/do not work on colour layers/);
    expect((await lassoErase(editor)).changed).toBe(true);
    expect(editor.rasterFor(id).tileCount).toBe(0);
  });
});
