import { describe, expect, it } from 'vitest';
import { matchRank, orderGroups, rankPaletteEntries, snippetAround, topByName, wrapIndex } from './paletteSearch';

describe('matchRank', () => {
  it('ranks exact, prefix, word prefix and substring', () => {
    expect(matchRank('Goblin', 'goblin')).toBe(0);
    expect(matchRank('Goblin Boss', 'gob')).toBe(1);
    expect(matchRank('Goblin Boss', 'boss')).toBe(2);
    expect(matchRank('Hobgoblin', 'goblin')).toBe(3);
    expect(matchRank('Orc', 'goblin')).toBe(-1);
  });

  it('matches multi-word queries word by word, by the worst word', () => {
    expect(matchRank('New NPC', 'new npc')).toBe(0);
    expect(matchRank('Goblin Boss', 'gob bo')).toBe(2);
    expect(matchRank('Hobgoblin Captain', 'goblin cap')).toBe(3);
    expect(matchRank('Goblin Boss', 'gob orc')).toBe(-1);
  });
});

describe('rankPaletteEntries', () => {
  const entries = [
    { label: 'Encounters' },
    { label: 'New NPC', keywords: ['create'] },
    { label: 'Hobgoblin' },
    { label: 'Goblin Raiders' },
    { label: 'Goblin' },
    { label: 'Session 3', searchText: 'The party met a goblin\nat the inn' },
  ];

  it('keeps every entry, in order, for an empty query', () => {
    expect(rankPaletteEntries(entries, '  ').map((r) => r.entry.label)).toEqual(entries.map((e) => e.label));
  });

  it('puts the best match first and drops non-matches', () => {
    const ranked = rankPaletteEntries(entries, 'goblin');
    expect(ranked.map((r) => r.entry.label)).toEqual(['Goblin', 'Goblin Raiders', 'Hobgoblin', 'Session 3']);
    expect(ranked[3].rank).toBe(5);
    expect(ranked[3].snippet).toBe('The party met a goblin');
  });

  it('matches keywords, alone or in front of the label', () => {
    expect(rankPaletteEntries(entries, 'create').map((r) => r.entry.label)).toEqual(['New NPC']);
    expect(rankPaletteEntries(entries, 'create npc').map((r) => r.rank)).toEqual([4]);
  });
});

describe('snippetAround', () => {
  it('returns the line around the hit and marks a cut start', () => {
    expect(snippetAround('first line\nsecond goblin line', 'goblin')).toBe('second goblin line');
    const long = `${'x'.repeat(80)} goblin`;
    expect(snippetAround(long, 'goblin').startsWith('…')).toBe(true);
    expect(snippetAround('nothing here', 'goblin')).toBe('');
  });
});

describe('orderGroups', () => {
  const order = ['Page', 'Go to', 'Jump to', 'Actions'] as const;
  it('keeps the default order without a query, dropping empty groups', () => {
    expect(orderGroups([{ group: 'Actions', rank: 0 }, { group: 'Go to', rank: 2 }], order, false)).toEqual(['Go to', 'Actions']);
  });
  it('sorts groups by their best hit with a query, ties in default order', () => {
    const ranked = [
      { group: 'Go to' as const, rank: 2 },
      { group: 'Actions' as const, rank: 0 },
      { group: 'Jump to' as const, rank: 0 },
    ];
    expect(orderGroups(ranked, order, true)).toEqual(['Jump to', 'Actions', 'Go to']);
  });
});

describe('wrapIndex', () => {
  it('steps and wraps at both ends', () => {
    expect(wrapIndex(0, 1, 3)).toBe(1);
    expect(wrapIndex(2, 1, 3)).toBe(0);
    expect(wrapIndex(0, -1, 3)).toBe(2);
  });
  it('starts from the top or bottom when nothing is highlighted', () => {
    expect(wrapIndex(-1, 1, 3)).toBe(0);
    expect(wrapIndex(-1, -1, 3)).toBe(2);
  });
  it('has nothing to highlight in an empty list', () => {
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });
});

describe('topByName', () => {
  it('re-ranks server rows by name and caps them', () => {
    const rows = ['Barghest', 'Durnn', 'Goblin Boss', 'Goblin', 'Hobgoblin'].map((name) => ({ name }));
    expect(topByName(rows, 'goblin', 3).map((r) => r.name)).toEqual(['Goblin', 'Goblin Boss', 'Hobgoblin']);
  });
});
