/** Plan 12 S11 outputs: the handout map (F7) and the atlas book (F21) dialogs, both opened from
 * the output ▾ menu. Neither writes the document - they are output, like Export.
 *
 * Handout: live preview on the left (a 1024 px run, re-made a beat after a change), the six
 * choices that change the look at rest, title / coasts / pins / legend / seed behind "More".
 * Atlas book: six choices at rest, a progress bar while the server prints, then "Save PDF…". */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Collapse from '@mui/material/Collapse';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { Editor } from '../../editor/core/Editor';
import type { EditorScene } from '../../editor/render/EditorScene';
import { defaultHandoutSpec, hasUnexplored, HANDOUT_SIZES, renderHandout, saveHandout, type HandoutSpec } from '../../editor/io/handoutIo';
import { bookViewsAvailable, defaultBookSpec, makeAtlasBook, saveAtlasBook, type BookPaper, type BookProgress, type BookSpec } from '../../editor/io/atlasBookIo';
import type { ApiAtlasBook } from '../../api/resources/exportJobs';
import { su } from '../../theme/uiScale';
import { DISPLAY_FONT } from '../../theme/editorTokens';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.25 }}>
        {label}
      </Typography>
      {children}
      {hint && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25, opacity: 0.8 }}>
          {hint}
        </Typography>
      )}
    </Box>
  );
}

function SwitchRow({ label, checked, onChange, testId, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; testId: string; disabled?: boolean; hint?: string }) {
  const row = (
    <FormControlLabel
      sx={{ m: 0, justifyContent: 'space-between', width: '100%' }}
      labelPlacement="start"
      label={<Typography variant="body2">{label}</Typography>}
      control={<Switch size="small" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} slotProps={{ input: { 'data-testid': testId } as never }} />}
    />
  );
  return hint ? (
    <Tooltip title={hint} placement="left">
      <span>{row}</span>
    </Tooltip>
  ) : (
    row
  );
}

