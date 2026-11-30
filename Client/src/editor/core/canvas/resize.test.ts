import { describe, expect, it } from 'vitest';
import { tileKey } from '../../../engine/maskTiles';
import { hashBytes } from '../atlas/detailResample';
import { ConflictError, Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, findLayer } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { anchorFractions, anchorOffset, ANCHORS, keptRect, mapCanvasSpec, mapObject, mapParentRect, mapVectorItem, planCrop, planResize, remapTiles, shiftTiles } from './resize';
import { applyResize } from './resizeCommand';

describe('resize maths', () => {
  it('9-way anchors split the size change 0 / half / all', () => {
    expect(ANCHORS).toHaveLength(9);
    expect(anchorFractions('nw')).toEqual({ fx: 0, fy: 0 });
    expect(anchorFractions('c')).toEqual({ fx: 0.5, fy: 0.5 });
    expect(anchorFractions('se')).toEqual({ fx: 1, fy: 1 });
    expect(anchorFractions('s')).toEqual({ fx: 0.5, fy: 1 });
    const from = { width: 4096, height: 2048 };
    const to = { width: 6144, height: 2048 };
    expect(anchorOffset(from, to, 'w')).toEqual({ ox: 0, oy: 0 });
    expect(anchorOffset(from, to, 'c')).toEqual({ ox: 1024, oy: 0 });
    expect(anchorOffset(from, to, 'e')).toEqual({ ox: 2048, oy: 0 });
    // Shrinking from the centre shifts content left; offsets snap to 8 px.
    expect(anchorOffset({ width: 1000, height: 1000 }, { width: 501, height: 1000 }, 'c')).toEqual({ ox: -248, oy: 0 });
  });

  it('scale content stretches; keep content shifts; sizes are clamped to 256..16384', () => {
    const s = planResize({ width: 4096, height: 2048 }, { width: 8192, height: 4096 }, 'c', true);
    expect(s).toMatchObject({ sx: 2, sy: 2, s: 2, ox: 0, oy: 0 });
    const k = planResize({ width: 4096, height: 2048 }, { width: 100, height: 99999 }, 'nw', false);
    expect(k.to).toEqual({ width: 256, height: 16384 });
    const c = planCrop({ width: 4096, height: 2048 }, { x: 1001, y: 500, width: 1000, height: 600 });
    expect(c).toMatchObject({ ox: -1000, oy: -504, to: { width: 1000, height: 600 } });
    expect(keptRect(planResize({ width: 1000, height: 1000 }, { width: 2000, height: 1000 }, 'e', false))).toEqual({ x: 1000, y: 0, width: 1000, height: 1000 });
  });

  it('maps stamps, vector items, the canvas spec and the detail rect', () => {
    const keep = planResize({ width: 1000, height: 1000 }, { width: 2000, height: 1000 }, 'e', false);
    expect(mapObject(keep, { id: 'o', asset: 'a', x: 10, y: 20 })).toEqual({ id: 'o', asset: 'a', x: 1010, y: 20 });
    const scale = planResize({ width: 1000, height: 1000 }, { width: 2000, height: 2000 }, 'c', true);
    expect(mapObject(scale, { id: 'o', asset: 'a', x: 10, y: 20, scale: 0.5 })).toEqual({ id: 'o', asset: 'a', x: 20, y: 40, scale: 1 });
    const crop = planCrop({ width: 4096, height: 4096 }, { x: 2048, y: 0, width: 1024, height: 1024 });
    expect(mapObject(crop, { id: 'gone', asset: 'a', x: 10, y: 20 })).toBeNull();
    const label = mapVectorItem(scale, 'labels', { id: 'l', layer: 'L', text: 'Hi', x: 100, y: 50, font: 'f', size: 30, colour: '#000000', spline: [0, 0, 10, 5] });
    expect(label).toMatchObject({ x: 200, y: 100, size: 60, spline: [0, 0, 20, 10] });
    const light = mapVectorItem(keep, 'lights', { id: 'q', layer: 'L', x: 5, y: 5, bright: 20, dim: 40, colour: '#ffffff' });
    expect(light).toMatchObject({ x: 1005, y: 5, bright: 20, dim: 40 });
    const wall = mapVectorItem(scale, 'walls', { id: 'w', layer: 'L', points: [0, 0, 10, 10] });
    expect(wall).toMatchObject({ points: [0, 0, 20, 20] });
    const doc = createDocument({ mode: 'battlemap', width: 1400, height: 1400 });
    const spec = mapCanvasSpec(scale, doc.canvas);
    expect(spec.width).toBe(2000);
    expect(spec.grid.pxPerSquare).toBe(doc.canvas.grid.pxPerSquare * 2);
    expect(spec.units.perPixel).toBeCloseTo(doc.canvas.units.perPixel / 2);
    expect(mapCanvasSpec(planResize({ width: 1400, height: 1400 }, { width: 1500, height: 1400 }, 'e', false), doc.canvas).grid.offsetX).toBe(104); // +100 snapped to 8 px
    const parent = { projectId: 'p', rect: { x: 100, y: 100, width: 500, height: 500 } };
    expect(mapParentRect(keep, parent)!.rect).toEqual({ x: -400, y: 100, width: 1000, height: 500 });
    expect(mapParentRect(scale, parent)).toBe(parent);
  });

  it('shifts tiles by whole mask px with zero padding (golden)', () => {
    const ts = 4;
    const src = new Map<number, Uint8Array>([[tileKey(0, 0), Uint8Array.from({ length: 16 }, (_, i) => i + 1)]]);
    // Shift right/down by 2: the tile's top-left 2x2 lands at (2,2) of tile 0; the rest spills into tiles 1, 4097...
    const out = shiftTiles({ tileSize: ts, channels: 1 }, src, 4, 4, 8, 8, 2, 2);
    expect([...out.keys()].sort((a, b) => a - b)).toEqual([tileKey(0, 0), tileKey(1, 0), tileKey(0, 1), tileKey(1, 1)]);
    expect([...out.get(tileKey(0, 0))!]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 5, 6]);
    expect([...out.get(tileKey(1, 1))!]).toEqual([11, 12, 0, 0, 15, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    // Shift left by 3 into a 1-px wide canvas: only column 3 survives.
    const crop = shiftTiles({ tileSize: ts, channels: 1 }, src, 4, 4, 1, 4, -3, 0);
    expect([...crop.get(tileKey(0, 0))!]).toEqual([4, 0, 0, 0, 8, 0, 0, 0, 12, 0, 0, 0, 16, 0, 0, 0]);
    // RGBA keeps its 4 bytes per px.
    const rgba = new Map([[0, Uint8Array.from({ length: 64 }, (_, i) => i)]]);
    const moved = shiftTiles({ tileSize: ts, channels: 4 }, rgba, 4, 4, 4, 4, 1, 0);
    expect([...moved.get(0)!.subarray(0, 8)]).toEqual([0, 0, 0, 0, 0, 1, 2, 3]);
  });

  it('scale-content remap is the integer bilinear resample (golden hash)', () => {
    const ts = 512;
    const t = new Uint8Array(ts * ts);
    for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) t[y * ts + x] = (x * 7 + y * 3) & 255;
    const plan = planResize({ width: 1024, height: 1024 }, { width: 2048, height: 1024 }, 'c', true);
    const out = remapTiles(plan, { tileSize: ts, channels: 1, scale: 0.5 }, new Map([[0, t]]));
    expect([...out.keys()]).toEqual([0, 1]);
    const h = [...out.values()].reduce((acc, b) => hashBytes(b, acc), 0x811c9dc5);
    expect(h).toBe(GOLDEN_SCALE_HASH);
  });
});

