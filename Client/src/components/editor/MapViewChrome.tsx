/** Plan 12 S4: the map views switch, its legend and the "what's here" probe (F3, F17).
 *
 *   - `MapViewSwitch` - top centre, glass: Physical · Political · Climate · Biomes · Winds &
 *     currents, the Climate view's data map (classes / temperature (+ month) / rainfall / soil),
 *     Seasons and the "what's here" toggle. Only on atlas maps whose world has a climate.
 *   - `MapViewLegend` - in the canvas chrome column: the data map's key and / or the season's.
 *   - `ClimateProbeHost` - the hover readout beside the pointer and the pinned card (top left)
 *     with "Encounter tables here".
 *
 * All state lives in `editor/core/view/mapView.ts` (UI state per editor, never the document).
 * Each piece subscribes on its own, the hover readout coalesces to one render a frame, so a
 * pointer move never re-renders the editor page. Session-only: a new map opens on Political. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Theme } from '@mui/material/styles';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AcUnitIcon from '@mui/icons-material/AcUnit';
import CloseIcon from '@mui/icons-material/Close';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import { listRandomTables } from '../../api/resources/randomTables';
import { listTags } from '../../api/resources/tags';
import { campaignPath } from '../../routes/paths';
import { useCampaignStore } from '../../store/useCampaignStore';
import { useItemUsageStore } from '../../store/useItemUsageStore';
import { su } from '../../theme/uiScale';
import { rankByUsefulness } from '../dm/randomTables/tableSearch';
import type { Editor } from '../../editor/core/Editor';
import { legendFor, type Legend } from '../../editor/core/view/climateOverlay';
import { matchTablesToEnv, splitTag, untaggedEnv } from '../../editor/core/view/climateTags';
import {
  CLIMATE_MAPS,
  CLIMATE_MAP_LABELS,
  MAP_VIEWS,
  MAP_VIEW_IDS,
  SEASONS,
  SEASON_LABELS,
  TEMP_MONTHS,
  TEMP_MONTH_LABELS,
  clearProbePin,
  dataModeOf,
  mapViewState,
  onMapViewChange,
  probeArmed,
  setMapView,
  type MapViewId,
  type ProbePoint,
} from '../../editor/core/view/mapView';
import { probeClimate, type ClimateFields, type ClimateProbe } from '../../editor/core/worldgen/climateRecord';
import { climateFieldsFor, climateFieldsKey } from '../../editor/core/worldgen/climateFieldsCache';
import { normalizeWorldgen } from '../../editor/core/worldgen/record';
import { useEditor } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';
import { useDetailUi } from './detailMapActions';

const spx = (n: number) => `${su(n)}px`;

const glassSx = {
  bgcolor: 'editor.glass',
  backdropFilter: (t: Theme) => t.palette.editor.glassBlur,
  border: 1,
  borderColor: 'editor.glassBorder',
  boxShadow: (t: Theme) => t.palette.editor.glassShadow,
  borderRadius: `${su(10)}px`,
} as const;

// ------------------------------------------------------------------------------ hooks

/** Re-render on view / season / probe changes (not on hover moves). */
function useMapView(editor: Editor) {
  useSyncExternalStore(
    (cb) => onMapViewChange(editor, cb),
    () => mapViewState(editor).version,
    () => mapViewState(editor).version,
  );
  return mapViewState(editor);
}

/** The climate fields key, recomputed only when the document object changes. */
function useClimateKey(editor: Editor): string | null {
  const cache = useRef<{ doc: unknown; key: string | null }>({ doc: null, key: null });
  const read = () => {
    if (cache.current.doc !== editor.doc) cache.current = { doc: editor.doc, key: climateFieldsKey(editor) };
    return cache.current.key;
  };
  return useSyncExternalStore((cb) => editor.subscribe(cb), read, read);
}

/** The fields, fetched only while `enabled` (a data look or the probe is up). */
function useClimateFields(editor: Editor, key: string | null, enabled: boolean): { fields: ClimateFields | null; loading: boolean } {
  const [got, setGot] = useState<{ key: string; fields: ClimateFields | null } | null>(null);
  useEffect(() => {
    if (!key || !enabled) return;
    let live = true;
    void climateFieldsFor(editor).then((fields) => {
      if (live) setGot({ key, fields });
    });
    return () => {
      live = false;
    };
  }, [editor, key, enabled]);
  if (!key || !enabled) return { fields: null, loading: false };
  return got?.key === key ? { fields: got.fields, loading: false } : { fields: null, loading: true };
}

