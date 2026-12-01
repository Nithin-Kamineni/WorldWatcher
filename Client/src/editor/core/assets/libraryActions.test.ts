import { describe, expect, it, vi } from 'vitest';
import { ApiAssetCatalog, type AssetUpdate, type EditorAssetsApi } from './catalog';
import { ANCHOR_PRESETS, LibraryError, UPLOAD_CATEGORIES, cleanAnchor, cleanCategory, deleteMessage, deleteUpload, renameUpload, setUploadAnchor, setUploadCategory } from './libraryActions';
import { testAsset, type EditorAssetInfo } from './types';

/** A fake server with the Plan/11 UI5 rules: only custom rows edit; a delete is soft while a map
 * uses the row (`inUse`). */
function fakeServer(rows: EditorAssetInfo[], inUse: Set<string> = new Set()) {
  const db = new Map(rows.map((r) => [r.id, r]));
  const api: EditorAssetsApi = {
    listAll: async () => [...db.values()],
    byIds: async (ids) => ids.map((id) => db.get(id)).filter((r): r is EditorAssetInfo => !!r),
    setFavorite: async (id, fav) => ({ ...db.get(id)!, isFavorite: fav }),
    upload: async () => {
      throw new Error('n/a');
    },
    rescanPacks: async () => ({ ok: true, root: null, inserted: 0, updated: 0, unchanged: 0, pruned: 0, problems: [] }),
    update: vi.fn(async (id: string, p: AssetUpdate) => {
      const r = db.get(id)!;
      if (r.source !== 'custom') throw new Error('400');
      const next = { ...r, ...(p.name ? { name: p.name } : {}), ...(p.category ? { category: p.category, set: p.category } : {}), anchorX: p.anchorX ?? r.anchorX, anchorY: p.anchorY ?? r.anchorY };
      db.set(id, next);
      return next;
    }),
    remove: vi.fn(async (id: string) => {
      if (inUse.has(id)) return { id, mode: 'soft' as const, usedBy: 2 };
      db.delete(id);
      return { id, mode: 'hard' as const, usedBy: 0 };
    }),
  };
  return { api, db };
}

const mine = (id: string, over: Partial<EditorAssetInfo> = {}) => testAsset(id, { source: 'custom', sourceKind: 'custom', category: 'custom', ...over });

describe('Mine tab: your uploads', () => {
  it('renames, re-files and re-anchors your own uploads, and every view sees the new row', async () => {
    const { api } = fakeServer([mine('m1', { name: 'crate' })]);
    const cat = new ApiAssetCatalog(api);
    const seen = vi.fn();
    cat.subscribe(seen);
    expect((await renameUpload(cat, 'm1', '  Oak crate  ')).name).toBe('Oak crate');
    expect(cat.get('m1')?.name).toBe('Oak crate');
    expect((await setUploadCategory(cat, 'm1', ' Containers ')).category).toBe('containers');
    const changed = vi.fn();
    const row = await setUploadAnchor(cat, 'm1', 0.5, 1.7, changed);
    expect([row.anchorX, row.anchorY]).toEqual([0.5, 1]);
    expect(changed).toHaveBeenCalledWith('m1');
    expect(seen).toHaveBeenCalled();
    expect(api.update).toHaveBeenCalledWith('m1', { anchorX: 0.5, anchorY: 1 });
  });

  it('refuses built-in art, unknown ids and empty answers before asking the server', async () => {
    const { api } = fakeServer([testAsset('wd'), mine('m1')]);
    const cat = new ApiAssetCatalog(api);
    await expect(renameUpload(cat, 'wd', 'x')).rejects.toBeInstanceOf(LibraryError);
    await expect(deleteUpload(cat, 'wd')).rejects.toThrow(/not one of your uploads/);
    await expect(renameUpload(cat, 'ghost', 'x')).rejects.toThrow(/Unknown asset/);
    await expect(renameUpload(cat, 'm1', '   ')).rejects.toThrow(/empty/);
    await expect(setUploadCategory(cat, 'm1', '')).rejects.toThrow(/empty/);
    expect(api.update).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('a delete is hard when nothing uses the upload, soft (row kept, still resolvable) when a map does', async () => {
    const { api } = fakeServer([mine('free'), mine('used')], new Set(['used']));
    const cat = new ApiAssetCatalog(api);
    const hard = await deleteUpload(cat, 'free');
    expect(hard.mode).toBe('hard');
    expect(cat.get('free')).toBeUndefined();
    expect(cat.isMissing('free')).toBe(true);
    const soft = await deleteUpload(cat, 'used');
    expect(soft).toEqual({ id: 'used', mode: 'soft', usedBy: 2 });
    expect(cat.get('used')?.deleted).toBe(true); // the map keeps drawing it
    await expect(renameUpload(cat, 'used', 'x')).rejects.toThrow(/deleted/);
    expect(deleteMessage('Crate', hard)).toBe('Deleted "Crate".');
    expect(deleteMessage('Crate', soft)).toMatch(/2 maps .* still place it/);
  });

  it('anchor and category cleaning, presets and the category list', () => {
    expect(cleanAnchor(-1)).toBe(0);
    expect(cleanAnchor(0.33333)).toBe(0.333);
    expect(cleanAnchor(Number.NaN)).toBe(0.5);
    expect(cleanCategory('  Big Rocks ')).toBe('big rocks');
    expect(cleanCategory(' ')).toBeNull();
    expect(ANCHOR_PRESETS).toHaveLength(9);
    expect(ANCHOR_PRESETS[7]).toMatchObject({ x: 0.5, y: 1 });
    expect(UPLOAD_CATEGORIES).toContain('furniture');
    expect(UPLOAD_CATEGORIES[UPLOAD_CATEGORIES.length - 1]).toBe('custom');
  });
});
