import { describe, expect, it } from 'vitest';
import type { RandomTable } from '../../../types/randomTable';
import {
  buildTableSearchIndex,
  filterTablesByQuery,
  rankByUsefulness,
  rankTablesByUsefulness,
  usageScore,
  type UsefulnessSignals,
} from './tableSearch';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const item = (id: string, name: string) => ({ id, name });

function table(id: string, name: string, extra: Partial<RandomTable> = {}): RandomTable {
  return {
    id,
    campaignId: null,
    name,
    description: null,
    categoryId: null,
    formatId: 'simple',
    triggerSituation: null,
    imageUrl: null,
    combineTemplate: null,
    sourceBook: null,
    formatConfig: null,
    isSystem: true,
    createdAt: 0,
    updatedAt: 0,
    tagIds: [],
    ...extra,
  };
}

/** The most a signal set can add for one id: used a lot, just now, and pinned. */
function maxedOut(id: string): UsefulnessSignals {
  return { usage: { [id]: { rolls: 10_000, opens: 10_000, lastUsedAt: NOW } }, pinnedIds: [id], now: NOW };
}

describe('usageScore', () => {
  it('is zero with no signals', () => {
    expect(usageScore('x', { now: NOW })).toBe(0);
  });

  it('counts a recorded use for more than an open', () => {
    const rolled = usageScore('x', { usage: { x: { rolls: 3, opens: 0, lastUsedAt: NOW - 60 * DAY } }, now: NOW });
    const opened = usageScore('x', { usage: { x: { rolls: 0, opens: 3, lastUsedAt: NOW - 60 * DAY } }, now: NOW });
    expect(rolled).toBeGreaterThan(opened);
    expect(opened).toBeGreaterThan(0);
  });

  it('decays with time since last use', () => {
    const at = (age: number) => usageScore('x', { usage: { x: { rolls: 1, opens: 1, lastUsedAt: NOW - age } }, now: NOW });
    expect(at(DAY / 2)).toBeGreaterThan(at(3 * DAY));
    expect(at(3 * DAY)).toBeGreaterThan(at(20 * DAY));
    expect(at(20 * DAY)).toBeGreaterThan(at(90 * DAY));
  });

  it('rewards a pin, whether given as an array or a Set', () => {
    expect(usageScore('x', { pinnedIds: ['x'], now: NOW })).toBeGreaterThan(0);
    expect(usageScore('x', { pinnedIds: new Set(['x']), now: NOW })).toBe(usageScore('x', { pinnedIds: ['x'], now: NOW }));
  });

  it('is capped: heavy use cannot grow without bound', () => {
    const heavy = usageScore('x', maxedOut('x'));
    const absurd = usageScore('x', { ...maxedOut('x'), usage: { x: { rolls: 1e9, opens: 1e9, lastUsedAt: NOW } } });
    expect(absurd).toBe(heavy);
    expect(heavy).toBeLessThan(30);
  });
});

describe('rankByUsefulness', () => {
  const items = [item('cart', 'Abandoned Cart Contents'), item('acolyte', 'Acolyte'), item('weather', 'Weather')];

  it('with no query and no signals falls back to alphabetical', () => {
    expect(rankByUsefulness(items, '').map((i) => i.id)).toEqual(['cart', 'acolyte', 'weather']);
  });

  it('with no query puts the item the DM actually uses first, not the alphabetical one', () => {
    const signals: UsefulnessSignals = { usage: { weather: { rolls: 12, opens: 4, lastUsedAt: NOW - 3_600_000 } }, now: NOW };
    expect(rankByUsefulness(items, '', signals)[0].id).toBe('weather');
  });

  it('with a query, relevance leads: an exact name hit beats a name prefix', () => {
    const list = [item('a', 'Goblin Ambush'), item('b', 'Goblin')];
    expect(rankByUsefulness(list, 'goblin').map((i) => i.id)).toEqual(['b', 'a']);
  });

  it('usefulness reorders near-ties within the matches', () => {
    const list = [item('a', 'Forest Weather'), item('b', 'Forest Encounters')];
    // both are name-prefix hits; alphabetically Encounters would lead
    expect(rankByUsefulness(list, 'forest').map((i) => i.id)).toEqual(['b', 'a']);
    const signals: UsefulnessSignals = { usage: { a: { rolls: 2, opens: 0, lastUsedAt: NOW } }, now: NOW };
    expect(rankByUsefulness(list, 'forest', signals).map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('a maxed-out favourite that does not match the name cannot outrank a direct name hit', () => {
    const list = [item('fav', 'Tavern Rumours'), item('hit', 'Dragon Lair Actions')];
    const ranked = rankByUsefulness(list, 'lair', maxedOut('fav'));
    expect(ranked[0].id).toBe('hit');
  });
});

describe('rankTablesByUsefulness', () => {
  it('prefers this campaign\'s homebrew, then any homebrew, over system tables', () => {
    const tables = [
      table('sys', 'A System Table'),
      table('other', 'B Other Homebrew', { isSystem: false, campaignId: 'c2' }),
      table('mine', 'C My Homebrew', { isSystem: false, campaignId: 'c1' }),
    ];
    expect(rankTablesByUsefulness(tables, '', { campaignId: 'c1' }).map((t) => t.id)).toEqual(['mine', 'other', 'sys']);
  });

  it('a maxed-out favourite with every table bonus still ranks below a plain name-contains hit', () => {
    const fav = table('fav', 'Tavern Rumours', {
      isSystem: false,
      campaignId: 'c1',
      description: 'the dragon lair is mentioned here',
      triggerSituation: 'any',
    });
    const hit = table('hit', 'Blairwood Bandits'); // 'lair' mid-word: the lowest direct-name tier. System, undescribed, unused
    const ranked = rankTablesByUsefulness([fav, hit], 'lair', { ...maxedOut('fav'), campaignId: 'c1' });
    expect(ranked.map((t) => t.id)).toEqual(['hit', 'fav']);
  });
});

describe('filterTablesByQuery', () => {
  const tables = [
    table('w', 'Weather', { description: 'daily conditions' }),
    table('f', 'Forest Encounters', { description: 'goblin-infested woods' }),
    table('a', 'Arc Lightning Effects'),
  ];
  const index = buildTableSearchIndex(tables, [], []);
  const ids = (q: string) => filterTablesByQuery(tables, q, index).map((t) => t.id);

  it('requires every token to match somewhere (name or description)', () => {
    expect(ids('goblin forest')).toEqual(['f']);
    expect(ids('goblin weather')).toEqual([]);
  });

  it('an empty query returns everything', () => {
    expect(ids('   ')).toEqual(['w', 'f', 'a']);
  });

  it('tolerates a typo in a longer token', () => {
    expect(ids('wheather')).toEqual(['w']);
  });

  it('gives short tokens no typo slack', () => {
    expect(ids('orc')).toEqual([]);
  });

  it('is case- and accent-insensitive', () => {
    expect(ids('WÉATHER')).toEqual(['w']);
  });
});
