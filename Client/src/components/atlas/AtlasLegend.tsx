/** The Atlas viewer's map key (ED8): pin groups as toggleable layers (colour, glyph, count,
 * GM-only lock in the GM view), the territories toggle, and "search places" (by the pins' live
 * names; picking one flies to it). Floating, compact, collapsible.
 *
 * Plan/10 GLB-S3: an "Unexplored 46%" row when the map has a blackout - the share from the light
 * view, the "hides N pins from players" line from the server's GM summary (never counted here). */
import { memo, useMemo, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Paper from '@mui/material/Paper';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import LayersIcon from '@mui/icons-material/Layers';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import LockIcon from '@mui/icons-material/Lock';
import HexagonOutlinedIcon from '@mui/icons-material/HexagonOutlined';
import type { PinGlyph } from '../../editor/core/document/pins';
import { pinMarkerSvg } from '../../editor/core/atlas/pinGlyphPaths';
import { su } from '../../theme/uiScale';
import { DISPLAY_FONT } from '../../theme/editorTokens';
import type { UnexploredInfo } from '../../types/atlas';
import { formatUnexploredPercent, hiddenCountsList, type HiddenCounts } from './viewerMath';

export interface LegendGroup {
  id: string;
  name: string;
  colour: string;
  glyph: PinGlyph;
  gmOnly: boolean;
  count: number;
  hidden: boolean;
}

/** @deprecated the old this-map-only pin search; pass `searchSlot` (AtlasPlaceSearch) instead. */
export interface LegendSearchItem {
  id: string;
  name: string;
  state: string;
  colour: string;
  glyph: PinGlyph;
  group: string;
}

function Marker({ colour, glyph, size }: { colour: string; glyph: PinGlyph; size: number }) {
  return <Box component="span" aria-hidden sx={{ display: 'inline-flex', width: size, height: size, flexShrink: 0, '& svg': { display: 'block' } }} dangerouslySetInnerHTML={{ __html: pinMarkerSvg(colour, glyph, size) }} />;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: LegendGroup[];
  player: boolean;
  onToggleGroup: (id: string) => void;
  showTerritories: boolean;
  territoryCount: number;
  onToggleTerritories: () => void;
  /** Plan 12 S9: the search field (the viewer passes <AtlasPlaceSearch/>, which searches every
   * map). While it has a query (`data-atlas-search-active="true"`) the key below steps aside for
   * its results. */
  searchSlot?: ReactNode;
  /** @deprecated this map's pins only - used while `searchSlot` is absent. */
  searchItems?: LegendSearchItem[];
  /** @deprecated pairs with `searchItems`. */
  onPick?: (pinId: string) => void;
  /** Plan/10 GLB-S3: the blackout's share + style (light view), null = no Unexplored layer. */
  unexplored?: UnexploredInfo | null;
  /** What the blackout hides from players (GM summary, server-counted); null while loading. */
  hidden?: HiddenCounts | null;
  /** UI7: laid out in the viewer's top-left column (under the overlaid page header) instead of
   * pinned to the corner itself. */
  stacked?: boolean;
}

/** The legend swatch per blackout style (the mock-ups' parchment chip). */
const UNEXPLORED_SWATCH: Record<UnexploredInfo['style'], string> = {
  parchment: 'linear-gradient(135deg, #e7d7b0 0%, #d9c7a0 55%, #c9b48a 100%)',
  black: 'linear-gradient(135deg, #26262b 0%, #16161a 100%)',
  mist: 'radial-gradient(circle at 35% 35%, #eef1f4 0%, #c3cad2 70%, #a9b2bc 100%)',
};
const STYLE_NAME: Record<UnexploredInfo['style'], string> = { parchment: 'parchment', black: 'black', mist: 'mist' };

const NO_ITEMS: LegendSearchItem[] = [];

function AtlasLegendImpl({ open, onOpenChange, groups, player, onToggleGroup, showTerritories, territoryCount, onToggleTerritories, searchSlot, searchItems = NO_ITEMS, onPick, unexplored, hidden, stacked = false }: Props) {
  const place = stacked
    ? ({ position: 'relative', pointerEvents: 'auto', alignSelf: 'flex-start', minHeight: 0 } as const)
    : ({ position: 'absolute', top: su(12), left: su(12) } as const);
  const [q, setQ] = useState('');
  const hits = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    return searchItems
      .filter((i) => i.state === 'ok' && i.name.toLowerCase().includes(needle))
      .sort((a, b) => {
        const as = a.name.toLowerCase().startsWith(needle) ? 0 : 1;
        const bs = b.name.toLowerCase().startsWith(needle) ? 0 : 1;
        return as - bs || a.name.localeCompare(b.name);
      })
      .slice(0, 8);
  }, [q, searchItems]);

  const glass = { bgcolor: (t: { palette: { background: { paper: string } } }) => alpha(t.palette.background.paper, 0.92), backdropFilter: 'blur(8px)' };

  if (!open)
    return (
      <Tooltip title="Map key and search" placement="right">
        <Paper elevation={4} sx={{ ...place, borderRadius: `${su(10)}px`, ...glass }}>
          <IconButton onClick={() => onOpenChange(true)} aria-label="Open the map key" data-testid="atlas-legend-open" sx={{ width: su(38), height: su(38) }}>
            <LayersIcon sx={{ fontSize: su(20) }} />
          </IconButton>
        </Paper>
      </Tooltip>
    );

  return (
    <Paper
      elevation={6}
      data-testid="atlas-legend"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      sx={{ ...place, width: su(264), maxHeight: stacked ? '100%' : `calc(100% - ${su(24)}px)`, display: 'flex', flexDirection: 'column', borderRadius: `${su(12)}px`, overflow: 'hidden', border: 1, borderColor: 'divider', ...glass, '&:has([data-atlas-search-active="true"]) [data-legend-body]': { display: 'none' } }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', px: 1.5, pt: 1.1, pb: 0.75 }}>
        <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(15), fontWeight: 700, letterSpacing: '0.02em', flex: 1 }}>Map key</Typography>
        <Tooltip title="Collapse">
          <IconButton size="small" onClick={() => onOpenChange(false)} aria-label="Collapse the map key" sx={{ width: su(26), height: su(26) }}>
            <ChevronLeftIcon sx={{ fontSize: su(18) }} />
          </IconButton>
        </Tooltip>
      </Box>

      {searchSlot ? (
        <Box data-testid="atlas-legend-search" sx={{ mx: 1.25, mb: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {searchSlot}
        </Box>
      ) : (
      <Box sx={{ mx: 1.25, mb: 1, display: 'flex', alignItems: 'center', gap: 0.75, px: 1, height: su(32), borderRadius: `${su(8)}px`, bgcolor: 'action.hover', border: 1, borderColor: 'transparent', '&:focus-within': { borderColor: 'primary.main', bgcolor: 'background.paper' } }}>
        <SearchIcon sx={{ fontSize: su(17), color: 'text.secondary' }} />
        <InputBase
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search places"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) {
              onPick?.(hits[0].id);
              setQ('');
            } else if (e.key === 'Escape') setQ('');
          }}
          inputProps={{ 'aria-label': 'Search places', 'data-testid': 'atlas-search' }}
          sx={{ flex: 1, fontSize: su(13) }}
        />
        {q && (
          <IconButton size="small" onClick={() => setQ('')} aria-label="Clear search" sx={{ p: 0.25 }}>
            <CloseIcon sx={{ fontSize: su(15) }} />
          </IconButton>
        )}
      </Box>
      )}

      <Box data-legend-body sx={{ overflowY: 'auto', pb: 1 }}>
        {!searchSlot && q.trim() ? (
          hits.length ? (
            hits.map((h) => (
              <ButtonBase
                key={h.id}
                onClick={() => {
                  onPick?.(h.id);
                  setQ('');
                }}
                data-testid="atlas-search-hit"
                sx={{ width: '100%', justifyContent: 'flex-start', gap: 1, px: 1.5, py: 0.6, textAlign: 'left', '&:hover': { bgcolor: 'action.hover' } }}
              >
                <Marker colour={h.colour} glyph={h.glyph} size={Math.max(18, su(24))} />
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontSize: su(13), fontWeight: 600 }} noWrap>
                    {h.name}
                  </Typography>
                  {h.group && (
                    <Typography sx={{ fontSize: su(11), color: 'text.secondary' }} noWrap>
                      {h.group}
                    </Typography>
                  )}
                </Box>
              </ButtonBase>
            ))
          ) : (
            <Typography sx={{ px: 1.5, py: 1, fontSize: su(12.5), color: 'text.secondary' }}>No place called “{q.trim()}” on this map.</Typography>
          )
        ) : (
          <>
            <SectionTitle>Pin groups</SectionTitle>
            {groups.length === 0 && <Typography sx={{ px: 1.5, pb: 0.5, fontSize: su(12), color: 'text.secondary' }}>No pins on this map yet.</Typography>}
            {groups.map((g) => (
              <Row
                key={g.id}
                testId={`atlas-group-${g.id}`}
                icon={<Marker colour={g.colour} glyph={g.glyph} size={Math.max(18, su(24))} />}
                label={g.name}
                count={g.count}
                badge={!player && g.gmOnly ? <LockBadge /> : null}
                on={!g.hidden}
                onToggle={() => onToggleGroup(g.id)}
              />
            ))}
            {territoryCount > 0 && (
              <>
                <SectionTitle>Borders</SectionTitle>
                <Row
                  testId="atlas-territories-toggle"
                  icon={<HexagonOutlinedIcon sx={{ fontSize: su(20), color: 'text.secondary', mx: '1px' }} />}
                  label="Territories"
                  count={territoryCount}
                  on={showTerritories}
                  onToggle={onToggleTerritories}
                />
              </>
            )}
            {unexplored && unexplored.fraction > 0 && <UnexploredRow info={unexplored} hidden={hidden ?? null} player={player} />}
          </>
        )}
      </Box>
    </Paper>
  );
}

