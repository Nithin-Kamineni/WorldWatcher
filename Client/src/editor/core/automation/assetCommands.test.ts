import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { ApiAssetCatalog, type EditorAssetsApi } from '../assets/catalog';
import { StaticAssetCatalog, sourceKind, testAsset, type EditorAssetInfo } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const a = (id: string, source: string, over: Partial<EditorAssetInfo> = {}) => testAsset(id, { source, sourceKind: sourceKind(source), name: id, ...over });

const ROWS = [
  a('wd_oak', 'wonderdraft', { category: 'trees', tags: ['trees', 'inked'] }),
  a('wd_pine', 'wonderdraft', { category: 'trees', tags: ['trees', 'hatch'] }),
  a('my_oak', 'custom', { category: 'props', tags: ['custom'] }),
  a('fa_oak', 'wd-pack:FA', { category: 'trees', tags: ['trees', 'community'] }),
  a('tex', 'wonderdraft', { kind: 'texture' }),
];

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'battlemap', width: 2048, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  editor.assets = new StaticAssetCatalog(ROWS);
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
  return res.results[0].result as Record<string, unknown>;
};

describe('asset automation commands', () => {
  it('registers asset.search / asset.pick / asset.favorite with schemas', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['asset.search', 'asset.pick', 'asset.favorite']) expect(names).toContain(n);
    expect(registry.check([{ name: 'asset.pick', args: {} }])[0]).toMatch(/ids/);
    expect(registry.check([{ name: 'asset.search', args: { colour: 'red' } }]).length).toBe(1);
  });

  it('asset.search ranks by source priority and filters like the browser', async () => {
    const res = await run('asset.search', { query: 'oak' });
    expect(res.total).toBe(3);
    expect((res.items as Array<{ id: string }>).map((r) => r.id)).toEqual(['fa_oak', 'wd_oak', 'my_oak']);
    const trees = await run('asset.search', { categories: ['trees'], tags: ['hatch'] });
    expect((trees.items as Array<{ id: string }>).map((r) => r.id)).toEqual(['wd_pine']);
    const tex = await run('asset.search', { kind: 'texture' });
    expect((tex.items as Array<{ id: string }>).map((r) => r.id)).toEqual(['tex']);
    const paged = await run('asset.search', { limit: 1, offset: 1 });
    expect(paged.total).toBe(4);
    expect((paged.items as Array<{ id: string }>).map((r) => r.id)).toEqual(['wd_oak']);
  });

  it('asset.pick fills the palette (replace or add) and refuses unknown ids, without an undo step', async () => {
    expect(await run('asset.pick', { ids: ['wd_oak'] })).toEqual({ assets: ['wd_oak'], active: 0, current: 'wd_oak' });
    expect(await run('asset.pick', { ids: ['wd_pine', 'wd_oak'], add: true, active: 1 })).toEqual({ assets: ['wd_oak', 'wd_pine'], active: 1, current: 'wd_pine' });
    const bad = await registry.runBatch(host, [{ name: 'asset.pick', args: { ids: ['nope'] } }]);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/Unknown asset id/);
    expect(editor.palette.assets).toEqual(['wd_oak', 'wd_pine']);
    expect(editor.history.canUndo).toBe(false);
  });

  it('asset.favorite goes through the catalogue and ranks the favourite up', async () => {
    const stored: EditorAssetInfo[] = ROWS.map((r) => ({ ...r }));
    const fake: EditorAssetsApi = {
      listAll: async (kind) => stored.filter((r) => r.kind === kind),
      byIds: async (ids) => stored.filter((r) => ids.includes(r.id)),
      setFavorite: async (id, fav) => {
        const i = stored.findIndex((r) => r.id === id);
        stored[i] = { ...stored[i], isFavorite: fav };
        return stored[i];
      },
      upload: async () => {
        throw new Error('n/a');
      },
      remove: async () => undefined,
      rescanPacks: async () => ({ ok: true, root: null, inserted: 0, updated: 0, unchanged: 0, pruned: 0, problems: [] }),
    };
    editor.assets = new ApiAssetCatalog(fake);
    const row = await run('asset.favorite', { id: 'wd_pine' });
    expect(row.isFavorite).toBe(true);
    const res = await run('asset.search', { sources: ['wonderdraft'] });
    expect((res.items as Array<{ id: string }>)[0].id).toBe('wd_pine');
    const fav = await run('asset.search', { favoritesOnly: true });
    expect(fav.total).toBe(1);
    // The static catalogue can't store favourites: a clear error, not a silent no-op.
    editor.assets = new StaticAssetCatalog(ROWS);
    const res2 = await registry.runBatch(host, [{ name: 'asset.favorite', args: { id: 'wd_oak' } }]);
    expect(res2.ok).toBe(false);
    expect(res2.error).toMatch(/cannot store favourites/);
  });

  it('asset.rename / setCategory / setAnchor / delete edit only your own uploads (Plan/11 UI5)', async () => {
    const stored: EditorAssetInfo[] = ROWS.map((r) => ({ ...r }));
    const at = (id: string) => stored.findIndex((r) => r.id === id);
    const fake: EditorAssetsApi = {
      listAll: async (kind) => stored.filter((r) => r.kind === kind),
      byIds: async (ids) => stored.filter((r) => ids.includes(r.id)),
      setFavorite: async (id) => stored[at(id)],
      upload: async () => {
        throw new Error('n/a');
      },
      update: async (id, p) => {
        const i = at(id);
        stored[i] = { ...stored[i], ...(p.name ? { name: p.name } : {}), ...(p.category ? { category: p.category } : {}), anchorX: p.anchorX ?? stored[i].anchorX, anchorY: p.anchorY ?? stored[i].anchorY };
        return stored[i];
      },
      remove: async (id) => {
        stored.splice(at(id), 1);
        return { id, mode: 'hard' as const, usedBy: 0 };
      },
      rescanPacks: async () => ({ ok: true, root: null, inserted: 0, updated: 0, unchanged: 0, pruned: 0, problems: [] }),
    };
    editor.assets = new ApiAssetCatalog(fake);
    const names = registry.schema().map((c) => c.name);
    for (const n of ['asset.rename', 'asset.setAnchor', 'asset.setCategory', 'asset.delete']) expect(names).toContain(n);
    expect((await run('asset.rename', { id: 'my_oak', name: 'My oak' })).name).toBe('My oak');
    expect((await run('asset.setCategory', { id: 'my_oak', category: 'Nature' })).category).toBe('nature');
    const anchored = await run('asset.setAnchor', { id: 'my_oak', x: 0.5, y: 1 });
    expect([anchored.anchorX, anchored.anchorY]).toEqual([0.5, 1]);
    const bad = await registry.runBatch(host, [{ name: 'asset.rename', args: { id: 'wd_oak', name: 'x' } }]);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/not one of your uploads/);
    editor.palette.set(['my_oak', 'wd_oak']);
    const del = await run('asset.delete', { id: 'my_oak' });
    expect(del).toMatchObject({ id: 'my_oak', mode: 'hard', message: 'Deleted "My oak".' });
    expect(editor.palette.assets).toEqual(['wd_oak']);
    expect(editor.history.canUndo).toBe(false); // the library is global: no undo step
  });
});
