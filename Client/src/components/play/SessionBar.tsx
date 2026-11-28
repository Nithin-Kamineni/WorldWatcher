import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Popover from '@mui/material/Popover';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Divider from '@mui/material/Divider';
import ScheduleIcon from '@mui/icons-material/Schedule';
import CloudOutlinedIcon from '@mui/icons-material/CloudOutlined';
import TimerOutlinedIcon from '@mui/icons-material/TimerOutlined';
import HistoryEduOutlinedIcon from '@mui/icons-material/HistoryEduOutlined';
import EditNoteIcon from '@mui/icons-material/EditNote';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import { ChatComposer } from '../notes/ChatComposer';
import { EntityRefPreview } from '../notes/EntityRefPreview';
import { toEditorHtml } from '../world/richtext/bbcodeMigration';
import { useNoteStore } from '../../store/useNoteStore';
import { usePlaySessionStore, getSessionBarRecord } from '../../store/usePlaySessionStore';
import { isQuickNoteHotkey } from '../../utils/hotkeys';
import {
  TIMER_PRESETS_MINUTES,
  formatClock,
  formatRemaining,
  nextTimeOfDay,
  previousSessionNote,
  rollWeather,
  DEFAULT_CLOCK_MINUTES,
} from './sessionClock';
import { thinScrollbarSx } from '../../theme/scrollbarSx';
import type { Note } from '../../types/note';
import { su } from '../../theme/uiScale';

interface SessionBarProps {
  worldId: string;
  campaignId: string;
  sessionNote: Note;
  /** Session + Narrative notes - where the recap finds last session's note. */
  switchableNotes: Note[];
}

/** Compact text button for the bar - one size, one look, so the row reads as one strip. */
const barButtonSx = { minWidth: 0, px: 0.75, py: 0, height: su(26), fontSize: su(12.5), textTransform: 'none', whiteSpace: 'nowrap' } as const;

/** The timer chip. Its own component so the once-a-second tick re-renders this button and
 * nothing else on the Play page (every store write re-renders a page - CLAUDE.md). */
function TimerControl({ campaignId }: { campaignId: string }) {
  const byCampaignId = usePlaySessionStore((s) => s.byCampaignId);
  const startTimer = usePlaySessionStore((s) => s.startTimer);
  const stopTimer = usePlaySessionStore((s) => s.stopTimer);
  const { timerEndsAt, timerMinutes } = getSessionBarRecord(byCampaignId, campaignId);
  const [now, setNow] = useState(() => Date.now());
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (timerEndsAt === null) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [timerEndsAt]);

  const remaining = timerEndsAt === null ? null : timerEndsAt - now;
  const done = remaining !== null && remaining <= 0;
  const label = remaining === null ? `Timer ${timerMinutes}m` : done ? "Time's up" : formatRemaining(remaining);
  const tooltip = remaining === null ? `Start a ${timerMinutes}-minute timer` : done ? 'Clear the timer' : 'Stop the timer';

  return (
    <Stack direction="row" sx={{ alignItems: 'center' }}>
      <Tooltip title={tooltip}>
        <Button
          size="small"
          color={done ? 'warning' : remaining !== null ? 'primary' : 'inherit'}
          variant={done ? 'contained' : 'text'}
          startIcon={<TimerOutlinedIcon sx={{ fontSize: su(16) }} />}
          onClick={() => (remaining === null ? startTimer(campaignId) : stopTimer(campaignId))}
          sx={{ ...barButtonSx, fontVariantNumeric: 'tabular-nums' }}
        >
          {label}
        </Button>
      </Tooltip>
      <Tooltip title="Timer length">
        <IconButton size="small" aria-label="Timer length" onClick={(e) => setMenuAnchor(e.currentTarget)} sx={{ p: 0.25 }}>
          <ArrowDropDownIcon sx={{ fontSize: su(18) }} />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
        {TIMER_PRESETS_MINUTES.map((m) => (
          <MenuItem
            key={m}
            selected={m === timerMinutes}
            onClick={() => {
              startTimer(campaignId, m);
              setMenuAnchor(null);
            }}
          >
            Start {m} minute{m === 1 ? '' : 's'}
          </MenuItem>
        ))}
      </Menu>
    </Stack>
  );
}

