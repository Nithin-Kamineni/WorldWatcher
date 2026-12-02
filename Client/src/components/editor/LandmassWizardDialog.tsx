import { useCallback, useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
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
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import CasinoIcon from '@mui/icons-material/Casino';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import RemoveIcon from '@mui/icons-material/Remove';
import { applyLandmass, landLayerId, type LandmassMode } from '../../editor/core/procgen/applyLandmass';
import { useLandmassWizardStore as useLandmassWizard, type LandmassWizardKind } from '../../store/useLandmassWizardStore';
import { DETAIL_MAX, DETAIL_MIN, LANDMASS_DEFAULTS, LANDMASS_PATTERNS, landFraction, normalizeLandmassParams, previewSize, randomSeed, type LandmassParams, type LandmassPattern } from '../../editor/core/procgen/landmass';
import { createLandmassPreviewer, type PreviewResult } from '../../editor/workers/procgenPool';
import { createWorldPreviewer } from '../../editor/workers/worldgenPool';
import { applyWorld, kmPerPxOf } from '../../editor/core/worldgen/applyWorld';
import { BIOME_LEGEND, PLATE_COLOURS, previewClimate, previewMasks, previewSpec, type WorldPreview } from '../../editor/core/worldgen/preview';
import { erosionLabel, iceCapsLabel, islandsLabel, lakesLabel, mountainsLabel, normalizeWorldSettings, rainfallLabel, riversLabel, spreadLabel, temperatureLabel, tiltLabel, volcanismLabel, WORLD_LIMITS, type WorldSettings } from '../../editor/core/worldgen/settings';
import { latitudeText } from '../../editor/core/newmap/mapKinds';
import { hexToRgb, previewBaseFromMasks, renderPreview, type PreviewBase, type PreviewInput } from '../../editor/core/newmap/preview';
import { effectiveThemeId, getTheme, themeSwatches } from '../../editor/core/theme/resolve';
import type { Editor } from '../../editor/core/Editor';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

/** Ctrl+G: the landmass wizard. Two generators behind one toggle:
 *
 *   World engine    Plan 12's tectonic world (plates, continents, relief, volcanoes) - land % hit
 *                   exactly, a landmass count, Land / Height / Biomes / Climate / Plates previews
 *                   (S4: Biomes and Climate are the engine's own). It replaces the map's land AND
 *                   heights as one "Generate world" undo step; the dialog closes at once and the
 *                   progress card in the corner takes over.
 *   Classic shapes  the Phase 2 noise-pattern wizard, unchanged (replace / add, one
 *                   "Generate landmass" step).
 *
 * Previews never run on the main thread: both generators preview through a coalescing worker,
 * and the sliders keep their own displayed value, so a drag re-renders one row, not the dialog. */
export function LandmassWizardDialog() {
  const open = useLandmassWizard((s) => s.open);
  if (!open) return null;
  return <WizardShell />;
}

type CloseFn = () => void;

function WizardShell() {
  const editor = useEditor();
  const kind = useLandmassWizard((s) => s.kind);
  const setKind = useLandmassWizard((s) => s.setKind);
  const [busy, setBusy] = useState(false);
  const closeRef = useRef<CloseFn | null>(null);
  const registerClose = useCallback((fn: CloseFn | null) => {
    closeRef.current = fn;
  }, []);
  // Battlemaps never open this (the rail and Ctrl+G are atlas-only); stand down if one does.
  if (editor.doc.mode !== 'atlas') return null;
  const close = () => {
    if (busy) return;
    if (closeRef.current) closeRef.current();
    else useLandmassWizard.getState().setOpen(false);
  };
  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth data-testid="landmass-wizard" data-kind={kind}>
      <DialogTitle component="div" sx={{ pb: 1 }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
          <Typography variant="h6" component="h2" sx={{ flex: 1 }}>
            Generate land
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={kind}
            disabled={busy}
            aria-label="Generator"
            onChange={(_e, v: LandmassWizardKind | null) => v && setKind(v)}
            sx={{ '& .MuiToggleButton-root': { textTransform: 'none', px: 1.5, py: 0.25 } }}
          >
            <ToggleButton value="world" data-testid="landmass-kind-world">
              World engine
            </ToggleButton>
            <ToggleButton value="classic" data-testid="landmass-kind-classic">
              Classic shapes
            </ToggleButton>
          </ToggleButtonGroup>
        </Stack>
      </DialogTitle>
      {kind === 'world' ? <WorldBody editor={editor} registerClose={registerClose} /> : <ClassicBody editor={editor} registerClose={registerClose} onBusy={setBusy} />}
    </Dialog>
  );
}

// ================================================================================ shared bits

/** The preview's frame: the Atlas desk behind the map, like the New map screen. */
const previewFrameSx = {
  width: '100%',
  display: 'block',
  borderRadius: 1,
  border: 1,
  borderColor: 'divider',
} as const;

function SeedField({ seed, onSeed, disabled, testId, rerollTestId }: { seed: number; onSeed: (s: number) => void; disabled?: boolean; testId: string; rerollTestId: string }) {
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
      <TextField
        size="small"
        label="Seed"
        type="number"
        value={seed}
        disabled={disabled}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onSeed(Math.max(0, Math.min(4294967295, Math.floor(n))));
        }}
        slotProps={{ htmlInput: { min: 0, 'data-testid': testId } }}
        sx={{ width: su(180) }}
      />
      <Tooltip title="New random seed">
        <span>
          <IconButton aria-label="New random seed" data-testid={rerollTestId} disabled={disabled} onClick={() => onSeed(randomSeed())}>
            <CasinoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Stack>
  );
}

