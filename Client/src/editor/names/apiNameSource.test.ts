import { beforeEach, describe, expect, it, vi } from 'vitest';

const posted: unknown[] = [];
vi.mock('../../api/resources/itemUsage', () => ({
  recordItemUsage: vi.fn(async (body: unknown) => {
    posted.push(body);
    return {};
  }),
  listItemUsage: vi.fn(async () => []),
  listWorldItemUsage: vi.fn(async () => [{ id: 'r', campaign_id: null, world_id: 'w1', kind: 'random-tables', item_id: 'tB', rolls: 7, opens: 0, last_used_at: '2026-11-29T00:00:00Z' }]),
  clearItemUsage: vi.fn(async () => undefined),
}));
vi.mock('../../api/resources/tags', () => ({ listTags: vi.fn(async () => [{ id: 'tag-town', value: 'town' }]) }));
vi.mock('../../api/resources/randomTables', () => ({
  listRandomTables: vi.fn(async () => ({ items: [{ id: 'tA', name: 'Alpha towns', description: null }, { id: 'tB', name: 'Beta towns', description: null }] })),
  getRandomTable: vi.fn(),
}));

import { createApiNameSource, mergeUsage } from './apiNameSource';
import { useItemUsageStore } from '../../store/useItemUsageStore';

beforeEach(() => {
  posted.length = 0;
  useItemUsageStore.setState({ byWorldId: {}, byCampaignId: {} });
});

describe('name source usage scope (ED6a 13)', () => {
  it('an atlas map (no campaign) records name-table use against the world', () => {
    const src = createApiNameSource({ campaignId: null, worldId: 'w1' });
    src.recordUse?.('tA');
    expect(useItemUsageStore.getState().byWorldId.w1?.['random-tables']?.tA?.rolls).toBe(1);
    expect(posted).toEqual([{ world_id: 'w1', kind: 'random-tables', item_id: 'tA', event: 'use' }]);
  });

  it('a campaign map keeps recording against the campaign (unchanged)', () => {
    const src = createApiNameSource({ campaignId: 'c1', worldId: 'w1' });
    src.recordUse?.('tA');
    expect(useItemUsageStore.getState().byCampaignId.c1?.['random-tables']?.tA?.rolls).toBe(1);
    expect(useItemUsageStore.getState().byWorldId.w1).toBeUndefined();
    expect(posted).toEqual([{ campaign_id: 'c1', kind: 'random-tables', item_id: 'tA', event: 'use' }]);
  });

  it('ranking merges the world rows from the server', async () => {
    const src = createApiNameSource({ campaignId: null, worldId: 'w1' });
    await src.tables('town' as never); // kicks off the world sync
    await new Promise((r) => setTimeout(r, 0));
    const ranked = await src.tables('town' as never);
    expect(ranked.map((t) => t.id)).toEqual(['tB', 'tA']);
  });

  it('mergeUsage takes the max per table', () => {
    expect(mergeUsage({ a: { rolls: 2, opens: 5, lastUsedAt: 10 } }, { a: { rolls: 4, opens: 1, lastUsedAt: 3 }, b: { rolls: 1, opens: 0, lastUsedAt: 1 } })).toEqual({
      a: { rolls: 4, opens: 5, lastUsedAt: 10 },
      b: { rolls: 1, opens: 0, lastUsedAt: 1 },
    });
  });
});
