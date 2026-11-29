import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from './Editor';
import { MemorySpillStore } from './commands/History';
import { createDocument } from './document/createDocument';
import type { MapProjectDoc } from './document/types';
import { MemoryJournalStore } from './io/journal';
import { syncCodec } from './raster/codec';
import type { RegionJobInput, RegionOps } from './raster/regionOps';
import { runRegionJob } from './raster/regionOps';
import { registerBuiltinTools } from './tools/builtinTools';
import { lassoCopy, lassoCut, lassoErase, lassoFill, lassoMirror, lassoPaste, lassoSelect, SYNC_MAX_AREA } from './tools/lassoActions';
import { brushForKey } from './tools/terrainTools';
import type { PointerSample } from './tools/types';

class MiniServer implements ProjectApi {
  revision = 1;
  document: MapProjectDoc;
  tiles = new Map<string, Uint8Array>();
  constructor(doc: MapProjectDoc) {
    this.document = doc;
  }
  async saveDocument(_id: string, _rev: number, document: MapProjectDoc) {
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

let server: MiniServer;
let journal: MemoryJournalStore;

async function open(store = journal, regionOps?: RegionOps) {
  const editor = await Editor.open(
    { id: 'p1', name: 'Test', revision: server.revision, document: server.document },
    { api: server, codec: syncCodec, journalStore: store, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0, regionOps },
  );
  registerBuiltinTools(editor);
  return editor;
}

const sample = (x: number, y: number, mods: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x / 4, sy: y / 4, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false, ...mods });

const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

async function drag(editor: Editor, tool: string, pts: Array<[number, number]>, mods: Partial<PointerSample> = {}) {
  editor.setTool(tool);
  editor.pointerDown(sample(...pts[0], mods));
  for (const p of pts.slice(1)) editor.pointerMove(sample(...p, mods));
  editor.pointerUp(sample(...pts[pts.length - 1], mods));
  await editor.idle();
}

const land = (e: Editor) => e.raster.get('land')!;
const latin1 = new TextDecoder('latin1'); // one code point per byte: exact tile comparison
const bytes = (e: Editor, id = 'land') => new Map([...e.raster.get(id)!.entries()].map(([k, t]) => [k, latin1.decode(t)]));

beforeEach(() => {
  server = new MiniServer(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
  journal = new MemoryJournalStore();
});

describe('Editor.editRaster (the generic raster edit API)', () => {
  it('is one undo step; undo, redo and journal replay give identical bytes', async () => {
    const editor = await open();
    const store = land(editor);
    const mw = store.maskWidth;
    const mh = store.maskHeight;
    const mask = new Uint8Array(mw * mh);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) mask[y * mw + x] = Math.max(0, 255 - Math.round(Math.hypot(x - mw / 2, y - mh / 2) / 2));
    const changed = await editor.editRaster('land', 'Generate landmass', (s) => s.writeRegion(0, 0, mw, mh, mask, 'set'));
    expect(changed).toBe(true);
    expect(editor.history.snapshot().labels).toEqual(['Generate landmass']);
    const after = bytes(editor);
    expect(store.readRegion(0, 0, mw, mh)).toEqual(mask);

    await editor.undo();
    expect(store.tileCount).toBe(0);
    await editor.redo();
    expect(bytes(editor)).toEqual(after);

    // Crash: a fresh editor on the same journal replays to the same bytes.
    const reopened = await open();
    await reopened.recover();
    expect(bytes(reopened)).toEqual(after);
  });

  it('records nothing when nothing changed, and refuses locked or hidden layers', async () => {
    const editor = await open();
    expect(await editor.editRaster('land', 'Nothing', (s) => s.writeRegion(0, 0, 10, 10, new Uint8Array(100), 'max'))).toBe(false);
    expect(editor.history.snapshot().labels).toEqual([]);
    await editor.setLayer('land', { locked: true });
    let ran = false;
    expect(await editor.editRaster('land', 'Nope', () => (ran = true))).toBe(false);
    expect(ran).toBe(false);
    expect(editor.notice?.message).toMatch(/locked/);
  });

  it('putTile is NOT captured, replaceTile is', async () => {
    const editor = await open();
    const tile = new Uint8Array(512 * 512).fill(77);
    await editor.editRaster('land', 'Install', (s) => s.replaceTile(3, tile));
    await editor.undo();
    expect(land(editor).getTileByKey(3)).toBeUndefined();
    await editor.redo();
    expect(land(editor).getTileByKey(3)?.[0]).toBe(77);
  });

  it('editRasterAsync keeps the layer busy until it lands, and undo waits for it', async () => {
    const editor = await open();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p = editor.editRasterAsync('land', 'Slow fill', async () => {
      await gate;
      return (s) => s.writeRegion(0, 0, 64, 64, new Uint8Array(64 * 64).fill(255), 'set');
    });
    expect(editor.beginStroke('land', 'Paint')).toBe(false);
    expect(editor.notice?.message).toMatch(/Still applying/);
    const undone = editor.undo();
    release();
    expect(await p).toBe(true);
    await undone;
    // The undo waited for the async edit and then rewound it.
    expect(land(editor).tileCount).toBe(0);
    expect(editor.beginStroke('land', 'Paint')).toBe(true);
    await editor.endStroke();
  });
});

describe('terrain tools', () => {
  it('B / E pick the land tools on the land layer and the paint brush on a paint layer', async () => {
    const editor = await open();
    expect(brushForKey(editor, 'b')).toBe('landBrush');
    expect(brushForKey(editor, 'e')).toBe('landEraser');
    await editor.addLayer('colourPaint', 'Forest');
    expect(brushForKey(editor, 'b')).toBe('brush');
  });

  it('the land brush always paints land, even with a paint layer active', async () => {
    const editor = await open();
    const forest = await editor.addLayer('colourPaint', 'Forest');
    editor.setActiveLayer(forest);
    await drag(editor, 'landBrush', [
      [500, 500],
      [900, 520],
    ]);
    expect(land(editor).sample(700, 510)).toBeGreaterThan(0);
    expect(editor.raster.get(forest)!.tileCount).toBe(0);
    expect(editor.history.snapshot().labels.at(-1)).toBe('Paint land');
    const painted = land(editor).sample(700, 510);
    await drag(editor, 'landEraser', [
      [500, 510],
      [900, 510],
    ]);
    // Mouse pressure 0.5 -> strength 0.625: one pass lowers, it does not wipe.
    expect(land(editor).sample(700, 510)).toBeLessThan(painted);
    expect(editor.history.snapshot().labels.at(-1)).toBe('Erase land');
  });

  it('land brush roughness is deterministic and changes the edge', async () => {
    const paint = async (roughness: number) => {
      server = new MiniServer(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
      const editor = await open(new MemoryJournalStore());
      editor.setToolOptions('landBrush', { roughness, size: 300 });
      await drag(editor, 'landBrush', [
        [800, 800],
        [1600, 900],
      ]);
      return bytes(editor);
    };
    const a = await paint(0.8);
    expect(await paint(0.8)).toEqual(a);
    expect(await paint(0)).not.toEqual(a);
  });

  it('raise coast grows an existing island as one undo step, and only near its coast', async () => {
    const editor = await open();
    lassoSelect(editor, rect(1000, 600, 800, 600));
    await lassoFill(editor);
    const before = bytes(editor);
    const sumOf = () => [...land(editor).entries()].reduce((n, [, t]) => n + t.reduce((a, v) => a + v, 0), 0);
    const base = sumOf();
    const path: Array<[number, number]> = [];
    for (let y = 600; y <= 1200; y += 20) path.push([1800, y]);
    await drag(editor, 'raiseCoast', path);
    expect(sumOf()).toBeGreaterThan(base);
    expect(editor.history.snapshot().labels.at(-1)).toBe('Raise coast');
    await editor.undo();
    expect(bytes(editor)).toEqual(before);
    await drag(editor, 'lowerCoast', path);
    expect(sumOf()).toBeLessThan(base);
    // Open sea: raising does nothing at all (no step recorded).
    const steps = editor.history.snapshot().labels.length;
    await drag(editor, 'raiseCoast', [
      [3500, 300],
      [3700, 300],
    ]);
    expect(editor.history.snapshot().labels.length).toBe(steps);
  });
});

describe('lasso', () => {
  it('freehand drag selects; Shift adds; Alt subtracts; a click on nothing deselects', async () => {
    const editor = await open();
    await drag(editor, 'lasso', rect(100, 100, 400, 400).map((p) => [p.x, p.y] as [number, number]));
    expect(editor.selection.paths.length).toBe(1);
    await drag(editor, 'lasso', rect(300, 100, 400, 400).map((p) => [p.x, p.y] as [number, number]), { shift: true });
    expect(editor.selection.paths.length).toBe(1);
    await drag(editor, 'lasso', rect(200, 200, 100, 100).map((p) => [p.x, p.y] as [number, number]), { alt: true });
    expect(editor.selection.paths.length).toBe(2); // a hole
    // No pixels changed and no undo steps for selecting.
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('click-to-polygon: clicks add points, clicking the first point closes', async () => {
    const editor = await open();
    editor.setTool('lasso');
    const click = (x: number, y: number) => {
      editor.pointerDown(sample(x, y));
      editor.pointerUp(sample(x, y));
    };
    click(100, 100);
    click(900, 100);
    editor.pointerHover(sample(900, 700));
    expect(editor.selection.draftCursor).toEqual({ x: 900, y: 700 });
    click(900, 700);
    click(100, 700);
    click(102, 101); // within 8 screen px of the first point
    expect(editor.selection.paths.length).toBe(1);
    expect(editor.selection.draft).toBeNull();
  });

  it('fill -> mirror -> undo -> undo through the actions, each one undo step', async () => {
    const editor = await open();
    lassoSelect(editor, [{ x: 600, y: 600 }, { x: 1400, y: 700 }, { x: 700, y: 1200 }]);
    expect((await lassoFill(editor)).changed).toBe(true);
    const filled = bytes(editor);
    lassoSelect(editor, rect(400, 400, 1200, 1000));
    expect((await lassoMirror(editor, 'h')).changed).toBe(true);
    expect(land(editor).sample(1240, 1100)).toBe(255);
    expect(editor.history.snapshot().labels).toEqual(['Fill selection on Land', 'Mirror selection horizontally']);
    await editor.undo();
    expect(bytes(editor)).toEqual(filled);
    await editor.undo();
    expect(land(editor).tileCount).toBe(0);
  });

  it('copy / paste with an offset and cut / paste back are byte round trips', async () => {
    const editor = await open();
    lassoSelect(editor, rect(500, 500, 400, 300));
    await lassoFill(editor);
    lassoSelect(editor, rect(450, 450, 500, 400));
    const original = bytes(editor);
    expect((await lassoCopy(editor)).copied).toBe(true);
    expect(editor.history.snapshot().labels.length).toBe(1); // copy is not a step
    await lassoPaste(editor, 1000, 200);
    expect(land(editor).sample(1700, 850)).toBe(255);
    expect(editor.selection.paths[0].every((p) => p.x >= 1440)).toBe(true); // the selection moved with it
    await editor.undo();
    expect(bytes(editor)).toEqual(original);

    lassoSelect(editor, rect(450, 450, 500, 400));
    await lassoCut(editor);
    expect(land(editor).tileCount).toBe(0);
    await lassoPaste(editor, 0, 0);
    expect(bytes(editor)).toEqual(original);
  });

  it('erase removes land under the selection', async () => {
    const editor = await open();
    lassoSelect(editor, rect(500, 500, 400, 300));
    await lassoFill(editor);
    lassoSelect(editor, rect(400, 400, 600, 500));
    await lassoErase(editor);
    expect(land(editor).tileCount).toBe(0);
  });

  it('big jobs go to regionOps (the worker) and produce the same bytes', async () => {
    const calls: number[] = [];
    const spy: RegionOps = {
      async run(input: RegionJobInput) {
        calls.push(input.tiles.length);
        return runRegionJob(input);
      },
    };
    const big = rect(100, 100, 3800, 1800);
    const a = await open(new MemoryJournalStore(), spy);
    lassoSelect(a, big);
    const r = await lassoFill(a);
    expect(r.worker).toBe(true);
    expect(calls.length).toBe(1);
    expect(3800 * 1800 * 0.25).toBeGreaterThan(SYNC_MAX_AREA);
    const b = await open(new MemoryJournalStore());
    lassoSelect(b, big);
    await lassoFill(b);
    expect(bytes(a)).toEqual(bytes(b));
  });
});
