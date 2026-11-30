import { describe, expect, it } from 'vitest';
import { ApiAssetCatalog, localFacets, mergeFacets, type EditorAssetsApi } from './catalog';
import { generatedPropAssets, parsePropAssetId, propAssetId } from './generatedProps';
import { mapKinds, mapKindsOf, normalizeSavedFilter, suggestedTerms, MAP_KINDS } from './suggest';
import { sourceKind, testAsset, type EditorAssetInfo } from './types';
import { PROP_DEFS } from '../props';
import { footprintScale } from '../objects/footprint';

describe('generated props as catalogue rows (Plan/09 ART5)', () => {
  const rows = generatedPropAssets();

  it('one row per def x seed, with stable gen: ids', () => {
    expect(rows.length).toBe(PROP_DEFS.reduce((n, d) => n + d.seeds.length, 0));
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(propAssetId('rock-cluster', 3)).toBe('gen:rock-cluster:3');
    expect(parsePropAssetId('gen:ink-volcano:7')).toEqual({ defId: 'ink-volcano', seed: 7 });
    expect(parsePropAssetId('gen:bad')).toBeNull();
    expect(parsePropAssetId('5c1b0d6e-0000-0000-0000-000000000000')).toBeNull();
    for (const r of rows) expect(parsePropAssetId(r.id)?.defId).toBe(r.set);
  });

  it('painted props are battlemap art sized to the grid; ink props are paintable atlas symbols', () => {
    const rock = rows.find((r) => r.id === 'gen:rock-cluster:1')!;
    expect(rock.sourceKind).toBe('generated');
    expect(rock.style).toBe('generated-painted');
    expect(rock.tags).toContain('style:generated-painted');
    expect(rock.paintable).toBe(false);
    expect(footprintScale(rock, { mode: 'battlemap', canvas: { grid: { pxPerSquare: 100 } } })).toBe(0.5);
    const volcano = rows.find((r) => r.id === 'gen:ink-volcano:1')!;
    expect(volcano.style).toBe('generated-ink');
    expect(volcano.paintable).toBe(true);
    expect(volcano.drawMode).toBe('sample_color');
    expect(volcano.pxPerSquare).toBeNull();
    expect(volcano.width * volcano.defaultScale).toBeGreaterThan(60);
    expect(volcano.width * volcano.defaultScale).toBeLessThan(200);
    const puddle = rows.find((r) => r.id === 'gen:puddle:1')!;
    expect(puddle.noShadow).toBe(true);
    expect(rock.noShadow).toBe(false);
  });
});

describe('ApiAssetCatalog with client-side rows', () => {
  const server: EditorAssetInfo[] = [
    testAsset('s1', { source: 'art-pack:fa', sourceKind: sourceKind('art-pack:fa'), name: 'rock pile', category: 'rocks', style: 'fa-painted' }),
    testAsset('s2', { source: 'art-pack:fa', sourceKind: sourceKind('art-pack:fa'), name: 'table', category: 'furniture', style: 'fa-painted' }),
  ];
  const api = (): EditorAssetsApi & { pages: number } => {
    const o = {
      pages: 0,
      listAll: async () => server,
      page: async (q: { offset: number; limit: number; query?: string }) => {
        o.pages++;
        const hits = server.filter((r) => !q.query || r.name.includes(q.query));
        return { items: hits.slice(q.offset, q.offset + q.limit), total: hits.length };
      },
      facets: async () => localFacets(server, {}),
      byIds: async (ids: readonly string[]) => server.filter((r) => ids.includes(r.id)),
      setFavorite: async () => server[0],
      upload: async () => server[0],
      remove: async () => {},
      rescanPacks: async () => ({ ok: true, root: null, inserted: 0, updated: 0, unchanged: 0, pruned: 0, problems: [] }),
    };
    return o;
  };

  it('lists matching generated rows first, then the server pages, with one total', async () => {
    const extras = generatedPropAssets().filter((r) => r.set === 'rock-cluster');
    const cat = new ApiAssetCatalog(api(), 'stamp', extras);
    expect(cat.get('gen:rock-cluster:1')).toBeDefined();
    const p0 = await cat.searchPage({ query: 'rock' }, { mode: 'battlemap' }, 0, 5);
    expect(p0.total).toBe(9); // 8 boulders + 1 server row
    expect(p0.items.map((r) => r.id).slice(0, 5).every((id) => id.startsWith('gen:'))).toBe(true);
    const p1 = await cat.searchPage({ query: 'rock' }, { mode: 'battlemap' }, 5, 5);
    expect(p1.items).toHaveLength(4);
    expect(p1.items.slice(0, 3).every((r) => r.id.startsWith('gen:rock-cluster:'))).toBe(true);
    expect(p1.items[3].id).toBe('s1');
    // A filter that excludes them leaves only the server's rows.
    const p2 = await cat.searchPage({ query: 'table' }, {}, 0, 5);
    expect(p2.items.map((r) => r.id)).toEqual(['s2']);
    // Facets add the client-side counts.
    const f = await cat.facets({});
    expect(f.total).toBe(10);
    expect(f.sources.find((s) => s.value === 'generated')?.count).toBe(8);
  });

  it('never asks the server for an unknown gen: id', async () => {
    const a = api();
    let asked: readonly string[] = [];
    a.byIds = async (ids) => {
      asked = ids;
      return [];
    };
    const cat = new ApiAssetCatalog(a, 'stamp', []);
    await cat.ensure(['gen:gone:1', 's1']);
    expect(asked).toEqual(['s1']);
    expect(cat.isMissing('gen:gone:1')).toBe(true);
  });

  it('mergeFacets sums and re-sorts', () => {
    const e = { total: 0, sources: [], categories: [], packs: [], styles: [], sets: [], tags: [] };
    const m = mergeFacets({ ...e, total: 2, categories: [{ value: 'rocks', count: 2 }] }, { ...e, total: 3, categories: [{ value: 'nature', count: 3 }, { value: 'rocks', count: 2 }] });
    expect(m.total).toBe(5);
    expect(m.categories).toEqual([{ value: 'rocks', count: 4 }, { value: 'nature', count: 3 }]);
  });
});