function viewsAvailable(editor: Editor, key: string | null): boolean {
  return editor.doc.mode === 'atlas' && !!key;
}

// ------------------------------------------------------------------------------ the switch

export function MapViewSwitch() {
  const editor = useEditor();
  const key = useClimateKey(editor);
  const s = useMapView(editor);
  const keys = useEditorKeymap();
  const look = dataModeOf(s) !== null || s.season !== 'off';
  const { loading } = useClimateFields(editor, key, look);
  const [climateAnchor, setClimateAnchor] = useState<HTMLElement | null>(null);
  const [seasonAnchor, setSeasonAnchor] = useState<HTMLElement | null>(null);
  // Plan 12 S5: the area picker's bar takes the top centre while it is open.
  const picking = useDetailUi(editor).picking;
  if (!viewsAvailable(editor, key) || picking) return null;
  const nextKey = keys.keyFor('view.nextMapView');
  const btnSx = {
    py: 0,
    px: spx(9),
    height: su(28),
    border: 0,
    borderRadius: `${su(8)}px !important`,
    textTransform: 'none',
    fontSize: su(12),
    whiteSpace: 'nowrap',
    color: 'text.secondary',
    '&.Mui-selected': { color: 'primary.main', bgcolor: 'action.selected' },
  } as const;
  const climateLabel = s.climateMap === 'temperature' ? `${CLIMATE_MAP_LABELS.temperature} · ${TEMP_MONTH_LABELS[s.month]}` : CLIMATE_MAP_LABELS[s.climateMap];
  return (
    <Box
      data-testid="map-view-switch"
      data-view={s.view}
      data-season={s.season}
      sx={{
        ...glassSx,
        position: 'absolute',
        top: spx(10),
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 14,
        display: 'flex',
        alignItems: 'center',
        gap: spx(2),
        px: spx(4),
        py: spx(3),
        maxWidth: 'calc(100% - 24px)',
        overflowX: 'auto',
      }}
    >
      <ToggleButtonGroup
        size="small"
        exclusive
        value={s.view}
        onChange={(_, v: MapViewId | null) => v && setMapView(editor, { view: v })}
        aria-label="Map view"
        sx={{ gap: spx(2) }}
      >
        {MAP_VIEW_IDS.map((id) => (
          <Tooltip key={id} title={withKey(MAP_VIEWS[id].hint, nextKey)}>
            <ToggleButton value={id} data-testid={`map-view-${id}`} sx={btnSx}>
              {MAP_VIEWS[id].label}
            </ToggleButton>
          </Tooltip>
        ))}
      </ToggleButtonGroup>
      {s.view === 'climate' && (
        <>
          <Tooltip title="Which climate data map">
            <ToggleButton value="climate-map" selected={false} data-testid="map-view-climate-map" onClick={(e) => setClimateAnchor(e.currentTarget)} sx={{ ...btnSx, gap: spx(2) }}>
              {climateLabel}
              <ExpandMoreIcon sx={{ fontSize: su(14) }} />
            </ToggleButton>
          </Tooltip>
          <Menu anchorEl={climateAnchor} open={!!climateAnchor} onClose={() => setClimateAnchor(null)}>
            {CLIMATE_MAPS.map((m) =>
              m === 'temperature' ? (
                TEMP_MONTHS.map((month) => (
                  <MenuItem
                    key={`t-${month}`}
                    dense
                    selected={s.climateMap === 'temperature' && s.month === month}
                    data-testid={`map-view-climate-temperature-${month}`}
                    onClick={() => {
                      setMapView(editor, { climateMap: 'temperature', month });
                      setClimateAnchor(null);
                    }}
                  >
                    <ListItemText primary={`Temperature · ${TEMP_MONTH_LABELS[month]}`} />
                  </MenuItem>
                ))
              ) : (
                <MenuItem
                  key={m}
                  dense
                  selected={s.climateMap === m}
                  data-testid={`map-view-climate-${m}`}
                  onClick={() => {
                    setMapView(editor, { climateMap: m });
                    setClimateAnchor(null);
                  }}
                >
                  <ListItemText primary={CLIMATE_MAP_LABELS[m]} />
                </MenuItem>
              ),
            )}
          </Menu>
        </>
      )}
      <Divider orientation="vertical" flexItem sx={{ my: 0.5, mx: spx(2), borderColor: 'editor.glassBorder' }} />
      <Tooltip title="Seasons - a look over the map: snow, sea ice, autumn colours">
        <ToggleButton value="seasons" selected={s.season !== 'off'} data-testid="map-view-seasons" onClick={(e) => setSeasonAnchor(e.currentTarget)} sx={{ ...btnSx, gap: spx(4) }}>
          <AcUnitIcon sx={{ fontSize: su(15) }} />
          {s.season === 'off' ? 'Seasons' : SEASON_LABELS[s.season]}
        </ToggleButton>
      </Tooltip>
      <Menu anchorEl={seasonAnchor} open={!!seasonAnchor} onClose={() => setSeasonAnchor(null)}>
        {SEASONS.map((season) => (
          <MenuItem
            key={season}
            dense
            selected={s.season === season}
            data-testid={`map-view-season-${season}`}
            onClick={() => {
              setMapView(editor, { season });
              setSeasonAnchor(null);
            }}
          >
            <ListItemText primary={SEASON_LABELS[season]} />
          </MenuItem>
        ))}
      </Menu>
      <Tooltip title={s.probe ? "What's here: hover reads the climate, a click pins it (tools wait). Click to turn off and use tools in this view." : "What's here is off - click to read the climate under the pointer."}>
        <IconButton
          size="small"
          aria-label="What's here"
          aria-pressed={s.probe}
          data-testid="map-view-probe"
          onClick={() => setMapView(editor, { probe: !s.probe })}
          sx={{ width: su(28), height: su(28), borderRadius: 1.5, color: s.probe ? 'primary.main' : 'text.secondary', bgcolor: s.probe ? 'action.selected' : 'transparent' }}
        >
          <TravelExploreIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Tooltip>
      {loading && <CircularProgress size={su(14)} data-testid="map-view-loading" sx={{ mx: spx(4) }} />}
    </Box>
  );
}

