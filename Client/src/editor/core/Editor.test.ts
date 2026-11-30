import { beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, Editor, type ProjectApi } from './Editor';
import { MemorySpillStore } from './commands/History';
import { createDocument } from './document/createDocument';
import type { MapProjectDoc } from './document/types';
import type { PathItem } from './document/vector';
import { MemoryJournalStore, decodeJournal, encodeRecord } from './io/journal';
import { approximateMetrics, canonicalFamily, registerFontMetrics, resetFontRegistry } from './labels/fonts';
import { syncCodec } from './raster/codec';
import { sha256Hex } from './raster/tileCodec';
import { registerBuiltinTools } from './tools/builtinTools';
import type { PointerSample } from './tools/types';

/** A fake server with the contract's semantics: content-addressed tiles, If-Match revisions,
 * 409 on a stale revision, 422 when the document names a tile it doesn't have. */
class FakeServer implements ProjectApi {
  revision = 1;
  document: MapProjectDoc;
  tiles = new Map<string, Uint8Array>();
  puts = 0;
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
    this.puts++;
  }
  async fetchTiles(_id: string, hashes: string[]) {
    return new Map(hashes.filter((h) => this.tiles.has(h)).map((h) => [h, this.tiles.get(h)!]));
  }
}

const sample = (x: number, y: number, button = 0): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button, shift: false, alt: false, ctrl: false });

let server: FakeServer;
let journal: MemoryJournalStore;

