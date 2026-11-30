import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { SHAPE_TOOL_ID, shapeUi } from '../vector/shapeActions';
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

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'battlemap', width: 4200, height: 4200 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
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
const labels = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};

describe('shape automation commands', () => {
  it('registers every command with a schema, and validates before running', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['shape.add', 'shape.update', 'shape.remove', 'shape.list', 'shape.select']) expect(names).toContain(n);
    await expect(batch([{ name: 'shape.add', args: { kind: 'hexagon' } }])).rejects.toThrow();
    await expect(batch([{ name: 'shape.add', args: { kind: 'polygon', points: [{ x: 0, y: 0 }] } }])).rejects.toThrow();
    const r = await batch([{ name: 'shape.add', args: { kind: 'rect' } }]);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/box/);
  });

  it('shape.add: rect with a material, polygon with a flat fill and a border; on a new Paths layer', async () => {
    const a = await run('shape.add', { kind: 'rect', box: { cx: 700, cy: 700, rx: 420, ry: 280, rotation: 90 }, fill: { material: 'cobble', scale: 2 } });
    expect(a.shape).toMatchObject({ kind: 'rect', fill: { material: 'cobble', scale: 2, opacity: 1 }, box: { cx: 700, cy: 700, rx: 420, ry: 280, rotation: 90 } });
    expect(allLayers(editor.doc).find((l) => l.id === a.layerId)).toMatchObject({ kind: 'paths', name: 'Paths' });
    const b = await run('shape.add', {
      kind: 'polygon',
      points: [{ x: 100, y: 100 }, { x: 400, y: 120 }, { x: 260, y: 380 }],
      fill: { material: '', colour: '#2266aa', opacity: 0.8 },
      border: { style: 'dotted', colour: '#112233', width: 8 },
    });
    expect(editor.vectorItem('shapes', b.id)).toMatchObject({ kind: 'polygon', points: [100, 100, 400, 120, 260, 380], fill: { material: null, colour: '#2266aa', opacity: 0.8 }, border: { style: 'dotted', colour: '#112233', width: 8 }, z: 1 });
    expect(labels().filter((l) => l.includes('Draw shape'))).toHaveLength(2);
    expect(shapeUi(editor).selected).toBe(b.id);
    await expect(run('shape.add', { kind: 'ellipse', box: { cx: 0, cy: 0, rx: 5, ry: 5 }, fill: { material: 'unobtainium' } })).rejects.toThrow(/material/);
    await expect(run('shape.add', { kind: 'ellipse', box: { cx: 0, cy: 0, rx: 5, ry: 5 }, border: { style: 'zigzag' } })).rejects.toThrow(/style/);
  });

  it('shape.update / list / select / remove, each one undo step', async () => {
    const a = await run('shape.add', { kind: 'ellipse', box: { cx: 500, cy: 500, rx: 200, ry: 100 }, border: { width: 10 } });
    const b = await run('shape.add', { kind: 'rect', box: { cx: 900, cy: 500, rx: 100, ry: 100 }, select: false });
    expect(shapeUi(editor).selected).toBeNull();
    const n = labels().length;
    const u = await run('shape.update', { id: a.id, box: { cx: 600, cy: 500, rx: 200, ry: 50 }, fill: { opacity: 0.5 }, border: { colour: '#ff0000' }, order: 'front' });
    expect(u.shape).toMatchObject({ box: { cx: 600, cy: 500, rx: 200, ry: 50 }, fill: { opacity: 0.5 }, border: { style: 'solid', colour: '#ff0000', width: 10 } });
    expect(labels().slice(n)).toEqual(['Edit shape and Bring shape to front (via automation)']);
    await expect(run('shape.update', { id: a.id, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }] })).rejects.toThrow(/box/);
    await run('shape.update', { id: a.id, border: false });
    expect(editor.vectorItem('shapes', a.id)!.border).toBeUndefined();

    const l = await run('shape.list', {});
    expect(l.total).toBe(2);
    expect(l.shapes.map((s: { id: string }) => s.id)).toEqual([b.id, a.id]);
    expect((await run('shape.list', { bbox: { x: 850, y: 450, width: 10, height: 10 } })).shapes.map((s: { id: string }) => s.id)).toEqual([b.id]);

    editor.setTool('brush');
    expect(await run('shape.select', { id: b.id })).toEqual({ selected: b.id });
    expect(editor.activeToolId).toBe(SHAPE_TOOL_ID);
    await expect(run('shape.select', { id: 'nope' })).rejects.toThrow(/No shape/);

    expect(await run('shape.remove', { ids: [b.id, 'nope'] })).toEqual({ removed: 1 });
    expect(shapeUi(editor).selected).toBeNull();
    expect(labels().slice(-1)[0]).toMatch(/^Delete shape/);
    await editor.undo();
    expect(editor.vectorItem('shapes', b.id)).toBeTruthy();
  });

  it('a batch of shape commands is one undo step', async () => {
    const res = await batch([
      { name: 'shape.add', args: { kind: 'rect', box: { cx: 300, cy: 300, rx: 100, ry: 100 } } },
      { name: 'shape.add', args: { kind: 'ellipse', box: { cx: 600, cy: 300, rx: 100, ry: 50 } } },
    ]);
    expect(res.ok).toBe(true);
    expect(editor.doc.shapes).toHaveLength(2);
    await editor.undo();
    expect(editor.doc.shapes).toHaveLength(0);
  });
});
