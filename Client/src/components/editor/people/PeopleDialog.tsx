/** Map menu › World › People and kingdoms… (Plan 12 S6, NM7). The people stage's settings in one
 * purpose-built dialog: six controls at rest (Kingdoms, Provinces, Settlements, Cultures, Landmarks
 * + their tier), everything else under More ▸. "Settle the world" re-makes every part; "Only…"
 * re-makes one, leaving the rest. Plan 12 S7 adds a closed-by-default "Trade, faiths and monsters"
 * group (trade routes, religions, lairs, ruins, heraldry; its values in one line while closed) -
 * it and More ▸ are never open together. Either way it is ONE undo step (`settleWorld`), and the
 * WorldgenProgressCard shows the run - the dialog closes as it starts.
 *
 * The dialog only gathers settings; the caller (EditorMapMenu) runs the job, so closing the dialog
 * never orphans a run. */
import { useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import ButtonGroup from '@mui/material/ButtonGroup';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import ListItemText from '@mui/material/ListItemText';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CasinoIcon from '@mui/icons-material/Casino';
import type { Editor } from '../../../editor/core/Editor';
import { resolvePeopleArea } from '../../../editor/core/automation/peopleCommands';
import { randomSeed } from '../../../editor/core/procgen/landmass';
import { peopleKmPerPx, peopleRecordOf } from '../../../editor/core/worldgen/applyPeople';
import { normalizeWorldgen } from '../../../editor/core/worldgen/record';
import { peopleSummaryText } from '../../../editor/core/worldgen/people/record';
import { normalizePeopleSettings, PEOPLE_LIMITS, tierForScale } from '../../../editor/core/worldgen/people/settings';
import type { LandmarkTier, PeopleSettings } from '../../../editor/core/worldgen/people/types';
import { su } from '../../../theme/uiScale';
import { SettingsGroup, SliderRow, StepperRow } from '../newmap/SettingsGroup';
import { KingdomsRow } from './PeopleFields';
import { PEOPLE_ONLY, TIER_HINTS, TIER_NAMES, densityDisplay, landmarksDisplay, peopleBlocker, settlementsDisplay, societySummary, type PeopleOnly, type PeopleRun } from './peopleUi';

function hasSelectionArea(editor: Editor): boolean {
  try {
    return !!resolvePeopleArea(editor, 'selection');
  } catch {
    return false;
  }
}

export function PeopleDialog({ editor, onClose, onRun }: { editor: Editor; onClose: () => void; onRun: (run: PeopleRun) => void }) {
  const record = peopleRecordOf(editor);
  const world = normalizeWorldgen(editor.doc.worldgen);
  const blocker = peopleBlocker(editor);
  const kmPerPx = peopleKmPerPx(editor);
  const widthKm = kmPerPx ? kmPerPx * editor.doc.canvas.width : null;
  const selectionOk = useMemo(() => hasSelectionArea(editor), [editor]);

  const [s, setS] = useState<PeopleSettings>(() =>
    record
      ? { ...record.settings }
      : normalizePeopleSettings({ seed: world?.settings.seed ?? randomSeed(), landmarkTier: tierForScale(widthKm) }),
  );
  // one open group at a time: More ▸ or "Trade, faiths and monsters" (closed by default)
  const [open, setOpen] = useState<'more' | 'society' | null>(null);
  const more = open === 'more';
  const setMore = (f: (v: boolean) => boolean) => setOpen((o) => (f(o === 'more') ? 'more' : o === 'more' ? null : o));
  const [area, setArea] = useState<'whole' | 'selection'>('whole');
  const [onlyAnchor, setOnlyAnchor] = useState<HTMLElement | null>(null);
  const set = (patch: Partial<PeopleSettings>) => setS((v) => ({ ...v, ...patch }));

  const run = (only: PeopleOnly | null) => {
    setOnlyAnchor(null);
    let poly: number[] | null = null;
    if (area === 'selection' && selectionOk) {
      try {
        poly = resolvePeopleArea(editor, 'selection');
      } catch {
        poly = null;
      }
    }
    onRun({ settings: s, parts: only ? only.parts : null, area: poly, label: only?.label });
  };

  const sw = (key: 'roads' | 'seaLanes' | 'strongholds' | 'labels' | 'factions' | 'trade' | 'heraldry', label: string, testId: string, hint?: string) => (
    <FormControlLabel
      sx={{ ml: 0, mr: 0, justifyContent: 'space-between' }}
      labelPlacement="start"
      control={<Switch size="small" checked={s[key]} onChange={(_, v) => set({ [key]: v } as Partial<PeopleSettings>)} slotProps={{ input: { 'data-testid': testId } as Record<string, unknown> }} />}
      label={
        <Typography variant="body2">
          {label}
          {hint && (
            <Typography component="span" variant="caption" color="text.secondary">
              {' '}
              - {hint}
            </Typography>
          )}
        </Typography>
      }
    />
  );

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth data-testid="people-dialog" slotProps={{ paper: { sx: { borderRadius: 2 } } }}>
      <DialogTitle sx={{ pb: 0.5 }}>
        People and kingdoms
        <Typography variant="body2" color="text.secondary">
          Towns where the land favours them, roads between them, kingdoms on ridges and rivers.
        </Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Stack spacing={1.5}>
          {blocker ? (
            <Alert severity="info" variant="outlined" data-testid="people-blocked">
              {blocker}
            </Alert>
          ) : (
            <>
              {record && (
                <Box data-testid="people-summary" sx={{ px: 1.25, py: 1, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider' }}>
                  <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                    Settled now
                  </Typography>
                  <Typography variant="body2">{peopleSummaryText(record)}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    Running again replaces what was generated; your own pins, roads and borders stay.
                  </Typography>
                </Box>
              )}
              {!world?.climate && (
                <Typography variant="caption" color="text.secondary" data-testid="people-hint">
                  Climate is guessed from latitude and height - generate a world for richer results.
                </Typography>
              )}
            </>
          )}

          <Box sx={{ opacity: blocker ? 0.5 : 1, pointerEvents: blocker ? 'none' : undefined }}>
            <Stack spacing={1.5}>
              <Box data-testid="people-kingdoms">
                <KingdomsRow value={s.kingdoms} onChange={(v) => set({ kingdoms: v })} testId="people-kingdoms" start={record?.kingdoms.length || 5} />
              </Box>
              <Box data-testid="people-provinces">
                <StepperRow label="Provinces" value={s.provinces} min={PEOPLE_LIMITS.provinces[0]} max={PEOPLE_LIMITS.provinces[1]} onChange={(v) => set({ provinces: v })} testId="people-provinces" unit={(v) => (v === 0 ? 'None' : `${v} per kingdom`)} />
              </Box>
              <SliderRow label="Settlements" value={s.settlements} display={settlementsDisplay(s.settlements)} min={0} max={2} step={0.1} ends={['Sparse', 'Dense']} onChange={(v) => set({ settlements: v })} testId="people-settlements" />
              <Box data-testid="people-cultures">
                <StepperRow label="Cultures" value={s.cultures} min={PEOPLE_LIMITS.cultures[0]} max={PEOPLE_LIMITS.cultures[1]} onChange={(v) => set({ cultures: v })} testId="people-cultures" unit={(v) => `${v} ${v === 1 ? 'language' : 'languages'}`} />
                <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
                  Few languages per world - neighbours share one and its names.
                </Typography>
              </Box>
              <Stack direction="row" sx={{ gap: 1.5, alignItems: 'flex-end' }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <SliderRow label="Landmarks" value={s.landmarks} display={landmarksDisplay(s.landmarks, widthKm !== null)} min={0} max={20} onChange={(v) => set({ landmarks: v })} testId="people-landmarks" />
                </Box>
                <TextField
                  select
                  size="small"
                  label="Show from"
                  value={s.landmarkTier}
                  onChange={(e) => set({ landmarkTier: Number(e.target.value) as LandmarkTier })}
                  disabled={s.landmarks <= 0}
                  sx={{ width: su(150), flexShrink: 0 }}
                  slotProps={{ htmlInput: { 'data-testid': 'people-landmark-tier' }, select: { renderValue: (v) => TIER_NAMES[v as LandmarkTier] } }}
                >
                  {([1, 2, 3, 4, 5] as LandmarkTier[]).map((t) => (
                    <MenuItem key={t} value={t} dense>
                      <ListItemText primary={`Tier ${t} · ${TIER_NAMES[t]}`} secondary={TIER_HINTS[t]} />
                    </MenuItem>
                  ))}
                </TextField>
              </Stack>

              {/* Plan 12 S7: economy, faiths, heraldry, monsters - closed by default, its values in one line */}
              <Box data-testid="people-group-society" sx={{ mx: -2, borderTop: 1, borderColor: 'divider' }}>
                <SettingsGroup id="people-society" title="Trade, faiths and monsters" summary={societySummary(s)} open={open === 'society'} onToggle={() => setOpen((o) => (o === 'society' ? null : 'society'))}>
                  {sw('trade', 'Trade routes', 'people-trade', 'exports, imports, routes')}
                  <SliderRow label="Religions" value={s.religions} display={s.religions <= 0 ? 'None' : `${s.religions} ${s.religions === 1 ? 'faith' : 'faiths'}`} min={0} max={6} onChange={(v) => set({ religions: v })} testId="people-religions" />
                  <SliderRow label="Monster lairs" value={s.lairs} display={densityDisplay(s.lairs)} min={0} max={3} step={0.25} onChange={(v) => set({ lairs: v })} testId="people-lairs" />
                  <SliderRow label="Ruins" value={s.ruins} display={densityDisplay(s.ruins)} min={0} max={3} step={0.25} onChange={(v) => set({ ruins: v })} testId="people-ruins" />
                  {sw('heraldry', 'Heraldry', 'people-heraldry', 'arms for kingdoms and towns')}
                </SettingsGroup>
              </Box>

              <ButtonBase onClick={() => setMore((v) => !v)} sx={{ alignSelf: 'flex-start', borderRadius: 1, px: 0.5, color: 'text.secondary', typography: 'caption' }} data-testid="people-more" aria-expanded={more}>
                {more ? 'Less ▾' : 'More ▸'}
              </ButtonBase>
              {more && (
                <Stack spacing={0.75} data-testid="people-more-panel">
                  {sw('roads', 'Roads', 'people-roads', 'between the towns')}
                  {sw('seaLanes', 'Sea lanes', 'people-sea-lanes', 'between ports')}
                  {sw('strongholds', 'Strongholds', 'people-strongholds', 'castles and tolls at chokepoints')}
                  {sw('labels', 'Labels placed for you', 'people-labels')}
                  <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                    <Typography variant="body2">Borders follow</Typography>
                    <Stack direction="row" sx={{ gap: 0.5 }}>
                      <ToggleButton size="small" color="primary" value="ridges" selected={s.followRidges} onChange={() => set({ followRidges: !s.followRidges })} data-testid="people-follow-ridges" sx={{ textTransform: 'none', py: 0, px: 1.25 }}>
                        Ridges
                      </ToggleButton>
                      <ToggleButton size="small" color="primary" value="rivers" selected={s.followRivers} onChange={() => set({ followRivers: !s.followRivers })} data-testid="people-follow-rivers" sx={{ textTransform: 'none', py: 0, px: 1.25 }}>
                        Rivers
                      </ToggleButton>
                    </Stack>
                  </Stack>
                  {sw('factions', 'Create factions for kingdoms', 'people-factions', 'marked generated')}
                  <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                    <Typography variant="body2">Area</Typography>
                    <ToggleButtonGroup size="small" exclusive value={area} onChange={(_, v: 'whole' | 'selection' | null) => v && setArea(v)} aria-label="Area">
                      <ToggleButton value="whole" data-testid="people-area-whole" sx={{ textTransform: 'none', py: 0, px: 1.25 }}>
                        Whole map
                      </ToggleButton>
                      <Tooltip title={selectionOk ? 'Only inside the lasso, the selected territory or the selected stamps' : 'Select a territory or lasso an area first'}>
                        <span>
                          <ToggleButton value="selection" disabled={!selectionOk} data-testid="people-area-selection" sx={{ textTransform: 'none', py: 0, px: 1.25 }}>
                            Selection
                          </ToggleButton>
                        </span>
                      </Tooltip>
                    </ToggleButtonGroup>
                  </Stack>
                  <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                    <Typography variant="body2">Seed</Typography>
                    <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
                      <TextField
                        size="small"
                        value={String(s.seed >>> 0)}
                        onChange={(e) => {
                          const n = Number(e.target.value.replace(/\D/g, ''));
                          if (Number.isFinite(n)) set({ seed: n % 2147483648 });
                        }}
                        sx={{ width: su(120), '& .MuiInputBase-input': { py: 0.5 } }}
                        slotProps={{ htmlInput: { 'data-testid': 'people-seed', inputMode: 'numeric', 'aria-label': 'Seed' } }}
                      />
                      <Tooltip title="A different seed - new towns, borders and names">
                        <IconButton size="small" onClick={() => set({ seed: randomSeed() })} data-testid="people-seed-reroll" aria-label="Re-roll the seed">
                          <CasinoIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  </Stack>
                </Stack>
              )}
            </Stack>
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>Cancel</Button>
        <ButtonGroup variant="contained" disabled={!!blocker}>
          <Button onClick={() => run(null)} data-testid="people-settle">
            Settle the world
          </Button>
          <Button size="small" aria-label="Re-make only one part" aria-haspopup="menu" onClick={(e) => setOnlyAnchor(e.currentTarget)} data-testid="people-only" sx={{ px: 0.5, minWidth: 0 }}>
            <ArrowDropDownIcon />
          </Button>
        </ButtonGroup>
        <Menu anchorEl={onlyAnchor} open={!!onlyAnchor} onClose={() => setOnlyAnchor(null)} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
          <ListSubheader sx={{ lineHeight: 2.2, bgcolor: 'transparent' }}>Only re-make…</ListSubheader>
          {PEOPLE_ONLY.map((o) => (
            <MenuItem key={o.id} dense onClick={() => run(o)} data-testid={`people-only-${o.id}`}>
              <ListItemText primary={o.title} secondary={o.hint} />
            </MenuItem>
          ))}
        </Menu>
      </DialogActions>
    </Dialog>
  );
}
