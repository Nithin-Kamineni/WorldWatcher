/** Export options (Phase 9, ED6a 9) - replaces the progress-only export dialog and the Export
 * button's grid dropdown. Two tabs:
 *
 *   Image  format (PNG / JPEG / WebP), size preset (native, 1K-8K), the experimental 16K switch
 *          (an 8K map at 2x: disk + time estimate first, refused below 3 GB free), region crop
 *          (numbers, or drag a rectangle on the map), layer subset (checkbox tree by group),
 *          grid, floor (battlemaps), play-map tiles, the CC BY credit line.
 *   Print  paper, 1 inch per 5 ft square (battlemap) or N x M pages (atlas), overlap, crop marks,
 *          labels, overview - with a live page preview; ONE PDF built by the backend.
 *
 * The quick Export button / Ctrl+E open it already running with the defaults (the old behaviour).
 * All the work is editor/io/outputService.ts; this is chrome. */
import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Collapse from '@mui/material/Collapse';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CropFreeIcon from '@mui/icons-material/CropFree';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { assetFileUrl } from '../../api/client';
import { getExportEstimate, type ApiExportEstimate } from '../../api/resources/exportJobs';
import { saveUrlAs } from '../../desktop/shell';
import type { ExportRequest } from '../../editor/core/automation/registry';
import { docFloors } from '../../editor/core/document/battle';
import type { Editor } from '../../editor/core/Editor';
import { availablePresets, clampRegion, exportFileName, exportLayerTree, formatBytes, FORMAT_EXT, FORMAT_LABELS, needsExperimental, outputSize, PRESET_LABELS, type ExportFormat, type Rect, type SizePreset } from '../../editor/core/export/exportPlan';
import { battlemapPxPerInch, PAPER_IDS, PAPERS, planPrint, type Paper, type PrintPlan } from '../../editor/core/print/printTiles';
import type { ExportProgress, ExportResult } from '../../editor/io/exporter';
import { mapCredits, printTiles, runExport } from '../../editor/io/outputService';
import { attributionLine } from '../../editor/core/assets/credits';
import type { PrintOutcome } from '../../editor/core/automation/outputCommands';
import type { EditorScene } from '../../editor/render/EditorScene';
import { su } from '../../theme/uiScale';

export type ExportTab = 'image' | 'print';

interface Remembered {
  format: ExportFormat;
  quality: number;
  size: SizePreset;
  paper: Paper;
  overlapMm: number;
  pagesX: number;
  pagesY: number;
  cropMarks: boolean;
  labels: boolean;
  overview: boolean;
}

// Per page session: the last choices, so "export again" is one click.
let remembered: Remembered = { format: 'png', quality: 92, size: 'native', paper: 'a4', overlapMm: 10, pagesX: 2, pagesY: 2, cropMarks: true, labels: true, overview: true };

type RunState =
  | { kind: 'idle' }
  | { kind: 'running'; progress: ExportProgress | null; abort: AbortController; what: ExportTab }
  | { kind: 'done'; result: ExportResult; fileName: string; attribution: string | null }
  | { kind: 'printed'; pdf: PrintOutcome }
  | { kind: 'error'; message: string };

const errorText = (e: unknown) => (e instanceof DOMException && e.name === 'AbortError' ? 'Export cancelled.' : e instanceof Error ? e.message : String(e));