function UnexploredRow({ info, hidden, player }: { info: UnexploredInfo; hidden: HiddenCounts | null; player: boolean }) {
  const list = hidden ? hiddenCountsList(hidden) : '';
  const hint = player
    ? `Players see ${STYLE_NAME[info.style]} here: the art, labels, pins and territory names under it are gone.`
    : list
      ? `Hides ${list} from players.`
      : hidden
        ? `Players see ${STYLE_NAME[info.style]} here. Nothing on the map is under it.`
        : `Players see ${STYLE_NAME[info.style]} here.`;
  return (
    <Box data-testid="atlas-unexplored-row" sx={{ mt: 0.75, mx: 1.25, pt: 0.75, borderTop: 1, borderColor: 'divider' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 0.25, py: 0.35 }}>
        <Box
          aria-hidden
          sx={{ width: su(18), height: su(18), mx: `${su(3)}px`, flexShrink: 0, borderRadius: `${su(4)}px`, background: UNEXPLORED_SWATCH[info.style], boxShadow: `inset 0 0 0 1px ${alpha('#000', 0.28)}` }}
        />
        <Typography sx={{ fontSize: su(13), flex: 1, minWidth: 0 }} noWrap>
          Unexplored
        </Typography>
        <Tooltip title={`${formatUnexploredPercent(info.fraction)} of the map is under the blackout`}>
          <Typography data-testid="atlas-unexplored-percent" sx={{ fontSize: su(12), color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>
            {formatUnexploredPercent(info.fraction)}
          </Typography>
        </Tooltip>
      </Box>
      <Typography data-testid="atlas-unexplored-hint" sx={{ px: 0.25, pb: 0.25, fontSize: su(11), lineHeight: 1.45, color: 'text.secondary' }}>
        {hint}
      </Typography>
    </Box>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <Typography sx={{ px: 1.5, pt: 0.75, pb: 0.25, fontSize: su(10), fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'text.secondary' }}>{children}</Typography>;
}

function LockBadge() {
  return (
    <Tooltip title="GM only - hidden from players">
      <LockIcon sx={{ fontSize: su(13), color: 'warning.main' }} aria-label="GM only" />
    </Tooltip>
  );
}

function Row({ icon, label, count, badge, on, onToggle, testId }: { icon: React.ReactNode; label: string; count: number; badge?: React.ReactNode; on: boolean; onToggle: () => void; testId?: string }) {
  return (
    <Box
      data-testid={testId}
      sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 0.35, opacity: on ? 1 : 0.5, transition: 'opacity 140ms ease', '&:hover': { bgcolor: 'action.hover' } }}
    >
      {icon}
      <Typography sx={{ fontSize: su(13), flex: 1, minWidth: 0 }} noWrap>
        {label}
      </Typography>
      {badge}
      <Typography sx={{ fontSize: su(11), color: 'text.secondary', fontVariantNumeric: 'tabular-nums', minWidth: su(18), textAlign: 'right' }}>{count}</Typography>
      <Tooltip title={on ? 'Hide' : 'Show'}>
        <IconButton size="small" onClick={onToggle} aria-label={`${on ? 'Hide' : 'Show'} ${label}`} aria-pressed={on} sx={{ width: su(26), height: su(26) }}>
          {on ? <VisibilityIcon sx={{ fontSize: su(16) }} /> : <VisibilityOffIcon sx={{ fontSize: su(16) }} />}
        </IconButton>
      </Tooltip>
    </Box>
  );
}

export const AtlasLegend = memo(AtlasLegendImpl);
