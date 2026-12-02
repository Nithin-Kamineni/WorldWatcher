/** "Encounter tables here" (Plan 12 S4 F3, S7 town card): the random tables whose `env:` tags
 * match a place, ranked by relevance blended with recorded usefulness (`rankByUsefulness`), at
 * most five. One component for the climate probe's pinned card (MapViewChrome) and the town
 * card's "Roll encounter here" popover - `testIdPrefix` keeps each one's test ids apart.
 *
 * With `showRoll`, each row gets a Roll button that rolls the table on the server
 * (`rollRandomTable`) and shows the result under the row; a roll records a use, like the Items
 * window does, so the table ranks higher next time. */
import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import CasinoOutlinedIcon from '@mui/icons-material/CasinoOutlined';
import { listRandomTables, rollRandomTable } from '../../api/resources/randomTables';
import { listTags } from '../../api/resources/tags';
import { campaignPath } from '../../routes/paths';
import { useCampaignStore } from '../../store/useCampaignStore';
import { useItemUsageStore } from '../../store/useItemUsageStore';
import { su } from '../../theme/uiScale';
import { rankByUsefulness } from '../dm/randomTables/tableSearch';
import { matchTablesToEnv, splitTag, untaggedEnv } from '../../editor/core/view/climateTags';

const spx = (n: number) => `${su(n)}px`;

let envTagsPromise: Promise<Map<string, string>> | null = null;
/** `env:*` tag ids by `namespace:value`, fetched once per page load (retried after a failure). */
function envTagIds(): Promise<Map<string, string>> {
  envTagsPromise ??= listTags({ namespace: 'env' })
    .then((ts) => new Map(ts.map((t) => [`${t.namespace}:${t.value}`, t.id])))
    .catch((e: unknown) => {
      envTagsPromise = null;
      throw e;
    });
  return envTagsPromise;
}

interface TablesState {
  key: string;
  status: 'loading' | 'ready' | 'error';
  matches: Array<{ id: string; name: string; matched: string[] }>;
  missing: string[];
}

interface RollState {
  tableId: string;
  status: 'rolling' | 'done' | 'error';
  text: string;
}