// ================================================================================ world engine

type WorldView = 'land' | 'height' | 'biomes' | 'climate' | 'plates';
const WORLD_VIEWS: ReadonlyArray<{ id: WorldView; label: string }> = [
  { id: 'land', label: 'Land' },
  { id: 'height', label: 'Height' },
  { id: 'biomes', label: 'Biomes' },
  { id: 'climate', label: 'Climate' },
  { id: 'plates', label: 'Plates' },
];
const VIEW_CAPTION: Record<WorldView, string> = {
  land: 'Coastlines at the land share you asked for.',
  height: 'Relief from the plates: ranges where they collide, sea depth by distance from the coast.',
  biomes: 'Biomes from the climate: what Paint biomes lays on the map.',
  climate: 'Annual mean temperature, from latitude, tilt, height, winds and currents.',
  plates: 'Tectonic plates; land lighter, sea darker. Mountains rise where plates meet.',
};
const VOLCANO_COLOURS: Record<string, string> = { active: '#e4572e', dormant: '#f0b429', extinct: '#9a9a9a' };
/** Display canvas = preview px x this, so the dots stay round and crisp when the 256 px preview is scaled up. */
const DRAW_SCALE = 3;

/** Plates view: each plate's colour, land shaded lighter and sea darker, plate edges inked. */
function platesRgba(p: WorldPreview, mask: Uint8Array): Uint8ClampedArray {
  const { width: w, height: h, plates } = p;
  const pal = PLATE_COLOURS.map(hexToRgb);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const id = plates[i];
      const c = pal[id % pal.length];
      const a = mask[i] / 255;
      let r = 0;
      let g = 0;
      let b = 0;
      // land = 30 % toward white, sea = 45 % toward black, blended by the anti-aliased coast.
      const lr = c[0] + (255 - c[0]) * 0.3;
      const lg = c[1] + (255 - c[1]) * 0.3;
      const lb = c[2] + (255 - c[2]) * 0.3;
      const sr = c[0] * 0.55;
      const sg = c[1] * 0.55;
      const sb = c[2] * 0.55;
      r = sr + (lr - sr) * a;
      g = sg + (lg - sg) * a;
      b = sb + (lb - sb) * a;
      const right = x + 1 < w ? plates[i + 1] : id;
      const down = y + 1 < h ? plates[i + w] : id;
      if (right !== id || down !== id) {
        r *= 0.55;
        g *= 0.55;
        b *= 0.55;
      }
      const o = i * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
  return out;
}

function statsLine(p: WorldPreview): string {
  const n = p.masses.length;
  const parts = [`${Math.round(p.land * 100)}% land`, `${n} ${n === 1 ? 'continent' : 'continents'}`, `${p.islands} ${p.islands === 1 ? 'island' : 'islands'}`];
  if (p.highestM > 0) parts.push(`highest ${p.highestM.toLocaleString('en-US')} m`);
  return parts.join(' · ');
}