function MoreToggle({ open, onToggle, testId }: { open: boolean; onToggle: () => void; testId: string }) {
  return (
    <Button size="small" onClick={onToggle} data-testid={testId} endIcon={<ExpandMoreIcon sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 120ms' }} />} sx={{ alignSelf: 'flex-start', px: 0.5 }}>
      More
    </Button>
  );
}

// ----------------------------------------------------------------------------- handout (F7)

export function HandoutDialog({ open, onClose, editor, scene }: { open: boolean; onClose: () => void; editor: Editor; scene: () => EditorScene | undefined }) {
  const [spec, setSpec] = useState<HandoutSpec>(() => defaultHandoutSpec(editor.name));
  const [more, setMore] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canHide = useMemo(() => (open ? hasUnexplored(editor) : false), [open, editor]);
  const run = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setSpec((s) => ({ ...s, title: s.title || editor.name }));
      setNotice(null);
    }
  }, [open, editor]);

  // The preview: the same pipeline at 1024 px, a beat after the last change.
  const previewKey = JSON.stringify({ ...spec, size: 1024 });
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      const sc = scene();
      if (!sc) return;
      run.current?.abort();
      const ac = new AbortController();
      run.current = ac;
      setBusy(true);
      setError(null);
      renderHandout(sc, editor, { ...spec, size: 1024 }, ac.signal)
        .then((canvas) => {
          if (!ac.signal.aborted) setPreview(canvas.toDataURL('image/png'));
        })
        .catch((e) => {
          if (!isAbort(e)) setError(errorText(e));
        })
        .finally(() => {
          if (run.current === ac) setBusy(false);
        });
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- previewKey is the spec
  }, [open, previewKey]);

  useEffect(() => () => run.current?.abort(), []);

  const set = (patch: Partial<HandoutSpec>) => setSpec((s) => ({ ...s, ...patch }));
  const setOpt = (patch: Partial<HandoutSpec['options']>) => setSpec((s) => ({ ...s, options: { ...s.options, ...patch } }));

  const save = async () => {
    const sc = scene();
    if (!sc) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const canvas = await renderHandout(sc, editor, spec);
      const r = await saveHandout(canvas, editor.name);
      if (r.saved) setNotice(r.filePath ? `Saved to ${r.filePath}` : 'Saved.');
    } catch (e) {
      if (!isAbort(e)) setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const o = spec.options;
  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="lg" fullWidth data-testid="handout-dialog">
      <DialogTitle sx={{ pb: 1 }}>Handout map</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', gap: 2.5, alignItems: 'stretch', minHeight: su(520) }}>
        <Box
          data-testid="handout-preview"
          data-busy={busy ? 'true' : 'false'}
          sx={(t) => ({
            flex: 1,
            minWidth: 0,
            position: 'relative',
            borderRadius: `${su(8)}px`,
            bgcolor: t.palette.atlas.desk,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            p: 2,
            overflow: 'hidden',
          })}
        >
          {preview ? (
            <Box component="img" src={preview} alt="Handout preview" sx={{ maxWidth: '100%', maxHeight: su(600), objectFit: 'contain', filter: 'drop-shadow(0 6px 18px rgba(0,0,0,0.45))', opacity: busy ? 0.75 : 1, transition: 'opacity 150ms' }} />
          ) : (
            <CircularProgress size={su(28)} sx={{ color: '#e9dcc0' }} />
          )}
          {busy && preview && <CircularProgress size={su(20)} sx={{ position: 'absolute', top: su(12), right: su(12), color: '#e9dcc0' }} />}
        </Box>
        <Stack spacing={1.75} sx={{ width: su(300), flexShrink: 0 }} data-testid="handout-options">
          <Typography variant="body2" color="text.secondary">
            A copy for your players: only what they have seen, on old paper, drawn by someone who was there.
          </Typography>
          <Field label="Size">
            <ToggleButtonGroup size="small" exclusive value={spec.size} onChange={(_e, v: number | null) => v && set({ size: v })}>
              {HANDOUT_SIZES.map((s) => (
                <ToggleButton key={s} value={s} data-testid={`handout-size-${s}`}>
                  {s / 1024}K
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </Field>
          <Field label={`Age · ${o.age < 0.25 ? 'fresh' : o.age < 0.6 ? 'well used' : o.age < 0.85 ? 'old' : 'ancient'}`}>
            <Slider size="small" min={0} max={1} step={0.05} value={o.age} onChange={(_e, v) => setOpt({ age: v as number })} slotProps={{ input: { 'data-testid': 'handout-age' } as never }} />
          </Field>
          <SwitchRow
            label="Only what the party has explored"
            checked={o.exploredOnly && canHide}
            disabled={!canHide}
            hint={canHide ? undefined : 'This map has no Unexplored areas - paint some with the Unexplored tools.'}
            onChange={(v) => setOpt({ exploredOnly: v })}
            testId="handout-explored"
          />
          <SwitchRow label="Torn edges" checked={o.torn} onChange={(v) => setOpt({ torn: v })} testId="handout-torn" />
          <SwitchRow label="Here be dragons" checked={o.dragons} onChange={(v) => setOpt({ dragons: v })} testId="handout-dragons" />
          <Field label={`Unreliable cartographer · ${o.mistakes === 0 ? 'off' : o.mistakes < 0.4 ? 'a little off' : o.mistakes < 0.75 ? 'careless' : 'liar'}`}>
            <Slider size="small" min={0} max={1} step={0.05} value={o.mistakes} onChange={(_e, v) => setOpt({ mistakes: v as number })} slotProps={{ input: { 'data-testid': 'handout-mistakes' } as never }} />
          </Field>
          <MoreToggle open={more} onToggle={() => setMore(!more)} testId="handout-more" />
          <Collapse in={more} unmountOnExit>
            <Stack spacing={1.5}>
              <TextField size="small" label="Title" value={spec.title} onChange={(e) => set({ title: e.target.value })} slotProps={{ htmlInput: { 'data-testid': 'handout-title', maxLength: 80 } }} helperText="Leave empty for none" />
              <SwitchRow label="Sketch guessed coasts" checked={o.sketchCoasts} onChange={(v) => setOpt({ sketchCoasts: v })} testId="handout-sketch" />
              <SwitchRow label="Places as ink marks" checked={spec.pins} onChange={(v) => set({ pins: v })} testId="handout-pins" />
              <SwitchRow label="Legend" checked={spec.legend} onChange={(v) => set({ legend: v })} testId="handout-legend" />
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ flex: 1 }}>
                  Seed {o.seed}
                </Typography>
                <Tooltip title="Another tear, other stains, other mistakes">
                  <IconButton size="small" onClick={() => setOpt({ seed: (o.seed % 99991) + 1 + Math.floor(Math.random() * 997) })} data-testid="handout-reroll" aria-label="Re-roll">
                    <CasinoIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Stack>
          </Collapse>
          {error && <Alert severity="error">{error}</Alert>}
          {notice && <Alert severity="success">{notice}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Close
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={saving || !preview} data-testid="handout-save" startIcon={saving ? <CircularProgress size={su(14)} color="inherit" /> : undefined}>
          {saving ? 'Drawing…' : `Save ${spec.size / 1024}K PNG…`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------- atlas book (F21)

type BookRun = { kind: 'idle' } | { kind: 'running'; progress: BookProgress; abort: AbortController } | { kind: 'done'; book: ApiAtlasBook } | { kind: 'error'; message: string };

export function AtlasBookDialog({ open, onClose, editor, worldId, worldName }: { open: boolean; onClose: () => void; editor: Editor; worldId: string; worldName: string }) {
  const [spec, setSpec] = useState<BookSpec>(() => defaultBookSpec(worldName));
  const [more, setMore] = useState(false);
  const [run, setRun] = useState<BookRun>({ kind: 'idle' });
  const [saved, setSaved] = useState<string | null>(null);
  const views = useMemo(() => (open ? bookViewsAvailable(editor) : false), [open, editor]);

  useEffect(() => {
    if (open) {
      setSpec((s) => (s.title ? s : defaultBookSpec(worldName)));
      setSaved(null);
    }
  }, [open, worldName]);

  const set = (patch: Partial<BookSpec>) => setSpec((s) => ({ ...s, ...patch }));
  const close = () => {
    if (run.kind === 'running') run.abort.abort();
    setRun({ kind: 'idle' });
    onClose();
  };
  const start = async () => {
    const abort = new AbortController();
    setSaved(null);
    setRun({ kind: 'running', progress: { message: 'Starting…', progress: 0 }, abort });
    try {
      const book = await makeAtlasBook(editor, worldId, { ...spec, views: spec.views && views }, (p) => setRun((r) => (r.kind === 'running' ? { ...r, progress: p } : r)), abort.signal);
      setRun({ kind: 'done', book });
    } catch (e) {
      setRun(isAbort(e) ? { kind: 'idle' } : { kind: 'error', message: errorText(e) });
    }
  };
  const save = async (book: ApiAtlasBook) => {
    try {
      const r = await saveAtlasBook(book, spec.title);
      if (r.saved) setSaved(r.filePath ? `Saved to ${r.filePath}` : 'Saved.');
    } catch (e) {
      setRun({ kind: 'error', message: errorText(e) });
    }
  };

  const running = run.kind === 'running';
  return (
    <Dialog open={open} onClose={running ? undefined : close} maxWidth="xs" fullWidth data-testid="atlas-book-dialog">
      <DialogTitle sx={{ pb: 0.5, fontFamily: DISPLAY_FONT }}>Atlas book</DialogTitle>
      <DialogContent dividers>
        {run.kind === 'running' ? (
          <Stack spacing={1.5} sx={{ py: 2 }} data-testid="atlas-book-progress">
            <Typography variant="body2">{run.progress.message}</Typography>
            <LinearProgress variant="determinate" value={Math.round(run.progress.progress * 100)} />
          </Stack>
        ) : run.kind === 'done' ? (
          <Stack spacing={1.5} sx={{ py: 1 }} data-testid="atlas-book-done" data-pages={run.book.pages}>
            <Typography variant="body1" sx={{ fontFamily: DISPLAY_FONT, fontSize: su(18) }}>
              {spec.title}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {run.book.pages} pages · {run.book.maps} map{run.book.maps === 1 ? '' : 's'}
              {run.book.index_entries ? ` · ${run.book.index_entries} places in the index` : ''}
            </Typography>
            {saved && <Alert severity="success">{saved}</Alert>}
          </Stack>
        ) : (
          <Stack spacing={1.5} data-testid="atlas-book-options">
            <Typography variant="body2" color="text.secondary">
              Every published map of this world, from the whole world down to its towns, with each map&rsquo;s legend and an index of places. One PDF to print or share.
            </Typography>
            <TextField size="small" label="Title" value={spec.title} onChange={(e) => set({ title: e.target.value })} slotProps={{ htmlInput: { 'data-testid': 'atlas-book-title', maxLength: 120 } }} />
            <SwitchRow label="Players' copy" checked={spec.player} onChange={(v) => set({ player: v })} testId="atlas-book-player" hint="Only what players may see: player renders, no GM-only places in the legend or the index." />
            <Field label="Paper">
              <ToggleButtonGroup size="small" exclusive value={spec.paper} onChange={(_e, v: BookPaper | null) => v && set({ paper: v })}>
                {(['a4', 'letter', 'a3'] as const).map((p) => (
                  <ToggleButton key={p} value={p} data-testid={`atlas-book-paper-${p}`}>
                    {p === 'letter' ? 'Letter' : p.toUpperCase()}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            </Field>
            <SwitchRow label="Index of places" checked={spec.index} onChange={(v) => set({ index: v })} testId="atlas-book-index" />
            <SwitchRow label="Legends" checked={spec.legends} onChange={(v) => set({ legends: v })} testId="atlas-book-legends" />
            <SwitchRow
              label="Climate and biome views"
              checked={spec.views && views}
              disabled={!views}
              onChange={(v) => set({ views: v })}
              testId="atlas-book-views"
              hint={views ? 'Pages for this map’s climate, biomes, temperature and rainfall' : 'Only maps made by the world engine have climate views'}
            />
            <MoreToggle open={more} onToggle={() => setMore(!more)} testId="atlas-book-more" />
            <Collapse in={more} unmountOnExit>
              <TextField size="small" fullWidth label="Subtitle" value={spec.subtitle} onChange={(e) => set({ subtitle: e.target.value })} slotProps={{ htmlInput: { 'data-testid': 'atlas-book-subtitle', maxLength: 160 } }} />
            </Collapse>
            {run.kind === 'error' && <Alert severity="error">{run.message}</Alert>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{running ? 'Cancel' : 'Close'}</Button>
        {run.kind === 'done' ? (
          <>
            <Button onClick={() => setRun({ kind: 'idle' })}>Change</Button>
            <Button variant="contained" onClick={() => void save(run.book)} data-testid="atlas-book-save">
              Save PDF…
            </Button>
          </>
        ) : (
          <Button variant="contained" onClick={() => void start()} disabled={running || !spec.title.trim()} data-testid="atlas-book-make">
            Make the book
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
