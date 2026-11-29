import { describe, expect, it } from 'vitest';
import { assetFacets, filterAssets, rankAssets, searchAssets } from './priority';
import { sourceKind, testAsset, type EditorAssetInfo } from './types';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

function a(id: string, source: string, over: Partial<EditorAssetInfo> = {}): EditorAssetInfo {
  return testAsset(id, { source, sourceKind: sourceKind(source), name: id, ...over });
}

describe('source priority (Plan/05 §4.3)', () => {
  const rows = [
    a('gen_barrel', 'generated'),
    a('wd_barrel', 'wonderdraft'),
    a('my_barrel', 'custom'),
    a('fa_barrel', 'wd-pack:Forgotten Adventures'),
  ];

  it('orders community, then custom, then wonderdraft, then generated', () => {
    expect(rankAssets(rows, '').map((r) => r.id)).toEqual(['fa_barrel', 'my_barrel', 'wd_barrel', 'gen_barrel']);
  });

  it('keeps source rank ahead of relevance and usefulness', () => {
    const named = [a('barrel', 'wonderdraft'), a('crate with barrel tag', 'custom', { tags: ['barrel'] })];
    const usage = { barrel: { rolls: 50, opens: 0, lastUsedAt: NOW } };
    expect(rankAssets(named, 'barrel', { usage, now: NOW }).map((r) => r.id)).toEqual(['crate with barrel tag', 'barrel']);
  });

  it('falls through per category: the best hit picks the category, sources rank inside it', () => {
    const rows2 = [
      a('crate', 'wd-pack:FA', { category: 'props', tags: ['barrel'] }),
      a('barrel', 'wonderdraft', { category: 'containers' }),
      a('fa_barrel_keg', 'wd-pack:FA', { category: 'containers', tags: ['keg'] }),
    ];
    // The exact name hit's category leads; inside it the community stamp still comes first.
    expect(rankAssets(rows2, 'barrel').map((r) => r.id)).toEqual(['fa_barrel_keg', 'barrel', 'crate']);
  });

  it('ranks the asset bank (bank:*) after every other source, even a closer hit in its own category', () => {
    const rows3 = [
      a('castle', 'bank:game-icons', { category: 'buildings' }),
      a('castle_ruins_1', 'wonderdraft', { category: 'symbols' }),
      a('gen_castle_floor', 'generated', { category: 'floors' }),
      a('castle-tower', 'bank:game-icons', { category: 'buildings' }),
    ];
    expect(rankAssets(rows3, 'castle').map((r) => r.id)).toEqual(['castle_ruins_1', 'gen_castle_floor', 'castle', 'castle-tower']);
    // A favourite icon ranks with everything else again.
    const fav = rows3.map((r) => (r.id === 'castle' ? { ...r, isFavorite: true } : r));
    expect(rankAssets(fav, 'castle')[0].id).toBe('castle');
    expect(sourceKind('bank:game-icons')).toBe('bank');
    expect(filterAssets(rows3, { sources: ['bank'] }).map((r) => r.id)).toEqual(['castle', 'castle-tower']);
  });

  it('maps raw sources to kinds', () => {
    expect(sourceKind('wd-pack:x')).toBe('community');
    expect(sourceKind('custom')).toBe('custom');
    expect(sourceKind('wonderdraft')).toBe('wonderdraft');
    expect(sourceKind('generated')).toBe('generated');
  });
});

describe('battlemap source priority (Plan/05 §4.3, decision Q2)', () => {
  const rows = [
    a('wd_barrel', 'wonderdraft', { category: 'containers' }),
    a('gen_barrel', 'generated', { category: 'containers' }),
    a('icon_barrel', 'bank:game-icons', { category: 'containers' }),
    a('my_barrel', 'custom', { category: 'containers', pack: 'Dungeon props' }),
    a('fa_barrel', 'wd-pack:Forgotten Adventures', { category: 'containers' }),
  ];

  it('community packs -> your PNG packs -> generated, then the built-in overland art, icons last', () => {
    expect(rankAssets(rows, '', { mode: 'battlemap' }).map((r) => r.id)).toEqual(['fa_barrel', 'my_barrel', 'gen_barrel', 'wd_barrel', 'icon_barrel']);
    // The atlas order is unchanged.
    expect(rankAssets(rows, '', { mode: 'atlas' }).map((r) => r.id)).toEqual(['fa_barrel', 'my_barrel', 'wd_barrel', 'gen_barrel', 'icon_barrel']);
    expect(rankAssets(rows, '').map((r) => r.id)).toEqual(rankAssets(rows, '', { mode: 'atlas' }).map((r) => r.id));
  });

  it('falls through per category: a category with no community art starts with your packs, then generated', () => {
    const mixed = [
      a('gen_flagstone', 'generated', { category: 'floors' }),
      a('wd_floor', 'wonderdraft', { category: 'floors' }),
      a('my_floor_tile', 'custom', { category: 'floors' }),
      a('fa_chair', 'wd-pack:FA', { category: 'furniture' }),
      a('my_chair', 'custom', { category: 'furniture' }),
      a('gen_table', 'generated', { category: 'furniture' }),
    ];
    const ranked = searchAssets(mixed, { query: 'floor' }, { mode: 'battlemap' }).map((r) => r.id);
    expect(ranked).toEqual(['my_floor_tile', 'gen_flagstone', 'wd_floor']);
    const all = rankAssets(mixed, '', { mode: 'battlemap' }).map((r) => r.id);
    const floors = all.filter((id) => mixed.find((m) => m.id === id)!.category === 'floors');
    const furniture = all.filter((id) => mixed.find((m) => m.id === id)!.category === 'furniture');
    expect(floors).toEqual(['my_floor_tile', 'gen_flagstone', 'wd_floor']);
    expect(furniture).toEqual(['fa_chair', 'my_chair', 'gen_table']);
    // Usefulness never lifts a later source over an earlier one inside a category.
    const usage = { gen_table: { rolls: 99, opens: 9, lastUsedAt: NOW } };
    expect(rankAssets(mixed.slice(3), '', { mode: 'battlemap', usage, now: NOW }).map((r) => r.id)).toEqual(['fa_chair', 'my_chair', 'gen_table']);
  });

  it('searchAssets carries the mode through', () => {
    expect(searchAssets(rows, { query: 'barrel' }, { mode: 'battlemap' })[2].id).toBe('gen_barrel');
  });
});