export function ExportOptionsDialog({
  open,
  editor,
  scene,
  autoStart,
  initialTab = 'image',
  onClose,
}: {
  open: boolean;
  editor: Editor;
  scene: () => EditorScene | null | undefined;
  /** Start the default export at once (the quick Export button / Ctrl+E). */
  autoStart: boolean;
  initialTab?: ExportTab;
  onClose: () => void;
}) {
  const doc = editor.doc;
  const battle = doc.mode === 'battlemap';
  const [tab, setTab] = useState<ExportTab>(initialTab);
  const [format, setFormat] = useState<ExportFormat>(remembered.format);
  const [quality, setQuality] = useState(remembered.quality);
  const [size, setSize] = useState<SizePreset>(remembered.size === '16k' ? 'native' : remembered.size);
  const [experimental, setExperimental] = useState(false);
  const [region, setRegion] = useState<Rect | null>(null);
  const [picking, setPicking] = useState(false);
  const tree = useMemo(() => exportLayerTree(doc), [doc]);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [layersOpen, setLayersOpen] = useState(false);
  const [grid, setGrid] = useState<boolean>(doc.canvas.grid.kind !== 'none' && (doc.canvas.grid.exported || battle));
  const floors = docFloors(doc);
  const [floorId, setFloorId] = useState<string>(editor.activeFloorId);
  const [pyramid, setPyramid] = useState(false);
  const credits = useMemo(() => mapCredits(editor), [editor]);
  const [attribution, setAttribution] = useState(true);
  const [estimate, setEstimate] = useState<ApiExportEstimate | null>(null);
  const [run, setRun] = useState<RunState>({ kind: 'idle' });
  const [save, setSave] = useState<{ busy: boolean; message: string | null; error: boolean }>({ busy: false, message: null, error: false });
  // Print.
  const [paper, setPaper] = useState<Paper>(remembered.paper);
  const [overlapMm, setOverlapMm] = useState(remembered.overlapMm);
  const [pagesX, setPagesX] = useState(remembered.pagesX);
  const [pagesY, setPagesY] = useState(remembered.pagesY);
  const [cropMarks, setCropMarks] = useState(remembered.cropMarks);
  const [labels, setLabels] = useState(remembered.labels);
  const [overview, setOverview] = useState(remembered.overview);

  const presets = availablePresets(doc.canvas, region);
  const effSize: SizePreset = experimental ? '16k' : presets.includes(size) ? size : 'native';
  const out = outputSize(doc.canvas, region, effSize, experimental);
  const isWhole = !clampRegion(region, doc.canvas);
  const projectRender = format === 'png' && effSize === 'native' && !experimental && isWhole && excluded.size === 0 && (!battle || floors.length <= 1) && !(attribution && credits.length);
  const webpTooBig = format === 'webp' && Math.max(out.width, out.height) > 16383;

  // The 16K estimate: asked of the backend (it owns the disk), refreshed when the size changes.
  useEffect(() => {
    if (!open || !experimental) {
      setEstimate(null);
      return;
    }
    let live = true;
    getExportEstimate({ width: out.width, height: out.height, format, pyramid })
      .then((e) => live && setEstimate(e))
      .catch(() => live && setEstimate(null));
    return () => {
      live = false;
    };
  }, [open, experimental, out.width, out.height, format, pyramid]);

  const request = (): ExportRequest => ({
    size: effSize,
    region,
    layers: excluded.size ? tree.flatMap((g) => g.layers.map((l) => l.id)).filter((id) => !excluded.has(id)) : undefined,
    includeGrid: doc.canvas.grid.kind === 'none' ? null : grid,
    experimental16k: experimental,
    format,
    quality,
    floorId: battle && floors.length > 1 ? floorId : null,
    pyramid: projectRender ? null : pyramid,
    attribution,
  });

  const start = (req: ExportRequest = request()) => {
    const sc = scene();
    if (!sc || run.kind === 'running') return;
    remembered = { ...remembered, format, quality, size: effSize, paper, overlapMm, pagesX, pagesY, cropMarks, labels, overview };
    const abort = new AbortController();
    setSave({ busy: false, message: null, error: false });
    setRun({ kind: 'running', progress: null, abort, what: 'image' });
    void runExport(editor, sc, req, (p) => setRun((r) => (r.kind === 'running' ? { ...r, progress: p } : r)), abort.signal)
      .then(({ result, plan }) => setRun({ kind: 'done', result, fileName: exportFileName(editor.name, { format: req.format ?? 'png', region: req.region ?? null }), attribution: plan.attribution }))
      .catch((e: unknown) => setRun({ kind: 'error', message: errorText(e) }));
  };

  const startPrint = () => {
    if (run.kind === 'running') return;
    remembered = { ...remembered, paper, overlapMm, pagesX, pagesY, cropMarks, labels, overview };
    const abort = new AbortController();
    setRun({ kind: 'running', progress: null, abort, what: 'print' });
    void printTiles(
      editor,
      { paper, overlapMm, pagesX, pagesY, cropMarks, labels, overview, mode: battle ? 'scale' : 'fit', floorId: battle && floors.length > 1 ? floorId : null, includeGrid: doc.canvas.grid.kind === 'none' ? null : grid },
      (p) => setRun((r) => (r.kind === 'running' ? { ...r, progress: { phase: 'rendering', progress: p.progress, message: p.message } } : r)),
      abort.signal,
    )
      .then((pdf) => setRun({ kind: 'printed', pdf }))
      .catch((e: unknown) => setRun({ kind: 'error', message: errorText(e) }));
  };

  // The quick Export: start with the defaults the moment the dialog opens.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!open) {
      autoStarted.current = false;
      return;
    }
    if (autoStart && !autoStarted.current) {
      autoStarted.current = true;
      start({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, autoStart]);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const close = () => {
    if (run.kind === 'running') run.abort.abort();
    setRun({ kind: 'idle' });
    setPicking(false);
    onClose();
  };

  const saveAs = async (url: string, name: string, ext: string, label: string) => {
    setSave({ busy: true, message: null, error: false });
    try {
      const r = await saveUrlAs(url, { suggestedName: name, filters: [{ name: label, extensions: [ext] }] });
      setSave({ busy: false, message: r.saved ? (r.filePath ? `Saved to ${r.filePath}` : 'Saved.') : null, error: false });
    } catch (e) {
      setSave({ busy: false, message: errorText(e), error: true });
    }
  };

  // Print plan preview (same maths as the backend).
  const printPlan: PrintPlan | string = useMemo(() => {
    try {
      const pxPerSquare = doc.canvas.grid.pxPerSquare > 0 ? doc.canvas.grid.pxPerSquare : 140;
      return planPrint(doc.canvas.width, doc.canvas.height, { paper, overlapMm, marginMm: 6, mode: battle ? 'scale' : 'fit', pxPerInch: battlemapPxPerInch(pxPerSquare), pagesX, pagesY, orientation: 'auto' });
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [doc.canvas, paper, overlapMm, pagesX, pagesY, battle]);

  const running = run.kind === 'running';
  const showOptions = run.kind === 'idle' || run.kind === 'error';

  return (
    <>
      <Dialog open={open && !picking} onClose={running ? undefined : close} maxWidth="sm" fullWidth data-testid="export-dialog">
        <DialogTitle sx={{ pb: 0 }}>{tab === 'print' ? 'Print tiles' : 'Export map'}</DialogTitle>
        {showOptions && (
          <Tabs value={tab} onChange={(_e, v: ExportTab) => setTab(v)} sx={{ px: 3, minHeight: su(40) }}>
            <Tab value="image" label="Image" data-testid="export-tab-image" sx={{ minHeight: su(40) }} />
            <Tab value="print" label="Print (PDF)" data-testid="export-tab-print" sx={{ minHeight: su(40) }} />
          </Tabs>
        )}
        <DialogContent dividers>
          {showOptions && tab === 'image' && (
            <Stack spacing={2} data-testid="export-options">
              <Section label="Format">
                <ToggleButtonGroup size="small" exclusive value={format} onChange={(_e, v: ExportFormat | null) => v && setFormat(v)}>
                  {(['png', 'jpeg', 'webp'] as const).map((f) => (
                    <ToggleButton key={f} value={f} data-testid={`export-format-${f}`}>
                      {FORMAT_LABELS[f]}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
                {format !== 'png' && (
                  <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mt: 1 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ minWidth: su(60) }}>
                      Quality {quality}
                    </Typography>
                    <Slider size="small" min={50} max={100} value={quality} onChange={(_e, v) => setQuality(v as number)} sx={{ maxWidth: su(260) }} />
                  </Stack>
                )}
              </Section>

              <Section label="Size" aside={`${out.width.toLocaleString()} × ${out.height.toLocaleString()} px`} asideTestId="export-output-size">
                <ToggleButtonGroup size="small" exclusive value={effSize} disabled={experimental} onChange={(_e, v: SizePreset | null) => v && setSize(v)}>
                  {presets
                    .filter((p) => p !== '16k')
                    .map((p) => (
                      <ToggleButton key={p} value={p} data-testid={`export-size-${p}`}>
                        {PRESET_LABELS[p]}
                      </ToggleButton>
                    ))}
                </ToggleButtonGroup>
                {presets.includes('16k') && (
                  <Box sx={{ mt: 1 }}>
                    <FormControlLabel
                      control={<Switch size="small" checked={experimental} onChange={(e) => setExperimental(e.target.checked)} data-testid="export-16k" />}
                      label={
                        <span>
                          16K <Chip size="small" label="experimental" color="warning" variant="outlined" sx={{ ml: 0.5, height: su(20) }} />
                        </span>
                      }
                    />
                    {experimental && (
                      <Alert severity={estimate && !estimate.ok ? 'error' : 'warning'} sx={{ mt: 1 }} data-testid="export-16k-estimate">
                        {estimate ? (
                          <>
                            An 8K map rendered at 2x. Needs about <b>{formatBytes(estimate.needed_bytes)}</b> of disk and <b>~{Math.max(1, Math.round(estimate.seconds / 60))} min</b>
                            {' '}({formatBytes(estimate.free_bytes)} free). One export at a time; you can cancel.
                            {!estimate.ok && <Box sx={{ mt: 0.5, fontWeight: 600 }}>{estimate.reason}</Box>}
                          </>
                        ) : (
                          'Checking free disk space…'
                        )}
                      </Alert>
                    )}
                  </Box>
                )}
              </Section>

              <Section label="Area">
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <ToggleButtonGroup size="small" exclusive value={region ? 'region' : 'whole'} onChange={(_e, v: string | null) => v && setRegion(v === 'whole' ? null : region ?? defaultRegion(doc.canvas))}>
                    <ToggleButton value="whole" data-testid="export-area-whole">
                      Whole map
                    </ToggleButton>
                    <ToggleButton value="region" data-testid="export-area-region">
                      Region
                    </ToggleButton>
                  </ToggleButtonGroup>
                  <Button size="small" startIcon={<CropFreeIcon />} onClick={() => setPicking(true)} data-testid="export-region-draw">
                    Draw on map
                  </Button>
                </Stack>
                {region && (
                  <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                    {(['x', 'y', 'width', 'height'] as const).map((k) => (
                      <TextField
                        key={k}
                        size="small"
                        type="number"
                        label={k === 'x' ? 'X' : k === 'y' ? 'Y' : k === 'width' ? 'Width' : 'Height'}
                        value={region[k]}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) setRegion((r) => (r ? { ...r, [k]: v } : r));
                        }}
                        onBlur={() => setRegion((r) => clampRegion(r, doc.canvas) ?? r)}
                        slotProps={{ htmlInput: { 'data-testid': `export-region-${k}`, min: 0 } }}
                        sx={{ width: su(110) }}
                      />
                    ))}
                  </Stack>
                )}
              </Section>

              <Section label="Layers" aside={excluded.size ? `${excluded.size} hidden` : 'All'}>
                <Button size="small" onClick={() => setLayersOpen((v) => !v)} endIcon={<ExpandMoreIcon sx={{ transform: layersOpen ? 'rotate(180deg)' : undefined, transition: 'transform 150ms' }} />} data-testid="export-layers-toggle">
                  Choose layers
                </Button>
                <Collapse in={layersOpen}>
                  <Box sx={{ mt: 0.5, maxHeight: su(260), overflow: 'auto', border: 1, borderColor: 'divider', borderRadius: 1, px: 1 }}>
                    {tree.map((g) => {
                      const ids = g.layers.map((l) => l.id);
                      const off = ids.filter((id) => excluded.has(id)).length;
                      return (
                        <Box key={g.id}>
                          <FormControlLabel
                            control={
                              <Checkbox
                                size="small"
                                checked={off === 0}
                                indeterminate={off > 0 && off < ids.length}
                                onChange={(e) =>
                                  setExcluded((s) => {
                                    const n = new Set(s);
                                    for (const id of ids) {
                                      if (e.target.checked) n.delete(id);
                                      else n.add(id);
                                    }
                                    return n;
                                  })
                                }
                              />
                            }
                            label={<Typography variant="body2" sx={{ fontWeight: 600 }}>{g.label}</Typography>}
                          />
                          {g.layers.map((l) => (
                            <FormControlLabel
                              key={l.id}
                              sx={{ display: 'flex', ml: 3 }}
                              control={
                                <Checkbox
                                  size="small"
                                  checked={!excluded.has(l.id)}
                                  onChange={(e) =>
                                    setExcluded((s) => {
                                      const n = new Set(s);
                                      if (e.target.checked) n.delete(l.id);
                                      else n.add(l.id);
                                      return n;
                                    })
                                  }
                                  slotProps={{ input: { 'data-testid': `export-layer-${l.id}` } as never }}
                                />
                              }
                              label={
                                <Typography variant="body2" color={l.visible ? 'text.primary' : 'text.secondary'}>
                                  {l.name}
                                  {!l.visible && ' (hidden in the editor)'}
                                </Typography>
                              }
                            />
                          ))}
                        </Box>
                      );
                    })}
                  </Box>
                </Collapse>
              </Section>

              <Section label="Extras">
                <Stack>
                  {doc.canvas.grid.kind !== 'none' && (
                    <FormControlLabel control={<Checkbox size="small" checked={grid} onChange={(e) => setGrid(e.target.checked)} data-testid="export-grid" />} label="Include the grid" />
                  )}
                  {battle && floors.length > 1 && (
                    <TextField select size="small" label="Floor" value={floorId} onChange={(e) => setFloorId(e.target.value)} sx={{ maxWidth: su(260), my: 1 }}>
                      {floors.map((f) => (
                        <MenuItem key={f.id} value={f.id}>
                          {f.name}
                        </MenuItem>
                      ))}
                    </TextField>
                  )}
                  {credits.length > 0 && (
                    <FormControlLabel
                      control={<Checkbox size="small" checked={attribution} onChange={(e) => setAttribution(e.target.checked)} data-testid="export-attribution" />}
                      label={
                        <Box>
                          <Typography variant="body2">Add the credit line (CC BY icons)</Typography>
                          <Typography variant="caption" color="text.secondary">
                            {attributionLine(credits)}
                          </Typography>
                        </Box>
                      }
                    />
                  )}
                  {projectRender ? (
                    <Typography variant="caption" color="text.secondary">
                      A whole-map PNG also refreshes the play-map tiles for this map.
                    </Typography>
                  ) : (
                    <FormControlLabel control={<Checkbox size="small" checked={pyramid} onChange={(e) => setPyramid(e.target.checked)} />} label="Also build play-map tiles (slower)" />
                  )}
                </Stack>
              </Section>
              {webpTooBig && <Alert severity="error">WebP is limited to 16,383 px per side - pick PNG or JPEG for 16K.</Alert>}
            </Stack>
          )}

          {showOptions && tab === 'print' && (
            <Stack spacing={2} data-testid="print-options">
              <Section label="Paper">
                <ToggleButtonGroup size="small" exclusive value={paper} onChange={(_e, v: Paper | null) => v && setPaper(v)}>
                  {PAPER_IDS.map((p) => (
                    <ToggleButton key={p} value={p} data-testid={`print-paper-${p}`}>
                      {PAPERS[p].label}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
              </Section>
              <Section label="Scale">
                {battle ? (
                  <Typography variant="body2">1 inch per 5 ft square (the battle grid at miniature scale), 300 dpi.</Typography>
                ) : (
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <Typography variant="body2">Fit to</Typography>
                    <TextField size="small" type="number" value={pagesX} onChange={(e) => setPagesX(Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1))))} sx={{ width: su(80) }} slotProps={{ htmlInput: { min: 1, max: 20, 'data-testid': 'print-pages-x' } }} />
                    <Typography variant="body2">×</Typography>
                    <TextField size="small" type="number" value={pagesY} onChange={(e) => setPagesY(Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1))))} sx={{ width: su(80) }} slotProps={{ htmlInput: { min: 1, max: 20, 'data-testid': 'print-pages-y' } }} />
                    <Typography variant="body2">pages</Typography>
                  </Stack>
                )}
              </Section>
              <Section label="Overlap" aside={`${overlapMm} mm`}>
                <Slider size="small" min={0} max={20} step={1} value={overlapMm} onChange={(_e, v) => setOverlapMm(v as number)} sx={{ maxWidth: su(320) }} />
              </Section>
              <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
                <FormControlLabel control={<Checkbox size="small" checked={cropMarks} onChange={(e) => setCropMarks(e.target.checked)} />} label="Crop marks" />
                <FormControlLabel control={<Checkbox size="small" checked={labels} onChange={(e) => setLabels(e.target.checked)} />} label='Page labels ("B3")' />
                <FormControlLabel control={<Checkbox size="small" checked={overview} onChange={(e) => setOverview(e.target.checked)} />} label="Overview sheet" />
              </Stack>
              {typeof printPlan === 'string' ? <Alert severity="error">{printPlan}</Alert> : <PrintPreview plan={printPlan} canvas={doc.canvas} overview={overview} />}
            </Stack>
          )}

          {running && (
            <Stack spacing={1.5}>
              <Typography variant="body2">{run.progress?.message ?? 'Starting…'}</Typography>
              <LinearProgress variant="determinate" value={Math.round((run.progress?.progress ?? 0) * 100)} />
              <Typography variant="caption" color="text.secondary">
                You can keep working while it runs. Rendering happens in chunks; the {run.what === 'print' ? 'PDF' : 'file'} is made by the local server.
              </Typography>
            </Stack>
          )}
          {run.kind === 'done' && (
            <Stack spacing={1.5}>
              <Alert severity="success" data-testid="export-done" data-asset-id={run.result.assetId} data-timings={JSON.stringify(run.result.timings)}>
                Exported {run.result.width}×{run.result.height} in {(run.result.ms / 1000).toFixed(1)} s
                {run.result.pyramidLevels ? ` (${run.result.pyramidLevels} play-map tile levels)` : ''}.{' '}
                <Link href={assetFileUrl(run.result.assetId)} target="_blank" rel="noopener">
                  Open the {run.fileName.split('.').pop()?.toUpperCase() ?? 'PNG'}
                </Link>
              </Alert>
              {run.attribution && (
                <Typography variant="caption" color="text.secondary">
                  Credit line: {run.attribution}
                </Typography>
              )}
            </Stack>
          )}
          {run.kind === 'printed' && (
            <Alert severity="success" data-testid="print-done" data-pages={run.pdf.pages}>
              {run.pdf.pages} PDF pages ({run.pdf.tiles} tiles{overview ? ' + overview' : ''}, {run.pdf.orientation}).{' '}
              <Link href={run.pdf.url} target="_blank" rel="noopener">
                Open the PDF
              </Link>
            </Alert>
          )}
          {run.kind === 'error' && (
            <Alert severity="error" sx={{ mt: 2 }} data-testid="export-error">
              {run.message}
            </Alert>
          )}
          {save.message && (
            <Alert severity={save.error ? 'error' : 'info'} sx={{ mt: 1.5 }} data-testid="export-save-result">
              {save.message}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          {run.kind === 'done' && (
            <Button variant="contained" onClick={() => void saveAs(assetFileUrl(run.result.assetId), run.fileName, FORMAT_EXT[format] ?? 'png', 'Image')} disabled={save.busy} data-testid="export-save-as">
              {save.busy ? 'Saving…' : `Save ${run.fileName.split('.').pop()?.toUpperCase()} as…`}
            </Button>
          )}
          {run.kind === 'printed' && (
            <Button variant="contained" onClick={() => void saveAs(run.pdf.url, `${editor.name || 'map'} - print.pdf`, 'pdf', 'PDF')} disabled={save.busy}>
              {save.busy ? 'Saving…' : 'Save PDF as…'}
            </Button>
          )}
          {(run.kind === 'done' || run.kind === 'printed' || run.kind === 'error') && <Button onClick={() => setRun({ kind: 'idle' })}>Change options</Button>}
          {running ? (
            <Button onClick={() => run.abort.abort()}>Cancel</Button>
          ) : (
            <Button onClick={close}>Close</Button>
          )}
          {showOptions && tab === 'image' && (
            <Tooltip title={experimental && estimate && !estimate.ok ? estimate.reason ?? '' : ''}>
              <span>
                <Button variant="contained" onClick={() => start()} disabled={webpTooBig || (experimental && (!estimate || !estimate.ok)) || (needsExperimental(out) && !experimental)} data-testid="export-start">
                  Export {FORMAT_EXT[format].toUpperCase()}
                </Button>
              </span>
            </Tooltip>
          )}
          {showOptions && tab === 'print' && (
            <Button variant="contained" onClick={startPrint} disabled={typeof printPlan === 'string'} data-testid="print-start">
              Make PDF
            </Button>
          )}
        </DialogActions>
      </Dialog>
      {open && picking && (
        <RegionPicker
          editor={editor}
          onDone={(r) => {
            setPicking(false);
            if (r) setRegion(clampRegion(r, doc.canvas));
          }}
        />
      )}
    </>
  );
}

