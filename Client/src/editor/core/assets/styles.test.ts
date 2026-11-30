import { describe, expect, it } from 'vitest';
import { ApiAssetCatalog, catalogFacets, localFacets, searchCatalog, type AssetPageQuery, type EditorAssetsApi } from './catalog';
import { attributionLine, usedCredits } from './credits';
import { filterAssets, rankAssets, searchAssets } from './priority';
import { ART_STYLES, assetStyle, houseStyles, mapArtStyles, styleChipOrder, styleRank } from './styles';
import { sourceKind, StaticAssetCatalog, testAsset, type EditorAssetInfo } from './types';
import { footprintScale, footprintScales, parseFootprint } from '../objects/footprint';
import { migrate } from '../document/migrate';
import { createDocument } from '../document/createDocument';

function a(id: string, source: string, over: Partial<EditorAssetInfo> = {}): EditorAssetInfo {
  return testAsset(id, { source, sourceKind: sourceKind(source), name: id, ...over });
}

describe('art styles (Plan/09 ART1)', () => {
  it('has unique ids and the house styles per mode', () => {
    expect(new Set(ART_STYLES.map((s) => s.id)).size).toBe(ART_STYLES.length);
    expect(houseStyles('battlemap')).toEqual(['fa-painted', 'generated-painted']);
    expect(houseStyles('atlas')).toEqual(['kma-ink', 'pd-engraving', 'wd-inked', 'generated-ink']);
  });

  it("a map's styles are its own artStyle, else the house style", () => {
    expect(mapArtStyles({ mode: 'atlas' })).toEqual(houseStyles('atlas'));
    expect(mapArtStyles({ mode: 'atlas', artStyle: [] })).toEqual(houseStyles('atlas'));
    expect(mapArtStyles({ mode: 'atlas', artStyle: ['wd-playful', 'wd-playful'] })).toEqual(['wd-playful']);
  });

  it('reads a stamp style from the field or the style: tag', () => {
    expect(assetStyle({ style: 'fa-painted', tags: [] })).toBe('fa-painted');
    expect(assetStyle({ style: null, tags: ['x', 'style:kma-ink'] })).toBe('kma-ink');
    expect(assetStyle({ tags: [] })).toBeNull();
    expect(styleRank({ tags: ['style:kma-ink'] }, ['kma-ink'])).toBe(0);
    expect(styleRank({ tags: ['style:wd-playful'] }, ['kma-ink'])).toBe(1);
    expect(styleRank({ tags: [] }, undefined)).toBe(0);
    expect(styleRank({ tags: [] }, ['kma-ink'])).toBe(0); // unstyled (an upload) is never pushed down
  });

  it('orders chips: the mode first, unknown ids next, icons last', () => {
    const chips = styleChipOrder('battlemap', ['icon', 'my-pack', 'kma-ink']);
    expect(chips.slice(0, 3)).toEqual(['fa-painted', 'generated-painted', 'kenney-ink']);
    expect(chips.at(-1)).toBe('icon');
    expect(chips).toContain('my-pack');
    expect(chips.indexOf('my-pack')).toBeLessThan(chips.indexOf('kma-ink'));
  });

  it('ranks the map style before source inside a category, and filters by style', () => {
    const rows = [
      a('wd_tree', 'wonderdraft', { tags: ['style:wd-playful'] }),
      a('ink_tree', 'bank:kma', { tags: ['style:kma-ink'] }),
      a('wd_inked_tree', 'wonderdraft', { style: 'wd-inked' }),
      a('pack_tree', 'wd-pack:Tang', { style: 'tang' }),
    ];
    // No styles: source order (atlas: symbols, community, ..., wonderdraft).
    expect(rankAssets(rows, '').map((r) => r.id)).toEqual(['ink_tree', 'pack_tree', 'wd_inked_tree', 'wd_tree']);
    // The house style first, then source.
    expect(rankAssets(rows, '', { styles: houseStyles('atlas') }).map((r) => r.id)).toEqual(['ink_tree', 'wd_inked_tree', 'pack_tree', 'wd_tree']);
    expect(filterAssets(rows, { styles: ['wd-inked', 'tang'] }).map((r) => r.id)).toEqual(['wd_inked_tree', 'pack_tree']);
  });

  it('maps the new source kinds and ranks art packs first on a battlemap', () => {
    expect(sourceKind('art-pack:forgotten-adventures')).toBe('artpack');
    expect(sourceKind('dd-pack:abc')).toBe('artpack');
    expect(sourceKind('bank:kma')).toBe('symbols');
    expect(sourceKind('bank:sanson-1688')).toBe('symbols');
    expect(sourceKind('bank:game-icons')).toBe('bank');
    const rows = [a('wd', 'wonderdraft'), a('fa', 'art-pack:forgotten-adventures'), a('gen', 'generated'), a('icon', 'bank:game-icons')];
    expect(rankAssets(rows, '', { mode: 'battlemap' }).map((r) => r.id)).toEqual(['fa', 'gen', 'wd', 'icon']);
    expect(rankAssets(rows, '').map((r) => r.id)).toEqual(['wd', 'gen', 'fa', 'icon']);
  });

  it('hides content:gore unless asked for', () => {
    const rows = [a('corpse', 'art-pack:fa', { tags: ['content:gore'] }), a('chair', 'art-pack:fa')];
    expect(searchAssets(rows, {}).map((r) => r.id)).toEqual(['chair']);
    expect(searchAssets(rows, { includeHidden: true }).map((r) => r.id).sort()).toEqual(['chair', 'corpse']);
    expect(searchAssets(rows, { tags: ['content:gore'] }).map((r) => r.id)).toEqual(['corpse']);
  });
});