/** The session bar along the top of the Play workspace (report.md section 3: advancing time,
 * weather, a recap and timers did not exist). One click each:
 *  - the in-game clock, +10 min / +1 h / +8 h (the menu on the clock skips to dawn/dusk);
 *  - weather, re-rolled on the DMG's d20 table;
 *  - a real-time timer that one click starts at its last length;
 *  - Recap: last session's note, read in place;
 *  - Quick note (Ctrl+.): a line appended to the running session note without leaving Play.
 * State is per campaign in usePlaySessionStore. */
export function SessionBar({ worldId, campaignId, sessionNote, switchableNotes }: SessionBarProps) {
  const byCampaignId = usePlaySessionStore((s) => s.byCampaignId);
  const advance = usePlaySessionStore((s) => s.advance);
  const setClock = usePlaySessionStore((s) => s.setClock);
  const setWeather = usePlaySessionStore((s) => s.setWeather);
  const updateNote = useNoteStore((s) => s.updateNote);
  const record = getSessionBarRecord(byCampaignId, campaignId);
  const clock = formatClock(record.clockMinutes);

  const [clockMenu, setClockMenu] = useState<HTMLElement | null>(null);
  const [recapAnchor, setRecapAnchor] = useState<HTMLElement | null>(null);
  const [noteAnchor, setNoteAnchor] = useState<HTMLElement | null>(null);
  const [noteButton, setNoteButton] = useState<HTMLElement | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  const recapNote = previousSessionNote(switchableNotes, sessionNote);

  // Ctrl+. from anywhere on the Play page - including mid-sentence in another field, since a
  // chord can never be text - opens the quick note with focus in it.
  useEffect(() => {
    if (!noteButton) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isQuickNoteHotkey(e)) return;
      e.preventDefault();
      setNoteAnchor(noteButton);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [noteButton]);

  useEffect(() => {
    if (!savedFlash) return;
    const id = window.setTimeout(() => setSavedFlash(false), 1500);
    return () => window.clearTimeout(id);
  }, [savedFlash]);

  /** Appends the line to the session note's body. A legacy BBCode body is converted first,
   * exactly as Quick edit does, so the append never mixes two formats in one body. */
  const appendToSessionNote = (html: string) => {
    const current = useNoteStore.getState().notes.find((n) => n.id === sessionNote.id) ?? sessionNote;
    updateNote(sessionNote.id, { body: `${toEditorHtml(current.body)}${html}` });
    setNoteAnchor(null);
    setSavedFlash(true);
  };

  return (
    <Stack
      direction="row"
      sx={{
        alignItems: 'center',
        gap: 0.5,
        px: 1,
        minHeight: su(34),
        borderBottom: 1,
        borderColor: 'divider',
        overflowX: 'auto',
        flexShrink: 0,
        ...thinScrollbarSx,
      }}
    >
      {/* ---- clock ---- */}
      <Tooltip title="In-game time - click for more">
        <Button
          size="small"
          color="inherit"
          startIcon={<ScheduleIcon sx={{ fontSize: su(16) }} />}
          onClick={(e) => setClockMenu(e.currentTarget)}
          sx={{ ...barButtonSx, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}
        >
          Day {clock.day} · {clock.time} · {clock.period}
        </Button>
      </Tooltip>
      {[
        { label: '+10m', minutes: 10, tip: 'Advance 10 minutes (a short scene)' },
        { label: '+1h', minutes: 60, tip: 'Advance 1 hour (a short rest)' },
        { label: '+8h', minutes: 480, tip: 'Advance 8 hours (a long rest)' },
      ].map((step) => (
        <Tooltip key={step.label} title={step.tip}>
          <Button size="small" color="inherit" onClick={() => advance(campaignId, step.minutes)} sx={{ ...barButtonSx, color: 'text.secondary' }}>
            {step.label}
          </Button>
        </Tooltip>
      ))}
      <Menu anchorEl={clockMenu} open={!!clockMenu} onClose={() => setClockMenu(null)}>
        {[
          { label: 'Skip to dawn (06:00)', hour: 6 },
          { label: 'Skip to midday (12:00)', hour: 12 },
          { label: 'Skip to dusk (19:00)', hour: 19 },
          { label: 'Skip to midnight', hour: 0 },
        ].map((item) => (
          <MenuItem
            key={item.label}
            onClick={() => {
              setClock(campaignId, nextTimeOfDay(record.clockMinutes, item.hour));
              setClockMenu(null);
            }}
          >
            {item.label}
          </MenuItem>
        ))}
        <MenuItem onClick={() => { advance(campaignId, -60); setClockMenu(null); }}>Back 1 hour</MenuItem>
        <Divider />
        <MenuItem onClick={() => { setClock(campaignId, DEFAULT_CLOCK_MINUTES); setClockMenu(null); }}>Reset to day 1, 08:00</MenuItem>
      </Menu>

      <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />

      {/* ---- weather ---- */}
      <Tooltip title="Roll new weather (DMG d20 table: temperature, wind, precipitation)">
        <Button
          size="small"
          color="inherit"
          startIcon={<CloudOutlinedIcon sx={{ fontSize: su(16) }} />}
          onClick={() => setWeather(campaignId, rollWeather())}
          sx={barButtonSx}
        >
          {record.weather ?? 'Roll weather'}
        </Button>
      </Tooltip>

      <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
      <TimerControl campaignId={campaignId} />

      <Box sx={{ flexGrow: 1 }} />

      {/* ---- recap ---- */}
      <Tooltip title={recapNote ? `Recap: ${recapNote.name}` : 'No earlier session note to recap'}>
        <span>
          <Button
            size="small"
            color="inherit"
            disabled={!recapNote}
            startIcon={<HistoryEduOutlinedIcon sx={{ fontSize: su(16) }} />}
            onClick={(e) => setRecapAnchor(e.currentTarget)}
            sx={barButtonSx}
          >
            Recap
          </Button>
        </span>
      </Tooltip>
      <Popover
        open={!!recapAnchor && !!recapNote}
        anchorEl={recapAnchor}
        onClose={() => setRecapAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        {recapNote && (
          <Box sx={{ width: su(460), maxWidth: '90vw', maxHeight: '60vh', overflowY: 'auto', p: 2, ...thinScrollbarSx }}>
            <Typography variant="overline" color="text.secondary">
              Last session
            </Typography>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
              {recapNote.name}
            </Typography>
            {recapNote.body ? (
              <EntityRefPreview body={recapNote.body} worldId={worldId} campaignId={campaignId} noteName={recapNote.name} sx={{ lineHeight: 1.6 }} />
            ) : (
              <Typography variant="body2" color="text.secondary">
                That note is empty.
              </Typography>
            )}
          </Box>
        )}
      </Popover>

      {/* ---- quick note ---- */}
      <Tooltip title={`Append a line to "${sessionNote.name}" (Ctrl+.)`}>
        <Button
          ref={setNoteButton}
          size="small"
          color={savedFlash ? 'success' : 'inherit'}
          startIcon={<EditNoteIcon sx={{ fontSize: su(16) }} />}
          onClick={(e) => setNoteAnchor(e.currentTarget)}
          aria-keyshortcuts="Control+."
          sx={barButtonSx}
        >
          {savedFlash ? 'Noted' : 'Quick note'}
        </Button>
      </Tooltip>
      <Popover
        open={!!noteAnchor}
        anchorEl={noteAnchor}
        onClose={() => setNoteAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <Box sx={{ width: su(420), maxWidth: '90vw', p: 1.5 }}>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.75 }}>
            Appends to <strong>{sessionNote.name}</strong> · Enter saves · Esc closes
          </Typography>
          <ChatComposer
            worldId={worldId}
            campaignId={campaignId}
            compact
            autoFocus
            placeholder='Add to the session note… "@" to mention'
            onSubmit={appendToSessionNote}
          />
        </Box>
      </Popover>
    </Stack>
  );
}