function defaultRegion(canvas: { width: number; height: number }): Rect {
  return { x: Math.round(canvas.width / 4), y: Math.round(canvas.height / 4), width: Math.round(canvas.width / 2), height: Math.round(canvas.height / 2) };
}

function Section({ label, aside, asideTestId, children }: { label: string; aside?: string; asideTestId?: string; children: React.ReactNode }) {
  return (
    <Box>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between', mb: 0.75 }}>
        <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.2 }}>
          {label}
        </Typography>
        {aside && (
          <Typography variant="caption" color="text.secondary" data-testid={asideTestId}>
            {aside}
          </Typography>
        )}
      </Stack>
      {children}
    </Box>
  );
}

/** The map with its pages drawn over it: what goes on which sheet. */
function PrintPreview({ plan, canvas, overview }: { plan: PrintPlan; canvas: { width: number; height: number }; overview: boolean }) {
  const W = 480;
  const k = W / canvas.width;
  const H = Math.round(canvas.height * k);
  return (
    <Box data-testid="print-plan" data-pages={plan.pages + (overview ? 1 : 0)}>
      <Typography variant="body2" sx={{ mb: 1 }}>
        <b>{plan.pages + (overview ? 1 : 0)} pages</b> - {plan.cols} × {plan.rows} {PAPERS[plan.paper].label} {plan.orientation}
        {overview ? ' + overview' : ''}; prints {(plan.printMm[0] / 10).toFixed(1)} × {(plan.printMm[1] / 10).toFixed(1)} cm.
      </Typography>
      <Box component="svg" viewBox={`0 0 ${W} ${H}`} sx={{ width: '100%', maxWidth: su(W), height: 'auto', bgcolor: 'action.hover', borderRadius: 1, display: 'block' }}>
        <rect x={0} y={0} width={W} height={H} fill="none" stroke="currentColor" strokeOpacity={0.4} />
        {plan.tiles.map((t) => (
          <g key={t.label}>
            <rect x={t.x * k} y={t.y * k} width={t.w * k} height={t.h * k} fill="rgba(200,60,40,0.06)" stroke="rgb(200,60,40)" strokeWidth={1} />
            <text x={(t.x + t.w / 2) * k} y={(t.y + t.h / 2) * k} textAnchor="middle" dominantBaseline="middle" fontSize={Math.max(9, Math.min(18, (t.w * k) / 4))} fill="rgb(200,60,40)" fontWeight={600}>
              {t.label}
            </text>
          </g>
        ))}
      </Box>
    </Box>
  );
}

