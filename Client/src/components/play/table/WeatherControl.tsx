import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Popover from '@mui/material/Popover';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Divider from '@mui/material/Divider';
import WbSunnyOutlinedIcon from '@mui/icons-material/WbSunnyOutlined';
import FilterDramaOutlinedIcon from '@mui/icons-material/FilterDramaOutlined';
import CloudOutlinedIcon from '@mui/icons-material/CloudOutlined';
import FoggyIcon from '@mui/icons-material/Foggy';
import GrainIcon from '@mui/icons-material/Grain';
import UmbrellaOutlinedIcon from '@mui/icons-material/UmbrellaOutlined';
import ThunderstormOutlinedIcon from '@mui/icons-material/ThunderstormOutlined';
import AcUnitIcon from '@mui/icons-material/AcUnit';
import CasinoOutlinedIcon from '@mui/icons-material/CasinoOutlined';
import type { TableState, WeatherCondition, WorldCalendar } from '../../../types/tableTop';
import { dateOf } from '../../../utils/worldCalendar';
import { CLIMATE_PRESETS, climatePreset, weatherFor, weatherOutlook } from '../../../utils/weather';
import { dayOfMinute } from '../../../utils/tableState';
import { useTableTopStore } from '../../../store/useTableTopStore';
import { usePlaySessionStore, getSessionBarRecord } from '../../../store/usePlaySessionStore';
import { rollWeather } from '../sessionClock';
import { su } from '../../../theme/uiScale';
import { barButtonSx, popoverLabelSx } from './barSx';
import { climateCaption, compassWords, weatherClimate, weatherOverrideFor } from './dateBar';

const ICONS: Record<WeatherCondition, { Icon: typeof WbSunnyOutlinedIcon; colour: string; label: string }> = {
  clear: { Icon: WbSunnyOutlinedIcon, colour: 'warning.main', label: 'Clear' },
  partly: { Icon: FilterDramaOutlinedIcon, colour: 'info.light', label: 'Partly cloudy' },
  overcast: { Icon: CloudOutlinedIcon, colour: 'text.secondary', label: 'Overcast' },
  fog: { Icon: FoggyIcon, colour: 'text.secondary', label: 'Fog' },
  drizzle: { Icon: GrainIcon, colour: 'info.main', label: 'Drizzle' },
  rain: { Icon: UmbrellaOutlinedIcon, colour: 'info.main', label: 'Rain' },
  storm: { Icon: ThunderstormOutlinedIcon, colour: 'secondary.main', label: 'Storm' },
  snow: { Icon: AcUnitIcon, colour: 'info.light', label: 'Snow' },
  blizzard: { Icon: AcUnitIcon, colour: 'info.main', label: 'Blizzard' },
  sleet: { Icon: GrainIcon, colour: 'info.light', label: 'Sleet' },
};

function WeatherIcon({ condition, size = 18 }: { condition: WeatherCondition; size?: number }) {
  const { Icon, colour } = ICONS[condition] ?? ICONS.overcast;
  return <Icon sx={{ fontSize: su(size), color: colour }} />;
}

/** "Effects" read better as one short line each: the part before the first colon, plus its
 * first clause. The full rule is the tooltip. */
const shortEffect = (e: string) => {
  const [head, rest = ''] = e.split(/:\s*/, 2);
  const first = rest.split(/\s+-\s+|;/)[0];
  return first ? `${head}: ${first}` : head;
};

interface WeatherControlProps {
  campaignId: string;
  cal: WorldCalendar;
  state: TableState | null;
}

/** Today's weather in the Play header (Plan 12 S10): an icon + "24°C, light rain from the west ·
 * clearing tomorrow" from the party's climate (else the campaign's home climate, else temperate),
 * deterministic per day (`weatherFor`). The popover has high / low, wind, 5e effects, a 3-day
 * outlook, the home-climate picker and the old DMG d20 roll as an override for today only. */
