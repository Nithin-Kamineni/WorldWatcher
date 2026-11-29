import { beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { rasterOwner } from '../document/rasterIds';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { sha256Hex } from '../raster/tileCodec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { brushForKey } from '../tools/terrainTools';
import type { PointerSample } from '../tools/types';
import { layerMaterials, splatRasterId, splatSlotOf } from './materials';
import { splatPixel } from './splat';
import { setLayerMaterials, slotSummary } from './texturePaintActions';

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

const sample = (x: number, y: number): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0, time: 0, button: 0, shift: false, alt: false, ctrl: false });

let server: FakeServer;
let journal: MemoryJournalStore;
let floorId: string;

async function open(store = journal) {
  const ed = await Editor.open(
    { id: 'p1', name: 'Test', revision: server.revision, document: server.document },
    { api: server, codec: syncCodec, journalStore: store, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

/** A texture stroke through the tool's own handlers. */
async function paint(ed: Editor, slot: number, from: [number, number], to: [number, number], opts: Record<string, number> = {}) {
  ed.setActiveLayer(floorId);
  const tool = slot < 0 ? 'textureEraser' : 'textureBrush';
  ed.setTool(tool);
  ed.setToolOptions(tool, { size: 300, hardness: 0.5, flow: 1, opacity: 1, material: Math.max(0, slot), ...opts });
  ed.pointerDown(sample(...from));
  for (let i = 1; i <= 8; i++) ed.pointerMove(sample(from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8));
  ed.pointerUp(sample(...to));
  await ed.idle();
}

const sums = (ed: Editor) => {
  // Every pixel's weights over all slots sum to <= 255.
  const n = layerMaterials(ed.activeLayer!, ed.doc.mode).length;
  const keys = new Set<number>();
  for (let s = 0; s < n; s++) for (const k of ed.raster.get(splatRasterId(floorId, s))?.keys() ?? []) keys.add(k);
  let max = 0;
  for (const k of keys) {
    const tiles = Array.from({ length: n }, (_, s) => ed.raster.get(splatRasterId(floorId, s))?.getTileByKey(k));
    for (let i = 0; i < 512 * 512; i++) {
      let sum = 0;
      for (const t of tiles) sum += t ? t[i] : 0;
      if (sum > max) max = sum;
    }
  }
  return max;
};

const checksums = (ed: Editor) => Object.fromEntries([...ed.raster].filter(([id]) => rasterOwner(id) === floorId).map(([id, s]) => [id, s.checksum()]));

beforeEach(() => {
  server = new FakeServer(createDocument({ mode: 'battlemap', width: 4096, height: 4096 }));
  journal = new MemoryJournalStore();
  floorId = server.document.groups.flatMap((g) => g.layers).find((l) => l.kind === 'texturePaint')!.id;
});

describe('splat raster ids', () => {
  it('slot 0 is the layer id itself; others are ~m<i>, and both map back to the layer', () => {
    expect(splatRasterId('texturePaint_x', 0)).toBe('texturePaint_x');
    expect(splatRasterId('texturePaint_x', 5)).toBe('texturePaint_x~m5');
    expect(splatSlotOf('texturePaint_x~m5')).toBe(5);
    expect(splatSlotOf('texturePaint_x')).toBe(0);
    expect(rasterOwner('texturePaint_x~m5')).toBe('texturePaint_x');
  });
});

describe('texture brush (multi-store strokes)', () => {
  it('B / E pick the texture brush while a texture layer is active', async () => {
    const ed = await open();
    ed.setActiveLayer(floorId);
    expect(brushForKey(ed, 'b')).toBe('textureBrush');
    expect(brushForKey(ed, 'e')).toBe('textureEraser');
  });

  it('painting material B over A lowers A in the same stroke: one undo step, weights sum <= 255', async () => {
    const ed = await open();
    await paint(ed, 0, [500, 500], [1500, 500]);
    const steps = ed.history.snapshot().labels.length;
    const a = ed.raster.get(splatRasterId(floorId, 0))!;
    const at = (store: typeof a) => store.sample(1000, 500);
    expect(at(a)).toBe(255);
    await paint(ed, 2, [1000, 300], [1000, 700]);
    const c = ed.raster.get(splatRasterId(floorId, 2))!;
    expect(ed.history.snapshot().labels.length).toBe(steps + 1); // ONE step for two stores
    expect(at(c)).toBe(255);
    expect(at(a)).toBe(0);
    expect(sums(ed)).toBeLessThanOrEqual(255);
    // Undo brings A back and removes C - both stores, one step.
    await ed.undo();
    expect(at(a)).toBe(255);
    expect(at(c)).toBe(0);
    await ed.redo();
    expect(at(a)).toBe(0);
    expect(at(c)).toBe(255);
  });

  it('low flow builds up but never past the opacity, however often the stroke passes', async () => {
    const ed = await open();
    ed.setActiveLayer(floorId);
    ed.setTool('textureBrush');
    ed.setToolOptions('textureBrush', { size: 400, hardness: 0.9, flow: 0.1, opacity: 0.5, material: 1, spacing: 0.1 });
    ed.pointerDown(sample(1000, 1000));
    for (let pass = 0; pass < 6; pass++) for (let i = 0; i <= 10; i++) ed.pointerMove(sample(900 + (pass % 2 ? 200 - i * 20 : i * 20), 1000));
    ed.pointerUp(sample(1000, 1000));
    await ed.idle();
    const v = ed.raster.get(splatRasterId(floorId, 1))!.sample(1000, 1000);
    expect(v).toBeGreaterThan(100);
    expect(v).toBeLessThanOrEqual(128);
  });

  it('the stroke matches the splatPixel reference byte for byte', async () => {
    const ed = await open();
    await paint(ed, 0, [500, 500], [1500, 500]);
    // One dab, hard tip: the centre gets t = opacity exactly.
    ed.setActiveLayer(floorId);
    ed.setTool('textureBrush');
    ed.setToolOptions('textureBrush', { size: 200, hardness: 0.99, flow: 1, opacity: 0.5, material: 2 });
    ed.pointerDown(sample(1000, 500));
    ed.pointerUp(sample(1000, 500));
    await ed.idle();
    const want = Array.from(splatPixel([255, 0, 0, 0], 2, 0.5, [0, 0, 0, 0]));
    const got = [0, 1, 2, 3].map((s) => ed.raster.get(splatRasterId(floorId, s))?.sample(1000, 500) ?? 0);
    expect(got).toEqual(want);
  });

  it('the eraser lowers every material at once', async () => {
    const ed = await open();
    await paint(ed, 0, [500, 500], [1500, 500]);
    await paint(ed, 1, [1000, 300], [1000, 700], { opacity: 0.5 });
    await paint(ed, -1, [800, 500], [1200, 500]);
    expect(ed.raster.get(splatRasterId(floorId, 0))!.sample(1000, 500)).toBe(0);
    expect(ed.raster.get(splatRasterId(floorId, 1))!.sample(1000, 500)).toBe(0);
    expect(ed.raster.get(splatRasterId(floorId, 0))!.sample(1400, 500)).toBe(255);
  });

  it('a locked layer refuses the stroke with a notice', async () => {
    const ed = await open();
    await ed.setLayer(floorId, { locked: true });
    await paint(ed, 0, [500, 500], [1500, 500]);
    expect(ed.raster.get(floorId)!.tileCount).toBe(0);
    expect(ed.notice?.message).toMatch(/locked/);
  });

  it('save uploads every slot store; reopening loads them byte for byte', async () => {
    const ed = await open();
    await paint(ed, 0, [500, 500], [2500, 500]);
    await paint(ed, 3, [1500, 200], [1500, 900]);
    const want = checksums(ed);
    expect(Object.keys(want)).toContain(`${floorId}~m3`);
    expect(await ed.save()).toBe(true);
    expect(server.document.raster.tiles.some((t) => t.layer === `${floorId}~m3`)).toBe(true);
    const again = await open(new MemoryJournalStore());
    expect(checksums(again)).toEqual(want);
  });

  it('crash recovery replays a multi-store stroke exactly (one journal record per raster id)', async () => {
    const ed = await open();
    await paint(ed, 0, [500, 500], [2500, 500]);
    await ed.save();
    await paint(ed, 2, [1500, 200], [1500, 900]);
    await paint(ed, 1, [600, 400], [1800, 700], { opacity: 0.6, flow: 0.4 });
    await ed.undo();
    await paint(ed, 3, [700, 300], [900, 800]);
    const want = checksums(ed);
    const reopened = await open();
    expect(reopened.recoverable).not.toBeNull();
    await reopened.recover();
    expect(checksums(reopened)).toEqual(want);
  });

  it('deleting a texture layer takes every slot store with it, and undo brings them all back', async () => {
    const ed = await open();
    await paint(ed, 0, [500, 500], [2500, 500]);
    await paint(ed, 2, [1500, 200], [1500, 900]);
    const want = checksums(ed);
    await ed.deleteLayer(floorId);
    expect(ed.raster.get(floorId)!.tileCount).toBe(0);
    expect(ed.raster.get(`${floorId}~m2`)!.tileCount).toBe(0);
    await ed.save();
    expect(server.document.raster.tiles.length).toBe(0);
    await ed.undo();
    expect(checksums(ed)).toEqual(want);
  });

  it('editRasterMulti writes several stores as one step and rejects a foreign raster id', async () => {
    const ed = await open();
    const steps = ed.history.snapshot().labels.length;
    const ok = await ed.editRasterMulti(floorId, 'Fill two', (open) => {
      const src = new Uint8Array(64 * 64).fill(100);
      open(splatRasterId(floorId, 0)).writeRegion(0, 0, 64, 64, src);
      open(splatRasterId(floorId, 1)).writeRegion(0, 0, 64, 64, src);
    });
    expect(ok).toBe(true);
    expect(ed.history.snapshot().labels.slice(steps)).toEqual(['Fill two']);
    await ed.undo();
    expect(ed.raster.get(floorId)!.tileCount + ed.raster.get(`${floorId}~m1`)!.tileCount).toBe(0);
    await expect(ed.editRasterMulti(floorId, 'Bad', (open) => open('land'))).rejects.toThrow(/does not belong/);
  });

  it('setLayerMaterials: a shorter list clears the dropped slots in the same undo step', async () => {
    const ed = await open();
    await paint(ed, 3, [500, 500], [1500, 500]);
    const steps = ed.history.snapshot().labels.length;
    expect(await setLayerMaterials(ed, floorId, ['snow', 'ice'])).toBe(true);
    expect(ed.history.snapshot().labels.length).toBe(steps + 1);
    expect(layerMaterials(ed.activeLayer!, ed.doc.mode)).toEqual(['snow', 'ice']);
    expect(ed.raster.get(`${floorId}~m3`)!.tileCount).toBe(0);
    await ed.undo();
    expect(ed.raster.get(`${floorId}~m3`)!.tileCount).toBeGreaterThan(0);
    expect(slotSummary(ed, ed.activeLayer!)[3].tiles).toBeGreaterThan(0);
    expect(await setLayerMaterials(ed, floorId, ['nope'])).toBe(false);
  });
});
