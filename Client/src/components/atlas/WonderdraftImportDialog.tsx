/** "Import Wonderdraft map" (map editor Phase 8, Q6, Plan/05 §5.2b). Three steps in one dialog:
 *
 *   1. pick - the maps found in Wonderdraft's own folder (%APPDATA%\Wonderdraft\maps + backup,
 *      one click), or any .wonderdraft_map file; name; what to do with missing assets;
 *   2. import - the server job's progress (it decodes the file and writes the project + tiles);
 *   3. report - one summary card (matched / substituted / placeholder ... per kind), the full
 *      per-item report grouped by category, and every part the importer did not understand.
 *      Nothing is silently dropped: the same report is kept in the project's document.raw.
 *
 * Then "Open in editor". The original file is kept as an asset next to the project. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import HistoryIcon from '@mui/icons-material/History';
import MapIcon from '@mui/icons-material/MapOutlined';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import {
  listWonderdraftMaps,
  runWonderdraftImport,
  type WonderdraftImportJob,
  type WonderdraftMapFile,
  type WonderdraftOnMissing,
  type WonderdraftReport,
  type WonderdraftReportEntry,
} from '../../api/resources/wonderdraft';
import { setSubstituteHighlight, substituteUi, substitutions } from '../../editor/core/objects/substitutes';
import { useEditor, useEditorVersion } from '../editor/EditorContext';
import { su } from '../../theme/uiScale';

const ON_MISSING: Array<{ id: WonderdraftOnMissing; label: string; help: string }> = [
  { id: 'substitute', label: 'Substitute the closest match', help: 'Missing symbols, fonts and textures become the closest thing we have (always the same pick), and are marked.' },
  { id: 'placeholder', label: 'Keep a placeholder', help: 'Missing symbols stay where they were as a placeholder box you can swap later.' },
  { id: 'skip', label: 'Leave them out', help: 'Missing symbols are not imported (fonts and textures fall back to the defaults). Still listed in the report.' },
];

const CATEGORY_LABEL: Record<string, string> = {
  land: 'Landmass',
  freshwater: 'Freshwater',
  ground: 'Ground colour',
  water_tint: 'Water colour',
  symbols: 'Symbols',
  territories: 'Territories',
  labels: 'Labels',
  fonts: 'Fonts',
  paths: 'Paths',
  grid: 'Grid',
  frame: 'Frame',
  scale: 'Scale bar',
  windroses: 'Rhumb lines',
  boxes: 'Boxes',
  trace: 'Trace image',
  theme: 'Theme',
};

const STATUS_COLOUR: Record<WonderdraftReportEntry['status'], 'success' | 'info' | 'warning' | 'default' | 'error' | 'secondary'> = {
  imported: 'success',
  substituted: 'info',
  placeholder: 'warning',
  skipped: 'error',
  inferred: 'secondary',
  unknown: 'warning',
  info: 'default',
};

function stem(name: string): string {
  return name.replace(/\.wonderdraft_map$/i, '').replace(/[_-]+/g, ' ').trim();
}

function mb(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`;
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

type Pick = { kind: 'path'; file: WonderdraftMapFile } | { kind: 'file'; file: File };

export function WonderdraftImportDialog({
  open,
  onClose,
  worldId,
  campaignId = null,
  onOpenProject,
}: {
  open: boolean;
  onClose: () => void;
  worldId: string;
  campaignId?: string | null;
  /** "Open in editor": the caller navigates. */
  onOpenProject: (projectId: string) => void;
}) {
  const [maps, setMaps] = useState<WonderdraftMapFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [name, setName] = useState('');
  const [onMissing, setOnMissing] = useState<WonderdraftOnMissing>('substitute');
  const [job, setJob] = useState<WonderdraftImportJob | null>(null);
  const [result, setResult] = useState<{ projectId: string; report: WonderdraftReport } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setPick(null);
    setName('');
    setJob(null);
    setResult(null);
    setError(null);
    setMaps(null);
    setListError(null);
    listWonderdraftMaps()
      .then(setMaps)
      .catch((e: unknown) => {
        setMaps([]);
        setListError(e instanceof Error ? e.message : String(e));
      });
    return () => abort.current?.abort();
  }, [open]);

  const choose = (p: Pick) => {
    setPick(p);
    setName(stem(p.kind === 'path' ? p.file.name : p.file.name));
    setError(null);
  };

  const running = !!job && !result && !error;
  const start = async () => {
    if (!pick) return;
    setError(null);
    setJob({ id: '', state: 'running', phase: 'upload', progress: 0, message: pick.kind === 'file' ? 'Uploading…' : 'Starting…', project_id: null, report: null, error: null });
    abort.current = new AbortController();
    try {
      const res = await runWonderdraftImport(
        { worldId, campaignId, name, onMissing, ...(pick.kind === 'path' ? { path: pick.file.path } : { file: pick.file }) },
        setJob,
        abort.current.signal,
      );
      setResult(res);
    } catch (e) {
      if ((e as { name?: string }).name === 'AbortError') return;
      setError(e instanceof Error ? e.message : String(e));
      setJob(null);
    }
  };

  const title = result ? 'Imported' : 'Import a Wonderdraft map';
  return (
    <Dialog open={open} onClose={running ? undefined : onClose} maxWidth="md" fullWidth data-testid="wd-import-dialog" scroll="paper">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        {result ? <CheckCircleIcon color="success" /> : <MapIcon color="primary" />}
        {title}
      </DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {result ? (
          <ImportReport report={result.report} />
        ) : (
          <>
            <Typography variant="body2" color="text.secondary">
              Your Wonderdraft map becomes an atlas map of this world: landmass, water, ground colour, symbols, territories, labels, grid, frame and theme. Anything that can't be carried over
              exactly is listed afterwards - nothing is dropped silently, and the original file is kept.
            </Typography>

            <Box>
              <Typography variant="overline" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                <FolderOpenIcon sx={{ fontSize: su(16) }} /> Found on this PC
              </Typography>
              {maps === null ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
                  <CircularProgress size={su(16)} />
                  <Typography variant="body2" color="text.secondary">
                    Looking in Wonderdraft's maps folder…
                  </Typography>
                </Box>
              ) : maps.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
                  {listError ? `Could not read Wonderdraft's folder (${listError}).` : "No maps in Wonderdraft's maps folder. Choose a file instead."}
                </Typography>
              ) : (
                <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(260)}px, 1fr))`, gap: 1, mt: 0.5 }} data-testid="wd-found-maps">
                  {maps.map((m) => {
                    const selected = pick?.kind === 'path' && pick.file.path === m.path;
                    return (
                      <Paper
                        key={m.path}
                        component="button"
                        type="button"
                        variant="outlined"
                        disabled={running}
                        onClick={() => choose({ kind: 'path', file: m })}
                        data-testid="wd-found-map"
                        data-name={m.name}
                        title={m.path}
                        sx={{
                          textAlign: 'left',
                          p: 1.25,
                          display: 'flex',
                          gap: 1.25,
                          alignItems: 'center',
                          cursor: 'pointer',
                          font: 'inherit',
                          color: 'inherit',
                          bgcolor: selected ? 'action.selected' : 'background.paper',
                          borderColor: selected ? 'primary.main' : 'divider',
                          borderWidth: selected ? 2 : 1,
                          transition: 'border-color 120ms, background-color 120ms',
                          '&:hover': { borderColor: 'primary.light' },
                        }}
                      >
                        <Box sx={{ width: su(40), height: su(40), borderRadius: 1, flex: '0 0 auto', display: 'grid', placeItems: 'center', bgcolor: m.folder === 'backup' ? 'action.hover' : 'primary.main', color: m.folder === 'backup' ? 'text.secondary' : 'primary.contrastText' }}>
                          {m.folder === 'backup' ? <HistoryIcon fontSize="small" /> : <MapIcon fontSize="small" />}
                        </Box>
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                            {stem(m.name)}
                          </Typography>
                          <Typography variant="caption" color="text.secondary" noWrap component="div">
                            {m.width && m.height ? `${m.width.toLocaleString()} × ${m.height.toLocaleString()} · ` : ''}
                            {mb(m.size_bytes)} · {when(m.modified)}
                          </Typography>
                        </Box>
                        {m.folder === 'backup' && <Chip size="small" label="backup" variant="outlined" />}
                      </Paper>
                    );
                  })}
                </Box>
              )}
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
                <Button size="small" variant="outlined" startIcon={<UploadFileIcon />} onClick={() => fileInput.current?.click()} disabled={running}>
                  Choose a file…
                </Button>
                {pick?.kind === 'file' && (
                  <Typography variant="body2" noWrap>
                    {pick.file.name} <Typography component="span" variant="caption" color="text.secondary">({mb(pick.file.size)})</Typography>
                  </Typography>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  accept=".wonderdraft_map"
                  hidden
                  data-testid="wd-file-input"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) choose({ kind: 'file', file: f });
                    e.target.value = '';
                  }}
                />
              </Box>
            </Box>

            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
              <TextField label="Name" size="small" value={name} onChange={(e) => setName(e.target.value)} disabled={!pick || running} slotProps={{ htmlInput: { 'data-testid': 'wd-name' } }} />
              <TextField
                select
                label="Symbols, fonts or textures we don't have"
                size="small"
                value={onMissing}
                onChange={(e) => setOnMissing(e.target.value as WonderdraftOnMissing)}
                disabled={running}
                helperText={ON_MISSING.find((o) => o.id === onMissing)?.help}
              >
                {ON_MISSING.map((o) => (
                  <MenuItem key={o.id} value={o.id}>
                    {o.label}
                  </MenuItem>
                ))}
              </TextField>
            </Box>

            {job && (
              <Box data-testid="wd-progress">
                <LinearProgress variant={job.progress > 0 ? 'determinate' : 'indeterminate'} value={Math.round(job.progress * 100)} sx={{ height: su(6), borderRadius: su(3) }} />
                <Typography variant="caption" color="text.secondary">
                  {job.message || job.phase}
                </Typography>
              </Box>
            )}
            {error && <Alert severity="error">{error}</Alert>}
          </>
        )}
      </DialogContent>
      <DialogActions>
        {result ? (
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="contained" onClick={() => onOpenProject(result.projectId)} data-testid="wd-open" data-project-id={result.projectId}>
              Open in editor
            </Button>
          </>
        ) : (
          <>
            <Button onClick={running ? () => abort.current?.abort() : onClose}>{running ? 'Stop waiting' : 'Cancel'}</Button>
            <Button variant="contained" onClick={() => void start()} disabled={!pick || running} data-testid="wd-import">
              Import
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: string | number; tone?: 'good' | 'note' | 'warn'; hint?: string }) {
  const colour = tone === 'warn' ? 'warning.main' : tone === 'note' ? 'info.main' : tone === 'good' ? 'success.main' : 'text.primary';
  const body = (
    <Paper variant="outlined" sx={{ p: 1.25, minWidth: 0 }}>
      <Typography variant="h6" sx={{ color: colour, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </Typography>
      <Typography variant="caption" color="text.secondary" noWrap component="div">
        {label}
      </Typography>
    </Paper>
  );
  return hint ? <Tooltip title={hint}>{body}</Tooltip> : body;
}

/** The report: summary card, then per-category detail, then what was not understood. */
export function ImportReport({ report, highlight }: { report: WonderdraftReport; highlight?: ReactNode }) {
  const s = (report.summary ?? {}) as Record<string, number | string | null | undefined>;
  const n = (k: string) => (typeof s[k] === 'number' ? (s[k] as number) : 0);
  const byCat = useMemo(() => {
    const m = new Map<string, WonderdraftReportEntry[]>();
    for (const it of report.report ?? []) m.set(it.category, [...(m.get(it.category) ?? []), it]);
    return [...m.entries()];
  }, [report.report]);
  const unknown = Object.entries(report.unknown ?? {});
  const symTotal = n('symbolsMatched') + n('symbolsSubstituted') + n('symbolsPlaceholder') + n('symbolsSkipped');
  const sentence = [
    `${n('symbolsMatched')} of ${symTotal} symbols matched`,
    n('symbolsSubstituted') ? `${n('symbolsSubstituted')} substituted` : null,
    n('symbolsPlaceholder') ? `${n('symbolsPlaceholder')} placeholders` : null,
    n('symbolsSkipped') ? `${n('symbolsSkipped')} left out` : null,
    n('fontsSubstituted') ? `${n('fontsSubstituted')} font${n('fontsSubstituted') === 1 ? '' : 's'} substituted` : null,
    n('texturesSubstituted') ? `${n('texturesSubstituted')} texture${n('texturesSubstituted') === 1 ? '' : 's'} substituted` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }} data-testid="wd-report">
      <Paper variant="outlined" sx={{ p: 2, bgcolor: 'action.hover' }} data-testid="wd-summary">
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          {report.source?.fileName ? stem(report.source.fileName) : 'Wonderdraft map'}
          {report.source?.width && report.source?.height ? (
            <Typography component="span" variant="body2" color="text.secondary">
              {' '}
              · {Math.round(report.source.width).toLocaleString()} × {Math.round(report.source.height).toLocaleString()} px
            </Typography>
          ) : null}
        </Typography>
        <Typography variant="body2" sx={{ mb: 1.5 }}>
          {sentence}.
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(120)}px, 1fr))`, gap: 1 }}>
          <Stat label="symbols matched" value={n('symbolsMatched')} tone="good" />
          <Stat label="substituted" value={n('symbolsSubstituted')} tone={n('symbolsSubstituted') ? 'note' : undefined} hint="Closest stamp we have; marked so you can swap it." />
          <Stat label="placeholders" value={n('symbolsPlaceholder')} tone={n('symbolsPlaceholder') ? 'warn' : undefined} />
          <Stat label="fonts substituted" value={`${n('fontsSubstituted')} / ${n('fontsMatched') + n('fontsSubstituted') + n('fontsPlaceholder') + n('fontsSkipped')}`} tone={n('fontsSubstituted') ? 'note' : undefined} />
          <Stat label="territories" value={n('territories')} />
          <Stat label="labels" value={n('labels')} />
          <Stat label="land" value={typeof s.landFraction === 'number' ? `${(s.landFraction * 100).toFixed(1)}%` : '-'} />
          <Stat label="theme" value={String(s.theme ?? '-')} hint={n('themeOverrides') ? `${n('themeOverrides')} setting(s) carried over on top` : undefined} />
        </Box>
        {(n('inferred') > 0 || unknown.length > 0) && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            {n('inferred')} part{n('inferred') === 1 ? ' was' : 's were'} mapped by inference and {unknown.length} part{unknown.length === 1 ? ' is' : 's are'} kept but not understood - see below.
          </Typography>
        )}
        {highlight}
      </Paper>

      <Box>
        {byCat.map(([cat, list]) => {
          const tally = new Map<WonderdraftReportEntry['status'], number>();
          for (const it of list) tally.set(it.status, (tally.get(it.status) ?? 0) + (it.count ?? 1));
          const order: WonderdraftReportEntry['status'][] = ['imported', 'substituted', 'placeholder', 'skipped', 'inferred', 'unknown', 'info'];
          const only = list.length === 1 ? list[0] : null;
          return (
            <Accordion key={cat} disableGutters variant="outlined" sx={{ '&:before': { display: 'none' } }} data-testid="wd-report-category" data-category={cat}>
              <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flex: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600, minWidth: su(110) }}>
                    {CATEGORY_LABEL[cat] ?? cat}
                  </Typography>
                  {order
                    .filter((st) => tally.get(st))
                    .map((st) => (
                      <Chip key={st} size="small" color={STATUS_COLOUR[st]} label={only ? st : `${tally.get(st)} ${st}`} variant={st === 'info' ? 'outlined' : 'filled'} />
                    ))}
                  {only && (
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ minWidth: 0 }}>
                      {only.detail ?? only.item}
                    </Typography>
                  )}
                </Box>
              </AccordionSummary>
              <AccordionDetails sx={{ pt: 0 }}>
                {list.map((it, i) => (
                  <Box key={i} sx={{ display: 'flex', gap: 1, alignItems: 'baseline', py: 0.5, borderTop: i ? 1 : 0, borderColor: 'divider' }}>
                    <Chip size="small" color={STATUS_COLOUR[it.status]} label={it.status} variant={it.status === 'info' ? 'outlined' : 'filled'} sx={{ flex: '0 0 auto' }} />
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
                        {it.item}
                        {it.count && it.count > 1 ? ` ×${it.count}` : ''}
                      </Typography>
                      {it.detail && (
                        <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-word' }}>
                          {it.detail}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                ))}
              </AccordionDetails>
            </Accordion>
          );
        })}
      </Box>

      {unknown.length > 0 && (
        <Box data-testid="wd-unknown">
          <Typography variant="overline" color="text.secondary">
            Kept but not understood
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {unknown.map(([k, v]) => (
              <Tooltip key={k} title={<pre style={{ margin: 0, whiteSpace: 'pre-wrap', maxWidth: 420 }}>{JSON.stringify(v, null, 1).slice(0, 800)}</pre>}>
                <Chip size="small" variant="outlined" label={k} />
              </Tooltip>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

/** The stored import report of a map that came from Wonderdraft (`document.raw.wonderdraft`).
 * Plan/11 UI1: this was a chip in the editor's top bar, which spent one of the eight slots on a
 * map property most DMs read once; it is Map menu › "Wonderdraft import report" now, and the
 * per-stamp "substituted" badges land on the map itself in UI4. It draws nothing when the map did
 * not come from Wonderdraft, so the caller needs no helper to ask. */
export function WonderdraftReportDialog({ raw, onClose }: { raw: Record<string, unknown> | undefined; onClose: () => void }) {
  const report = raw?.wonderdraft as WonderdraftReport | undefined;
  if (!report || typeof report !== 'object') return null;
  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth scroll="paper" data-testid="wd-import-report">
      <DialogTitle>Wonderdraft import report</DialogTitle>
      <DialogContent dividers>
        <ImportReport report={report} highlight={<SubstituteHighlightSwitch />} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Plan/11 UI4 (W15): "6 substituted" is a number until you can see WHICH six. This marks each
 * one on the map with an amber badge (an overlay, never exported); selecting one offers Replace
 * or Keep, and either answer takes it off this list. */
function SubstituteHighlightSwitch() {
  const editor = useEditor();
  useEditorVersion();
  const left = substitutions(editor).size;
  const on = substituteUi(editor).highlight;
  return (
    <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      <FormControlLabel
        control={<Switch size="small" checked={on} disabled={!left} onChange={(e) => setSubstituteHighlight(editor, e.target.checked)} slotProps={{ input: { 'aria-label': 'Highlight substitutes on the map' } }} data-testid="wd-highlight-substitutes" />}
        label={<Typography variant="body2">Highlight substitutes on the map</Typography>}
      />
      <Typography variant="caption" color="text.secondary" data-testid="wd-substitutes-left">
        {left ? `${left} still to check - select one on the map to Replace or Keep it` : 'All settled.'}
      </Typography>
    </Box>
  );
}
