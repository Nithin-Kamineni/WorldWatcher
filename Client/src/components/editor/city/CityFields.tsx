/** Plan 12 S12: the city / town controls shared by the editor's Map › World › City or town… dialog
 * and the New map screen's City and Town kinds - so the two say the same thing the same way. Five
 * groups (Settlement · Defences · Layout · Districts · Points of interest), ONE open at a time, a
 * closed group showing its values in one line (SettingsGroup's look), at most a handful of controls
 * in the open one. The New map screen drives which group is open (it keeps one open across all of
 * its groups); the dialog lets CityFields keep its own. */
import { useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import { randomSeed } from '../../../editor/core/procgen/landmass';
import { DEFENCE_LABELS, DISTRICT_LABELS, LANDMARK_AMOUNT_WORDS, LAYOUT_LABELS, SITE_LABELS, SIZE_BUILDINGS, SIZE_LABELS, densityLabel } from '../../../editor/core/worldgen/city/settings';
import { CITY_DEFENCES, CITY_LAYOUTS, CITY_SITES, CITY_SIZES, OPTIONAL_DISTRICTS, type CityDefences, type CityLayout, type CitySite, type DistrictKind } from '../../../editor/core/worldgen/city/types';
import { su } from '../../../theme/uiScale';
import { SettingsGroup, SliderRow } from '../newmap/SettingsGroup';
import { CITY_GROUPS, CITY_GROUP_TITLES, TOP_TIER_WORDS, cityGroupSummary, gatesText, siteHasWater, type CityGroupId, type CityValues } from './cityUi';

const DEFENCE_SHORT: Record<CityDefences, string> = { none: 'None', palisade: 'Palisade', walls: 'Walls', citadel: 'Citadel' };
const LAYOUT_SHORT: Record<CityLayout, string> = { organic: 'Organic', grid: 'Grid', radial: 'Radial', terraced: 'Terraced' };
const DISTRICT_HINTS: Partial<Record<DistrictKind, string>> = {
  temple: 'A temple quarter round the main temple',
  noble: 'Manors and gardens on the best ground',
  docks: 'Piers and warehouses on the water',
  craft: 'Smiths, tanners and workshops',
  slums: 'Crowded lanes, usually by a gate or the water',
  outside: 'Farms, fields and shacks beyond the wall',
};

const toggleSx = { '& .MuiToggleButton-root': { textTransform: 'none', py: 0.25, px: 0.5, typography: 'body2' } } as const;

function RowLabel({ children }: { children: string }) {
  return (
    <Typography variant="body2" sx={{ mb: 0.5 }}>
      {children}
    </Typography>
  );
}

/** The seed row (the dialog's; the New map screen keeps its seed in its own footer). */
function SeedRow({ seed, onSeed }: { seed: number; onSeed: (seed: number) => void }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="body2">Seed</Typography>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
        <TextField
          size="small"
          value={String(seed >>> 0)}
          onChange={(e) => {
            const n = Number(e.target.value.replace(/\D/g, ''));
            if (Number.isFinite(n)) onSeed(n % 2147483648);
          }}
          sx={{ width: su(120), '& .MuiInputBase-input': { py: 0.5 } }}
          slotProps={{ htmlInput: { 'data-testid': 'city-seed', inputMode: 'numeric', 'aria-label': 'Seed' } }}
        />
        <Tooltip title="A different seed - new streets, buildings and names">
          <IconButton size="small" onClick={() => onSeed(randomSeed() & 0x7fffffff)} data-testid="city-seed-reroll" aria-label="Re-roll the seed">
            <CasinoIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Stack>
  );
}

export interface CityFieldsProps {
  value: CityValues;
  onChange: (patch: Partial<CityValues>) => void;
  /** Controlled: the open group (null = all closed). Leave out to let CityFields keep its own. */
  open?: CityGroupId | null;
  onToggle?: (id: CityGroupId) => void;
  /** Group header test ids are `<prefix>-<group>` (default `city-group`). */
  groupTestIdPrefix?: string;
  /** The settlement's own name field (the New map screen uses the map's name instead). */
  showName?: boolean;
  /** Show the seed row (with its re-roll) under the groups. */
  seed?: number;
  onSeed?: (seed: number) => void;
}