export function WeatherControl({ campaignId, cal, state }: WeatherControlProps) {
  const setHomeClimate = useTableTopStore((s) => s.setHomeClimate);
  const byCampaignId = usePlaySessionStore((s) => s.byCampaignId);
  const record = getSessionBarRecord(byCampaignId, campaignId);
  const setWeather = usePlaySessionStore((s) => s.setWeather);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const today = state ? dayOfMinute(state.minute) : 0;
  const { climate, source } = weatherClimate(state);
  const seed = state?.weatherSeed ?? 0;
  const weather = useMemo(() => weatherFor(climate, cal, today, seed), [climate, cal, today, seed]);
  const outlook = useMemo(() => (anchor ? weatherOutlook(climate, cal, today + 1, 3, seed) : []), [anchor, climate, cal, today, seed]);
  const override = state ? weatherOverrideFor(record, today) : null;

  if (!state) return null;

  const homeId = CLIMATE_PRESETS.find((p) => p.label === state.homeClimate?.label)?.id ?? (state.homeClimate ? '' : 'temperate');

  return (
    <>
      <Tooltip title={override ? 'Today: a DMG table roll - click for the climate weather' : 'Today’s weather - click for the outlook'}>
        <Button
          size="small"
          color="inherit"
          data-testid="table-weather"
          startIcon={override ? <CasinoOutlinedIcon sx={{ fontSize: su(16) }} /> : <WeatherIcon condition={weather.condition} />}
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{ ...barButtonSx, color: 'text.secondary' }}
        >
          {override ? (
            <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
              {override}
            </Box>
          ) : (
            <span>
              <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
                {weather.summary}
              </Box>
              {' · '}
              {weather.tomorrow}
            </span>
          )}
        </Button>
      </Tooltip>

      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      >
        <Box sx={{ width: su(380), maxWidth: '90vw', p: 2 }} data-testid="table-weather-popover">
          {override && (
            <Box sx={{ mb: 1.5, p: 1, borderRadius: 1, bgcolor: 'action.hover' }}>
              <Typography variant="caption" color="text.secondary" component="div">
                Today uses a DMG table roll
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {override}
              </Typography>
              <Stack direction="row" sx={{ gap: 0.5, mt: 0.5 }}>
                <Button size="small" color="inherit" onClick={() => setWeather(campaignId, rollWeather(), today)} sx={barButtonSx}>
                  Roll again
                </Button>
                <Button size="small" color="inherit" data-testid="table-weather-clear-roll" onClick={() => setWeather(campaignId, null)} sx={barButtonSx}>
                  Use the climate&apos;s weather
                </Button>
              </Stack>
            </Box>
          )}

          <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, mb: 1, opacity: override ? 0.6 : 1 }}>
            <WeatherIcon condition={weather.condition} size={34} />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.25 }}>
                {ICONS[weather.condition]?.label ?? weather.condition} · {weather.highC}° / {weather.lowC}°C
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {weather.windLabel === 'calm' ? 'Calm' : `${weather.windLabel[0].toUpperCase()}${weather.windLabel.slice(1)} wind from the ${compassWords(weather.windFrom)}, ${weather.windKph} km/h`}
              </Typography>
            </Box>
          </Stack>

          {weather.effects.length > 0 && (
            <Box component="ul" sx={{ m: 0, mb: 1.5, pl: 2.25 }} data-testid="table-weather-effects">
              {weather.effects.map((e) => (
                <Tooltip key={e} title={e} placement="left">
                  <Typography component="li" variant="body2" sx={{ mb: 0.25 }}>
                    {shortEffect(e)}
                  </Typography>
                </Tooltip>
              ))}
            </Box>
          )}

          <Box component="span" sx={popoverLabelSx}>
            Next three days
          </Box>
          <Stack direction="row" sx={{ gap: 1, mb: 2 }} data-testid="table-weather-outlook">
            {outlook.map((d, i) => {
              const date = dateOf(cal, today + 1 + i);
              return (
                <Tooltip key={i} title={d.summary}>
                  <Stack sx={{ flex: 1, alignItems: 'center', gap: 0.25, py: 0.75, borderRadius: 1, border: 1, borderColor: 'divider' }}>
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: '100%' }}>
                      {i === 0 ? 'Tomorrow' : date.weekday !== null ? cal.weekdays[date.weekday] : `${date.day} ${cal.months[date.month].name}`}
                    </Typography>
                    <WeatherIcon condition={d.condition} size={22} />
                    <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                      {d.highC}° / {d.lowC}°
                    </Typography>
                  </Stack>
                </Tooltip>
              );
            })}
          </Stack>

          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {climateCaption(climate, source)}
          </Typography>
          <TextField
            select
            size="small"
            fullWidth
            label={source === 'party' ? 'Home climate (when the party has no position)' : 'Home climate'}
            value={homeId}
            onChange={(e) => setHomeClimate(campaignId, climatePreset(e.target.value))}
            slotProps={{ htmlInput: { 'data-testid': 'table-home-climate' } }}
          >
            {homeId === '' && (
              <MenuItem value="" disabled>
                {state.homeClimate?.label ?? 'Custom'}
              </MenuItem>
            )}
            {CLIMATE_PRESETS.map((p) => (
              <MenuItem key={p.id} value={p.id}>
                {p.label}
              </MenuItem>
            ))}
          </TextField>

          {!override && (
            <>
              <Divider sx={{ my: 1.5 }} />
              <Tooltip title="The DMG's d20 table (temperature, wind, precipitation). Overrides today only.">
                <Button
                  size="small"
                  color="inherit"
                  data-testid="table-weather-roll"
                  startIcon={<CasinoOutlinedIcon sx={{ fontSize: su(16) }} />}
                  onClick={() => setWeather(campaignId, rollWeather(), today)}
                  sx={barButtonSx}
                >
                  Roll on the DMG table instead
                </Button>
              </Tooltip>
            </>
          )}
        </Box>
      </Popover>
    </>
  );
}
