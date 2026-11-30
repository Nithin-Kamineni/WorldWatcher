/** Custom brush tips (Phase 9) in the land / colour / texture brush options: Round (the built-in
 * falloff) or one of your uploaded tips, plus "Upload tip…" with its spacing, scatter and rotation
 * jitter. Tips are a global custom library (editor assets of kind 'brush'); which one is active is
 * UI state (core/paint/customBrush.ts), shared by the three brushes. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import { uploadBrushTip } from '../../api/resources/editorAssets';
import type { CustomBrushRow } from '../../editor/core/automation/outputCommands';
import { activeCustomBrush, subscribeCustomBrush } from '../../editor/core/paint/customBrush';
import { listBrushes, useBrush as activateBrush } from '../../editor/io/outputService';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

export const CUSTOM_TIP_TOOLS = new Set(['landBrush', 'landEraser', 'colourBrush', 'colourEraser', 'textureBrush', 'textureEraser']);

export function BrushTipPicker() {
  const editor = useEditor();
  const active = useSyncExternalStore(subscribeCustomBrush, () => activeCustomBrush(editor)?.brush.id ?? null);
  const [brushes, setBrushes] = useState<CustomBrushRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upload, setUpload] = useState(false);
  const refresh = useCallback(() => {
    listBrushes()
      .then(setBrushes)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(refresh, [refresh]);

  const choose = (id: string | null) => {
    setError(null);
    activateBrush(editor, id).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  const tile = (id: string | null, label: string, img: string | null) => (
    <Tooltip key={id ?? 'round'} title={label}>
      <ButtonBase
        onClick={() => choose(id)}
        aria-pressed={active === id}
        data-testid={`brush-tip-${id ?? 'round'}`}
        sx={{ width: su(40), height: su(40), borderRadius: 1, border: 2, borderColor: active === id ? 'primary.main' : 'divider', bgcolor: 'background.default', overflow: 'hidden' }}
      >
        {img ? (
          <Box component="img" src={img} alt="" sx={{ width: '85%', height: '85%', objectFit: 'contain', filter: 'grayscale(1)' }} />
        ) : (
          <Box sx={{ width: '62%', height: '62%', borderRadius: '50%', background: 'radial-gradient(circle, currentColor 35%, transparent 72%)', color: 'text.primary' }} />
        )}
      </ButtonBase>
    </Tooltip>
  );

  return (
    <Box sx={{ mt: 1 }} data-testid="brush-tips">
      <Typography variant="caption" color="text.secondary">
        Brush tip
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75, mt: 0.5 }}>
        {tile(null, 'Round (hardness falloff)', null)}
        {(brushes ?? []).map((b) => tile(b.id, `${b.name} · spacing ${b.spacing}, scatter ${b.scatter}, rotation ${Math.round(b.rotationJitter * 360)}°`, b.thumbUrl))}
        <Tooltip title="Upload a tip image (PNG/WebP; transparency or dark = paint)">
          <ButtonBase onClick={() => setUpload(true)} data-testid="brush-tip-upload" sx={{ width: su(40), height: su(40), borderRadius: 1, border: 2, borderStyle: 'dashed', borderColor: 'divider' }}>
            <AddIcon fontSize="small" />
          </ButtonBase>
        </Tooltip>
      </Stack>
      {error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
      <UploadTipDialog
        open={upload}
        onClose={(id) => {
          setUpload(false);
          if (id) {
            refresh();
            choose(id);
          }
        }}
      />
    </Box>
  );
}

function UploadTipDialog({ open, onClose }: { open: boolean; onClose: (newId: string | null) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [spacing, setSpacing] = useState(0.25);
  const [scatter, setScatter] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const preview = file ? URL.createObjectURL(file) : null;
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  useEffect(() => {
    if (!open) return;
    setFile(null);
    setError(null);
    setName('');
  }, [open]);
  const go = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const row = await uploadBrushTip(file, { name: name.trim() || undefined, spacing, scatter, rotationJitter: rotation });
      onClose(row.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const row = (label: string, value: number, set: (v: number) => void, min: number, max: number, step: number, fmt: (v: number) => string) => (
    <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
      <Typography variant="body2" sx={{ width: su(120) }}>
        {label}
      </Typography>
      <Slider size="small" min={min} max={max} step={step} value={value} onChange={(_e, v) => set(v as number)} />
      <Typography variant="caption" sx={{ width: su(48), textAlign: 'right' }}>
        {fmt(value)}
      </Typography>
    </Stack>
  );
  return (
    <Dialog open={open} onClose={busy ? undefined : () => onClose(null)} maxWidth="xs" fullWidth>
      <DialogTitle>New brush tip</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 1 }}>
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
            <ButtonBase onClick={() => input.current?.click()} sx={{ width: su(88), height: su(88), border: 2, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
              {preview ? <Box component="img" src={preview} alt="" sx={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <Typography variant="caption">Pick PNG</Typography>}
            </ButtonBase>
            <TextField size="small" label="Name" value={name} onChange={(e) => setName(e.target.value)} sx={{ flex: 1 }} />
          </Stack>
          <input
            ref={input}
            type="file"
            accept="image/png,image/webp"
            hidden
            data-testid="brush-tip-file"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = '';
              setFile(f);
              if (f && !name) setName(f.name.replace(/\.[^.]+$/, ''));
            }}
          />
          {row('Spacing', spacing, setSpacing, 0.05, 2, 0.05, (v) => `${Math.round(v * 100)}%`)}
          {row('Scatter', scatter, setScatter, 0, 2, 0.05, (v) => `${Math.round(v * 100)}%`)}
          {row('Rotation jitter', rotation, setRotation, 0, 1, 0.05, (v) => `${Math.round(v * 360)}°`)}
          <Typography variant="caption" color="text.secondary">
            Transparent pixels don’t paint; an opaque image paints where it is dark. The tip is shared by the land, colour and texture brushes.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => onClose(null)} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void go()} disabled={!file || busy} data-testid="brush-tip-save">
          {busy ? 'Uploading…' : 'Add brush'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