describe('catalogue paging (Plan/09 §5.6)', () => {
  const rows = [
    a('fa_table', 'art-pack:forgotten-adventures', { style: 'fa-painted', category: 'furniture' }),
    a('wd_table', 'wonderdraft', { style: 'wd-inked', category: 'symbols' }),
    a('fav_chair', 'custom', { category: 'furniture', isFavorite: true }),
  ];

  it('searchCatalog pages a static catalogue locally', async () => {
    const c = new StaticAssetCatalog(rows);
    const p = await searchCatalog(c, { query: 'table' }, { mode: 'battlemap' }, 0, 1);
    expect(p.total).toBe(2);
    expect(p.items.map((r) => r.id)).toEqual(['fa_table']);
    const f = await catalogFacets(c, { styles: ['fa-painted'] });
    // The unstyled upload is never hidden by a style filter.
    expect(f.total).toBe(2);
    // A group ignores its own filter: every style still counted.
    expect(f.styles.map((x) => x.value).sort()).toEqual(['fa-painted', 'wd-inked']);
  });

  it('localFacets counts each group without its own filter', () => {
    const f = localFacets(rows, { categories: ['furniture'] });
    expect(f.total).toBe(2);
    expect(f.categories.map((x) => x.value).sort()).toEqual(['furniture', 'symbols']);
    expect(f.sources.map((x) => x.value).sort()).toEqual(['artpack', 'custom']);
  });

  it('ApiAssetCatalog asks the server for pages, caches them and never loads everything', async () => {
    const calls: AssetPageQuery[] = [];
    let listAll = 0;
    const api: EditorAssetsApi = {
      listAll: async () => {
        listAll++;
        return rows;
      },
      page: async (q) => {
        calls.push(q);
        return { items: rows.slice(q.offset, q.offset + q.limit), total: rows.length };
      },
      facets: async () => localFacets(rows, {}),
      byIds: async (ids) => rows.filter((r) => ids.includes(r.id)),
      setFavorite: async (id, fav) => ({ ...rows.find((r) => r.id === id)!, isFavorite: fav }),
      upload: async () => rows[0],
      remove: async () => {},
      rescanPacks: async () => ({ ok: true, root: null, inserted: 0, updated: 0, unchanged: 0, pruned: 0, problems: [] }),
    };
    const cat = new ApiAssetCatalog(api);
    const p1 = await cat.searchPage({ styles: ['fa-painted'] }, { mode: 'battlemap', styles: ['fa-painted'] }, 0, 2);
    expect(p1.total).toBe(3);
    expect(p1.items).toHaveLength(2);
    expect(calls[0]).toMatchObject({ kind: 'stamp', offset: 0, limit: 2, mode: 'battlemap', preferStyles: ['fa-painted'], styles: ['fa-painted'] });
    expect(cat.get('fa_table')).toBeDefined();
    await cat.searchPage({ styles: ['fa-painted'] }, { mode: 'battlemap', styles: ['fa-painted'] }, 0, 2);
    expect(calls).toHaveLength(1); // cached
    await cat.setFavorite('wd_table', true);
    await cat.searchPage({ styles: ['fa-painted'] }, { mode: 'battlemap', styles: ['fa-painted'] }, 0, 2);
    expect(calls).toHaveLength(2); // a write clears the cache
    // Recent (ids) resolves through ensure, not a page.
    const recent = await cat.searchPage({ ids: ['fav_chair'] }, {}, 0, 10);
    expect(recent.items.map((r) => r.id)).toEqual(['fav_chair']);
    expect(calls).toHaveLength(2);
    await cat.preload(['wd_table']);
    expect(listAll).toBe(0);
  });
});