// Pinned from the first run: changing the resampler changes every scaled map.
const GOLDEN_SCALE_HASH = 1239894291;

// ------------------------------------------------------------------------------ editor round trip

class FakeServer implements ProjectApi {
  revision = 1;
  document: MapProjectDoc;
  tiles = new Map<string, Uint8Array>();
  constructor(doc: MapProjectDoc) {
    this.document = doc;
  }
  async saveDocument(_id: string, revision: number, document: MapProjectDoc) {
    if (revision !== this.revision) throw new ConflictError(this.revision);
    this.document = structuredClone(document);
    return { revision: ++this.revision };
  }
  async missingTiles(_id: string, hashes: string[]) {
    return hashes.filter((h) => !this.tiles.has(h));
  }
  async putTile(_id: string, hash: string, bytes: Uint8Array) {
    this.tiles.set(hash, bytes.slice());
  }
  async fetchTiles(_id: string, hashes: string[]) {
    return new Map(hashes.filter((h) => this.tiles.has(h)).map((h) => [h, this.tiles.get(h)!]));
  }
}

async function open(server: FakeServer, journal = new MemoryJournalStore()) {
  return Editor.open(
    { id: 'p1', name: 'Test', revision: server.revision, document: server.document },
    { api: server, codec: syncCodec, journalStore: journal, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

function landChecksum(ed: Editor): number {
  return ed.raster.get('land')!.checksum();
}

describe('applyResize', () => {
  it('keep content: one undo step; land, stamps and labels move with the anchor; undo/redo exact', async () => {
    const server = new FakeServer(createDocument({ mode: 'atlas', width: 2048, height: 1024 }));
    const journal = new MemoryJournalStore();
    const ed = await open(server, journal);
    await ed.editRaster('land', 'Land', (s) => s.writeRegion(10, 10, 20, 20, new Uint8Array(400).fill(255)));
    const stamps = await ed.addLayer('stamps', 'Trees');
    await ed.editObjects(stamps, 'Place', { put: [{ id: 'o1', asset: 'a', x: 40, y: 40 }], remove: [] });
    const labels = await ed.addLayer('labels', 'Names');
    await ed.editVector('labels', 'Label', { put: [{ id: 'l1', layer: labels, text: 'Here', x: 100, y: 60, font: 'f', size: 20, colour: '#000000' }], remove: [] });
    const before = landChecksum(ed);
    const steps = ed.history.snapshot().labels.length;

    // Grow to the right, content anchored east: everything moves +2048.
    const out = await applyResize(ed, planResize({ width: 2048, height: 1024 }, { width: 4096, height: 1024 }, 'e', false), 'Canvas size');
    expect(out).toMatchObject({ width: 4096, height: 1024, removed: 0 });
    expect(ed.history.snapshot().labels).toHaveLength(steps + 1);
    expect(ed.doc.canvas.width).toBe(4096);
    const land = ed.raster.get('land')!;
    expect(land.width).toBe(4096);
    expect(land.sample(2048 + 30, 30)).toBe(255);
    expect(land.sample(30, 30)).toBe(0);
    expect(ed.doc.objects[stamps][0]).toMatchObject({ x: 2088, y: 40 });
    expect(ed.doc.labels[0]).toMatchObject({ x: 2148, y: 60 });
    expect(findLayer(ed.doc, labels)).toBeTruthy();

    await ed.undo();
    expect(ed.doc.canvas.width).toBe(2048);
    expect(ed.raster.get('land')!.width).toBe(2048);
    expect(landChecksum(ed)).toBe(before);
    expect(ed.doc.objects[stamps][0]).toMatchObject({ x: 40 });
    expect(ed.doc.labels[0]).toMatchObject({ x: 100 });
    await ed.redo();
    expect(ed.raster.get('land')!.sample(2048 + 30, 30)).toBe(255);
    const after = landChecksum(ed);

    // Saves, and a fresh editor from the server matches.
    expect(await ed.save()).toBe(true);
    const reopened = await open(server);
    expect(reopened.doc.canvas.width).toBe(4096);
    expect(landChecksum(reopened)).toBe(after);
  });

  it('crop drops what falls outside and replays from the journal exactly', async () => {
    const server = new FakeServer(createDocument({ mode: 'atlas', width: 2048, height: 2048 }));
    const journal = new MemoryJournalStore();
    const ed = await open(server, journal);
    await ed.editRaster('land', 'Land', (s) => s.writeRegion(600, 600, 40, 40, new Uint8Array(1600).fill(200)));
    const stamps = await ed.addLayer('stamps', 'Trees');
    await ed.editObjects(stamps, 'Place', { put: [{ id: 'in', asset: 'a', x: 1300, y: 1300 }, { id: 'out', asset: 'a', x: 50, y: 50 }], remove: [] });
    expect(await ed.save()).toBe(true);
    await applyResize(ed, planCrop({ width: 2048, height: 2048 }, { x: 1024, y: 1024, width: 1024, height: 1024 }), 'Crop');
    expect(ed.doc.objects[stamps].map((o) => o.id)).toEqual(['in']);
    expect(ed.doc.objects[stamps][0]).toMatchObject({ x: 276, y: 276 });
    expect(ed.raster.get('land')!.sample(1240 - 1024, 1240 - 1024)).toBe(200);
    const want = landChecksum(ed);
    // Crash before saving: a new editor recovers the journal onto the saved revision.
    const recovered = await open(server, journal);
    expect(recovered.recoverable).toBeTruthy();
    await recovered.recover();
    expect(recovered.doc.canvas).toMatchObject({ width: 1024, height: 1024 });
    expect(landChecksum(recovered)).toBe(want);
    expect(recovered.doc.objects[stamps].map((o) => o.id)).toEqual(['in']);
  });

  it('scale content doubles the land and the stamp scale', async () => {
    const server = new FakeServer(createDocument({ mode: 'atlas', width: 1024, height: 1024 }));
    const ed = await open(server);
    await ed.editRaster('land', 'Land', (s) => s.writeRegion(100, 100, 50, 50, new Uint8Array(2500).fill(255)));
    const stamps = await ed.addLayer('stamps', 'Trees');
    await ed.editObjects(stamps, 'Place', { put: [{ id: 'o', asset: 'a', x: 300, y: 300 }], remove: [] });
    await applyResize(ed, planResize({ width: 1024, height: 1024 }, { width: 2048, height: 2048 }, 'c', true), 'Scale');
    expect(ed.raster.get('land')!.sample(250 * 2, 250 * 2)).toBe(255);
    expect(ed.doc.objects[stamps][0]).toMatchObject({ x: 600, y: 600, scale: 2 });
  });
});