export function EncounterTablesHere({
  env,
  worldId,
  campaignId,
  testIdPrefix = 'climate-probe',
  title = 'Encounter tables here',
  showRoll = false,
}: {
  env: string[];
  worldId: string | null;
  campaignId: string | null;
  testIdPrefix?: string;
  /** null = no heading (the host draws its own). */
  title?: string | null;
  showRoll?: boolean;
}) {
  const envKey = env.join(',');
  const [state, setState] = useState<TablesState | null>(null);
  const [roll, setRoll] = useState<RollState | null>(null);
  const campaigns = useCampaignStore((st) => st.campaigns);
  const linkCampaign = campaignId ?? campaigns.find((c) => c.worldId === worldId)?.id ?? null;
  useEffect(() => {
    let live = true;
    const tags = envKey.split(',').filter((t) => splitTag(t));
    setState({ key: envKey, status: 'loading', matches: [], missing: [] });
    (async () => {
      try {
        const ids = await envTagIds();
        const wanted = tags.map((t) => ids.get(t)).filter((x): x is string => !!x);
        const missing = untaggedEnv(tags, ids);
        if (!wanted.length) {
          if (live) setState({ key: envKey, status: 'ready', matches: [], missing });
          return;
        }
        const page = await listRandomTables({ tag_ids: wanted.join(','), limit: 200, campaign_id: campaignId ?? undefined, scope: 'own_or_global' });
        const us = useItemUsageStore.getState();
        const usage = (campaignId ? us.byCampaignId[campaignId]?.['random-tables'] : worldId ? us.byWorldId[worldId]?.['random-tables'] : undefined) ?? {};
        const ranked = rankByUsefulness(
          page.items.map((t) => ({ id: t.id, name: t.name, tagIds: t.tag_ids })),
          '',
          { usage },
        );
        const matches = matchTablesToEnv(ranked, tags, ids, 5).map((m) => ({ id: m.table.id, name: m.table.name, matched: m.matched }));
        // A tag with an id but no table carrying it is "missing" too, for the empty message.
        const carried = new Set(matches.flatMap((m) => m.matched));
        if (live) setState({ key: envKey, status: 'ready', matches, missing: matches.length ? missing : tags.filter((t) => !carried.has(t)) });
      } catch {
        if (live) setState({ key: envKey, status: 'error', matches: [], missing: [] });
      }
    })();
    return () => {
      live = false;
    };
  }, [envKey, campaignId, worldId]);

  const doRoll = async (tableId: string) => {
    setRoll({ tableId, status: 'rolling', text: '' });
    try {
      const res = await rollRandomTable(tableId, {});
      const text = res.combined_text?.trim() || res.items.map((i) => i.resolved_text ?? i.text ?? i.ref_hydrated?.name ?? '').filter(Boolean).join(' · ') || 'Nothing rolled.';
      setRoll((r) => (r?.tableId === tableId ? { tableId, status: 'done', text } : r));
      const us = useItemUsageStore.getState();
      if (campaignId) us.recordUse(campaignId, 'random-tables', tableId);
      else if (worldId) us.recordWorldUse(worldId, 'random-tables', tableId);
    } catch {
      setRoll((r) => (r?.tableId === tableId ? { tableId, status: 'error', text: "Couldn't roll that table." } : r));
    }
  };

  const st = state?.key === envKey ? state : null;
  return (
    <Box data-testid={`${testIdPrefix}-tables`} data-status={st?.status ?? 'loading'} sx={{ mt: title === null ? 0 : spx(10) }}>
      {title !== null && <Typography sx={{ fontSize: su(12), fontWeight: 600, mb: spx(3) }}>{title}</Typography>}
      {(!st || st.status === 'loading') && <CircularProgress size={su(14)} />}
      {st?.status === 'error' && <Typography sx={{ fontSize: su(11), color: 'text.secondary' }}>Couldn&apos;t load random tables.</Typography>}
      {st?.status === 'ready' && !st.matches.length && (
        <Typography data-testid={`${testIdPrefix}-tables-empty`} sx={{ fontSize: su(11), color: 'text.secondary' }}>
          No tables tagged {(st.missing.length ? st.missing : env).slice(0, 2).join(' or ')} yet.
        </Typography>
      )}
      {st?.status === 'ready' &&
        st.matches.map((m) => (
          <Box key={m.id} data-testid={`${testIdPrefix}-table`} sx={{ py: spx(1) }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: spx(6), minHeight: showRoll ? su(28) : undefined }}>
              {worldId && linkCampaign ? (
                <Link component={RouterLink} to={campaignPath(worldId, linkCampaign, `/tables?table=${m.id}`)} underline="hover" sx={{ fontSize: su(12), flex: 1, minWidth: 0 }} noWrap>
                  {m.name}
                </Link>
              ) : (
                <Typography noWrap sx={{ fontSize: su(12), flex: 1, minWidth: 0 }}>
                  {m.name}
                </Typography>
              )}
              <Typography sx={{ fontSize: su(10), color: 'text.secondary', whiteSpace: 'nowrap' }}>{m.matched.map((t) => splitTag(t)?.value ?? t).join(' · ')}</Typography>
              {showRoll && (
                <Button
                  size="small"
                  variant="text"
                  startIcon={roll?.tableId === m.id && roll.status === 'rolling' ? <CircularProgress size={su(12)} /> : <CasinoOutlinedIcon sx={{ fontSize: `${su(15)}px !important` }} />}
                  onClick={() => void doRoll(m.id)}
                  disabled={roll?.status === 'rolling'}
                  data-testid={`${testIdPrefix}-table-roll`}
                  sx={{ minWidth: 0, px: spx(6), fontSize: su(11.5), flex: 'none' }}
                >
                  Roll
                </Button>
              )}
            </Box>
            {roll?.tableId === m.id && roll.status !== 'rolling' && (
              <Typography
                data-testid={`${testIdPrefix}-roll-result`}
                component="div"
                sx={{ fontSize: su(12), mt: spx(2), mb: spx(4), px: spx(8), py: spx(6), borderRadius: `${su(6)}px`, bgcolor: 'action.hover', color: roll.status === 'error' ? 'error.main' : 'text.primary', whiteSpace: 'pre-wrap' }}
              >
                {roll.text}
              </Typography>
            )}
          </Box>
        ))}
    </Box>
  );
}