describe('battlemap footprint scale (Plan/09 ART2b)', () => {
  const battle = { mode: 'battlemap' as const, canvas: { grid: { pxPerSquare: 140 } } };
  it('scales art to the project grid on battlemaps only', () => {
    expect(footprintScale({ pxPerSquare: 200 }, battle)).toBe(0.7);
    expect(footprintScale({ pxPerSquare: 256 }, battle)).toBeCloseTo(0.5469, 4);
    expect(footprintScale({ pxPerSquare: null }, battle)).toBe(1);
    expect(footprintScale(undefined, battle)).toBe(1);
    expect(footprintScale({ pxPerSquare: 200 }, { ...battle, mode: 'atlas' })).toBe(1);
    const get = (id: string) => (id === 'fa' ? testAsset('fa', { pxPerSquare: 200 }) : testAsset(id));
    expect(footprintScales(['fa', 'wd'], get, battle)).toEqual({ fa: 0.7 });
    expect(footprintScales(['wd'], get, battle)).toBeUndefined();
    expect(parseFootprint('2x1')).toEqual({ w: 2, h: 1 });
    expect(parseFootprint('nope')).toBeNull();
  });
});

describe('art style on the document + FA credit', () => {
  it('migrate keeps a valid artStyle and drops an empty one', () => {
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 1024 } as Parameters<typeof createDocument>[0]);
    expect(migrate({ ...doc, artStyle: ['kma-ink', 'kma-ink', 3] }).artStyle).toEqual(['kma-ink']);
    expect('artStyle' in migrate({ ...doc, artStyle: [] })).toBe(false);
  });

  it('puts the FA credit on the export line beside the icon credits', () => {
    const fa = testAsset('fa', { credit: 'Forgotten Adventures - forgotten-adventures.net' });
    const icon = testAsset('ic', { credit: 'Icon made by Lorc, https://game-icons.net' });
    const c = new StaticAssetCatalog([fa, icon]);
    const doc = { objects: { l: [{ id: 'o1', asset: 'fa', x: 0, y: 0 }, { id: 'o2', asset: 'ic', x: 0, y: 0 }] } };
    expect(attributionLine(usedCredits(doc, c))).toBe('Icons by Lorc - game-icons.net, CC BY 3.0 · Forgotten Adventures - forgotten-adventures.net');
  });
});
