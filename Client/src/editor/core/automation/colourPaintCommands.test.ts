import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, findLayer } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { resetRecentColours } from '../paint/colourPalette';
import { registerBuiltinTools } from '../tools/builtinTools';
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
  resetRecentColours();
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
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
  return res.results[0].result as Record<string, unknown>;
};
const line = (x0: number, y0: number, x1: number, y1: number, n = 10) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }));

describe('colour paint automation commands', () => {
  it('registers every command with a schema', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['colour.addLayer', 'colour.paint', 'colour.erase', 'colour.fill', 'colour.pick', 'colour.setBrush', 'palette.get', 'layer.setBlend']) expect(names).toContain(n);
  });

  it('validates before running', async () => {
    await expect(batch([{ name: 'colour.fill', args: { mode: 'everywhere' } }])).rejects.toThrow(/one of/);
    await expect(batch([{ name: 'colour.paint', args: { points: [] } }])).rejects.toThrow(/at least 1/);
    await expect(batch([{ name: 'layer.setBlend', args: { layerId: 'land', blend: 'darken' } }])).rejects.toThrow(/one of/);
  });

  it('colour.paint paints the RGBA layer with the given colour, one step; colour.erase removes it', async () => {
    const r = await run('colour.paint', { points: line(400, 400, 1600, 800), colour: '#cc2200', size: 200, opacity: 1, velocity: 1, tip: 'hard' });
    const id = r.layerId as string;
    const store = editor.rasterFor(id);
    expect(store.channels).toBe(4);
    expect(store.tileCount).toBeGreaterThan(0);
    const px = store.readRegion(Math.floor(400 * store.scale), Math.floor(400 * store.scale), 1, 1);
    expect([...px]).toEqual([0xcc, 0x22, 0x00, 255]);
    expect(editor.history.snapshot().labels.length).toBe(1);
    // overrides were for that stroke only
    expect(editor.toolOptions('colourBrush').strength).toBe(0.6);
    // A soft eraser leaves a faint rim (it never reaches full strength off-centre): use hard.
    await run('colour.setBrush', { tip: 'hard' });
    await run('colour.erase', { points: line(400, 400, 1600, 800), size: 600 });
    expect(store.tileCount).toBe(0);
  });

  it('colour.fill fills and reports; region needs a point; selection needs a selection', async () => {
    const id = (await run('colour.addLayer', { target: 'all', name: 'Everywhere' })).layerId as string;
    expect(findLayer(editor.doc, id)!.params.format).toBe('rgba');
    await expect(run('colour.fill', { mode: 'region' })).rejects.toThrow(/needs x and y/);
    await expect(run('colour.fill', { mode: 'selection' })).rejects.toThrow(/Nothing is selected/);
    const res = await run('colour.fill', { mode: 'region', x: 100, y: 100, colour: '#336699', layerId: id });
    expect(res.changed).toBe(true);
    const pick = await run('colour.pick', { x: 100, y: 100, setBrush: true });
    expect(pick.colour).toBe('#336699');
    expect(pick.source).toBe('cpu');
    expect((await run('palette.get')).brush).toBe('#336699');
  });

  it('a failing command rolls the batch back', async () => {
    const res = await batch([
      { name: 'colour.paint', args: { points: line(100, 100, 600, 600) } },
      { name: 'colour.fill', args: { mode: 'region', layerId: 'nope', x: 1, y: 1 } },
    ]);
    expect(res.ok).toBe(false);
    expect(res.rolledBack).toBe(true);
    expect(editor.rasterFor(editor.doc.groups.flatMap((g) => g.layers).find((l) => l.params.format === 'rgba')!.id).tileCount).toBe(0);
  });

  it('palette.get follows the theme (Wonderdraft palettes) and lists recent colours', async () => {
    const adv = await run('palette.get');
    expect(adv.theme).toBe('Adventure');
    expect((adv.ground as string[]).length).toBe(5);
    expect((adv.water as string[]).length).toBe(4);
    await editor.patch('theme', [{ path: ['themeId'], value: 'black-white' }]);
    const bw = await run('palette.get');
    expect(bw.theme).toBe('Black & White');
    expect(bw.ground).toEqual(['#bbbbbb', '#a2a2a2']);
    await run('colour.setBrush', { colour: '#123456', tip: 'cloud' });
    const after = await run('palette.get');
    expect(after.recent).toEqual(['#123456']);
    expect(editor.toolOptions('colourBrush').tip).toBe(2);
  });

  it('layer.setBlend sets a blend mode as one undo step (softLight included)', async () => {
    const id = editor.doc.groups.flatMap((g) => g.layers).find((l) => l.params.format === 'rgba')!.id;
    await run('layer.setBlend', { layerId: id, blend: 'softLight' });
    expect(findLayer(editor.doc, id)!.blend).toBe('softLight');
    await editor.undo();
    expect(findLayer(editor.doc, id)!.blend).toBe('normal');
  });
});