/** Drag a rectangle over the map canvas (image px through the editor camera). Esc cancels. */
function RegionPicker({ editor, onDone }: { editor: Editor; onDone: (r: Rect | null) => void }) {
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [rect] = useState(() => document.querySelector('[data-testid="editor-canvas"]')?.getBoundingClientRect() ?? null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);
  if (!rect) {
    onDone(null);
    return null;
  }
  const toImage = (sx: number, sy: number) => editor.camera.screenToWorld({ x: sx, y: sy });
  return (
    <Box
      data-testid="export-region-picker"
      sx={{ position: 'fixed', left: rect.left, top: rect.top, width: rect.width, height: rect.height, zIndex: 1400, cursor: 'crosshair', bgcolor: 'rgba(0,0,0,0.25)' }}
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        setDrag({ x0: x, y0: y, x1: x, y1: y });
      }}
      onPointerMove={(e) => drag && setDrag({ ...drag, x1: e.clientX - rect.left, y1: e.clientY - rect.top })}
      onPointerUp={() => {
        if (!drag) return;
        const a = toImage(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1));
        const b = toImage(Math.max(drag.x0, drag.x1), Math.max(drag.y0, drag.y1));
        onDone(Math.abs(drag.x1 - drag.x0) < 4 || Math.abs(drag.y1 - drag.y0) < 4 ? null : { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y });
      }}
    >
      <Box sx={{ position: 'absolute', top: su(12), left: '50%', transform: 'translateX(-50%)', bgcolor: 'background.paper', px: 2, py: 1, borderRadius: 1, boxShadow: 3, pointerEvents: 'none' }}>
        <Typography variant="body2">Drag a rectangle over the area to export - Esc cancels</Typography>
      </Box>
      {drag && (
        <Box
          sx={{
            position: 'absolute',
            left: Math.min(drag.x0, drag.x1),
            top: Math.min(drag.y0, drag.y1),
            width: Math.abs(drag.x1 - drag.x0),
            height: Math.abs(drag.y1 - drag.y0),
            border: '2px dashed #fff',
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.35)',
            pointerEvents: 'none',
          }}
        />
      )}
    </Box>
  );
}
