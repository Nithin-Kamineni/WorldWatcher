import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { RIVER_UNDO_LABEL, setRiverRunner, syncRiverRunner } from '../procgen/applyRiver';
import { RIVER_DEFAULTS } from '../procgen/river';
import { landLayerId } from '../procgen/applyLandmass';
import { downhillBusy } from '../procgen/applyDownhill';
import { riversOf } from '../procgen/riverEdit';
import { ELEVATION_LAYER_ID, ensureElevationLayer } from '../document/elevation';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { riverDraftOf } from '../tools/riverTool';
import type { PointerSample } from '../tools/types';
import { createAutomationRegistry, queryDocument, type AutomationHost } from './index';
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

async function open(doc: MapProjectDoc): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

beforeEach(async () => {
  editor = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
  registry = createAutomationRegistry();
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
  };
});

afterEach(() => setRiverRunner(null));

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};

const COURSE = [
  { x: 200, y: 300 },
  { x: 900, y: 700 },
  { x: 1800, y: 600 },
  { x: 3000, y: 1500 },
];

const fresh = () => editor.rasterFor(FRESHWATER_LAYER_ID);

describe('river commands', () => {
  it('are registered with JSON-schema args', () => {
    const names = registry.schema().map((c) => c.name);
    expect(names).toContain('river.add');
    expect(names).toContain('river.preview');
    const add = registry.schema().find((c) => c.name === 'river.add')!;
    expect((add.args as { required: string[] }).required).toEqual(['points']);
  });

  it('river.add lays a river into the freshwater mask as one undo step; undo / redo are exact', async () => {
    const r = await run('river.add', { points: COURSE, seed: 42 });
    expect(r.changed).toBe(true);
    expect((r.params as { seed: number }).seed).toBe(42);
    expect(r.tiles as number).toBeGreaterThan(0);
    const after = fresh().checksum();
    expect(fresh().tileCount).toBeGreaterThan(0);
    const labels = editor.history.snapshot().labels;
    expect(labels).toHaveLength(1);
    expect(labels[0].startsWith(RIVER_UNDO_LABEL)).toBe(true);
    await editor.undo();
    expect(fresh().tileCount).toBe(0);
    await editor.redo();
    expect(fresh().checksum()).toBe(after);
  });

  it('defaults follow Wonderdraft and the seed derives from the source point', async () => {
    const a = await run('river.preview', { points: COURSE });
    const b = await run('river.preview', { points: COURSE });
    const p = a.params as Record<string, unknown>;
    expect(p.width).toBe(RIVER_DEFAULTS.width);
    expect(p.taper).toBe(true);
    expect(p.fadeIn).toBe(true);
    expect(p.seed).toBe((b.params as Record<string, unknown>).seed);
    expect(a.widthAtSource).toBe(0);
    expect(a.widthAtMouth).toBe(RIVER_DEFAULTS.width);
  });

  it('the worker path gives the same bytes as the main thread', async () => {
    await run('river.add', { points: COURSE, seed: 9, width: 60 });
    const sync = fresh().checksum();
    await editor.undo();
    let used = false;
    // Structured clones, as postMessage would make.
    setRiverRunner({
      plan: (pts, p, g) => syncRiverRunner.plan(structuredClone(pts), structuredClone(p), structuredClone(g)).then((r) => structuredClone(r)),
      run: (input) => {
        used = true;
        return syncRiverRunner.run(structuredClone(input)).then((r) => structuredClone(r));
      },
    });
    const r = await run('river.add', { points: COURSE, seed: 9, width: 60 });
    expect(used).toBe(true);
    expect(r.worker).toBe(true);
    expect(fresh().checksum()).toBe(sync);
  });

  it('a river over existing water only raises it', async () => {
    await run('river.add', { points: COURSE, seed: 1 });
    const one = fresh().checksum();
    await run('river.add', { points: COURSE, seed: 1 });
    expect(fresh().checksum()).toBe(one); // same river twice: nothing new to record
  });

  it('refuses a single point, and battlemaps', async () => {
    await expect(run('river.add', { points: [{ x: 1, y: 1 }] })).rejects.toThrow();
    await expect(run('river.add', { points: [{ x: 1, y: 1 }, { x: 1.1, y: 1 }] })).rejects.toThrow(/two points/);
    editor = await open(createDocument({ mode: 'battlemap', width: 2048, height: 2048 }));
    await expect(run('river.add', { points: COURSE })).rejects.toThrow(/atlas/);
  });
});

