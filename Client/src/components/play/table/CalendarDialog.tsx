import { useMemo, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Accordion from '@mui/material/Accordion';
import AccordionSummary from '@mui/material/AccordionSummary';
import AccordionDetails from '@mui/material/AccordionDetails';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import type { WorldCalendar } from '../../../types/tableTop';
import { CALENDAR_PRESETS, normalizeCalendar, yearLength } from '../../../utils/worldCalendar';
import { useTableTopStore } from '../../../store/useTableTopStore';
import { thinScrollbarSx } from '../../../theme/scrollbarSx';
import { su } from '../../../theme/uiScale';
import { parseWeekdays } from './dateBar';

type Section = 'preset' | 'months' | 'week' | 'years' | 'moons';

interface CalendarDialogProps {
  worldId: string;
  worldName: string;
  calendar: WorldCalendar;
  onClose: () => void;
}

const cloneCal = (c: WorldCalendar): WorldCalendar => ({ ...c, months: c.months.map((m) => ({ ...m })), weekdays: [...c.weekdays], moons: c.moons.map((m) => ({ ...m })) });

/** Does the draft equal a preset (so the Preset section can name it)? */
function presetOf(cal: WorldCalendar): string | null {
  const key = (c: WorldCalendar) => JSON.stringify([c.months, c.weekdays, c.moons.map((m) => [m.name, m.cycleDays])]);
  const k = key(cal);
  return CALENDAR_PRESETS.find((p) => key(p.calendar) === k)?.label ?? null;
}

/** The world's calendar (Plan 12 S10): preset, months, week, era and years, moons. Calm: one
 * section open at a time, each closed one shows its values. Edits a draft; Save writes it through
 * useTableTopStore.setCalendar (world-level, every campaign of the world reads it). */
export function CalendarDialog({ worldId, worldName, calendar, onClose }: CalendarDialogProps) {
  const setCalendar = useTableTopStore((s) => s.setCalendar);
  const [draft, setDraft] = useState<WorldCalendar>(() => cloneCal(calendar));
  const [open, setOpen] = useState<Section | null>('preset');
  const [weekText, setWeekText] = useState(() => calendar.weekdays.join(', '));
  const presetLabel = useMemo(() => presetOf(draft), [draft]);
  const patch = (p: Partial<WorldCalendar>) => setDraft((d) => ({ ...d, ...p }));

  const save = () => {
    setCalendar(worldId, normalizeCalendar({ ...draft, weekdays: parseWeekdays(weekText) }));
    onClose();
  };

  const section = (id: Section, title: string, summary: string, body: ReactNode) => (
    <Accordion
      disableGutters
      elevation={0}
      expanded={open === id}
      onChange={(_, ex) => setOpen(ex ? id : null)}
      data-testid={`calendar-section-${id}`}
      sx={{ bgcolor: 'transparent', '&::before': { display: 'none' }, borderBottom: 1, borderColor: 'divider' }}
    >
      <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0.5, minHeight: su(44) }}>
        <Stack sx={{ minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {title}
          </Typography>
          {open !== id && (
            <Typography variant="caption" color="text.secondary" noWrap>
              {summary}
            </Typography>
          )}
        </Stack>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 0.5, pt: 0, pb: 2 }}>{body}</AccordionDetails>
    </Accordion>
  );

  const len = yearLength(draft);
  const weekdays = parseWeekdays(weekText);

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth slotProps={{ paper: { 'data-testid': 'calendar-dialog' } as object }}>
      <DialogTitle sx={{ pb: 0.5 }}>Calendar</DialogTitle>
      <DialogContent sx={{ ...thinScrollbarSx }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Shared by every campaign in {worldName || 'this world'}.
        </Typography>

        {section(
          'preset',
          'Start from',
          presetLabel ?? 'Custom',
          <Stack sx={{ gap: 1 }}>
            {CALENDAR_PRESETS.map((p) => (
              <Button
                key={p.id}
                variant={presetLabel === p.label ? 'contained' : 'outlined'}
                color={presetLabel === p.label ? 'primary' : 'inherit'}
                onClick={() => {
                  const c = cloneCal(p.calendar);
                  setDraft({ ...c, era: draft.era, epochYear: draft.epochYear });
                  setWeekText(c.weekdays.join(', '));
                }}
                sx={{ justifyContent: 'flex-start', textAlign: 'left', textTransform: 'none', flexDirection: 'column', alignItems: 'flex-start' }}
              >
                <span style={{ fontWeight: 600 }}>{p.label}</span>
                <Typography variant="caption" sx={{ color: 'inherit', opacity: 0.8 }}>
                  {p.description}
                </Typography>
              </Button>
            ))}
          </Stack>,
        )}

        {section(
          'months',
          'Months',
          `${draft.months.length} months · ${len} days a year`,
          <Stack sx={{ gap: 0.75 }}>
            <Box sx={{ maxHeight: su(320), overflowY: 'auto', pr: 0.5, pt: 0.75, ...thinScrollbarSx }}>
              <Stack sx={{ gap: 0.75 }}>
                {draft.months.map((m, i) => (
                  <Stack key={i} direction="row" sx={{ gap: 1, alignItems: 'center' }}>
                    <Typography variant="caption" color="text.secondary" sx={{ width: su(18), textAlign: 'right', flexShrink: 0 }}>
                      {i + 1}
                    </Typography>
                    <TextField
                      size="small"
                      label="Name"
                      value={m.name}
                      onChange={(e) => patch({ months: draft.months.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                      sx={{ flex: 1 }}
                    />
                    <TextField
                      size="small"
                      label="Days"
                      type="number"
                      value={m.days}
                      onChange={(e) => patch({ months: draft.months.map((x, j) => (j === i ? { ...x, days: Math.max(1, Math.min(400, Math.round(Number(e.target.value) || 1))) } : x)) })}
                      sx={{ width: su(84) }}
                    />
                    <Tooltip title="Remove this month">
                      <span>
                        <IconButton size="small" aria-label={`Remove ${m.name}`} disabled={draft.months.length <= 1} onClick={() => patch({ months: draft.months.filter((_, j) => j !== i) })}>
                          <CloseIcon sx={{ fontSize: su(16) }} />
                        </IconButton>
                      </span>
                    </Tooltip>
                  </Stack>
                ))}
              </Stack>
            </Box>
            <Box>
              <Button size="small" startIcon={<AddIcon />} disabled={draft.months.length >= 24} onClick={() => patch({ months: [...draft.months, { name: `Month ${draft.months.length + 1}`, days: 30 }] })}>
                Add a month
              </Button>
            </Box>
          </Stack>,
        )}

        {section(
          'week',
          'Week',
          weekdays.length ? `${weekdays.length} days: ${weekdays.join(', ')}` : 'No week',
          <Stack sx={{ gap: 0.5, pt: 0.75 }}>
            <TextField
              size="small"
              label="Weekdays, in order"
              placeholder="Firstday, Hearthday, Marketday…"
              value={weekText}
              onChange={(e) => setWeekText(e.target.value)}
              helperText="Separate with commas. Leave empty for no week."
              fullWidth
              multiline
              maxRows={3}
            />
          </Stack>,
        )}

        {section(
          'years',
          'Era and years',
          `${draft.era ? `Era "${draft.era}"` : 'No era'} · day 0 starts ${draft.epochYear}`,
          <Stack direction="row" sx={{ gap: 1, pt: 0.75 }}>
            <TextField
              size="small"
              label="Era suffix"
              placeholder="DR"
              value={draft.era}
              onChange={(e) => patch({ era: e.target.value.slice(0, 16) })}
              helperText={'"14 Highsun 1492 DR"'}
              sx={{ flex: 1 }}
            />
            <TextField
              size="small"
              label="Epoch year"
              type="number"
              value={draft.epochYear}
              onChange={(e) => patch({ epochYear: Math.round(Number(e.target.value) || 0) })}
              helperText="The calendar counts from this year"
              sx={{ flex: 1 }}
            />
          </Stack>,
        )}

        {section(
          'moons',
          'Moons',
          draft.moons.length ? draft.moons.map((m) => `${m.name} (${m.cycleDays} d)`).join(', ') : 'No moons',
          <Stack sx={{ gap: 0.75, pt: 0.75 }}>
            {draft.moons.map((m, i) => (
              <Stack key={i} direction="row" sx={{ gap: 1, alignItems: 'center' }}>
                <TextField
                  size="small"
                  label="Name"
                  value={m.name}
                  onChange={(e) => patch({ moons: draft.moons.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                  sx={{ flex: 1 }}
                />
                <TextField
                  size="small"
                  label="Cycle (days)"
                  type="number"
                  value={m.cycleDays}
                  onChange={(e) => patch({ moons: draft.moons.map((x, j) => (j === i ? { ...x, cycleDays: Math.max(1.1, Number(e.target.value) || 29.53) } : x)) })}
                  slotProps={{ htmlInput: { step: 0.01, min: 1.1 } }}
                  sx={{ width: su(120) }}
                />
                <Tooltip title="Remove this moon">
                  <IconButton size="small" aria-label={`Remove ${m.name}`} onClick={() => patch({ moons: draft.moons.filter((_, j) => j !== i) })}>
                    <CloseIcon sx={{ fontSize: su(16) }} />
                  </IconButton>
                </Tooltip>
              </Stack>
            ))}
            <Box>
              <Button
                size="small"
                startIcon={<AddIcon />}
                disabled={draft.moons.length >= 12}
                onClick={() => patch({ moons: [...draft.moons, { name: draft.moons.length ? `Moon ${draft.moons.length + 1}` : 'Moon', cycleDays: 29.53, fullAt: 14 }] })}
              >
                Add a moon
              </Button>
            </Box>
          </Stack>,
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="inherit">
          Cancel
        </Button>
        <Button onClick={save} variant="contained" data-testid="calendar-save">
          Save calendar
        </Button>
      </DialogActions>
    </Dialog>
  );
}
