/** Plan 12 S10 (F1): a travel day's encounter roll - the random table whose `env:` tags best
 * match the day's terrain, rolled on the server. A small stand-alone match (the editor's
 * EncounterTablesHere is not imported, so the Atlas page stays out of the editor's chunks):
 * tables carrying MORE of the day's tags lead, then the ones used most in this campaign. */
import { listRandomTables, rollRandomTable } from '../../../api/resources/randomTables';
import { listTags } from '../../../api/resources/tags';
import { useItemUsageStore } from '../../../store/useItemUsageStore';

let envTags: Promise<Map<string, string>> | null = null;
/** `env:*` tag ids by `env:value`, fetched once per page load (retried after a failure). */
function envTagIds(): Promise<Map<string, string>> {
  envTags ??= listTags({ namespace: 'env' })
    .then((ts) => new Map(ts.map((t) => [`${t.namespace}:${t.value}`, t.id])))
    .catch((e: unknown) => {
      envTags = null;
      throw e;
    });
  return envTags;
}

export type EncounterRoll = { ok: true; text: string; tableId: string } | { ok: false; text: string };

export async function rollTravelEncounter(env: readonly string[], campaignId: string): Promise<EncounterRoll> {
  const ids = await envTagIds();
  const wanted = env.map((t) => ids.get(t)).filter((x): x is string => !!x);
  const label = env.map((t) => t.replace(/^env:/, '')).join(' or ') || 'this terrain';
  if (!wanted.length) return { ok: false, text: `No random table is tagged ${label} yet.` };
  const page = await listRandomTables({ tag_ids: wanted.join(','), limit: 200, campaign_id: campaignId, scope: 'own_or_global' });
  const usage = useItemUsageStore.getState().byCampaignId[campaignId]?.['random-tables'] ?? {};
  const uses = (id: string) => usage[id]?.rolls ?? 0;
  const wantedSet = new Set(wanted);
  const ranked = page.items
    .map((t, i) => ({ t, i, n: t.tag_ids.filter((id) => wantedSet.has(id)).length }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n || uses(b.t.id) - uses(a.t.id) || a.i - b.i);
  const best = ranked[0]?.t;
  if (!best) return { ok: false, text: `No random table is tagged ${label} yet.` };
  const res = await rollRandomTable(best.id, {});
  const text = res.combined_text?.trim() || res.items.map((i) => i.resolved_text ?? i.text ?? i.ref_hydrated?.name ?? '').filter(Boolean).join(' · ') || 'Nothing rolled.';
  useItemUsageStore.getState().recordUse(campaignId, 'random-tables', best.id);
  return { ok: true, text: `${best.name}: ${text}`, tableId: best.id };
}