describe('river tool', () => {
  const sample = (x: number, y: number, sx = x, sy = y): PointerSample => ({ x, y, sx, sy, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false });
  const key = (k: string) => editor.activeTool!.onKey!(editor, { key: k, shift: false, alt: false, ctrl: false });

  beforeEach(() => editor.setToolOptions('river', { downhill: 0 })); // classic: point by point

  it('click points, Backspace, Enter lays the same river as river.add', async () => {
    editor.setTool('river');
    expect(editor.activeLayerId).toBe(FRESHWATER_LAYER_ID);
    for (const p of COURSE) {
      editor.pointerDown(sample(p.x, p.y));
      editor.pointerUp(sample(p.x, p.y));
    }
    editor.pointerDown(sample(50, 50));
    expect(riverDraftOf(editor).points.length).toBe(5);
    expect(key('Backspace')).toBe(true);
    editor.pointerHover(sample(4000, 2000));
    expect(riverDraftOf(editor).cursor).toEqual({ x: 4000, y: 2000 });
    expect(key('Enter')).toBe(true);
    await editor.idle();
    expect(riverDraftOf(editor).points.length).toBe(0);
    const viaTool = fresh().checksum();
    await editor.undo();
    await run('river.add', { points: COURSE });
    expect(fresh().checksum()).toBe(viaTool);
  });

  it('a double-click commits; Esc cancels without writing', async () => {
    editor.setTool('river');
    editor.pointerDown(sample(100, 100));
    editor.pointerDown(sample(800, 400));
    editor.pointerDown(sample(800, 400)); // double-click on the last point
    await editor.idle();
    expect(fresh().tileCount).toBeGreaterThan(0);
    await editor.undo();
    editor.pointerDown(sample(100, 100));
    editor.pointerDown(sample(800, 400));
    expect(key('Escape')).toBe(true);
    await editor.idle();
    expect(fresh().tileCount).toBe(0);
    expect(key('Escape')).toBe(false); // nothing to cancel: the page's hotkeys get it
  });
});

describe('placed rivers (Plan/11 UI4)', () => {
  const sum = () => fresh().checksum();
  const batch = (cmds: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, cmds);
  const query = (select: string[]) => queryDocument(host, select);
  const labels = () => {
    const h = editor.history.snapshot();
    return h.labels.slice(0, h.cursor);
  };

  it('river.add returns an id, river.list finds it, and the counts know', async () => {
    const added = await run('river.add', { points: COURSE, seed: 11 });
    expect(added.changed).toBe(true);
    expect(typeof added.id).toBe('string');
    const list = (await run('river.list')).rivers as Array<{ id: string; points: Array<{ x: number; y: number }>; seed: number }>;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(added.id);
    expect(list[0].points).toEqual(COURSE);
    expect(list[0].seed).toBe(11);
    expect(query(['counts']).counts).toMatchObject({ rivers: 1 });
  });

  it('river.update re-draws in one step and river.remove takes it away', async () => {
    const added = await run('river.add', { points: COURSE, seed: 11, width: 24 });
    const was = sum();
    const before = labels().length;
    const up = await run('river.update', { id: added.id, width: 48 });
    expect(up.changed).toBe(true);
    expect((up.river as { width: number }).width).toBe(48);
    expect(sum()).not.toBe(was);
    expect(labels().length).toBe(before + 1);
    await editor.undo();
    expect(sum()).toBe(was);
    await editor.redo();

    const gone = await run('river.remove', { id: added.id });
    expect(gone).toMatchObject({ changed: true, remaining: 0 });
    expect(sum()).toBe(0);
  });

  it('river.select shows one, and an unknown id is an error', async () => {
    const added = await run('river.add', { points: COURSE });
    expect((await run('river.select', { id: added.id })).selected).toBe(added.id);
    expect((await run('river.select', {})).selected).toBeNull();
    const bad = await batch([{ name: 'river.update', args: { id: 'rvnope', width: 20 } }]);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/No placed river/);
  });
});