describe('suggested for this map (Plan/09 ART7)', () => {
  it('has unique tags per mode, each with terms', () => {
    expect(new Set(MAP_KINDS.map((k) => k.tag)).size).toBe(MAP_KINDS.length);
    expect(mapKinds('battlemap').length).toBeGreaterThan(5);
    for (const k of MAP_KINDS) expect(k.terms.length).toBeGreaterThan(3);
  });

  it('sums weights over the map kinds, ignoring other modes and unknown tags', () => {
    expect(suggestedTerms({ mode: 'battlemap', mapTags: ['site:tavern'] }, 3)).toEqual(['table', 'chair', 'stool']);
    const both = suggestedTerms({ mode: 'battlemap', mapTags: ['site:tavern', 'site:dungeon'] }, 4);
    expect(both[0]).toBe('barrel'); // 5 + 2 beats the table's 6
    expect(mapKindsOf({ mode: 'battlemap', mapTags: ['env:coast', 'nope:x'] })).toEqual([]);
    expect(suggestedTerms({ mode: 'battlemap' })).toEqual([]);
    expect(suggestedTerms({ mode: 'atlas' }).slice(0, 2)).toEqual(['city', 'town']);
  });

  it('normalises saved filter sets from storage', () => {
    expect(normalizeSavedFilter({ id: 'a', name: ' Dungeon kit ', mode: 'battlemap', styles: ['fa-painted', 3], filters: { category: ['furniture'], tag: 'x' }, query: 'torch' })).toEqual({
      id: 'a',
      name: 'Dungeon kit',
      mode: 'battlemap',
      styles: ['fa-painted'],
      filters: { source: [], category: ['furniture'], pack: [], set: [], tag: [] },
      query: 'torch',
    });
    expect(normalizeSavedFilter({ id: 'a', name: '', mode: 'battlemap' })).toBeNull();
    expect(normalizeSavedFilter({ id: 'a', name: 'x', mode: 'globe' })).toBeNull();
    expect(normalizeSavedFilter({ id: 'a', name: 'x', mode: 'atlas' })?.styles).toBeNull();
  });
});

describe('client-side rows lead only on a real hit (ART8 dress-test fixes)', () => {
  it('whole words of the name or a sub: tag; plural tolerated', async () => {
    const { wholeWordHit } = await import('./catalog');
    const tree = generatedPropAssets().find((r) => r.id === 'gen:tree-broadleaf:1')!;
    expect(wholeWordHit(tree, 'tree')).toBe(true);
    expect(wholeWordHit(tree, 'trees')).toBe(true);
    expect(wholeWordHit(tree, 'canopy')).toBe(true); // sub:canopy
    expect(wholeWordHit(tree, 'tre')).toBe(false);
    const blood = generatedPropAssets().find((r) => r.id === 'gen:blood:1')!;
    expect(wholeWordHit(blood, 'counter')).toBe(false);
  });

  it("off-style generated rows don't lead an atlas search", async () => {
    const cat = new ApiAssetCatalog(
      {
        listAll: async () => [],
        page: async () => ({ items: [], total: 0 }),
        byIds: async () => [],
        setFavorite: async () => generatedPropAssets()[0],
        upload: async () => generatedPropAssets()[0],
        remove: async () => {},
        rescanPacks: async () => ({ ok: true, root: null, inserted: 0, updated: 0, unchanged: 0, pruned: 0, problems: [] }),
      },
      'stamp',
      generatedPropAssets(),
    );
    const atlas = await cat.searchPage({ query: 'tree' }, { mode: 'atlas', styles: ['kma-ink', 'generated-ink'] }, 0, 50);
    expect(atlas.items.every((r) => r.style === 'generated-ink')).toBe(true);
    const battle = await cat.searchPage({ query: 'tree' }, { mode: 'battlemap', styles: ['fa-painted', 'generated-painted'] }, 0, 50);
    expect(battle.items.length).toBeGreaterThanOrEqual(32);
  });
});
