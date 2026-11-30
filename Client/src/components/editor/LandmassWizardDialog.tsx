import { useCallback, useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import { applyLandmass, landLayerId, type LandmassMode } from '../../editor/core/procgen/applyLandmass';
import { useLandmassWizardStore as useLandmassWizard } from '../../store/useLandmassWizardStore';
import { DETAIL_MAX, DETAIL_MIN, LANDMASS_PATTERNS, landFraction, normalizeLandmassParams, previewSize, randomSeed, type LandmassParams, type LandmassPattern } from '../../editor/core/procgen/landmass';
import { createLandmassPreviewer, type PreviewResult } from '../../editor/workers/procgenPool';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

const PATTERN_LABEL: Record<LandmassPattern, string> = {
  continent: 'Continent',
  archipelago: 'Archipelago',
  pangaea: 'Pangaea',
  island: 'Island',
  uniform: 'Uniform',
};

const PATTERN_HINT: Record<LandmassPattern, string> = {
  continent: 'One big landmass with a few satellite islands',
  archipelago: 'Many islands, large and small',
  pangaea: 'One huge landmass with inland seas',
  island: 'A single island in the middle of the map',
  uniform: 'Land and water everywhere, to the map edges',
};

// Preview colours: a parchment land on a slate sea; existing land (add mode) a shade darker.
const WATER = [43, 74, 107];
const LAND = [216, 201, 163];
const KEPT = [178, 160, 118];

/** Landmass wizard (Plan/03 §4, Wonderdraft's "Landmass Wizard" + a live preview, land %, and
 * replace / add). The sliders are uncontrolled and the preview is drawn straight onto a canvas
 * by a coalescing worker, so dragging a slider never re-renders React. Generate runs on the
 * worker pool and lands as one "Generate landmass" undo step. */
export function LandmassWizardDialog() {
  const open = useLandmassWizard((s) => s.open);
  if (!open) return null;
  return <WizardBody />;
}

function WizardBody() {
  const editor = useEditor();
  const { last, setOpen, remember } = useLandmassWizard.getState();
  const [pattern, setPattern] = useState<LandmassPattern>(last.pattern);
  const [seed, setSeed] = useState<number>(() => (last.seed ? last.seed : randomSeed()));
  const [invert, setInvert] = useState(last.invert);
  const [mode, setMode] = useState<LandmassMode>(last.mode);
  const [running, setRunning] = useState<{ done: number; total: number; abort: AbortController } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Slider values: refs, not state (no React writes while dragging).
  const sliders = useRef({ roughness: last.roughness, detail: last.detail, waterLevel: last.waterLevel });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const landRef = useRef<HTMLSpanElement | null>(null);
  const msRef = useRef<HTMLSpanElement | null>(null);
  const { width: pw, height: ph } = previewSize(editor.doc.canvas.width, editor.doc.canvas.height, 256);
  const layerId = landLayerId(editor);
  const projection = editor.doc.canvas.projection === 'equirect' ? 'equirect' : 'flat';

  // Existing land sampled at preview resolution, once (add mode draws the union).
  const existing = useRef<Uint8Array | null>(null);
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const draw = useCallback(
    (r: PreviewResult) => {
      const cv = canvasRef.current;
      const ctx = cv?.getContext('2d');
      if (!cv || !ctx || r.width !== pw || r.height !== ph) return;
      const img = ctx.createImageData(pw, ph);
      const add = modeRef.current === 'add' ? existing.current : null;
      let sum = 0;
      for (let i = 0; i < r.data.length; i++) {
        const g = r.data[i];
        const e = add ? add[i] : 0;
        const v = g > e ? g : e;
        sum += v;
        const t = v / 255;
        const land = e > g ? KEPT : LAND;
        const o = i * 4;
        img.data[o] = WATER[0] + (land[0] - WATER[0]) * t;
        img.data[o + 1] = WATER[1] + (land[1] - WATER[1]) * t;
        img.data[o + 2] = WATER[2] + (land[2] - WATER[2]) * t;
        img.data[o + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      if (landRef.current) landRef.current.textContent = `${(landFraction(sum, pw, ph) * 100).toFixed(1)}%`;
      if (msRef.current) msRef.current.textContent = `${r.ms.toFixed(0)} ms`;
    },
    [pw, ph],
  );

  const previewer = useRef<ReturnType<typeof createLandmassPreviewer> | null>(null);
  const params = useCallback(
    (): LandmassParams => normalizeLandmassParams({ pattern, seed, invert, ...sliders.current }),
    [pattern, seed, invert],
  );
  const requestPreview = useCallback(() => previewer.current?.request(params(), pw, ph, projection), [params, pw, ph, projection]);

  useEffect(() => {
    const p = createLandmassPreviewer(draw);
    previewer.current = p;
    return () => {
      p.dispose();
      previewer.current = null;
    };
  }, [draw]);

  useEffect(() => {
    if (!layerId) return;
    const store = editor.raster.get(layerId);
    if (!store || !store.tileCount) {
      existing.current = null;
      return;
    }
    const out = new Uint8Array(pw * ph);
    const sx = editor.doc.canvas.width / pw;
    const sy = editor.doc.canvas.height / ph;
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) out[y * pw + x] = store.sample((x + 0.5) * sx, (y + 0.5) * sy);
    existing.current = out;
  }, [editor, layerId, pw, ph]);

  // Re-preview whenever a click-driven setting changes (sliders call requestPreview directly).
  useEffect(() => {
    requestPreview();
  }, [requestPreview, mode]);

  const close = () => {
    running?.abort.abort();
    remember({ ...params(), mode });
    setOpen(false);
  };

  const generate = () => {
    const abort = new AbortController();
    const p = params();
    remember({ ...p, mode });
    setError(null);
    setRunning({ done: 0, total: 1, abort });
    void applyLandmass(editor, p, mode, {
      signal: abort.signal,
      onProgress: (done, total) => setRunning((r) => (r ? { ...r, done, total } : r)),
    })
      .then((out) => {
        setRunning(null);
        if (out.cancelled) return;
        if (!out.applied && editor.notice?.severity === 'warning') {
          setError(editor.notice.message);
          return;
        }
        editor.notify(
          out.applied ? `Generated ${PATTERN_LABEL[p.pattern].toLowerCase()} (seed ${p.seed}): ${(out.land * 100).toFixed(1)}% land in ${(out.totalMs / 1000).toFixed(2)} s` : 'The land already looks exactly like that.',
          out.applied ? 'success' : 'info',
        );
        setOpen(false);
      })
      .catch((e: unknown) => {
        setRunning(null);
        setError(e instanceof Error ? e.message : String(e));
      });
  };

  const slider = (key: 'roughness' | 'detail' | 'waterLevel', label: string, hint: string, min: number, max: number, step: number) => (
    <Box>
      <Tooltip title={hint} placement="left">
        <Typography variant="body2" sx={{ mb: -0.5 }}>
          {label}
        </Typography>
      </Tooltip>
      <Slider
        size="small"
        defaultValue={sliders.current[key]}
        min={min}
        max={max}
        step={step}
        marks={key === 'detail'}
        valueLabelDisplay="auto"
        disabled={!!running}
        slotProps={{ input: { 'aria-label': label, 'data-testid': `landmass-${key}` } as never }}
        onChange={(_e, v) => {
          sliders.current[key] = v as number;
          requestPreview();
        }}
      />
    </Box>
  );

  return (
    <Dialog open onClose={running ? undefined : close} maxWidth="md" fullWidth data-testid="landmass-wizard">
      <DialogTitle>Landmass wizard</DialogTitle>
      <DialogContent>
        {!layerId ? (
          <Alert severity="info">This map has no land layer. The landmass wizard is for atlas maps.</Alert>
        ) : (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3} sx={{ pt: 1 }}>
            <Box sx={{ flex: '1 1 60%', minWidth: 0 }}>
              <Box
                component="canvas"
                ref={canvasRef}
                width={pw}
                height={ph}
                data-testid="landmass-preview"
                sx={{ width: '100%', aspectRatio: `${pw} / ${ph}`, display: 'block', borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: `rgb(${WATER.join(',')})` }}
              />
              <Stack direction="row" spacing={2} sx={{ mt: 1, alignItems: 'baseline' }}>
                <Typography variant="body2">
                  Land: <b ref={landRef} data-testid="landmass-land-pct">-</b>
                  {mode === 'add' && ' (with existing land)'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  preview <span ref={msRef} />
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                {PATTERN_HINT[pattern]}. The preview is low resolution; the map gets full coastline detail.
                {projection === 'equirect' && ' Generated on the sphere, so coasts meet at the seam and the poles aren’t pinched.'}
              </Typography>
            </Box>
            <Stack spacing={1.25} sx={{ flex: '1 1 40%', minWidth: su(240) }}>
              <TextField
                select
                size="small"
                label="Pattern"
                value={pattern}
                disabled={!!running}
                onChange={(e) => setPattern(e.target.value as LandmassPattern)}
                slotProps={{ htmlInput: { 'data-testid': 'landmass-pattern' } }}
              >
                {LANDMASS_PATTERNS.map((p) => (
                  <MenuItem key={p} value={p}>
                    {PATTERN_LABEL[p]}
                  </MenuItem>
                ))}
              </TextField>
              {slider('roughness', 'Roughness', 'Smooth, round coasts .. ragged, broken ones', 0, 1, 0.01)}
              {slider('detail', 'Detail', 'Coastline detail (noise octaves)', DETAIL_MIN, DETAIL_MAX, 1)}
              {slider('waterLevel', 'Water level', 'Higher = more sea, less land', 0, 1, 0.01)}
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <TextField
                  size="small"
                  label="Seed"
                  type="number"
                  value={seed}
                  disabled={!!running}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) setSeed(Math.max(0, Math.min(4294967295, Math.floor(n))));
                  }}
                  slotProps={{ htmlInput: { min: 0, 'data-testid': 'landmass-seed' } }}
                  sx={{ flex: 1 }}
                />
                <Tooltip title="New random seed">
                  <span>
                    <IconButton aria-label="New random seed" data-testid="landmass-reroll" disabled={!!running} onClick={() => setSeed(randomSeed())}>
                      <CasinoIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              </Stack>
              <FormControlLabel control={<Switch checked={invert} disabled={!!running} onChange={(e) => setInvert(e.target.checked)} />} label="Invert (swap land and water)" />
              <ToggleButtonGroup size="small" exclusive fullWidth value={mode} disabled={!!running} onChange={(_e, v: LandmassMode | null) => v && setMode(v)} aria-label="Replace or add">
                <ToggleButton value="replace" data-testid="landmass-mode-replace">
                  Replace land
                </ToggleButton>
                <ToggleButton value="add" data-testid="landmass-mode-add">
                  Add to land
                </ToggleButton>
              </ToggleButtonGroup>
            </Stack>
          </Stack>
        )}
        {running && (
          <Box sx={{ mt: 2 }}>
            <LinearProgress variant="determinate" value={Math.round((running.done / Math.max(1, running.total)) * 100)} />
            <Typography variant="caption" color="text.secondary">
              Generating… {running.done}/{running.total} tiles. The map stays usable meanwhile; it lands as one undo step.
            </Typography>
          </Box>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        {running ? (
          <Button onClick={() => running.abort.abort()} data-testid="landmass-cancel">
            Cancel
          </Button>
        ) : (
          <Button onClick={close}>Close</Button>
        )}
        <Button variant="contained" onClick={generate} disabled={!layerId || !!running} data-testid="landmass-generate">
          Generate
        </Button>
      </DialogActions>
    </Dialog>
  );
}
