import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import {
  DEFAULT_ATLAS_SIZE,
  DEFAULT_BATTLEMAP_SQUARES,
  DEFAULT_PX_PER_SQUARE,
  MAX_CANVAS,
  MIN_CANVAS,
} from '../../editor/core/document/createDocument';
import type { MapMode, UnitName } from '../../editor/core/document/types';
import { editorPath } from '../../routes/paths';
import { useEffectiveHardware } from '../../store/useEditorUiStore';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import { useVttImport } from './useVttImport';
import { TemplatePicker, type TemplatePick } from './TemplatePicker';
import { createFromBuiltin, instantiateTemplate } from '../../editor/io/docOps';
import type { BuiltinTemplateId } from '../../editor/core/templates/builtins';
import { DEFAULT_EQUATOR, perPixelForEquator } from '../../editor/core/canvas/globeReady';
import { GlobeSizeOptions, MapShapePicker, type GlobeUnit, type MapShape } from './GlobeMapOptions';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import { requestStartUnexplored } from '../../editor/core/document/unexplored';

const ATLAS_PRESETS = [
  { label: '8K (8192 × 4096)', width: 8192, height: 4096 },
  { label: '8K square (8192 × 8192)', width: 8192, height: 8192 },
  { label: '4K (4096 × 2048)', width: 4096, height: 2048 },
  { label: '2K (2048 × 1024)', width: 2048, height: 1024 },
  { label: 'A3 at 300 dpi (4961 × 3508)', width: 4961, height: 3508 },
];

/** New map (Plan/06 §5): both modes, 8K by default (R3; 4K on the Low profile), units and grid.
 * Creates the project on the server and opens the editor. */