// ------------------------------------------------------------------------------ legend

function LegendBlock({ legend, testId }: { legend: Legend; testId: string }) {
  const ramp = legend.ramp;
  return (
    <Box data-testid={testId}>
      <Typography sx={{ fontSize: su(12), fontWeight: 600, mb: spx(4) }}>{legend.title}</Typography>
      {ramp && (
        <Box>
          <Box
            sx={{
              height: su(10),
              borderRadius: `${su(3)}px`,
              border: 1,
              borderColor: 'divider',
              background: `linear-gradient(to right, ${ramp.stops.map((st) => `${st.colour} ${(((st.at - ramp.stops[0].at) / (ramp.stops[ramp.stops.length - 1].at - ramp.stops[0].at)) * 100).toFixed(1)}%`).join(', ')})`,
            }}
          />
          <Box sx={{ position: 'relative', height: su(14), mt: spx(2) }}>
            {ramp.ticks.map((t) => {
              const lo = ramp.stops[0].at;
              const hi = ramp.stops[ramp.stops.length - 1].at;
              const pct = ((t - lo) / (hi - lo)) * 100;
              return (
                <Typography
                  key={t}
                  component="span"
                  sx={{ position: 'absolute', left: `${pct}%`, transform: pct <= 0 ? 'none' : pct >= 100 ? 'translateX(-100%)' : 'translateX(-50%)', fontSize: su(10), color: 'text.secondary', whiteSpace: 'nowrap' }}
                >
                  {ramp.unit ? `${t}${ramp.unit === '°C' ? '°' : ''}` : t === 0 ? 'poor' : 'rich'}
                </Typography>
              );
            })}
          </Box>
          {ramp.unit && ramp.unit !== '°C' && <Typography sx={{ fontSize: su(10), color: 'text.secondary' }}>{ramp.unit} a year</Typography>}
        </Box>
      )}
      {legend.swatches && (
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr', rowGap: spx(2), maxHeight: su(220), overflowY: 'auto' }}>
          {legend.swatches.map((sw) => (
            <Box key={sw.label} sx={{ display: 'flex', alignItems: 'center', gap: spx(6), minWidth: 0 }}>
              <Box sx={{ width: su(12), height: su(12), flex: 'none', borderRadius: `${su(3)}px`, bgcolor: sw.colour, border: 1, borderColor: 'divider' }} />
              <Typography noWrap sx={{ fontSize: su(11), flex: 1, minWidth: 0 }}>
                {sw.label}
              </Typography>
              {sw.pct !== undefined && <Typography sx={{ fontSize: su(10), color: 'text.secondary' }}>{sw.pct < 1 ? '<1' : Math.round(sw.pct)}%</Typography>}
            </Box>
          ))}
        </Box>
      )}
      {legend.note && <Typography sx={{ fontSize: su(10), color: 'text.secondary', mt: spx(3) }}>{legend.note}</Typography>}
    </Box>
  );
}