async function open(store = journal) {
  const editor = await Editor.open(
    { id: 'p1', name: 'Test', revision: server.revision, document: server.document },
    { api: server, codec: syncCodec, journalStore: store, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  return editor;
}

async function stroke(editor: Editor, from: [number, number], to: [number, number]) {
  editor.setTool('brush');
  editor.pointerDown(sample(...from));
  editor.pointerMove(sample((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
  editor.pointerMove(sample(...to));
  editor.pointerUp(sample(...to));
  await editor.idle();
}

beforeEach(() => {
  server = new FakeServer(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
  journal = new MemoryJournalStore();
});

describe('Editor', () => {
  it('a brush stroke paints the land layer and is one undo step', async () => {
    const editor = await open();
    expect(editor.activeLayerId).toBe('land');
    await stroke(editor, [500, 500], [900, 600]);
    const land = editor.raster.get('land')!;
    expect(land.sample(700, 550)).toBeGreaterThan(0);
    expect(editor.history.snapshot().labels).toEqual(['Paint Land']);
    await editor.undo();
    expect(land.sample(700, 550)).toBe(0);
    await editor.redo();
    expect(land.sample(700, 550)).toBeGreaterThan(0);
  });

  it('save uploads only changed tiles, then the document; reload reproduces the pixels', async () => {
    const editor = await open();
    await stroke(editor, [100, 100], [3000, 1500]);
    expect(await editor.save()).toBe(true);
    expect(editor.status).toBe('saved');
    expect(server.document.raster.tiles.length).toBeGreaterThan(0);
    const firstPuts = server.puts;
    // A second save with no changes uploads nothing.
    expect(await editor.save()).toBe(true);
    expect(server.puts).toBe(firstPuts);
    // A small edit re-uploads only the tiles it touched.
    await stroke(editor, [120, 120], [140, 120]);
    await editor.save();
    expect(server.puts - firstPuts).toBeLessThanOrEqual(1);

    const checksum = editor.raster.get('land')!.checksum();
    const reopened = await open(new MemoryJournalStore());
    expect(reopened.raster.get('land')!.checksum()).toBe(checksum);
    expect(reopened.revision).toBe(server.revision);
  });

  it('a stale revision is a conflict that stops autosave and keeps the edits', async () => {
    const editor = await open();
    await stroke(editor, [100, 100], [400, 100]);
    server.revision = 99; // someone else saved
    expect(await editor.save()).toBe(false);
    expect(editor.status).toBe('conflict');
    expect(editor.dirty).toBe(true);
    const copy = await editor.snapshotForCopy();
    expect(copy.document.raster.tiles.length).toBe(copy.tiles.size);
  });

  it('layer ops are undoable; deleting a painted layer brings its tiles back on undo', async () => {
    const editor = await open();
    const id = await editor.addLayer('colourPaint', 'Forest', { colour: '#336633' });
    expect(editor.activeLayerId).toBe(id);
    editor.setTool('brush');
    await stroke(editor, [1000, 1000], [1200, 1000]);
    const store = editor.raster.get(id)!;
    const sum = store.checksum();
    await editor.setLayer(id, { visible: false });
    await editor.setLayer(id, { name: 'Woods' });
    await editor.deleteLayer(id);
    expect(editor.doc.groups.flatMap((g) => g.layers).some((l) => l.id === id)).toBe(false);
    expect(store.tileCount).toBe(0);
    await editor.undo(); // delete
    expect(store.checksum()).toBe(sum);
    expect(editor.doc.groups.find((g) => g.id === 'terrain')!.layers.find((l) => l.id === id)).toMatchObject({ name: 'Woods', visible: false });
    await editor.undo(); // rename
    await editor.undo(); // hide
    expect(editor.doc.groups.find((g) => g.id === 'terrain')!.layers.find((l) => l.id === id)).toMatchObject({ name: 'Forest', visible: true });
  });

  it('refuses to paint a locked or hidden layer, and never deletes land', async () => {
    const editor = await open();
    await editor.setLayer('land', { locked: true });
    await stroke(editor, [100, 100], [200, 100]);
    expect(editor.raster.get('land')!.tileCount).toBe(0);
    expect(editor.notice?.message).toMatch(/locked/);
    await editor.deleteLayer('land');
    expect(editor.doc.groups.find((g) => g.id === 'terrain')!.layers[0].id).toBe('land');
  });

  it('crash recovery: the journal replays unsaved work onto the saved revision exactly (S5)', async () => {
    const editor = await open();
    await stroke(editor, [100, 100], [900, 400]);
    await editor.save();
    // Unsaved work after the save: a stroke, an undo of it, two more strokes and a layer.
    await stroke(editor, [2000, 1000], [2500, 1100]);
    await editor.undo();
    await stroke(editor, [300, 1500], [1500, 1600]);
    const id = await editor.addLayer('colourPaint', 'Tint');
    await stroke(editor, [600, 600], [700, 700]);
    await editor.idle();
    const expectedLand = editor.raster.get('land')!.checksum();
    const expectedTint = editor.raster.get(id)!.checksum();
    const expectedLayers = JSON.stringify(editor.doc.groups);
    // The tab dies here: nothing else saved. Reopen against the same journal.
    const reopened = await open();
    expect(reopened.recoverable).not.toBeNull();
    const n = await reopened.recover();
    expect(n).toBeGreaterThan(0);
    expect(reopened.raster.get('land')!.checksum()).toBe(expectedLand);
    expect(reopened.raster.get(id)!.checksum()).toBe(expectedTint);
    expect(JSON.stringify(reopened.doc.groups)).toBe(expectedLayers);
    // After recovering, saving resets the journal: a third open has nothing to recover.
    await reopened.save();
    expect((await open()).recoverable).toBeNull();
  });

  it('objects: edits and strokes are one undo step each, refuse non-stamps layers, and replay from the journal', async () => {
    const editor = await open();
    await editor.save();
    const layer = await editor.addLayer('stamps', 'Trees');
    expect(editor.doc.groups.flatMap((g) => g.layers).find((l) => l.id === layer)!.params).toMatchObject({ ySort: true, shadow: null });
    const seen: number[] = [];
    editor.onObjects((_l, d) => seen.push(d ? d.put.length : -1));
    expect(await editor.editObjects('land', 'x', { put: [{ id: 'q', asset: 'a', x: 0, y: 0 }], remove: [] })).toBe(false);
    expect(await editor.editObjects(layer, 'Place stamp', { put: [{ id: 'a', asset: 't', x: 10, y: 20 }], remove: [] })).toBe(true);
    expect(editor.beginObjectStroke(layer, 'Scatter trees')).toBe(true);
    for (let i = 0; i < 5; i++) editor.objectStrokeAdd({ put: [{ id: `s${i}`, asset: 't', x: i * 10, y: 5 }], remove: [] });
    editor.objectStrokeAdd({ put: [], remove: ['s0', 'a'] });
    await editor.endObjectStroke();
    expect(editor.objectsOf(layer).map((o) => o.id).sort()).toEqual(['s1', 's2', 's3', 's4']);
    expect(seen).toEqual([1, 1, 1, 1, 1, 1, 0]);
    await editor.undo();
    expect(editor.objectsOf(layer).map((o) => o.id)).toEqual(['a']);
    await editor.redo();
    await editor.idle();
    const expected = JSON.stringify([...editor.objectsOf(layer)].sort((p, q) => p.id.localeCompare(q.id)));
    const reopened = await open();
    await reopened.recover();
    expect(JSON.stringify([...reopened.objectsOf(layer)].sort((p, q) => p.id.localeCompare(q.id)))).toBe(expected);
    // Deleting the layer takes its objects; undo brings them back.
    await reopened.deleteLayer(layer);
    expect(reopened.objectsOf(layer)).toEqual([]);
    await reopened.undo();
    expect(reopened.objectsOf(layer).length).toBe(4);
  });

  it('object drags: quiet to React, journal the net change once, Esc-cancel restores and replays exactly (ED4a 7, ED5a 12)', async () => {
    const editor = await open();
    await editor.save();
    const layer = await editor.addLayer('stamps', 'Trees');
    const trees = Array.from({ length: 200 }, (_, i) => ({ id: `t${i}`, asset: 't', x: i * 10, y: 50 }));
    expect(await editor.editObjects(layer, 'Scatter', { put: trees, remove: [] })).toBe(true);
    await editor.idle();
    const objectRecords = async () => decodeJournal((await journal.read('p1'))!).filter((r) => r.t === 'objects').length;
    const before = await objectRecords();
    let emits = 0;
    editor.subscribe(() => emits++);
    // A 60-frame drag of the whole set: no emit and no journal record per frame.
    expect(editor.beginObjectStroke(layer, 'Move 200 objects')).toBe(true);
    for (let f = 1; f <= 60; f++) editor.objectStrokeAdd({ put: trees.map((o) => ({ ...o, x: o.x + f, y: o.y + 2 * f })), remove: [] });
    expect(emits).toBe(0);
    await editor.journal.idle();
    expect(await objectRecords()).toBe(before);
    await editor.endObjectStroke();
    await editor.idle();
    expect(emits).toBeGreaterThan(0);
    expect(await objectRecords()).toBe(before + 1);
    expect(editor.objectsOf(layer).find((o) => o.id === 't3')).toMatchObject({ x: 90, y: 170 });
    // Esc mid-drag: back where it was, nothing recorded, nothing journaled.
    const labels = editor.history.snapshot().labels.length;
    expect(editor.beginObjectStroke(layer, 'Move 200 objects')).toBe(true);
    for (let f = 1; f <= 10; f++) editor.objectStrokeAdd({ put: trees.map((o) => ({ ...o, x: -f })), remove: ['t0'] });
    editor.cancelObjectStroke();
    expect(editor.objectStroking).toBe(false);
    expect(editor.objectsOf(layer).find((o) => o.id === 't3')).toMatchObject({ x: 90, y: 170 });
    expect(editor.objectsOf(layer).some((o) => o.id === 't0')).toBe(true);
    expect(editor.history.snapshot().labels.length).toBe(labels);
    await editor.idle();
    expect(await objectRecords()).toBe(before + 1);
    // A cancelled stroke that had ALREADY flushed to the journal journals its restore too.
    expect(editor.beginObjectStroke(layer, 'Erase')).toBe(true);
    editor.objectStrokeAdd({ put: [], remove: ['t1', 't2'] });
    (editor as unknown as { objectStroke: { lastFlush: number } }).objectStroke.lastFlush = 0;
    editor.objectStrokeAdd({ put: [], remove: ['t4'] }); // flushes t1, t2, t4
    editor.cancelObjectStroke();
    await editor.idle();
    expect(editor.objectsOf(layer).length).toBe(200);
    const expected = JSON.stringify([...editor.objectsOf(layer)].sort((p, q) => p.id.localeCompare(q.id)));
    const reopened = await open();
    await reopened.recover();
    expect(JSON.stringify([...reopened.objectsOf(layer)].sort((p, q) => p.id.localeCompare(q.id)))).toBe(expected);
  });

  it('vector items: edits, strokes and Esc-cancel, layer checks, journal replay, layer delete', async () => {
    const editor = await open();
    await editor.save();
    const paths = await editor.addLayer('paths', 'Roads');
    const regions = await editor.addLayer('regions', 'Kingdoms');
    const road = (id: string, x: number): PathItem => ({ id, layer: paths, points: [x, 0, x + 100, 50], style: 'dashed', colour: '#3b2a1a', width: 3 });
    const seen: string[] = [];
    editor.onVector((c, d) => seen.push(`${c}:${d ? d.put.length : -1}`));
    // A path on a regions layer and a territory on a paths layer are refused.
    expect(await editor.editVector('paths', 'x', { put: [{ ...road('bad', 0), layer: regions }], remove: [] })).toBe(false);
    expect(await editor.editVector('regions', 'x', { put: [{ id: 'r0', layer: paths, points: [0, 0, 10, 0, 0, 10], colour: '#ff0000', borderWidth: 2, borderStyle: 'solid', innerOpacity: 0.3 }], remove: [] })).toBe(false);
    expect(await editor.editVector('paths', 'Draw path', { put: [road('a', 0)], remove: [] })).toBe(true);
    expect(await editor.editVector('regions', 'Draw territory', { put: [{ id: 'r1', layer: regions, points: [0, 0, 100, 0, 0, 100], colour: '#ff0000', borderWidth: 2, borderStyle: 'dash', innerOpacity: 0.3 }], remove: [] })).toBe(true);
    expect(editor.vectorIndex.hitTest(20, 20, 2, { coll: 'regions' }).map((h) => h.item.id)).toEqual(['r1']);
    // A point drag is live but ONE undo step.
    expect(editor.beginVectorStroke('paths', paths, 'Move point')).toBe(true);
    for (let i = 1; i <= 4; i++) editor.vectorStrokeAdd({ put: [{ ...road('a', 0), points: [0, 0, 100 + i * 10, 50] }], remove: [] });
    await editor.endVectorStroke();
    expect(editor.vectorItem('paths', 'a')!.points).toEqual([0, 0, 140, 50]);
    // Esc mid-drag restores and records nothing.
    expect(editor.beginVectorStroke('paths', paths, 'Move point')).toBe(true);
    editor.vectorStrokeAdd({ put: [{ ...road('a', 0), points: [0, 0, 999, 999] }], remove: [] });
    editor.cancelVectorStroke();
    expect(editor.vectorItem('paths', 'a')!.points).toEqual([0, 0, 140, 50]);
    expect(editor.history.snapshot().labels.slice(-3)).toEqual(['Draw path', 'Draw territory', 'Move point']);
    await editor.undo();
    expect(editor.vectorItem('paths', 'a')!.points).toEqual([0, 0, 100, 50]);
    await editor.redo();
    await editor.idle();
    expect(seen[0]).toBe('paths:1');
    const expected = JSON.stringify({ p: editor.doc.paths, r: editor.doc.regions });
    const reopened = await open();
    await reopened.recover();
    expect(JSON.stringify({ p: reopened.doc.paths, r: reopened.doc.regions })).toBe(expected);
    expect(reopened.vectorIndex.size).toBe(2);
    // Deleting the paths layer takes its paths in the same step; undo brings them back.
    await reopened.deleteLayer(paths);
    expect(reopened.doc.paths).toEqual([]);
    expect(reopened.vectorIndex.size).toBe(1);
    await reopened.undo();
    expect(reopened.doc.paths.map((p) => p.id)).toEqual(['a']);
  });

  it('labels + overlays (Phase 6) ride the vector machinery: layer checks, strokes, replay, layer delete', async () => {
    const editor = await open();
    await editor.save();
    const labels = await editor.addLayer('labels', 'Labels');
    const overlays = await editor.addLayer('overlays', 'Overlays');
    expect(editor.doc.groups.find((g) => g.id === 'overlay')!.layers.map((l) => l.id)).toEqual([overlays]);
    const town = { id: 'l1', layer: labels, text: 'Highcastle', x: 500, y: 300, font: 'IM Fell DW Pica', size: 60, colour: '#3b2a1a' };
    expect(await editor.editVector('labels', 'x', { put: [{ ...town, layer: overlays }], remove: [] })).toBe(false);
    expect(await editor.editVector('labels', 'Add label', { put: [town], remove: [] })).toBe(true);
    expect(await editor.editVector('overlays', 'Add compass', { put: [{ kind: 'compass', id: 'c1', layer: overlays, x: 2000, y: 1000, size: 300, assetId: null, tint: '#ffffff' }], remove: [] })).toBe(true);
    expect(editor.vectorIndex.hitTest(500, 300, 2).map((h) => h.item.id)).toEqual(['l1']);
    // A label drag is one undo step.
    expect(editor.beginVectorStroke('labels', labels, 'Move label')).toBe(true);
    for (let i = 1; i <= 3; i++) editor.vectorStrokeAdd({ put: [{ ...town, x: 500 + i * 10 }], remove: [] });
    await editor.endVectorStroke();
    expect(editor.vectorItem('labels', 'l1')!.x).toBe(530);
    await editor.undo();
    expect(editor.vectorItem('labels', 'l1')!.x).toBe(500);
    await editor.redo();
    await editor.idle();
    const expected = JSON.stringify({ l: editor.doc.labels, o: editor.doc.overlays });
    const reopened = await open();
    await reopened.recover();
    expect(JSON.stringify({ l: reopened.doc.labels, o: reopened.doc.overlays })).toBe(expected);
    await reopened.deleteLayer(labels);
    expect(reopened.doc.labels).toEqual([]);
    await reopened.undo();
    expect(reopened.doc.labels.map((l) => l.id)).toEqual(['l1']);
  });

  it('walls, doors and lights (Phase 7) ride the vector machinery; new layers land on the active floor', async () => {
    server = new FakeServer(createDocument({ mode: 'battlemap', width: 4200, height: 2800 }));
    const editor = await open();
    await editor.save();
    const wallsLayer = editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'walls')!.id;
    const lightsLayer = editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'lights')!.id;
    expect(editor.doc.floors).toEqual([{ id: 'f1', name: 'Ground floor' }]);
    // A wall can't go on the lights layer.
    expect(await editor.editVector('walls', 'x', { put: [{ id: 'w1', layer: lightsLayer, points: [0, 0, 140, 0] }], remove: [] })).toBe(false);
    expect(await editor.editVector('walls', 'Draw wall', { put: [{ id: 'w1', layer: wallsLayer, points: [0, 0, 420, 0, 420, 280] }], remove: [] })).toBe(true);
    expect(await editor.editVector('doors', 'Place door', { put: [{ id: 'd1', layer: wallsLayer, points: [420, 280, 420, 420], secret: true }], remove: [] })).toBe(true);
    expect(await editor.editVector('lights', 'Place light', { put: [{ id: 'q1', layer: lightsLayer, x: 210, y: 210, bright: 20, dim: 40, colour: '#ffb35c' }], remove: [] })).toBe(true);
    expect(editor.vectorIndex.hitTest(200, 1, 3).map((h) => h.item.id)).toEqual(['w1']);
    expect(editor.vectorIndex.hitTest(420, 350, 3).map((h) => h.item.id)).toEqual(['d1']);
    expect(editor.vectorIndex.hitTest(211, 210, 6).map((h) => h.item.id)).toEqual(['q1']);
    // A light drag is one undo step.
    expect(editor.beginVectorStroke('lights', lightsLayer, 'Move light')).toBe(true);
    for (let i = 1; i <= 3; i++) editor.vectorStrokeAdd({ put: [{ ...editor.vectorItem('lights', 'q1')!, x: 210 + i * 140 }], remove: [] });
    await editor.endVectorStroke();
    expect(editor.vectorItem('lights', 'q1')!.x).toBe(630);
    await editor.undo();
    expect(editor.vectorItem('lights', 'q1')!.x).toBe(210);
    await editor.redo();
    // A second floor: new layers go on whichever floor is shown.
    await editor.patch('Add floor', [{ path: ['floors'], value: [...editor.doc.floors!, { id: 'f2', name: 'Cellar' }] }]);
    editor.setActiveFloor('f2');
    const cellarWalls = await editor.addLayer('walls', 'Cellar walls');
    expect(editor.doc.groups.flatMap((g) => g.layers).find((l) => l.id === cellarWalls)!.floor).toBe('f2');
    await editor.idle();
    const expected = JSON.stringify({ w: editor.doc.walls, d: editor.doc.doors, l: editor.doc.lights, f: editor.doc.floors });
    const reopened = await open();
    await reopened.recover();
    expect(JSON.stringify({ w: reopened.doc.walls, d: reopened.doc.doors, l: reopened.doc.lights, f: reopened.doc.floors })).toBe(expected);
    await reopened.deleteLayer(wallsLayer);
    expect(reopened.doc.walls).toEqual([]);
    expect(reopened.doc.doors).toEqual([]);
    await reopened.undo();
    expect(reopened.doc.doors.map((d) => d.id)).toEqual(['d1']);
  });

  it('a torn last journal frame is ignored, not fatal', () => {
    const a = encodeRecord({ t: 'base', projectId: 'p1', revision: 3, at: 0 });
    const b = encodeRecord({ t: 'doc', writes: [{ path: ['themeId'], value: 'x' }] });
    const torn = new Uint8Array(a.length + b.length - 3);
    torn.set(a, 0);
    torn.set(b.subarray(0, b.length - 3), a.length);
    expect(decodeJournal(torn)).toEqual([{ t: 'base', projectId: 'p1', revision: 3, at: 0 }]);
  });

  it('raster journal records round-trip their bytes, including removals', () => {
    const rec = { t: 'raster' as const, layer: 'land', tiles: [{ key: 1, bytes: new Uint8Array([1, 2, 3]) }, { key: 2, bytes: null }] };
    const [back] = decodeJournal(encodeRecord(rec));
    expect(back).toEqual(rec);
  });

  it('undo spill keeps working end-to-end with a tiny RAM cap', async () => {
    const editor = await Editor.open(
      { id: 'p2', name: 'T', revision: 1, document: server.document },
      { api: server, codec: syncCodec, journalStore: journal, spill: new MemorySpillStore(), ramCapBytes: 1, diskCapBytes: 1 << 30, autosaveMs: 0 },
    );
    registerBuiltinTools(editor);
    await stroke(editor, [100, 100], [400, 100]);
    await stroke(editor, [100, 300], [400, 300]);
    expect(editor.history.snapshot().spilled).toBeGreaterThan(0);
    await editor.undo();
    await editor.undo();
    expect(editor.raster.get('land')!.sample(250, 100)).toBe(0);
    await editor.redo();
    expect(editor.raster.get('land')!.sample(250, 100)).toBeGreaterThan(0);
  });
});

describe('Editor.dispose (Phase 9 soak leak)', () => {
  it('detaches the vector index from the module-level font registry, so a closed editor can be collected', async () => {
    const editor = await open();
    const seen: Array<string | null> = [];
    const refresh = editor.vectorIndex.refreshLabels.bind(editor.vectorIndex);
    editor.vectorIndex.refreshLabels = (family) => {
      seen.push(family);
      refresh(family);
    };
    registerFontMetrics({ ...approximateMetrics('Bilbo'), family: 'Bilbo' });
    expect(seen).toEqual([canonicalFamily('Bilbo')]);
    editor.dispose();
    registerFontMetrics({ ...approximateMetrics('Bilbo'), family: 'Bilbo' });
    expect(seen).toEqual([canonicalFamily('Bilbo')]); // nothing reaches the disposed editor any more
    resetFontRegistry();
  });
});