export function NewMapDialog({
  open,
  onClose,
  worldId,
  campaignId = null,
  defaultMode = 'atlas',
}: {
  open: boolean;
  onClose: () => void;
  worldId: string;
  campaignId?: string | null;
  defaultMode?: MapMode;
}) {
  const navigate = useNavigate();
  const create = useMapProjectStore((s) => s.create);
  const { profile } = useEffectiveHardware();
  const low = profile.defaultMapSize === 4096;
  const [mode, setMode] = useState<MapMode>(defaultMode);
  const [name, setName] = useState('');
  const [width, setWidth] = useState(low ? 4096 : DEFAULT_ATLAS_SIZE.width);
  const [height, setHeight] = useState(low ? 2048 : DEFAULT_ATLAS_SIZE.height);
  const [unitName, setUnitName] = useState<UnitName>('mi');
  const [perPixel, setPerPixel] = useState(0.5);
  const [squaresX, setSquaresX] = useState(low ? 29 : DEFAULT_BATTLEMAP_SQUARES);
  const [squaresY, setSquaresY] = useState(low ? 29 : DEFAULT_BATTLEMAP_SQUARES);
  const [pxPerSquare, setPxPerSquare] = useState(DEFAULT_PX_PER_SQUARE);
  // Plan/10 GLB3: atlas maps are Flat (any size) or a 2:1 World (globe).
  const [shape, setShape] = useState<MapShape>('flat');
  const [globeW, setGlobeW] = useState(low ? 4096 : 8192);
  const [globeUnit, setGlobeUnit] = useState<GlobeUnit>('km');
  const [equator, setEquator] = useState<number>(DEFAULT_EQUATOR.km);
  const globe = mode === 'atlas' && shape === 'globe';
  const [startUnexplored, setStartUnexplored] = useState(false);
  const [busy, setBusy] = useState(false);
  // Phase 9: start blank, or from a template (the 4 built-ins + your saved ones).
  const [source, setSource] = useState<'blank' | 'template'>('blank');
  const [pick, setPick] = useState<TemplatePick | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Phase 7: a .dd2vtt becomes a new battlemap (the picture locked in, walls, doors, lights).
  const vtt = useVttImport(() => ({ worldId, campaignId }));

  const bw = squaresX * pxPerSquare;
  const bh = squaresY * pxPerSquare;
  const finalW = globe ? globeW : mode === 'atlas' ? width : bw;
  const finalH = globe ? globeW / 2 : mode === 'atlas' ? height : bh;
  const tooBig = finalW > MAX_CANVAS || finalH > MAX_CANVAS;
  const tooSmall = finalW < MIN_CANVAS || finalH < MIN_CANVAS;
  const experimental = !tooBig && Math.max(finalW, finalH) > 8192;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (source === 'template') {
        if (!pick) return;
        const input = { worldId, campaignId, name: name.trim() || pick.name };
        const made = pick.kind === 'builtin' ? await createFromBuiltin(pick.id as BuiltinTemplateId, input) : await instantiateTemplate(pick.id, input);
        onClose();
        navigate(editorPath(made.worldId, made.projectId));
        return;
      }
      const row = await create({
        worldId,
        campaignId,
        name,
        mode,
        width: finalW,
        height: finalH,
        ...(mode === 'atlas' ? { units: globe ? { name: globeUnit, perPixel: perPixelForEquator(globeW, equator) } : { name: unitName, perPixel } } : { pxPerSquare, feetPerSquare: 5 }),
        ...(globe ? { projection: 'equirect' as const } : {}),
      });
      if (mode === 'atlas' && startUnexplored) requestStartUnexplored(row.id); // applied once the editor opens
      onClose();
      navigate(editorPath(worldId, row.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const num = (v: string) => Math.max(0, Math.round(Number(v) || 0));
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth={source === 'template' || mode === 'atlas' ? 'md' : 'sm'} fullWidth data-testid="new-map-dialog">
      <DialogTitle>New map</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <ToggleButtonGroup exclusive size="small" value={mode} onChange={(_, v: MapMode | null) => v && setMode(v)} aria-label="Map mode">
            <ToggleButton value="atlas">Atlas map</ToggleButton>
            <ToggleButton value="battlemap">Battlemap</ToggleButton>
          </ToggleButtonGroup>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={source}
            onChange={(_, v: 'blank' | 'template' | null) => {
              if (!v) return;
              setSource(v);
              setPick(null);
            }}
            aria-label="Start from"
          >
            <ToggleButton value="blank" data-testid="new-map-blank">
              Blank map
            </ToggleButton>
            <ToggleButton value="template" data-testid="new-map-from-template">
              From template
            </ToggleButton>
          </ToggleButtonGroup>
          <TextField size="small" label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder={mode === 'atlas' ? 'The Northern Reaches' : 'The Sunken Crypt'} slotProps={{ htmlInput: { 'data-testid': 'new-map-name' } }} />
          {source === 'template' ? (
            <TemplatePicker mode={mode} value={pick} onChange={setPick} />
          ) : mode === 'atlas' ? (
            <>
              <MapShapePicker value={shape} onChange={setShape} />
              {globe ? (
                <GlobeSizeOptions width={globeW} onWidth={setGlobeW} unit={globeUnit} onUnit={setGlobeUnit} equator={equator} onEquator={setEquator} />
              ) : (
            <>
              <TextField
                select
                size="small"
                label="Size preset"
                value={ATLAS_PRESETS.find((p) => p.width === width && p.height === height)?.label ?? ''}
                onChange={(e) => {
                  const p = ATLAS_PRESETS.find((x) => x.label === e.target.value);
                  if (p) {
                    setWidth(p.width);
                    setHeight(p.height);
                  }
                }}
              >
                {ATLAS_PRESETS.map((p) => (
                  <MenuItem key={p.label} value={p.label}>
                    {p.label}
                  </MenuItem>
                ))}
              </TextField>
              <Stack direction="row" spacing={1}>
                <TextField size="small" type="number" label="Width (px)" value={width} onChange={(e) => setWidth(num(e.target.value))} />
                <TextField size="small" type="number" label="Height (px)" value={height} onChange={(e) => setHeight(num(e.target.value))} />
              </Stack>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2">1 px =</Typography>
                <TextField size="small" type="number" value={perPixel} onChange={(e) => setPerPixel(Math.max(0.0001, Number(e.target.value) || 0.5))} sx={{ width: '8em' }} slotProps={{ htmlInput: { step: 0.1, 'aria-label': 'Distance per pixel' } }} />
                <TextField select size="small" value={unitName} onChange={(e) => setUnitName(e.target.value as UnitName)} sx={{ width: '6em' }} slotProps={{ htmlInput: { 'aria-label': 'Unit' } }}>
                  {(['mi', 'km', 'ft', 'm'] as UnitName[]).map((u) => (
                    <MenuItem key={u} value={u}>
                      {u}
                    </MenuItem>
                  ))}
                </TextField>
                <Typography variant="caption" color="text.secondary">
                  ≈ {Math.round(width * perPixel).toLocaleString()} {unitName} across
                </Typography>
              </Stack>
            </>
              )}
            </>
          ) : (
            <>
              <Stack direction="row" spacing={1}>
                <TextField size="small" type="number" label="Squares across" value={squaresX} onChange={(e) => setSquaresX(num(e.target.value))} />
                <TextField size="small" type="number" label="Squares down" value={squaresY} onChange={(e) => setSquaresY(num(e.target.value))} />
                <TextField size="small" type="number" label="px per square" value={pxPerSquare} onChange={(e) => setPxPerSquare(num(e.target.value))} helperText="140 is the VTT norm" />
              </Stack>
              <Typography variant="body2" color="text.secondary">
                {bw} × {bh} px · 5 ft per square
              </Typography>
            </>
          )}
          {source === 'blank' && mode === 'atlas' && (
            // Plan/10 GLB1: the whole map starts under the Unexplored blackout; reveal it as the party explores.
            <FormControlLabel
              control={<Checkbox size="small" checked={startUnexplored} onChange={(_, v) => setStartUnexplored(v)} slotProps={{ input: { 'data-testid': 'new-map-start-unexplored' } as Record<string, unknown> }} />}
              label={<Typography variant="body2">Start with everything unexplored <Typography component="span" variant="caption" color="text.secondary">- players see only what you reveal (F)</Typography></Typography>}
            />
          )}
          {source === 'blank' && tooBig && <Alert severity="error">The largest map is {MAX_CANVAS.toLocaleString()} px on a side.</Alert>}
          {source === 'blank' && tooSmall && <Alert severity="error">The smallest map is {MIN_CANVAS} px on a side.</Alert>}
          {source === 'blank' && experimental && <Alert severity="info">Over 8K is experimental (Plan R3): it works, with tighter memory headroom.</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
          {vtt.error && <Alert severity="error">Universal VTT import failed: {vtt.error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        {vtt.element}
        {mode === 'battlemap' && (
          <Button onClick={vtt.pick} disabled={busy || vtt.busy} sx={{ mr: 'auto' }} data-testid="new-map-import-vtt">
            {vtt.busy ? 'Importing…' : 'Import Universal VTT…'}
          </Button>
        )}
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void submit()} disabled={busy || (source === 'blank' ? tooBig || tooSmall : !pick)} data-testid="new-map-create">
          {busy ? 'Creating…' : 'Create'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