/** The data map's key (and the season's), in the canvas chrome column. Nothing on Physical /
 * Political with seasons off. */
export function MapViewLegend() {
  const editor = useEditor();
  const key = useClimateKey(editor);
  const s = useMapView(editor);
  const mode = dataModeOf(s);
  if (!viewsAvailable(editor, key)) return null;
  const rec = normalizeWorldgen(editor.doc.worldgen)?.climate ?? null;
  const shares = rec ? { biomes: rec.biomes, koppen: rec.koppen } : {};
  const data = mode ? legendFor(mode, s.month, 'off', shares) : null;
  const season = s.season !== 'off' ? legendFor(null, s.month, s.season) : null;
  if (!data && !season) return null;
  return (
    <Box data-testid="map-view-legend" sx={{ ...glassSx, width: su(230), px: spx(10), py: spx(8), display: 'flex', flexDirection: 'column', gap: spx(8) }}>
      {data && <LegendBlock legend={data} testId="map-view-legend-data" />}
      {season && <LegendBlock legend={season} testId="map-view-legend-season" />}
    </Box>
  );
}

// ------------------------------------------------------------------------------ probe

const fmtC = (c: number) => `${c > 0 ? '+' : ''}${Math.round(c)}°`;
const pct = (v: number) => `${Math.round(v * 100)}%`;

function probeTitle(p: ClimateProbe): string {
  if (p.lake) return 'Lake';
  if (!p.land) return p.seaIce !== 'none' ? `Sea · ice ${p.seaIce}` : 'Sea';
  return p.biomeName ?? 'Land';
}

