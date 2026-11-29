/** The label name generator's table source in the app (Phase 6): random tables tagged
 * `names:<kind>` (seed_name_tags.py) through the existing random-tables / tags API resources,
 * ranked by recorded usefulness with the same `rankByUsefulness` as Play's Items window.
 *
 * Usage signals: on a campaign's battlemap, the campaign's random-table counters in
 * useItemUsageStore (the Play window's own - accepting a name is a table use, posted to
 * /api/item-usage like a roll). An atlas map has no campaign, so its picks are kept locally only
 * (localStorage, per user; the server's item_usage rows are campaign-scoped).
 *
 * Rows are cached per table for the page's lifetime; the tag lookup once. */
import { listRandomTables, getRandomTable } from '../../api/resources/randomTables';
import { listTags } from '../../api/resources/tags';
import type { ApiRandomTableDetail } from '../../api/types';
import { rankByUsefulness } from '../../components/dm/randomTables/tableSearch';
import { useItemUsageStore, type ItemUsageMap } from '../../store/useItemUsageStore';
import type { NameKind } from '../core/document/labels';
import type { NameSource, NameTableInfo, NameTableRows } from '../core/labels/names';

const LOCAL_KEY = 'worldwatcher-name-table-usage';

function readLocal(): ItemUsageMap {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as ItemUsageMap) : {};
  } catch {
    return {};
  }
}

function writeLocal(map: ItemUsageMap): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(map));
  } catch {
    // Private window / blocked storage: the ranking just doesn't learn this session.
  }
}

export function toNameRows(t: ApiRandomTableDetail): NameTableRows {
  return {
    id: t.id,
    name: t.name,
    combineTemplate: t.combine_template,
    columns: [...t.columns]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((c) => ({
        name: c.name,
        dieCount: c.die_count,
        dieSides: c.die_sides,
        dieModifier: c.die_modifier,
        entries: [...c.entries]
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((e) => ({ min: e.min, max: e.max, weight: e.weight, kind: e.kind, text: e.text, targetTableId: e.target_table_id, refName: e.ref_hydrated?.name ?? null })),
      })),
  };
}

export function createApiNameSource(opts: { campaignId: string | null }): NameSource {
  const { campaignId } = opts;
  let tagIds: Promise<Map<string, string>> | null = null;
  const lists = new Map<NameKind, Promise<NameTableInfo[]>>();
  const rows = new Map<string, Promise<NameTableRows>>();

  const usage = (): ItemUsageMap => (campaignId ? (useItemUsageStore.getState().byCampaignId[campaignId]?.['random-tables'] ?? {}) : readLocal());

  const tagsByKind = () => {
    tagIds ??= listTags({ namespace: 'names' })
      .then((ts) => new Map(ts.map((t) => [t.value, t.id])))
      .catch((e: unknown) => {
        tagIds = null;
        throw e;
      });
    return tagIds;
  };

  return {
    async tables(kind) {
      if (campaignId) void useItemUsageStore.getState().syncFromServer(campaignId);
      let p = lists.get(kind);
      if (!p) {
        p = (async () => {
          const tag = (await tagsByKind()).get(kind);
          if (!tag) return [];
          const page = await listRandomTables({ tag_ids: tag, limit: 500, campaign_id: campaignId ?? undefined, scope: 'own_or_global' });
          return page.items.map((t) => ({ id: t.id, name: t.name, description: t.description }));
        })();
        p.catch(() => lists.delete(kind));
        lists.set(kind, p);
      }
      // Ranked fresh each call: usage changes as names are accepted.
      return rankByUsefulness([...(await p)], '', { usage: usage() });
    },
    rows(tableId) {
      let p = rows.get(tableId);
      if (!p) {
        p = getRandomTable(tableId).then(toNameRows);
        p.catch(() => rows.delete(tableId));
        rows.set(tableId, p);
      }
      return p;
    },
    recordUse(tableId) {
      if (campaignId) {
        useItemUsageStore.getState().recordUse(campaignId, 'random-tables', tableId);
        return;
      }
      const map = readLocal();
      const cur = map[tableId] ?? { rolls: 0, opens: 0, lastUsedAt: 0 };
      map[tableId] = { ...cur, rolls: cur.rolls + 1, lastUsedAt: Date.now() };
      writeLocal(map);
    },
  };
}
