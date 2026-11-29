import { describe, expect, it, vi } from 'vitest';
import { ApiAssetCatalog, isSearchable, type EditorAssetsApi } from './catalog';
import { StaticAssetCatalog, testAsset, type EditorAssetInfo } from './types';

function fakeApi(rows: EditorAssetInfo[]) {
  const db = new Map(rows.map((r) => [r.id, r]));
  const api: EditorAssetsApi & { calls: string[][] } = {
    calls: [],
    listAll: vi.fn(async (kind: string) => [...db.values()].filter((r) => r.kind === kind)),
    byIds: vi.fn(async (ids: readonly string[]) => {
      api.calls.push([...ids]);
      return ids.map((id) => db.get(id)).filter((r): r is EditorAssetInfo => !!r);
    }),
    setFavorite: vi.fn(async (id: string, fav: boolean) => {
      const r = { ...db.get(id)!, isFavorite: fav };
      db.set(id, r);
      return r;
    }),
    upload: vi.fn(async (file: File) => {
      const r = testAsset(`up-${file.name}`, { source: 'custom', sourceKind: 'custom' });
      db.set(r.id, r);
      return r;
    }),
    remove: vi.fn(async (id: string) => {
      db.delete(id);
    }),
    rescanPacks: vi.fn(async () => {
      db.set('pack-1', testAsset('pack-1', { source: 'wd-pack:P', sourceKind: 'community' }));
      db.delete('b');
      return { ok: true, root: 'x', inserted: 1, updated: 0, unchanged: 0, pruned: 1, problems: [] };
    }),
  };
  return api;
}

describe('ApiAssetCatalog', () => {
  it('batches every ensure() of one tick into one request and remembers missing ids', async () => {
    const api = fakeApi([testAsset('a'), testAsset('b')]);
    const cat = new ApiAssetCatalog(api);
    const seen = vi.fn();
    cat.subscribe(seen);
    await Promise.all([cat.ensure(['a']), cat.ensure(['b', 'ghost']), cat.ensure(['a'])]);
    expect(api.calls).toEqual([['a', 'b', 'ghost']]);
    expect(cat.get('a')?.id).toBe('a');
    expect(cat.get('ghost')).toBeUndefined();
    expect(cat.isMissing('ghost')).toBe(true);
    expect(seen).toHaveBeenCalled();
    await cat.ensure(['a', 'b', 'ghost']);
    expect(api.calls.length).toBe(1);
  });

  it('a failed batch leaves ids unknown so a later ensure retries', async () => {
    const api = fakeApi([testAsset('a')]);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    (api.byIds as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
    const cat = new ApiAssetCatalog(api);
    await cat.ensure(['a']);
    expect(cat.get('a')).toBeUndefined();
    expect(cat.isMissing('a')).toBe(false);
    await cat.ensure(['a']);
    expect(cat.get('a')?.id).toBe('a');
    err.mockRestore();
  });

  it('loads the whole catalogue once and searches it ranked', async () => {
    const api = fakeApi([testAsset('wd', { name: 'oak' }), testAsset('mine', { name: 'oak', source: 'custom', sourceKind: 'custom' }), testAsset('tex', { kind: 'texture' })]);
    const cat = new ApiAssetCatalog(api);
    expect((await cat.search({ query: 'oak' })).map((r) => r.id)).toEqual(['mine', 'wd']);
    await cat.loadAll();
    expect(api.listAll).toHaveBeenCalledTimes(1);
    expect(cat.loaded).toBe(true);
  });

  it('favourites, uploads, deletes and rescans update the cache', async () => {
    const api = fakeApi([testAsset('a'), testAsset('b')]);
    const cat = new ApiAssetCatalog(api);
    await cat.loadAll();
    const v = cat.version;
    await cat.setFavorite('a', true);
    expect(cat.get('a')?.isFavorite).toBe(true);
    expect(cat.version).toBeGreaterThan(v);
    const up = await cat.upload(new File([new Uint8Array([1])], 'crate.png'));
    expect(cat.get(up.id)?.sourceKind).toBe('custom');
    await cat.remove(up.id);
    expect(cat.get(up.id)).toBeUndefined();
    const res = await cat.rescanPacks();
    expect(res.inserted).toBe(1);
    expect(cat.get('pack-1')?.sourceKind).toBe('community');
    expect(cat.get('b')).toBeUndefined(); // pruned server-side, dropped on the full reload
  });

  it('rolls an optimistic favourite back when the server refuses', async () => {
    const api = fakeApi([testAsset('a')]);
    (api.setFavorite as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('500'));
    const cat = new ApiAssetCatalog(api);
    await cat.loadAll();
    await expect(cat.setFavorite('a', true)).rejects.toThrow('500');
    expect(cat.get('a')?.isFavorite).toBe(false);
  });

  it('isSearchable recognises both catalogues', () => {
    expect(isSearchable(new StaticAssetCatalog())).toBe(true);
    expect(isSearchable(new ApiAssetCatalog(fakeApi([])))).toBe(true);
    expect(isSearchable({ get: () => undefined, ensure: async () => {}, subscribe: () => () => {} })).toBe(false);
  });
});