export function CityFields({ value: v, onChange, open, onToggle, groupTestIdPrefix = 'city-group', showName = true, seed, onSeed }: CityFieldsProps) {
  const [ownOpen, setOwnOpen] = useState<CityGroupId | null>('settlement');
  const controlled = open !== undefined;
  const openId = controlled ? open : ownOpen;
  const toggle = (id: CityGroupId) => (onToggle ? onToggle(id) : setOwnOpen((o) => (o === id ? null : id)));
  const group = (id: CityGroupId) => ({
    id: `city-${id}`,
    title: CITY_GROUP_TITLES[id],
    summary: cityGroupSummary(id, v),
    open: openId === id,
    onToggle: () => toggle(id),
    testId: `${groupTestIdPrefix}-${id}`,
  });
  const sizeIndex = Math.max(0, CITY_SIZES.indexOf(v.size));
  const walled = v.defences !== 'none';
  const docksWithoutWater = v.districts.includes('docks') && !siteHasWater(v.site);

  const groups: Record<CityGroupId, ReactNode> = {
    settlement: (
      <SettingsGroup key="settlement" {...group('settlement')}>
        <SliderRow
          label="Size"
          value={sizeIndex}
          display={`${SIZE_LABELS[v.size]} · ~${SIZE_BUILDINGS[v.size].toLocaleString('en-GB')} buildings`}
          min={0}
          max={CITY_SIZES.length - 1}
          step={1}
          ends={['Hamlet', 'Metropolis']}
          onChange={(i) => onChange({ size: CITY_SIZES[Math.round(i)] ?? v.size })}
          testId="city-size"
        />
        <TextField select size="small" fullWidth label="Site" value={v.site} onChange={(e) => onChange({ site: e.target.value as CitySite })} data-testid="city-site">
          {CITY_SITES.map((s) => (
            <MenuItem key={s} value={s} data-testid={`city-site-${s}`}>
              {SITE_LABELS[s]}
            </MenuItem>
          ))}
        </TextField>
        {showName && (
          <TextField
            size="small"
            fullWidth
            label="Name"
            placeholder="Leave empty for a generated name"
            value={v.name}
            onChange={(e) => onChange({ name: e.target.value.slice(0, 80) })}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'data-testid': 'city-name', maxLength: 80 } }}
          />
        )}
      </SettingsGroup>
    ),
    defences: (
      <SettingsGroup key="defences" {...group('defences')}>
        <Box>
          <RowLabel>Defences</RowLabel>
          <ToggleButtonGroup exclusive size="small" fullWidth value={v.defences} onChange={(_, d: CityDefences | null) => d && onChange({ defences: d })} aria-label="Defences" data-testid="city-defences" sx={toggleSx}>
            {CITY_DEFENCES.map((d) => (
              <ToggleButton key={d} value={d} data-testid={`city-defences-${d}`} title={DEFENCE_LABELS[d]}>
                {DEFENCE_SHORT[d]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
        <SliderRow label="Gates" value={v.gates} display={gatesText(v.gates)} min={0} max={8} step={1} ends={['Auto', '8']} onChange={(g) => onChange({ gates: Math.round(g) })} testId="city-gates" disabled={!walled} hint="No wall, no gates" />
      </SettingsGroup>
    ),
    layout: (
      <SettingsGroup key="layout" {...group('layout')}>
        <Box>
          <RowLabel>Street plan</RowLabel>
          <ToggleButtonGroup exclusive size="small" fullWidth value={v.layout} onChange={(_, l: CityLayout | null) => l && onChange({ layout: l })} aria-label="Street plan" data-testid="city-layout" sx={toggleSx}>
            {CITY_LAYOUTS.map((l) => (
              <ToggleButton key={l} value={l} data-testid={`city-layout-${l}`} title={LAYOUT_LABELS[l]}>
                {LAYOUT_SHORT[l]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {LAYOUT_LABELS[v.layout]}
          </Typography>
        </Box>
        <SliderRow label="Density" value={v.density} display={densityLabel(v.density)} min={0} max={1} step={0.05} ends={['Gardens', 'Packed']} onChange={(d) => onChange({ density: d })} testId="city-density" />
      </SettingsGroup>
    ),
    districts: (
      <SettingsGroup key="districts" {...group('districts')}>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }} role="group" aria-label="Districts">
          {OPTIONAL_DISTRICTS.map((k) => {
            const on = v.districts.includes(k);
            return (
              <Tooltip key={k} title={DISTRICT_HINTS[k] ?? ''} disableInteractive>
                <Chip
                  size="small"
                  label={DISTRICT_LABELS[k]}
                  color={on ? 'primary' : 'default'}
                  variant={on ? 'filled' : 'outlined'}
                  aria-pressed={on}
                  onClick={() => onChange({ districts: on ? v.districts.filter((d) => d !== k) : OPTIONAL_DISTRICTS.filter((d) => d === k || v.districts.includes(d)) })}
                  data-testid={`city-district-${k}`}
                />
              </Tooltip>
            );
          })}
        </Stack>
        <Typography variant="caption" color={docksWithoutWater ? 'warning.main' : 'text.secondary'} data-testid="city-districts-note">
          {docksWithoutWater ? 'Docks need water - pick a river, coast or lake site, or they are left out.' : 'A market and homes are always there; a citadel brings a castle.'}
        </Typography>
      </SettingsGroup>
    ),
    poi: (
      <SettingsGroup key="poi" {...group('poi')}>
        <Box>
          <RowLabel>Points of interest</RowLabel>
          <ToggleButtonGroup exclusive size="small" fullWidth value={v.landmarks} onChange={(_, n: number | null) => n !== null && onChange({ landmarks: n })} aria-label="Points of interest" data-testid="city-landmarks" sx={toggleSx}>
            {LANDMARK_AMOUNT_WORDS.map((w, i) => (
              <ToggleButton key={w} value={i} data-testid={`city-landmarks-${i}`}>
                {w}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
        <TextField
          select
          size="small"
          fullWidth
          label="Most important"
          value={v.topTier}
          disabled={v.landmarks <= 0}
          onChange={(e) => onChange({ topTier: Number(e.target.value) as 3 | 4 | 5 })}
          data-testid="city-top-tier"
        >
          {([3, 4, 5] as const).map((t) => (
            <MenuItem key={t} value={t} data-testid={`city-top-tier-${t}`}>
              {TOP_TIER_WORDS[t]}
            </MenuItem>
          ))}
        </TextField>
        <FormControlLabel
          sx={{ ml: 0, justifyContent: 'space-between' }}
          labelPlacement="start"
          control={<Switch size="small" checked={v.labels} onChange={(_, on) => onChange({ labels: on })} slotProps={{ input: { 'data-testid': 'city-labels' } as Record<string, unknown> }} />}
          label={<Typography variant="body2">Name districts, streets and places</Typography>}
        />
      </SettingsGroup>
    ),
  };

  return (
    <>
      {CITY_GROUPS.map((id) => groups[id])}
      {seed !== undefined && onSeed && (
        <Box sx={{ px: 2, py: 1.25 }}>
          <SeedRow seed={seed} onSeed={onSeed} />
        </Box>
      )}
    </>
  );
}