describe('downhill rivers (Plan 12 R3)', () => {
  const sample = (x: number, y: number, shift = false): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift, alt: false, ctrl: false });

  /** Land on the left 3/4 of the map (the sea on the right); optional heights that rise to the
   * top-left, with a valley along y = 1500 image px. */
  async function landAndHeights(withHeight: boolean) {
    const land = landLayerId(editor)!;
    const s = editor.rasterFor(land);
    const mw = s.maskWidth;
    const mh = s.maskHeight;
    const lw = Math.floor(mw * 0.75);
    await editor.editRaster(land, 'land', (st) => st.writeRegion(0, 0, lw, mh, new Uint8Array(lw * mh).fill(255)));
    if (!withHeight) return;
    const id = ensureElevationLayer(editor)!;
    expect(id).toBe(ELEVATION_LAYER_ID);
    const e = editor.rasterFor(id);
    const sc = e.scale;
    const buf = new Uint8Array(lw * mh);
    for (let my = 0; my < mh; my++)
      for (let mx = 0; mx < lw; mx++) {
        const y = my / sc;
        const x = mx / sc;
        buf[my * lw + mx] = Math.min(255, Math.round(Math.abs(y - 1500) / 8 + (3072 - x) / 40 + 1));
      }
    await editor.editRaster(id, 'heights', (st) => st.writeRegion(0, 0, lw, mh, buf));
  }

  it('one click on land lays a recorded river that runs down the valley to the sea', async () => {
    await landAndHeights(true);
    editor.setTool('river');
    expect(editor.toolOptions('river').downhill).toBe(1);
    const before = editor.history.snapshot().cursor;
    editor.pointerDown(sample(600, 900));
    expect(downhillBusy(editor) || riversOf(editor).length > 0).toBe(true);
    editor.pointerDown(sample(700, 900)); // ignored while busy (or picks the new river up)
    await editor.idle();
    expect(riverDraftOf(editor).points).toHaveLength(0);
    const rivers = riversOf(editor);
    expect(rivers).toHaveLength(1);
    const pts = rivers[0].points;
    expect(pts[0]).toBe(600);
    expect(pts[1]).toBe(900);
    // It ends in the sea (x >= 3072), having come down to the valley.
    expect(pts[pts.length - 2]).toBeGreaterThanOrEqual(3072);
    expect(Math.abs(pts[pts.length - 1] - 1500)).toBeLessThan(64);
    const h = editor.history.snapshot();
    expect(h.cursor).toBe(before + 1);
    expect(h.labels[h.cursor - 1]).toBe(RIVER_UNDO_LABEL);
    expect(fresh().tileCount).toBeGreaterThan(0);
    await editor.undo();
    expect(riversOf(editor)).toHaveLength(0);
  });

  it('says why on the sea or on a map without height; Shift+click still drafts', async () => {
    await landAndHeights(false);
    editor.setTool('river');
    editor.pointerDown(sample(3800, 1000));
    await editor.idle();
    expect(editor.notice?.message).toMatch(/Click on land/);
    expect(riversOf(editor)).toHaveLength(0);
    editor.pointerDown(sample(1000, 1000));
    await editor.idle();
    expect(riversOf(editor)).toHaveLength(1);
    expect(editor.notice?.message).toMatch(/No height on this map yet/);
    editor.pointerDown(sample(500, 300, true));
    expect(riverDraftOf(editor).points).toHaveLength(1);
  });

  it('river.downhill runs the same path and reports the course', async () => {
    await landAndHeights(true);
    const res = await run('river.downhill', { x: 600, y: 900, width: 20 });
    expect(res.changed).toBe(true);
    expect(typeof res.id).toBe('string');
    expect(res.points as number).toBeGreaterThanOrEqual(2);
    expect(riversOf(editor)[0].width).toBe(20);
    await expect(run('river.downhill', { x: 3900, y: 900 })).rejects.toThrow(/not on land/);
  });
});