function ProbeRows({ p, full }: { p: ClimateProbe; full: boolean }) {
  const rows: Array<[string, string]> = [];
  if (p.land && p.koppen) rows.push(['Climate', full ? `${p.koppen} · ${p.koppenName}` : p.koppen]);
  rows.push(['Jan / Jul', `${fmtC(p.tJanC)} / ${fmtC(p.tJulC)}`]);
  if (p.land) {
    rows.push(['Rain', `${Math.round(p.rainMm).toLocaleString()} mm a year${p.monsoon ? ' · monsoon' : ''}`]);
    rows.push(['Soil · forest', `${pct(p.soil)} · ${pct(p.forest)}`]);
    rows.push(['Growing', `${p.growingMonths} month${p.growingMonths === 1 ? '' : 's'}`]);
    if (full) rows.push(['Height', `${Math.max(0, Math.round(p.elevM)).toLocaleString()} m`]);
    if (p.ice !== 'none') rows.push(['Ice', p.ice]);
  } else if (p.seaIce !== 'none') rows.push(['Sea ice', p.seaIce]);
  rows.push(['Longest day', `${p.dayLengthH.toFixed(1)} h · ${Math.abs(p.latDeg).toFixed(0)}°${p.latDeg >= 0 ? 'N' : 'S'}`]);
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: spx(8), rowGap: spx(1) }}>
      {rows.map(([k, v]) => (
        <Box key={k} sx={{ display: 'contents' }}>
          <Typography component="dt" sx={{ fontSize: su(11), color: 'text.secondary', whiteSpace: 'nowrap' }}>
            {k}
          </Typography>
          <Typography component="dd" sx={{ m: 0, fontSize: su(11), whiteSpace: full ? 'normal' : 'nowrap' }}>
            {v}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** The hover readout beside the pointer (one render a frame at most) and the pinned card. */
export function ClimateProbeHost({ worldId, campaignId }: { worldId: string | null; campaignId: string | null }) {
  const editor = useEditor();
  const key = useClimateKey(editor);
  const s = useMapView(editor);
  const armed = probeArmed(editor);
  const { fields } = useClimateFields(editor, key, armed || !!s.pinned);
  // Hover: coalesced to one state update per animation frame.
  const [hover, setHover] = useState<ProbePoint | null>(null);
  useEffect(() => {
    let raf = 0;
    const off = onMapViewChange(editor, () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setHover(mapViewState(editor).hover);
      });
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editor]);
  if (!viewsAvailable(editor, key) || !fields) return null;
  const hp = armed && hover ? probeClimate(fields, hover.x, hover.y) : null;
  const pinned = s.pinned ? probeClimate(fields, s.pinned.x, s.pinned.y) : null;
  return (
    <>
      {hp && hover && (
        <Box
          data-testid="climate-probe-hover"
          sx={{ ...glassSx, position: 'absolute', left: 0, top: 0, transform: `translate(${Math.round(hover.sx + 16)}px, ${Math.round(hover.sy + 16)}px)`, pointerEvents: 'none', zIndex: 18, px: spx(8), py: spx(6), maxWidth: su(260) }}
        >
          <Typography sx={{ fontSize: su(12), fontWeight: 600 }}>{probeTitle(hp)}</Typography>
          <ProbeRows p={hp} full={false} />
          {!pinned && <Typography sx={{ fontSize: su(10), color: 'text.secondary', mt: spx(2) }}>Click to pin</Typography>}
        </Box>
      )}
      {pinned && (
        <Box data-testid="climate-probe-card" sx={{ ...glassSx, position: 'absolute', left: spx(12), top: spx(56), zIndex: 17, width: su(300), px: spx(12), py: spx(10), maxHeight: 'calc(100% - 80px)', overflowY: 'auto' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: spx(4) }}>
            <Typography sx={{ fontSize: su(14), fontWeight: 600, flex: 1 }}>{probeTitle(pinned)}</Typography>
            <IconButton size="small" aria-label="Close" data-testid="climate-probe-close" onClick={() => clearProbePin(editor)} sx={{ width: su(24), height: su(24) }}>
              <CloseIcon sx={{ fontSize: su(15) }} />
            </IconButton>
          </Box>
          <ProbeRows p={pinned} full />
          {pinned.env.length > 0 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: spx(4), mt: spx(8) }}>
              {pinned.env.map((t) => (
                <Chip key={t} label={t} size="small" variant="outlined" sx={{ height: su(20), fontSize: su(10) }} />
              ))}
            </Box>
          )}
          {pinned.env.length > 0 && <EncounterTablesHere env={pinned.env} worldId={worldId} campaignId={campaignId} />}
        </Box>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------ encounter tables

let envTagsPromise: Promise<Map<string, string>> | null = null;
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

function EncounterTablesHere({ env, worldId, campaignId }: { env: string[]; worldId: string | null; campaignId: string | null }) {
  const envKey = env.join(',');
  const [state, setState] = useState<TablesState | null>(null);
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
  const st = state?.key === envKey ? state : null;
  return (
    <Box data-testid="climate-probe-tables" data-status={st?.status ?? 'loading'} sx={{ mt: spx(10) }}>
      <Typography sx={{ fontSize: su(12), fontWeight: 600, mb: spx(3) }}>Encounter tables here</Typography>
      {(!st || st.status === 'loading') && <CircularProgress size={su(14)} />}
      {st?.status === 'error' && <Typography sx={{ fontSize: su(11), color: 'text.secondary' }}>Couldn&apos;t load random tables.</Typography>}
      {st?.status === 'ready' && !st.matches.length && (
        <Typography data-testid="climate-probe-tables-empty" sx={{ fontSize: su(11), color: 'text.secondary' }}>
          No tables tagged {(st.missing.length ? st.missing : env).slice(0, 2).join(' or ')} yet.
        </Typography>
      )}
      {st?.status === 'ready' &&
        st.matches.map((m) => (
          <Box key={m.id} data-testid="climate-probe-table" sx={{ display: 'flex', alignItems: 'baseline', gap: spx(6), py: spx(1) }}>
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
          </Box>
        ))}
    </Box>
  );
}
