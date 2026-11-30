import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore, readRecoverable } from '../io/journal';
import { generateLandmassTiles, maskGrid, normalizeLandmassParams } from '../procgen/landmass';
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
  // A small atlas: 2048x1024 world -> 1024x512 mask = 2x1 tiles of 512².
  editor = await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }));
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

const run = async (name: string, args: unknown) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};

describe('landmass automation commands', () => {
  it('publishes landmass.generate and landmass.preview with their schemas', () => {
    const schema = registry.schema();
    const gen = schema.find((c) => c.name === 'landmass.generate')!;
    expect(Object.keys(gen.args.properties!)).toEqual(['pattern', 'roughness', 'detail', 'waterLevel', 'seed', 'invert', 'mode']);
    expect(schema.find((c) => c.name === 'landmass.preview')).toBeTruthy();
    expect(registry.check([{ name: 'landmass.generate', args: { pattern: 'blob', detail: 99 } }]).join('\n')).toMatch(/pattern[\s\S]*detail/);
  });

  it('generate writes exactly the generator bytes as ONE undo step, and undo clears it', async () => {
    const out = await run('landmass.generate', { pattern: 'island', seed: 42 });
    expect(out).toMatchObject({ applied: true, mode: 'replace', params: { seed: 42, pattern: 'island' } });
    expect(out.landPercent).toBeGreaterThan(5);
    const store = editor.raster.get('land')!;
    expect(out.tiles).toBe(store.tileCount);
    const want = generateLandmassTiles(normalizeLandmassParams({ pattern: 'island', seed: 42 }), maskGrid(2048, 1024, 0.5, 512));
    for (const t of want) expect(store.getTileByKey(t.key) ?? null).toEqual(t.data);
    expect(editor.history.snapshot().labels).toEqual(['Generate landmass (via automation)']);

    await editor.undo();
    expect(store.tileCount).toBe(0);
    await editor.redo();
    for (const t of want) expect(store.getTileByKey(t.key) ?? null).toEqual(t.data);
  });

  it('on a globe map (canvas.projection equirect) generates on the sphere - no new args', async () => {
    editor = await open(createDocument({ mode: 'atlas', width: 2048, height: 1024, projection: 'equirect' }));
    expect(editor.doc.canvas.projection).toBe('equirect');
    await run('landmass.generate', { pattern: 'continent', seed: 9 });
    const store = editor.raster.get('land')!;
    const sphere = generateLandmassTiles(normalizeLandmassParams({ pattern: 'continent', seed: 9 }), maskGrid(2048, 1024, 0.5, 512, 'equirect'));
    for (const t of sphere) expect(store.getTileByKey(t.key) ?? null).toEqual(t.data);
    const flat = generateLandmassTiles(normalizeLandmassParams({ pattern: 'continent', seed: 9 }), maskGrid(2048, 1024, 0.5, 512));
    expect(flat.some((t) => !!t.data && !(store.getTileByKey(t.key) ?? new Uint8Array(0)).every((v, i) => v === t.data![i]))).toBe(true);
    const prev = await run('landmass.preview', { pattern: 'continent', seed: 9 });
    expect(prev.landPercent).toBeGreaterThan(0);
  });

  it('is journaled: replaying the crash journal onto a fresh editor gives the same land', async () => {
    await run('landmass.generate', { pattern: 'archipelago', seed: 7 });
    await editor.idle();
    const sum = editor.raster.get('land')!.checksum();
    const rec = await readRecoverable(journal, 'p1');
    expect(rec?.records.length).toBeGreaterThan(0);
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const fresh = await Editor.open(
      { id: 'p1', name: 'Map', revision: 1, document: doc },
      { api, codec: syncCodec, journalStore: journal, spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
    );
    await fresh.recover();
    expect(fresh.raster.get('land')!.checksum()).toBe(sum);
  });

  it("'replace' removes land the new map doesn't have; 'add' keeps it", async () => {
    await run('landmass.generate', { pattern: 'uniform', seed: 1, waterLevel: 0 });
    const full = editor.raster.get('land')!.tileCount;
    expect(full).toBe(2);
    const replaced = await run('landmass.generate', { pattern: 'island', seed: 1, waterLevel: 1 });
    expect(replaced.landPercent).toBeLessThan(1);

    const half = await run('landmass.generate', { pattern: 'uniform', seed: 1, waterLevel: 0.6 });
    const store = editor.raster.get('land')!;
    const kept = [...store.entries()].map(([k, t]) => [k, t.slice()] as const);
    const added = await run('landmass.generate', { pattern: 'island', seed: 3, mode: 'add' });
    expect(added.applied).toBe(true);
    expect(added.landPercent as number).toBeGreaterThan(half.landPercent as number);
    // Union: nothing that was land got lower.
    for (const [k, t] of kept) {
      const now = store.getTileByKey(k)!;
      for (let i = 0; i < t.length; i += 97) expect(now[i]).toBeGreaterThanOrEqual(t[i]);
    }
    expect(editor.history.snapshot().labels.length).toBe(4);
    // Adding to land that already covers everything changes nothing and records nothing.
    await run('landmass.generate', { pattern: 'uniform', seed: 1, waterLevel: 0 });
    const noop = await run('landmass.generate', { pattern: 'uniform', seed: 1, waterLevel: 0, mode: 'add' });
    expect(noop.applied).toBe(false);
  });

  it('a random seed is picked and reported when omitted', async () => {
    const out = await run('landmass.generate', { pattern: 'continent' });
    const seed = (out.params as { seed: number }).seed;
    expect(Number.isInteger(seed)).toBe(true);
    const again = await run('landmass.preview', { pattern: 'continent', seed });
    expect(Math.abs((again.landPercent as number) - (out.landPercent as number))).toBeLessThan(5);
  });

  it('preview changes nothing', async () => {
    const out = await run('landmass.preview', { pattern: 'pangaea', seed: 5 });
    expect(out).toMatchObject({ width: 256, height: 128 });
    expect(editor.raster.get('land')!.tileCount).toBe(0);
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('refuses a battlemap (no land layer)', async () => {
    editor = await open(createDocument({ mode: 'battlemap', width: 1400, height: 1400, pxPerSquare: 140 }));
    if (editor.doc.groups.some((g) => g.layers.some((l) => l.kind === 'land'))) return; // battlemaps may grow one later
    await expect(registry.runBatch(host, [{ name: 'landmass.generate', args: {} }])).resolves.toMatchObject({ ok: false });
  });
});