/** One labelled slider that owns its displayed value, so a drag re-renders only this row. */
function SettingSlider(props: { label: string; hint: string; initial: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void; testId: string }) {
  const { label, hint, initial, min, max, step, format, onChange, testId } = props;
  const [v, setV] = useState(initial);
  return (
    <Box>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Tooltip title={hint} placement="left">
          <Typography variant="body2">{label}</Typography>
        </Tooltip>
        <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }} data-testid={`${testId}-value`}>
          {format(v)}
        </Typography>
      </Stack>
      <Slider
        size="small"
        value={v}
        min={min}
        max={max}
        step={step}
        slotProps={{ input: { 'aria-label': label, 'data-testid': testId } as never }}
        onChange={(_e, x) => {
          const n = x as number;
          setV(n);
          onChange(n);
        }}
        sx={{ mt: -0.25, mb: -0.5 }}
      />
    </Box>
  );
}

/** A switch that owns its checked state (like SettingSlider). */
function SettingSwitch({ label, hint, initial, onChange, testId }: { label: string; hint: string; initial: boolean; onChange: (v: boolean) => void; testId: string }) {
  const [v, setV] = useState(initial);
  return (
    <FormControlLabel
      sx={{ ml: 0, justifyContent: 'space-between' }}
      labelPlacement="start"
      control={
        <Switch
          size="small"
          checked={v}
          onChange={(_e, c) => {
            setV(c);
            onChange(c);
          }}
          slotProps={{ input: { 'data-testid': testId } as never }}
        />
      }
      label={
        <Tooltip title={hint} placement="left">
          <Typography variant="body2">{label}</Typography>
        </Tooltip>
      }
    />
  );
}