describe('within a source', () => {
  const trees = [a('oak_01', 'wonderdraft'), a('oak_02', 'wonderdraft'), a('pine_01', 'wonderdraft'), a('palm_01', 'wonderdraft')];

  it('with no query and no signals, alphabetical', () => {
    expect(rankAssets(trees, '').map((r) => r.id)).toEqual(['oak_01', 'oak_02', 'palm_01', 'pine_01']);
  });

  it('usage lifts a stamp, recency more than age', () => {
    const usage = {
      pine_01: { rolls: 3, opens: 0, lastUsedAt: NOW - 60 * DAY },
      palm_01: { rolls: 3, opens: 0, lastUsedAt: NOW - 1000 },
    };
    expect(rankAssets(trees, '', { usage, now: NOW }).map((r) => r.id)).toEqual(['palm_01', 'pine_01', 'oak_01', 'oak_02']);
  });

  it('a favourite rises but does not beat a direct name hit', () => {
    const rows = [a('pine', 'wonderdraft'), a('pine_tall', 'wonderdraft'), a('shrub pine-ish', 'wonderdraft', { isFavorite: true })];
    const ranked = rankAssets(rows, 'pine', { now: NOW }).map((r) => r.id);
    expect(ranked[0]).toBe('pine');
    expect(rankAssets(rows, '', { now: NOW })[0].id).toBe('shrub pine-ish');
  });

  it('underscored names match word starts', () => {
    const rows = [a('tree_cedar_01', 'wonderdraft'), a('cedar', 'wonderdraft', { name: 'zz', tags: ['cedar'] })];
    expect(searchAssets(rows, { query: 'cedar' }).map((r) => r.id)).toEqual(['tree_cedar_01', 'cedar']);
  });
});

describe('filters and search', () => {
  const rows = [
    a('oak', 'wonderdraft', { category: 'trees', set: 'inked_oak', tags: ['trees', 'inked'] }),
    a('peak', 'wonderdraft', { category: 'mountains', set: 'inked_mountains', tags: ['mountains', 'inked'] }),
    a('crate', 'custom', { category: 'props', set: 'props', pack: 'custom', tags: ['custom', 'wood'], isFavorite: true }),
    a('ruin', 'wd-pack:Ruins', { category: 'symbols', set: 'Ruins', pack: 'ruins', tags: ['symbols', 'community'] }),
  ];

  it('filters by category, tag (AND), source kind, favourites and ids', () => {
    expect(filterAssets(rows, { categories: ['trees', 'props'] }).map((r) => r.id)).toEqual(['oak', 'crate']);
    expect(filterAssets(rows, { tags: ['inked', 'mountains'] }).map((r) => r.id)).toEqual(['peak']);
    expect(filterAssets(rows, { sources: ['community'] }).map((r) => r.id)).toEqual(['ruin']);
    expect(filterAssets(rows, { sources: ['wd-pack:Ruins'] }).map((r) => r.id)).toEqual(['ruin']);
    expect(filterAssets(rows, { favoritesOnly: true }).map((r) => r.id)).toEqual(['crate']);
    expect(filterAssets(rows, { ids: ['peak', 'nope'] }).map((r) => r.id)).toEqual(['peak']);
    expect(filterAssets(rows, { sets: ['inked_oak'] }).map((r) => r.id)).toEqual(['oak']);
  });

  it('every token must match somewhere; typos fall back to fuzzy', () => {
    expect(searchAssets(rows, { query: 'inked mountains' }).map((r) => r.id)).toEqual(['peak']);
    expect(searchAssets(rows, { query: 'wood' }).map((r) => r.id)).toEqual(['crate']);
    expect(searchAssets(rows, { query: 'mountians' }).map((r) => r.id)).toEqual(['peak']);
    expect(searchAssets(rows, { query: 'zzzz' })).toEqual([]);
  });

  it('counts facets, most common first', () => {
    expect(assetFacets(rows, 'sourceKind')).toEqual([
      { value: 'wonderdraft', count: 2 },
      { value: 'community', count: 1 },
      { value: 'custom', count: 1 },
    ]);
    expect(assetFacets(rows, 'tags')[0]).toEqual({ value: 'inked', count: 2 });
  });
});

describe('names with separators', () => {
  it('a query with hyphens or underscores matches the raw name', () => {
    const rows = [a('e2e-stamp-1', 'custom'), a('tree_cedar_01', 'wonderdraft')];
    expect(searchAssets(rows, { query: 'e2e-stamp-1' }).map((r) => r.id)).toEqual(['e2e-stamp-1']);
    expect(searchAssets(rows, { query: 'tree_cedar' }).map((r) => r.id)).toEqual(['tree_cedar_01']);
  });
});
