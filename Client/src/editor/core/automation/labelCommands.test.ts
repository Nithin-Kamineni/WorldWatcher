import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { labelUi } from '../labels/labelActions';
import { setNameSource, type NameTableRows } from '../labels/names';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const WATER: NameTableRows = {
  id: 'tw',
  name: 'Water Name',
  combineTemplate: null,
  columns: [{ name: 'Name', dieCount: 1, dieSides: 4, dieModifier: 0, entries: ['The Glass Sea', 'Mirrormere', 'Saltwhisper Bay', 'The Grey Reach'].map((text, i) => ({ min: i + 1, max: i + 1, weight: null, kind: 'text', text })) }],
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;
const used: string[] = [];

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  setNameSource(editor, { tables: async (k) => (k === 'water' ? [{ id: 'tw', name: 'Water Name' }] : []), rows: async () => WATER, recordUse: (id) => used.push(id) });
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

const batch = (commands: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, commands);
const run = async (name: string, args: unknown = {}) => {
  const res = await batch([{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, any>;
};
const steps = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};

describe('label automation commands', () => {
  it('registers every command with a schema, and validates before running', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['label.add', 'label.update', 'label.delete', 'label.list', 'label.fitToPath', 'label.presets', 'label.presetSave', 'name.generate', 'name.tables']) expect(names).toContain(n);
    await expect(batch([{ name: 'label.add', args: { text: 'x' } }])).rejects.toThrow(); // no x / y
    await expect(batch([{ name: 'label.add', args: { text: 'x', x: 0, y: 0, curve: 3 } }])).rejects.toThrow();
    const r = await batch([{ name: 'label.add', args: { text: 'x', x: 0, y: 0, font: 'Comic Sans' } }]);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Unknown font/);
  });

  it('label.add: from a preset with overrides, curved or on a spline, on a new Labels layer; one step each', async () => {
    const a = await run('label.add', { text: 'Eboron', x: 2000, y: 1000, preset: 'country', colour: '#112233', outline: false, rotation: 90 });
    expect(a.label).toMatchObject({ text: 'Eboron', x: 2000, y: 1000, preset: 'country', colour: '#112233', rotation: 90 });
    expect(a.label.outline).toBeUndefined();
    expect(a.label.bounds.width).toBeGreaterThan(0);
    expect(allLayers(editor.doc).find((l) => l.id === a.layerId)).toMatchObject({ kind: 'labels', name: 'Labels' });
    const b = await run('label.add', { text: 'The Glass Sea', x: 1000, y: 1500, curve: 0.4 });
    expect(b.label.curve).toBe(0.4);
    const c = await run('label.add', { text: 'Silverrun', x: 500, y: 500, spline: [{ x: 300, y: 520 }, { x: 500, y: 480 }, { x: 700, y: 520 }] });
    expect(editor.vectorItem('labels', c.id)!.spline).toEqual([-200, 20, 0, -20, 200, 20]);
    expect(c.label.spline[0]).toEqual({ x: 300, y: 520 });
    // One step per command (the first also made the layer, inside the same batch step).
    expect(steps()).toHaveLength(3);
    for (const s of steps()) expect(s).toMatch(/Add label.*\(via automation\)$/);
    expect(labelUi(editor).selected).toBe(c.id);
  });

  it('label.update / list / delete / fitToPath', async () => {
    const a = await run('label.add', { text: 'Old', x: 100, y: 100 });
    const u = await run('label.update', { id: a.id, text: 'New\nName', size: 50, curve: -0.2, order: 'front' });
    expect(u.label).toMatchObject({ text: 'New\nName', size: 50, curve: -0.2 });
    const p = await run('label.update', { id: a.id, preset: 'water' });
    expect(p.label.preset).toBe('water');
    const s = await run('label.update', { id: a.id, spline: [{ x: 0, y: 100 }, { x: 200, y: 100 }] });
    expect(s.label.curve).toBeUndefined();
    const st = await run('label.update', { id: a.id, spline: false });
    expect(st.label.spline).toBeUndefined();
    await expect(run('label.update', { id: a.id, text: '  ' })).rejects.toThrow(/blank/);

    const layer = await editor.addLayer('regions', 'Regions');
    await editor.editVector('regions', 'r', { put: [{ id: 'r1', layer, points: [1000, 1000, 2000, 1000, 2000, 1400, 1000, 1400], colour: '#ff0000', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.25 }], remove: [] });
    const f = await run('label.fitToPath', { id: a.id, target: 'r1' });
    expect(f.label.spline).toHaveLength(3);
    expect(f.label.x).toBeCloseTo(1500, -1);
    expect(f.label.y).toBeLessThan(1200); // arched up from the centre line
    await expect(run('label.fitToPath', { id: a.id, target: 'nope' })).rejects.toThrow(/No path/);

    await run('label.add', { text: 'Another', x: 3000, y: 300 });
    const l = await run('label.list', { text: 'anoth' });
    expect(l.labels.map((x: { text: string }) => x.text)).toEqual(['Another']);
    expect((await run('label.list', { bbox: { x: 2900, y: 200, width: 200, height: 200 } })).total).toBe(1);
    expect(await run('label.delete', { ids: [a.id, 'ghost'] })).toEqual({ removed: 1 });
    expect(editor.doc.labels.map((x) => x.text)).toEqual(['Another']);
  });

  it('label.presets / presetSave', async () => {
    const ps = (await run('label.presets')).presets;
    expect(ps.slice(0, 6).map((p: { id: string }) => p.id)).toEqual(['country', 'region', 'city', 'town', 'water', 'terrain']);
    expect(ps[0].sizePx).toBeGreaterThan(ps[0].size);
    const a = await run('label.add', { text: 'Src', x: 100, y: 100, colour: '#abcdef' });
    const saved = await run('label.presetSave', { name: 'Blue Towns', from: a.id, nameKind: 'settlement', letterSpacing: 0.3 });
    expect(saved.preset).toMatchObject({ id: 'my-blue-towns', colour: '#abcdef', letterSpacing: 0.3, nameKind: 'settlement' });
    const again = (await run('label.presets')).presets;
    expect(again[0]).toMatchObject({ id: 'my-blue-towns', own: true });
  });

  it('name.generate is seeded (same seed, same name), advances without one, and name.tables lists', async () => {
    const t = await run('name.tables', { kind: 'water' });
    expect(t.tables).toEqual([{ id: 'tw', name: 'Water Name' }]);
    const a = await run('name.generate', { kind: 'water', seed: 42 });
    const b = await run('name.generate', { kind: 'water', seed: 42 });
    expect(a.text).toBe(b.text);
    expect(WATER.columns[0].entries.map((e) => e.text)).toContain(a.text);
    const many = await run('name.generate', { kind: 'water', seed: 1, count: 5 });
    expect(many.names).toHaveLength(5);
    const s0 = labelUi(editor).nameSeed;
    await run('name.generate', { kind: 'water' });
    expect(labelUi(editor).nameSeed).not.toBe(s0);
    await expect(run('name.generate', { kind: 'terrain' })).rejects.toThrow(/names:terrain/);
    await expect(batch([{ name: 'name.generate', args: { kind: 'planet' } }])).rejects.toThrow();
  });
});
