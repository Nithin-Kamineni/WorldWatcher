import { useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Popover from '@mui/material/Popover';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Divider from '@mui/material/Divider';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import EventNoteOutlinedIcon from '@mui/icons-material/EventNoteOutlined';
import type { TableState, WorldCalendar } from '../../../types/tableTop';
import { dateOf, dayOf, formatDate, moonPhase } from '../../../utils/worldCalendar';
import { dayOfMinute } from '../../../utils/tableState';
import { useTableTopStore } from '../../../store/useTableTopStore';
import { su } from '../../../theme/uiScale';
import { barButtonSx, popoverLabelSx } from './barSx';
import { dateBarSubtitle, nextHour, timeOfMinute, withDay } from './dateBar';
import { MoonGlyph } from './MoonGlyph';
import { CalendarDialog } from './CalendarDialog';

const STEPS = [
  { label: '+10m', minutes: 10, tip: 'Advance 10 minutes (a short scene)' },
  { label: '+1h', minutes: 60, tip: 'Advance 1 hour (a short rest)' },
  { label: '+8h', minutes: 480, tip: 'Advance 8 hours (a long rest)' },
];

const SKIPS = [
  { label: 'Dawn', hour: 6, tip: 'Skip to dawn (06:00)' },
  { label: 'Midday', hour: 12, tip: 'Skip to midday (12:00)' },
  { label: 'Dusk', hour: 19, tip: 'Skip to dusk (19:00)' },
  { label: 'Midnight', hour: 0, tip: 'Skip to midnight' },
];

interface DateControlProps {
  worldId: string;
  worldName: string;
  campaignId: string;
  cal: WorldCalendar;
  /** Null while the campaign's table state loads. */
  state: TableState | null;
}

/** The world's date in the Play header (Plan 12 S10, preview "At the table"): "‹ 14 Highsun 1492 ›",
 * the time and period, the +10m / +1h / +8h steps and a subtitle ("Late summer · day 3 of the
 * journey"). ‹ › move one day keeping the time of day; while a journey runs, › is the journey's
 * next day (the party walks on). The date opens a popover to set the date and time, see the moons
 * and edit the world's calendar. All writes go through useTableTopStore (server-backed). */
export function DateControl({ worldId, worldName, campaignId, cal, state }: DateControlProps) {
  const setMinute = useTableTopStore((s) => s.setMinute);
  const advanceMinutes = useTableTopStore((s) => s.advanceMinutes);
  const advanceDays = useTableTopStore((s) => s.advanceDays);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);

  if (!state) {
    return (
      <Button size="small" color="inherit" disabled data-testid="table-date" sx={{ ...barButtonSx, fontWeight: 700 }}>
        Loading the date…
      </Button>
    );
  }

  const today = dayOfMinute(state.minute);
  const { time, period } = timeOfMinute(state.minute);
  const dateText = formatDate(cal, today);
  const subtitle = dateBarSubtitle(cal, state);
  const date = dateOf(cal, today);
  const journey = !!state.journey;
  const setDate = (next: { year?: number; month?: number; day?: number }) => {
    const abs = dayOf(cal, { year: next.year ?? date.year, month: next.month ?? date.month, day: next.day ?? date.day });
    setMinute(campaignId, withDay(state.minute, abs));
  };

  return (
    <>
      <Stack
        direction="row"
        sx={{ alignItems: 'center', gap: '2px', bgcolor: 'action.hover', borderRadius: su(9) + 'px', p: '2px', flexShrink: 0 }}
      >
        <Tooltip title="Back one day (same time)">
          <IconButton size="small" aria-label="Previous day" data-testid="table-date-prev" onClick={() => advanceDays(campaignId, -1)} sx={{ p: 0.25, borderRadius: su(7) + 'px' }}>
            <ChevronLeftIcon sx={{ fontSize: su(18) }} />
          </IconButton>
        </Tooltip>
        <Tooltip title="The world's date - click to set it, see the moons or edit the calendar">
          <Button
            size="small"
            color="inherit"
            data-testid="table-date"
            onClick={(e) => setAnchor(e.currentTarget)}
            sx={{ ...barButtonSx, px: 1, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
          >
            {dateText}
          </Button>
        </Tooltip>
        <Tooltip title={journey ? "The journey's next day (the party travels on)" : 'Forward one day (same time)'}>
          <IconButton size="small" aria-label="Next day" data-testid="table-date-next" onClick={() => advanceDays(campaignId, 1)} sx={{ p: 0.25, borderRadius: su(7) + 'px' }}>
            <ChevronRightIcon sx={{ fontSize: su(18) }} />
          </IconButton>
        </Tooltip>
      </Stack>
      <Tooltip title="In-game time - click for more">
        <Button
          size="small"
          color="inherit"
          data-testid="table-time"
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{ ...barButtonSx, fontVariantNumeric: 'tabular-nums' }}
        >
          {time} · {period}
        </Button>
      </Tooltip>
      {STEPS.map((step) => (
        <Tooltip key={step.label} title={step.tip}>
          <Button size="small" color="inherit" onClick={() => advanceMinutes(campaignId, step.minutes)} sx={{ ...barButtonSx, color: 'text.secondary' }}>
            {step.label}
          </Button>
        </Tooltip>
      ))}
      <Typography component="span" data-testid="table-date-subtitle" sx={{ fontSize: su(12), color: 'text.secondary', whiteSpace: 'nowrap', px: 0.5 }}>
        {subtitle}
      </Typography>

      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      >
        <Box sx={{ width: su(360), maxWidth: '90vw', p: 2 }} data-testid="table-date-popover">
          <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
            {formatDate(cal, today, { weekday: true })}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {subtitle}
          </Typography>

          <Box component="span" sx={popoverLabelSx}>
            Set the date
          </Box>
          <Stack direction="row" sx={{ gap: 1, mb: 2, pt: 1 }}>
            <TextField
              select
              size="small"
              label="Day"
              value={date.day}
              onChange={(e) => setDate({ day: Number(e.target.value) })}
              sx={{ width: su(76) }}
              slotProps={{ htmlInput: { 'data-testid': 'table-date-day' } }}
            >
              {Array.from({ length: cal.months[date.month].days }, (_, i) => (
                <MenuItem key={i + 1} value={i + 1}>
                  {i + 1}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              size="small"
              label="Month"
              value={date.month}
              onChange={(e) => setDate({ month: Number(e.target.value) })}
              sx={{ flex: 1, minWidth: 0 }}
            >
              {cal.months.map((m, i) => (
                <MenuItem key={i} value={i}>
                  {m.name}
                </MenuItem>
              ))}
            </TextField>
            <YearField year={date.year} era={cal.era} onCommit={(year) => setDate({ year })} />
          </Stack>

          <Box component="span" sx={popoverLabelSx}>
            Time · {time} · {period}
          </Box>
          <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mb: 2 }}>
            <Button size="small" variant="outlined" color="inherit" onClick={() => advanceMinutes(campaignId, -60)} sx={barButtonSx}>
              −1h
            </Button>
            {STEPS.map((step) => (
              <Button key={step.label} size="small" variant="outlined" color="inherit" onClick={() => advanceMinutes(campaignId, step.minutes)} sx={barButtonSx}>
                {step.label}
              </Button>
            ))}
            {SKIPS.map((skip) => (
              <Tooltip key={skip.label} title={skip.tip}>
                <Button size="small" variant="outlined" color="inherit" onClick={() => setMinute(campaignId, nextHour(state.minute, skip.hour))} sx={barButtonSx}>
                  {skip.label}
                </Button>
              </Tooltip>
            ))}
          </Stack>

          {cal.moons.length > 0 && (
            <>
              <Box component="span" sx={popoverLabelSx}>
                {cal.moons.length === 1 ? 'Moon' : 'Moons'}
              </Box>
              <Stack sx={{ gap: 0.5, mb: 2 }} data-testid="table-moons">
                {cal.moons.map((moon, i) => {
                  const info = moonPhase(moon, today);
                  return (
                    <Stack key={i} direction="row" sx={{ alignItems: 'center', gap: 1 }}>
                      <MoonGlyph info={info} colour={moon.colour} />
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {moon.name}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {info.name}
                      </Typography>
                    </Stack>
                  );
                })}
              </Stack>
            </>
          )}

          <Divider sx={{ mb: 1 }} />
          <Button
            size="small"
            color="inherit"
            startIcon={<EventNoteOutlinedIcon sx={{ fontSize: su(16) }} />}
            data-testid="calendar-open"
            onClick={() => {
              setAnchor(null);
              setCalendarOpen(true);
            }}
            sx={barButtonSx}
          >
            Calendar…
          </Button>
        </Box>
      </Popover>
      {calendarOpen && <CalendarDialog worldId={worldId} worldName={worldName} calendar={cal} onClose={() => setCalendarOpen(false)} />}
    </>
  );
}

/** The year as a number field that commits on blur / Enter (typing "14" on the way to "1492"
 * must not jump the campaign 1478 years back). */
function YearField({ year, era, onCommit }: { year: number; era: string; onCommit: (year: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const n = Number(text);
    if (text.trim() !== '' && Number.isFinite(n) && Math.round(n) !== year) onCommit(Math.round(n));
    setText(null);
  };
  return (
    <TextField
      size="small"
      label={era ? `Year (${era})` : 'Year'}
      type="number"
      value={text ?? String(year)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
      sx={{ width: su(96) }}
      slotProps={{ htmlInput: { 'data-testid': 'table-date-year' } }}
    />
  );
}
