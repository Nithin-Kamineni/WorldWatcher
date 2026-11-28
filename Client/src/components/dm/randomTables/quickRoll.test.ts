import { describe, expect, it } from 'vitest';
import type { RollResult, RollResultItem } from '../../../types/randomTable';
import { initialSlotValues, rollResultText } from './quickRoll';

function item(extra: Partial<RollResultItem>): RollResultItem {
  return { columnName: null, dice: [], total: 1, entryId: null, tagIds: [], kind: 'text', text: null, resolvedText: null, refId: null, refHydrated: null, extra: {}, nested: null, ...extra };
}
function result(items: RollResultItem[], combinedText: string | null = null): RollResult {
  return { tableId: 't', tableName: 'T', formatSlug: 'lookup', items, combinedText, gatePassed: null };
}

describe('rollResultText', () => {
  it('prefers the combined text', () => {
    expect(rollResultText(result([item({ text: 'a' })], 'Combined'))).toBe('Combined');
  });
  it('joins rows, preferring resolved text, then text, then a hydrated ref name', () => {
    expect(rollResultText(result([item({ text: 'raw', resolvedText: 'resolved' }), item({ text: 'plain' }), item({ refHydrated: { id: 'c', name: 'Goblin' } })]))).toBe('resolved · plain · Goblin');
  });
  it('is empty for nothing rolled', () => {
    expect(rollResultText(null)).toBe('');
    expect(rollResultText(result([item({})]))).toBe('');
  });
});

describe('initialSlotValues', () => {
  it('starts from pinned values only', () => {
    expect(initialSlotValues([{ key: 'a', label: 'A', tableId: 't' }, { key: 'b', label: 'B', fixed: 'Tavern' }, { key: 'c', label: 'C', fixed: '' }])).toEqual({ b: 'Tavern', c: '' });
  });
});
