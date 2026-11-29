import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, findLayer } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { lightUi, setLightDraft, withLightChanges } from '../battle/lightActions';
import { floorBattleData } from '../battle/toMapFloor';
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

async function open(mode: 'atlas' | 'battlemap'): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode, width: 2800, height: 2100 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

beforeEach(async () => {
  editor = await open('battlemap');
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

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, any>;
};

describe('light automation commands', () => {
  it('registers every command with a schema', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['light.add', 'light.set', 'light.remove', 'light.list', 'lights.preview', 'filter.add', 'filter.set', 'filter.maskPaint', 'filter.list']) expect(names).toContain(n);
  });

  it('light.add places a light (preset + overrides) on a Lights layer, one undo step', async () => {
    const before = editor.history.snapshot().labels.length;
    const l = await run('light.add', { x: 210, y: 210, preset: 'Torch', colour: '#ff8800' });
    expect(l).toMatchObject({ x: 210, y: 210, bright: 20, dim: 40, colour: '#ff8800', flicker: 'torch', ignoreWalls: false, gmOnly: false });
    expect(findLayer(editor.doc, l.layer)?.kind).toBe('lights');
    expect(editor.doc.lights).toHaveLength(1);
    expect(editor.history.snapshot().labels.length).toBe(before + 1);
    await editor.undo();
    expect(editor.doc.lights).toHaveLength(0);
  });

  it('light.set moves / restyles; dim never drops below bright; light.remove deletes', async () => {
    const l = await run('light.add', { x: 70, y: 70 });
    const s = await run('light.set', { id: l.id, x: 350, bright: 60, gmOnly: true, flicker: 'pulse' });
    expect(s).toMatchObject({ x: 350, y: 70, bright: 60, dim: 60, gmOnly: true, flicker: 'pulse' });
    const p = await run('light.set', { id: l.id, preset: 'Candle' });
    expect(p).toMatchObject({ bright: 5, dim: 10, flicker: 'torch' });
    const list = await run('light.list');
    expect(list.lights).toHaveLength(1);
    expect(list.preview).toBe(true);
    expect((await run('light.remove', { ids: [l.id, 'nope'] })).removed).toBe(1);
    expect(editor.doc.lights).toHaveLength(0);
  });

  it('bad input is refused before anything runs', async () => {
    await expect(run('light.add', { x: 1, y: 1, colour: 'red' })).rejects.toThrow(/rrggbb/);
    await expect(run('light.add', { x: 1, y: 1, flicker: 'strobe' })).rejects.toThrow();
    await expect(run('light.set', { id: 'missing', x: 1 })).rejects.toThrow(/No light/);
  });

  it('atlas maps refuse lights', async () => {
    editor = await open('atlas');
    await expect(run('light.add', { x: 1, y: 1 })).rejects.toThrow(/battlemap/);
  });

  it('lights.preview toggles the view state (not undoable)', async () => {
    expect((await run('lights.preview', { on: false })).preview).toBe(false);
    expect(lightUi(editor).preview).toBe(false);
    expect(editor.history.snapshot().labels.length).toBe(0);
  });

  it('lights reach the play map through toMapFloor (radii stay feet)', async () => {
    await run('light.add', { x: 210, y: 210, preset: 'Lantern', gmOnly: true });
    const data = floorBattleData(editor.doc, editor.activeFloorId);
    expect(data.lighting.lights[0]).toMatchObject({ x: 210, y: 210, bright: 30, dim: 60, gmOnly: true });
  });
});

describe('filter automation commands', () => {
  it('filter.add makes a filter layer; night becomes the floor ambient', async () => {
    const f = await run('filter.add', { filter: 'night', strength: 0.8 });
    expect(f).toMatchObject({ filter: 'night', strength: 0.8, maskTiles: 0, name: 'Night' });
    expect(findLayer(editor.doc, f.id)?.kind).toBe('filter');
    expect(floorBattleData(editor.doc, editor.activeFloorId).lighting.ambient).toBeCloseTo(0.8);
    const g = await run('filter.set', { id: f.id, filter: 'grade', colour2: '#ffeecc' });
    expect(g).toMatchObject({ filter: 'grade', strength: 0.8, colour2: '#ffeecc' });
    expect(floorBattleData(editor.doc, editor.activeFloorId).lighting.ambient).toBe(0);
    expect((await run('filter.list')).filters).toHaveLength(1);
  });

  it('filter.maskPaint writes the filter\'s own R8 store (undoable, saved with the tiles)', async () => {
    const f = await run('filter.add', { filter: 'mist' });
    const r = await run('filter.maskPaint', { rect: { x: 0, y: 0, width: 600, height: 400 } });
    expect(r.changed).toBe(true);
    expect(r.maskTiles).toBeGreaterThan(0);
    const store = editor.rasterFor(f.id);
    expect(store.readRegion(50, 50, 1, 1)[0]).toBe(255); // mask px (1:2) = world (100, 100)
    // Restore a circle back inside it.
    await run('filter.maskPaint', { id: f.id, mode: 'restore', circle: { x: 300, y: 200, radius: 80, hardness: 1 } });
    expect(store.readRegion(150, 100, 1, 1)[0]).toBe(0);
    await editor.undo();
    expect(store.readRegion(150, 100, 1, 1)[0]).toBe(255);
    await editor.undo();
    expect(store.tileCount).toBe(0);
    await expect(run('filter.maskPaint', { rect: { x: 0, y: 0, width: 1, height: 1 }, circle: { x: 0, y: 0, radius: 1 } })).rejects.toThrow(/exactly one/);
  });

  it('with no filter on the floor, maskPaint says so', async () => {
    await expect(run('filter.maskPaint', { rect: { x: 0, y: 0, width: 10, height: 10 } })).rejects.toThrow(/filter.add/);
  });
});

describe('lightActions', () => {
  it('withLightChanges keeps the omit-when-default rule', () => {
    const base = { id: 'q1', layer: 'L', x: 0, y: 0, bright: 20, dim: 40, colour: '#ffb35c' };
    expect(withLightChanges(base, { intensity: 1, flicker: 'none', ignoreWalls: false })).toEqual(base);
    expect(withLightChanges(base, { dim: 5 })).toMatchObject({ bright: 20, dim: 20 });
  });

  it('the tool draft follows presets and turns custom on edits', () => {
    setLightDraft(editor, { preset: 'Daylight' });
    expect(lightUi(editor).draft).toMatchObject({ preset: 'Daylight', bright: 60, dim: 120 });
    setLightDraft(editor, { bright: 70 });
    expect(lightUi(editor).draft).toMatchObject({ preset: null, bright: 70, dim: 120 });
  });
});