/** A − n + stepper (whole numbers). */
function SettingStepper({ label, hint, initial, min, max, onChange, testId }: { label: string; hint: string; initial: number; min: number; max: number; onChange: (v: number) => void; testId: string }) {
  const [v, setV] = useState(initial);
  const step = (d: number) => {
    const n = Math.max(min, Math.min(max, v + d));
    if (n === v) return;
    setV(n);
    onChange(n);
  };
  return (
    <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Tooltip title={hint} placement="left">
        <Typography variant="body2">{label}</Typography>
      </Tooltip>
      <Stack direction="row" sx={{ alignItems: 'center', border: 1, borderColor: 'divider', borderRadius: 1 }}>
        <IconButton size="small" aria-label={`Fewer ${label.toLowerCase()}`} disabled={v <= min} onClick={() => step(-1)} data-testid={`${testId}-minus`}>
          <RemoveIcon fontSize="small" />
        </IconButton>
        <Typography variant="body2" sx={{ minWidth: su(28), textAlign: 'center', fontVariantNumeric: 'tabular-nums' }} data-testid={testId}>
          {v}
        </Typography>
        <IconButton size="small" aria-label={`More ${label.toLowerCase()}`} disabled={v >= max} onClick={() => step(1)} data-testid={`${testId}-plus`}>
          <AddIcon fontSize="small" />
        </IconButton>
      </Stack>
    </Stack>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

function WorldBody({ editor, registerClose }: { editor: Editor; registerClose: (fn: CloseFn | null) => void }) {
  const [initial] = useState<WorldSettings>(() => {
    const w = useLandmassWizard.getState().world;
    return normalizeWorldSettings({ ...w, seed: w.seed ? w.seed : randomSeed() });
  });
  // The live settings: a ref, so slider drags never re-render the dialog; the seed is state
  // because its text field is controlled.
  const settings = useRef<WorldSettings>(initial);
  const [seed, setSeed] = useState(initial.seed);
  const [view, setView] = useState<WorldView>('land');
  const [moreOpen, setMoreOpen] = useState(false);
  const viewRef = useRef(view);

  const canvas = editor.doc.canvas;
  const sphere = canvas.projection === 'equirect';
  const { width: pw, height: ph } = sphere ? { width: 256, height: 128 } : previewSize(canvas.width, canvas.height, 256);
  const aspect = canvas.width / Math.max(1, canvas.height);

  // What S1's preview views need besides the masks; built once per open.
  const [input] = useState<PreviewInput>(() => {
    const theme = getTheme(effectiveThemeId(editor.doc.themeId, 'atlas'));
    const [water, ground, coast] = theme ? themeSwatches(theme) : ['#2b4a6b', '#d8c9a3', '#3a3a3a'];
    return {
      land: { pattern: LANDMASS_DEFAULTS.pattern, roughness: LANDMASS_DEFAULTS.roughness, detail: LANDMASS_DEFAULTS.detail, seed: 0, landPct: 30 },
      gridW: pw,
      gridH: ph,
      projection: sphere ? 'equirect' : 'flat',
      canvasW: canvas.width,
      kmPerPx: kmPerPxOf(editor),
      relief: 'some',
      climate: { temperature: 14, rainfall: 0.5 },
      latitudes: sphere ? [90, -90] : [60, 20],
      realms: 1,
      colours: { water, ground, coast },
    };
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const statsRef = useRef<HTMLSpanElement | null>(null);
  const msRef = useRef<HTMLSpanElement | null>(null);
  const latest = useRef<{ preview: WorldPreview; base: PreviewBase } | null>(null);
  const scratch = useRef<HTMLCanvasElement | null>(null);

  const draw = useCallback(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext('2d');
    const l = latest.current;
    if (!cv || !ctx || !l) return;
    const { preview: p, base } = l;
    const v = viewRef.current;
    const rgba = v === 'plates' ? platesRgba(p, base.mask) : renderPreview(base, v);
    const sc = scratch.current ?? (scratch.current = document.createElement('canvas'));
    sc.width = p.width;
    sc.height = p.height;
    sc.getContext('2d')?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(sc, 0, 0, cv.width, cv.height);
    if (v === 'land' || v === 'height') {
      const kx = cv.width / p.width;
      const ky = cv.height / p.height;
      const r = Math.max(2, DRAW_SCALE * 0.9);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      for (const vo of p.volcanoes) {
        ctx.fillStyle = VOLCANO_COLOURS[vo.activity] ?? VOLCANO_COLOURS.extinct;
        ctx.beginPath();
        ctx.arc((vo.x + 0.5) * kx, (vo.y + 0.5) * ky, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    cv.dataset.view = v;
    cv.dataset.landPct = String(Math.round(p.land * 100));
  }, []);

  const previewer = useRef<ReturnType<typeof createWorldPreviewer> | null>(null);
  const request = useCallback(() => {
    previewer.current?.request(previewSpec(settings.current, sphere ? 'sphere' : 'flat', aspect, pw, ph));
  }, [sphere, aspect, pw, ph]);

  useEffect(() => {
    const p = createWorldPreviewer((r) => {
      if (r.width !== pw || r.height !== ph) return;
      const { mask, elev } = previewMasks(r, sphere);
      latest.current = { preview: r, base: previewBaseFromMasks(input, mask, elev, previewClimate(r)) };
      draw();
      if (statsRef.current) statsRef.current.textContent = statsLine(r);
      if (msRef.current) msRef.current.textContent = `preview ${Math.round(r.ms)} ms`;
    });
    previewer.current = p;
    return () => {
      p.dispose();
      previewer.current = null;
    };
  }, [draw, input, pw, ph, sphere]);

  useEffect(() => {
    settings.current = { ...settings.current, seed };
    request();
  }, [seed, request]);

  useEffect(() => {
    viewRef.current = view;
    draw();
  }, [view, draw]);

  const set = useCallback(
    (patch: Partial<WorldSettings>) => {
      settings.current = { ...settings.current, ...patch };
      request();
    },
    [request],
  );

  const current = () => normalizeWorldSettings({ ...settings.current, seed });

  useEffect(() => {
    registerClose(() => {
      const s = useLandmassWizard.getState();
      s.rememberWorld({ ...settings.current });
      s.setOpen(false);
    });
    return () => registerClose(null);
  }, [registerClose]);

  const generate = () => {
    const s = current();
    const store = useLandmassWizard.getState();
    store.rememberWorld(s);
    store.setKind('world');
    store.setOpen(false);
    // The progress card in the corner shows the run (with Stop); the dialog does not wait.
    void applyWorld(editor, s).catch((e: unknown) => {
      if (e instanceof Error && e.name === 'AbortError') return;
      editor.notify(`Could not generate the world: ${e instanceof Error ? e.message : String(e)}`, 'error');
    });
  };

  const hasLand = !!landLayerId(editor);

  return (
    <>
      <DialogContent sx={{ pt: 0 }}>
        {!hasLand ? (
          <Alert severity="info">This map has no land layer to generate into.</Alert>
        ) : (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3} sx={{ pt: 0.5 }}>
            <Box sx={{ flex: '1 1 60%', minWidth: 0 }}>
              <Tabs
                value={view}
                onChange={(_e, v: WorldView) => setView(v)}
                aria-label="Preview"
                sx={{ minHeight: 0, mb: 1, '& .MuiTab-root': { minHeight: su(36), minWidth: 0, px: 1.5, textTransform: 'none' } }}
              >
                {WORLD_VIEWS.map((v) => (
                  <Tab key={v.id} value={v.id} label={v.label} data-testid={`world-preview-tab-${v.id}`} />
                ))}
              </Tabs>
              <Box sx={(t) => ({ borderRadius: 1.5, p: 1, background: `radial-gradient(ellipse at center, ${t.palette.atlas.deskGlow} 0%, ${t.palette.atlas.desk} 80%)` })}>
                <Box
                  component="canvas"
                  ref={canvasRef}
                  width={pw * DRAW_SCALE}
                  height={ph * DRAW_SCALE}
                  data-testid="world-preview"
                  sx={{ ...previewFrameSx, aspectRatio: `${pw} / ${ph}`, bgcolor: input.colours.water, boxShadow: '0 4px 18px rgba(0,0,0,0.25)' }}
                />
              </Box>
              <Typography variant="body2" sx={{ mt: 1, fontVariantNumeric: 'tabular-nums' }} data-testid="world-stats">
                <span ref={statsRef}>Building the preview…</span>
              </Typography>
              <Stack direction="row" spacing={1.5} sx={{ mt: 0.25, alignItems: 'center', flexWrap: 'wrap', rowGap: 0.25 }}>
                <Typography variant="caption" color="text.secondary" sx={{ flex: 1, minWidth: su(200) }}>
                  {VIEW_CAPTION[view]}
                </Typography>
                {view === 'biomes' && (
                  <Stack direction="row" aria-label="Biomes" data-testid="world-biome-legend" sx={{ flexWrap: 'wrap', columnGap: 1.25, rowGap: 0.25, width: '100%' }}>
                    {BIOME_LEGEND.map((b) => (
                      <Typography key={b.id} variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                        <Box component="span" sx={{ width: su(9), height: su(9), borderRadius: '2px', bgcolor: b.colour, mr: 0.5, border: '1px solid rgba(0,0,0,0.2)' }} />
                        {b.name}
                      </Typography>
                    ))}
                  </Stack>
                )}
                {(view === 'land' || view === 'height') && (
                  <Stack direction="row" spacing={1} aria-label="Volcanoes">
                    {(['active', 'dormant', 'extinct'] as const).map((a) => (
                      <Typography key={a} variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                        <Box component="span" sx={{ width: su(8), height: su(8), borderRadius: '50%', bgcolor: VOLCANO_COLOURS[a], mr: 0.5, border: '1px solid rgba(0,0,0,0.4)' }} />
                        {a}
                      </Typography>
                    ))}
                  </Stack>
                )}
              </Stack>
              <Typography variant="caption" color="text.disabled" sx={{ display: 'block', mt: 0.25 }}>
                {sphere ? 'Whole globe, ' : ''}low resolution; the map gets full detail. <span ref={msRef} />
              </Typography>
            </Box>
            <Stack spacing={1.25} sx={{ flex: '1 1 40%', minWidth: su(240) }} data-testid="world-controls">
              <SettingSlider
                label="Land vs sea"
                hint="Share of the surface that is land - hit exactly"
                initial={initial.landPct}
                min={WORLD_LIMITS.landPct[0]}
                max={WORLD_LIMITS.landPct[1]}
                step={1}
                format={(v) => `${v}% land`}
                onChange={(v) => set({ landPct: v })}
                testId="world-landPct"
              />
              <SettingStepper
                label="Landmasses"
                hint="How many continents grow from the plates"
                initial={initial.continents}
                min={WORLD_LIMITS.continents[0]}
                max={WORLD_LIMITS.continents[1]}
                onChange={(v) => set({ continents: v })}
                testId="world-continents"
              />
              <SettingSlider label="Landmass sizes" hint="All about equal .. one giant and a few small ones" initial={initial.sizeSpread} min={0} max={1} step={0.01} format={spreadLabel} onChange={(v) => set({ sizeSpread: v })} testId="world-sizeSpread" />
              <SettingSlider label="Islands" hint="None .. many small islands off the coasts" initial={initial.islands} min={0} max={1} step={0.01} format={islandsLabel} onChange={(v) => set({ islands: v })} testId="world-islands" />
              <SettingSlider label="Mountains" hint="Low worn ranges .. towering young ones" initial={initial.mountains} min={0} max={1} step={0.01} format={mountainsLabel} onChange={(v) => set({ mountains: v })} testId="world-mountains" />
              <SettingSlider label="Volcanism" hint="None .. hotspot chains, arc and rift volcanoes" initial={initial.volcanism} min={0} max={1} step={0.01} format={volcanismLabel} onChange={(v) => set({ volcanism: v })} testId="world-volcanism" />
              <Box>
                <Button
                  size="small"
                  color="inherit"
                  onClick={() => setMoreOpen((o) => !o)}
                  aria-expanded={moreOpen}
                  data-testid="world-more"
                  startIcon={<ChevronRightIcon sx={{ transition: 'transform 150ms', transform: moreOpen ? 'rotate(90deg)' : 'none' }} />}
                  sx={{ textTransform: 'none', color: 'text.secondary', px: 0.5 }}
                >
                  More
                </Button>
                <Collapse in={moreOpen}>
                  <Stack spacing={1.25} sx={{ pt: 0.5 }}>
                    <SettingSlider
                      label="Plates"
                      hint="Tectonic plates: more plates, more and shorter mountain ranges"
                      initial={initial.plates}
                      min={WORLD_LIMITS.plates[0]}
                      max={WORLD_LIMITS.plates[1]}
                      step={1}
                      format={(v) => String(v)}
                      onChange={(v) => set({ plates: v })}
                      testId="world-plates"
                    />
                    <SettingSlider label="Coastline roughness" hint="Smooth coasts .. fjords and peninsulas" initial={initial.roughness} min={0} max={1} step={0.01} format={pct} onChange={(v) => set({ roughness: v })} testId="world-roughness" />
                    <SettingSlider label="Erosion" hint="Young sharp ranges .. old worn ones with river-cut valleys" initial={initial.erosion} min={0} max={1} step={0.01} format={erosionLabel} onChange={(v) => set({ erosion: v })} testId="world-erosion" />
                    <SettingSlider label="Rivers" hint="A few big rivers .. dense networks; they join downhill and split only in deltas" initial={initial.rivers} min={0} max={1} step={0.01} format={riversLabel} onChange={(v) => set({ rivers: v })} testId="world-rivers" />
                    <SettingSlider label="Lakes" hint="None .. many; dry closed basins become salt lakes and salt flats" initial={initial.lakes} min={0} max={1} step={0.01} format={lakesLabel} onChange={(v) => set({ lakes: v })} testId="world-lakes" />
                    <Typography variant="overline" color="text.secondary" sx={{ pt: 0.5, lineHeight: 1.5 }}>
                      Climate
                    </Typography>
                    <SettingSlider
                      label="Temperature"
                      hint="The world's mean surface temperature: ice age .. hothouse (Earth 14 °C)"
                      initial={initial.temperature}
                      min={WORLD_LIMITS.temperature[0]}
                      max={WORLD_LIMITS.temperature[1]}
                      step={0.5}
                      format={(v) => `${temperatureLabel(v)} · ${v} °C`}
                      onChange={(v) => set({ temperature: v })}
                      testId="world-temperature"
                    />
                    <SettingSlider label="Rainfall" hint="Arid .. soaked; winds, currents and mountains decide where it falls" initial={initial.rainfall} min={0} max={1} step={0.01} format={rainfallLabel} onChange={(v) => set({ rainfall: v })} testId="world-rainfall" />
                    <SettingSlider
                      label="Tilt & seasons"
                      hint="Axial tilt: how wide the tropics and polar circles are and how harsh winters get (Earth 23.5°)"
                      initial={initial.tilt}
                      min={WORLD_LIMITS.tilt[0]}
                      max={WORLD_LIMITS.tilt[1]}
                      step={0.5}
                      format={(v) => `${v}° · ${tiltLabel(v)}`}
                      onChange={(v) => set({ tilt: v })}
                      testId="world-tilt"
                    />
                    <SettingSlider label="Ice caps" hint="Less .. more ice than the temperature alone gives" initial={initial.iceCaps} min={-1} max={1} step={0.05} format={iceCapsLabel} onChange={(v) => set({ iceCaps: v })} testId="world-iceCaps" />
                    <SettingSlider label="Moons" hint="Moons raise the tides" initial={initial.moons} min={WORLD_LIMITS.moons[0]} max={WORLD_LIMITS.moons[1]} step={1} format={(v) => (v === 0 ? 'none' : String(v))} onChange={(v) => set({ moons: v })} testId="world-moons" />
                    {!sphere && (
                      <>
                        <SettingSlider label="Top edge" hint="Latitude of the map's top edge (north +)" initial={initial.latNorth} min={-90} max={90} step={1} format={latitudeText} onChange={(v) => set({ latNorth: v })} testId="world-latNorth" />
                        <SettingSlider label="Bottom edge" hint="Latitude of the map's bottom edge" initial={initial.latSouth} min={-90} max={90} step={1} format={latitudeText} onChange={(v) => set({ latSouth: v })} testId="world-latSouth" />
                      </>
                    )}
                    <SettingSwitch label="Paint biomes" hint="Paint the biomes onto a Biomes texture layer" initial={initial.paintBiomes} onChange={(v) => set({ paintBiomes: v })} testId="world-paintBiomes" />
                  </Stack>
                </Collapse>
              </Box>
            </Stack>
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
        <SeedField seed={seed} onSeed={setSeed} testId="world-seed" rerollTestId="world-reroll" />
        <Box sx={{ flex: 1 }} />
        <Typography variant="caption" color="text.secondary" sx={{ textAlign: 'right', maxWidth: su(220) }}>
          Replaces this map’s land, heights, rivers and lakes (one undo step)
        </Typography>
        <Button
          onClick={() => {
            const s = useLandmassWizard.getState();
            s.rememberWorld(current());
            s.setOpen(false);
          }}
        >
          Close
        </Button>
        <Button variant="contained" onClick={generate} disabled={!hasLand} data-testid="world-generate">
          Generate
        </Button>
      </DialogActions>
    </>
  );
}

// ================================================================================ classic shapes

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

/** The Phase 2 wizard (Plan/03 §4, Wonderdraft's "Landmass Wizard" + a live preview, land %, and
 * replace / add). The sliders are uncontrolled and the preview is drawn straight onto a canvas
 * by a coalescing worker, so dragging a slider never re-renders React. Generate runs on the
 * worker pool and lands as one "Generate landmass" undo step. */
function ClassicBody({ editor, registerClose, onBusy }: { editor: Editor; registerClose: (fn: CloseFn | null) => void; onBusy: (busy: boolean) => void }) {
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

  const isRunning = !!running;
  useEffect(() => {
    onBusy(isRunning);
  }, [isRunning, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);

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

  const close = useCallback(() => {
    running?.abort.abort();
    remember({ ...params(), mode });
    setOpen(false);
  }, [running, remember, params, mode, setOpen]);

  useEffect(() => {
    registerClose(close);
    return () => registerClose(null);
  }, [registerClose, close]);

  const generate = () => {
    const abort = new AbortController();
    const p = params();
    remember({ ...p, mode });
    useLandmassWizard.getState().setKind('classic');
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
    <>
      <DialogContent sx={{ pt: 0 }}>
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
                sx={{ ...previewFrameSx, aspectRatio: `${pw} / ${ph}`, bgcolor: `rgb(${WATER.join(',')})` }}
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
              <SeedField seed={seed} onSeed={setSeed} disabled={!!running} testId="landmass-seed" rerollTestId="landmass-reroll" />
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
      <DialogActions sx={{ px: 3, pb: 2 }}>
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
    </>
  );
}
