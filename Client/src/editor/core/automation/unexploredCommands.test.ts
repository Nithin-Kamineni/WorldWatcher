import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { UNEXPLORED_LAYER_ID } from '../document/unexplored';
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

const batch = (commands: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, commands);
const run = async (name: string, args: unknown = {}) => {
  const res = await batch([{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};

describe('unexplored.* automation', () => {
  it('hide all, reveal a rect / polygon / territory, each one undo step', async () => {
    const h = await run('unexplored.hide', { all: true });
    expect(h).toMatchObject({ changed: true, layerId: UNEXPLORED_LAYER_ID, fraction: 1 });
    const r = await run('unexplored.reveal', { rect: { x: 0, y: 0, width: 2048, height: 2048 } });
    expect(r.fraction).toBeCloseTo(0.5, 2);
    await run('unexplored.reveal', { polygon: [{ x: 3000, y: 100 }, { x: 3500, y: 100 }, { x: 3200, y: 600 }] });
    await run('territory.add', { points: [{ x: 2600, y: 1200 }, { x: 3400, y: 1200 }, { x: 3400, y: 1800 }, { x: 2600, y: 1800 }], name: 'Ost' });
    const id = editor.doc.regions[0].id;
    const t = await run('unexplored.reveal', { territory: id });
    expect(t.changed).toBe(true);
    const labels = editor.history.snapshot().labels;
    expect(labels.filter((l) => /^(Hide|Reveal)/.test(l))).toEqual(['Hide everything (via automation)', 'Reveal area (via automation)', 'Reveal area (via automation)', 'Reveal Ost (via automation)']);
  });

  it('exactly one area; bad territory and battlemaps are errors; a batch is one step', async () => {
    await expect(run('unexplored.hide', {})).rejects.toThrow(/exactly one/);
    await expect(run('unexplored.hide', { all: true, rect: { x: 0, y: 0, width: 1, height: 1 } })).rejects.toThrow(/exactly one/);
    await run('unexplored.hide', { all: true });
    await expect(run('unexplored.reveal', { territory: 'nope' })).rejects.toThrow(/No territory/);
    const res = await batch([
      { name: 'unexplored.reveal', args: { rect: { x: 0, y: 0, width: 500, height: 500 } } },
      { name: 'unexplored.reveal', args: { rect: { x: 1000, y: 0, width: 500, height: 500 } } },
    ]);
    expect(res.ok).toBe(true);
    expect(editor.history.snapshot().labels.at(-1)).toMatch(/via automation/);
    editor = await open(createDocument({ mode: 'battlemap', width: 2048, height: 2048 }));
    await expect(run('unexplored.hide', { all: true })).rejects.toThrow(/atlas/);
  });

  it('setStyle, preview and get', async () => {
    const s = await run('unexplored.setStyle', { style: 'black', edge: 0.8, gmOpacity: 0.4, label: 'Here be dragons' });
    expect(s).toMatchObject({ changed: true, look: { style: 'black', edge: 0.8, gmOpacity: 0.4, label: 'Here be dragons' } });
    await expect(run('unexplored.setStyle', { style: 'tartan' })).rejects.toThrow();
    expect(await run('unexplored.preview', { on: true })).toMatchObject({ preview: true });
    expect(await run('unexplored.get')).toMatchObject({ layerId: UNEXPLORED_LAYER_ID, preview: true, tiles: 0 });
  });

  it('Plan 12 S10 R8: revealPath (both point forms), revealTerritory, revealCell', async () => {
    await run('unexplored.hideAll');
    const p = await run('unexplored.revealPath', { points: [{ x: 200, y: 1000 }, { x: 1800, y: 1000 }], width: 200 });
    expect(p.changed).toBe(true);
    const f1 = p.fraction as number;
    expect(f1).toBeLessThan(1);
    const q = await run('unexplored.revealPath', { points: [200, 1500, 1800, 1500], width: 200, softness: 0 });
    expect(q.fraction as number).toBeLessThan(f1);
    await expect(run('unexplored.revealPath', { points: [1, 2, 3] })).rejects.toThrow(/even/);
    await run('territory.add', { points: [{ x: 2600, y: 1200 }, { x: 3400, y: 1200 }, { x: 3400, y: 1800 }, { x: 2600, y: 1800 }], name: 'Ost' });
    const t = await run('unexplored.revealTerritory', { id: editor.doc.regions[0].id });
    expect(t.changed).toBe(true);
    await expect(run('unexplored.revealTerritory', { id: 'nope' })).rejects.toThrow(/No territory/);
    const c = await run('unexplored.revealCell', { x: 3800, y: 300 });
    expect(c.changed).toBe(true);
    const h = await run('unexplored.revealCell', { x: 3800, y: 300, hide: true });
    expect(h.changed).toBe(true);
    const labels = editor.history.snapshot().labels.filter((l) => /^(Hide|Reveal)/.test(l));
    expect(labels).toEqual([
      'Hide everything (via automation)',
      'Reveal along path (via automation)',
      'Reveal along path (via automation)',
      'Reveal Ost (via automation)',
      'Reveal cell (via automation)',
      'Hide cell (via automation)',
    ]);
  });

  it('palette-friendly forms: hideAll / revealAll, and no area = the lasso selection', async () => {
    expect(await run('unexplored.hideAll')).toMatchObject({ changed: true, fraction: 1 });
    await expect(run('unexplored.reveal')).rejects.toThrow(/lasso/);
    editor.selection.set([[{ x: 0, y: 0 }, { x: 2048, y: 0 }, { x: 2048, y: 2048 }, { x: 0, y: 2048 }]]);
    expect((await run('unexplored.reveal')).fraction).toBeCloseTo(0.5, 2);
    expect(await run('unexplored.revealAll')).toMatchObject({ changed: true, tiles: 0 });
    const titles = registry.schema().filter((c) => c.name.startsWith('unexplored.')).map((c) => c.title ?? c.name);
    expect(titles).toContain('Hide everything (unexplored)');
  });
});
