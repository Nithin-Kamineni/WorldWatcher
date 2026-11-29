import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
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
let journal: MemoryJournalStore;
let registry: CommandRegistry;
let host: AutomationHost;

async function open(doc: MapProjectDoc): Promise<Editor> {
  journal = new MemoryJournalStore();
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: journal, spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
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

const batch = (commands: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, commands);
const run = async (name: string, args: unknown = {}) => {
  const res = await batch([{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};
const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const line = (x0: number, y0: number, x1: number, y1: number, n = 10) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }));
const land = () => editor.raster.get('land')!;
const checksum = () => land().checksum();

describe('terrain automation commands', () => {
  it('registers every command with a schema', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['land.paint', 'land.erase', 'coast.raise', 'coast.lower', 'lasso.select', 'lasso.clear', 'lasso.get', 'lasso.fill', 'lasso.erase', 'lasso.copy', 'lasso.cut', 'lasso.paste', 'lasso.mirror'])
      expect(names).toContain(n);
  });

  it('validates before running: a 2-point polygon or an unknown axis runs nothing', async () => {
    await expect(batch([{ name: 'lasso.select', args: { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } }])).rejects.toThrow(/at least 3/);
    await expect(batch([{ name: 'lasso.mirror', args: { axis: 'x' } }])).rejects.toThrow(/one of/);
  });

  it('land.paint / land.erase paint land with the land brush, one step each', async () => {
    const r = await run('land.paint', { points: line(500, 1000, 1500, 1000), size: 300, roughness: 0.5 });
    expect(r.layerId).toBe('land');
    expect(land().sample(1000, 1000)).toBe(255);
    await run('land.erase', { points: line(500, 1000, 1500, 1000), size: 400, strength: 1 });
    expect(land().sample(1000, 1000)).toBe(0);
    expect(editor.history.snapshot().labels).toHaveLength(2);
    // The per-stroke overrides did not stick.
    expect(editor.toolOptions('landBrush').roughness).toBe(0.3);
  });

  it('coast.raise grows an island; coast.lower shrinks it', async () => {
    await run('lasso.select', { points: rect(1000, 600, 1000, 800) });
    await run('lasso.fill');
    const area = () => [...land().entries()].reduce((n, [, t]) => n + t.reduce((a, v) => a + v, 0), 0);
    const base = area();
    await run('coast.raise', { points: line(2000, 500, 2000, 1500, 40), size: 200 });
    expect(area()).toBeGreaterThan(base);
    await run('history.undo');
    await run('coast.lower', { points: line(2000, 500, 2000, 1500, 40), size: 200 });
    expect(area()).toBeLessThan(base);
  });

  it('lasso select / add / subtract report the selection; nothing is an undo step', async () => {
    let sel = await run('lasso.select', { points: rect(0, 0, 100, 100) });
    expect(sel).toMatchObject({ paths: 1, area: 10000 });
    sel = await run('lasso.select', { points: rect(50, 0, 100, 100), mode: 'add' });
    expect(sel.area).toBe(15000);
    sel = await run('lasso.select', { points: rect(25, 25, 50, 50), mode: 'subtract' });
    expect(sel).toMatchObject({ paths: 2, area: 12500 });
    expect((await run('lasso.get')).area).toBe(12500);
    await run('lasso.clear');
    expect((await run('lasso.get')).paths).toBe(0);
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('fill -> mirror -> undo restores the fill; a batch of select+fill+mirror is one step', async () => {
    await run('lasso.select', { points: [{ x: 600, y: 600 }, { x: 1400, y: 700 }, { x: 700, y: 1200 }] });
    expect((await run('lasso.fill')).changed).toBe(true);
    const filled = checksum();
    await run('lasso.select', { points: rect(400, 400, 1200, 1000) });
    const m = await run('lasso.mirror', { axis: 'h' });
    expect(m.changed).toBe(true);
    expect(checksum()).not.toBe(filled);
    await run('history.undo');
    expect(checksum()).toBe(filled);

    const res = await batch([
      { name: 'lasso.select', args: { points: rect(2500, 500, 600, 400) } },
      { name: 'lasso.fill' },
      { name: 'lasso.mirror', args: { axis: 'v' } },
    ]);
    expect(res).toMatchObject({ ok: true, steps: 1 });
  });

  it('copy / paste with an offset, cut, and the errors an AI will hit', async () => {
    await expect(run('lasso.fill')).rejects.toThrow(/Nothing is selected/);
    await expect(run('lasso.paste', { dx: 10 })).rejects.toThrow(/clipboard is empty/);
    await run('lasso.select', { points: rect(500, 500, 400, 300) });
    await run('lasso.fill');
    const copied = await run('lasso.copy');
    expect(copied).toMatchObject({ copied: true });
    const pasted = await run('lasso.paste', { dx: 1500, dy: 100 });
    expect(pasted.changed).toBe(true);
    expect(land().sample(2200, 750)).toBe(255);
    expect((pasted.selection as { bounds: { x: number } }).bounds.x).toBeCloseTo(2000, 0);
    await run('lasso.select', { points: rect(450, 450, 500, 400) });
    await run('lasso.cut');
    expect(land().sample(700, 650)).toBe(0);
    // Locked layer: the edit is refused and the batch fails (and rolls back).
    await run('layer.set', { layerId: 'land', locked: true });
    const res = await batch([{ name: 'lasso.fill' }]);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/locked/);
    await expect(run('lasso.fill', { layerId: 'nope' })).rejects.toThrow(/No layer/);
  });

  it('a lasso edit is journaled: replay reproduces the bytes', async () => {
    await run('lasso.select', { points: rect(300, 300, 900, 500) });
    await run('lasso.fill');
    await run('lasso.mirror', { axis: 'h' });
    await editor.idle();
    const sum = checksum();
    const doc = editor.doc;
    const store = journal;
    const again = await Editor.open(
      { id: 'p1', name: 'Map', revision: 1, document: doc },
      { api, codec: syncCodec, journalStore: store, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
    );
    await again.recover();
    expect(again.raster.get('land')!.checksum()).toBe(sum);
  });
});
