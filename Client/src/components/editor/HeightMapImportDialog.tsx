/** Map menu › Import height map… (checklist F12). A grey picture becomes the map's heights, and
 * optionally its coast, as ONE undo step: one registry batch of `elevation.fromImage` (and
 * `land.fromImage`) through `runCommandsInApp` - the palette's and the chat's path, so the Activity
 * log shows it like any other batch.
 *
 * With "Also set the coast" on, grey at or below the sea level is sea and the heights are
 * stretched so the sea level is height 0 and white the highest point: otherwise every coast would
 * start halfway up a mountain. Off, grey maps to height as it is (black = sea level). */
import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import ImageIcon from '@mui/icons-material/Image';
import type { Editor } from '../../editor/core/Editor';
import type { CommandCall } from '../../editor/core/automation/registry';
import { su } from '../../theme/uiScale';

const ACCEPT = 'image/png,image/jpeg,image/webp';
/** Long edge of the preview's own pixels (CSS size is set separately). */
const PREVIEW_PX = 320;
/** Sea in the preview: a calm blue that reads on both themes over grey land. */
const SEA_RGB = [58, 104, 150] as const;

type Mode = 'replace' | 'add';

interface Decoded {
  file: File;
  url: string;
  width: number;
  height: number;
  /** Red channel at preview size. */
  grey: Uint8Array;
  pw: number;
  ph: number;
}

async function decode(file: File): Promise<Decoded> {
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error('That file is not a picture this browser can read (PNG, JPEG or WebP).');
  });
  try {
    const k = Math.min(1, PREVIEW_PX / Math.max(bmp.width, bmp.height));
    const pw = Math.max(1, Math.round(bmp.width * k));
    const ph = Math.max(1, Math.round(bmp.height * k));
    const c = new OffscreenCanvas(pw, ph);
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Could not read the picture (no 2D canvas).');
    ctx.drawImage(bmp, 0, 0, pw, ph);
    const rgba = ctx.getImageData(0, 0, pw, ph).data;
    const grey = new Uint8Array(pw * ph);
    for (let i = 0; i < grey.length; i++) grey[i] = rgba[i * 4];
    return {
      file,
      url: URL.createObjectURL(file),
      width: bmp.width,
      height: bmp.height,
      grey,
      pw,
      ph,
    };
  } finally {
    bmp.close();
  }
}

/** elevation.fromImage's ramp is `(g - threshold) * 255 / softness + 127.5`; this puts 0 at the
 * sea level and 255 at white. */
function stretchAboveSea(seaLevel: number): {
  threshold: number;
  softness: number;
} {
  const softness = Math.max(1, 255 - seaLevel);
  return {
    threshold: Math.min(255, Math.round(seaLevel + softness / 2)),
    softness,
  };
}

export function HeightMapImportDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [img, setImg] = useState<Decoded | null>(null);
  const [mode, setMode] = useState<Mode>('replace');
  const [coast, setCoast] = useState(true);
  const [sea, setSea] = useState(32);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Revoke the object URL when the picture changes or the dialog goes.
  useEffect(
    () => () => {
      if (img) URL.revokeObjectURL(img.url);
    },
    [img],
  );

  // Redraw the preview: grey heights, the sea in blue when the coast comes from the picture.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !img) return;
    c.width = img.pw;
    c.height = img.ph;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const out = ctx.createImageData(img.pw, img.ph);
    const { threshold, softness } = stretchAboveSea(sea);
    for (let i = 0; i < img.grey.length; i++) {
      const g = img.grey[i];
      const o = i * 4;
      if (coast && g <= sea) {
        out.data[o] = SEA_RGB[0];
        out.data[o + 1] = SEA_RGB[1];
        out.data[o + 2] = SEA_RGB[2];
      } else {
        const h = coast ? Math.max(0, Math.min(255, Math.round(((g - threshold) * 255) / softness + 127.5))) : g;
        out.data[o] = out.data[o + 1] = out.data[o + 2] = h;
      }
      out.data[o + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  }, [img, coast, sea]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setImg(await decode(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const apply = async () => {
    if (!img) return;
    setBusy(true);
    setError(null);
    try {
      const calls: CommandCall[] = [];
      // A two-grey-level ramp: `sea` itself lands at 0 (sea), `sea + 1` at 128 (land), and the
      // bilinear sampling in between gives the coast a soft edge rather than stair-steps.
      if (coast) calls.push({ name: 'land.fromImage', args: { url: img.url, mode, threshold: Math.min(255, sea + 1), softness: 2 } });
      calls.push({ name: 'elevation.fromImage', args: { url: img.url, mode, ...(coast ? stretchAboveSea(sea) : {}) } });
      const { runCommandsInApp } = await import('../../automation/rendererHost');
      const res = await runCommandsInApp(calls, { label: 'Import height map', source: 'palette', navigate: () => undefined });
      if (!res.ok) throw new Error(res.error ?? 'The import failed.');
      editor.notify(coast ? 'Height map imported - heights and coast. Undo takes both back.' : 'Height map imported. Undo takes it back.', 'success');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const aspectWarn = img && Math.abs(img.width / img.height - editor.doc.canvas.width / editor.doc.canvas.height) > 0.02;

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="heightmap-import-dialog">
      <DialogTitle>Import height map</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">
            A greyscale picture: white is high, black is low. It is stretched over the whole map.
          </Typography>
          <input ref={inputRef} type="file" accept={ACCEPT} hidden data-testid="heightmap-file" onChange={(e) => void pick(e.target.files?.[0])} />
          <Box>
            <Box
              role="button"
              tabIndex={0}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  inputRef.current?.click();
                }
              }}
              data-testid="heightmap-pick"
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: su(160),
                borderRadius: 1,
                border: '1px dashed',
                borderColor: 'divider',
                bgcolor: 'action.hover',
                cursor: 'pointer',
                overflow: 'hidden',
                '&:hover, &:focus-visible': {
                  borderColor: 'primary.main',
                  outline: 'none',
                },
              }}
            >
              {img ? (
                <Box
                  component="canvas"
                  ref={canvasRef}
                  data-testid="heightmap-preview"
                  sx={{
                    display: 'block',
                    maxWidth: '100%',
                    maxHeight: su(240),
                    imageRendering: 'auto',
                  }}
                />
              ) : (
                <Stack spacing={0.5} sx={{ alignItems: 'center', color: 'text.secondary', py: 2 }}>
                  <ImageIcon />
                  <Typography variant="body2">Choose a PNG, JPEG or WebP…</Typography>
                </Stack>
              )}
            </Box>
            {img && (
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.75 }}>
                {img.file.name} · {img.width.toLocaleString('en-US')} × {img.height.toLocaleString('en-US')} px · click to choose another
              </Typography>
            )}
          </Box>
          {aspectWarn && (
            <Alert severity="info" variant="outlined">
              The picture's shape differs from the map's, so it will be stretched to fit.
            </Alert>
          )}

          <Box>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
              Heights
            </Typography>
            <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v: Mode | null) => v && setMode(v)} fullWidth>
              <ToggleButton value="replace" data-testid="heightmap-mode-replace">
                Replace
              </ToggleButton>
              <ToggleButton value="add" data-testid="heightmap-mode-add">
                Add to what's there
              </ToggleButton>
            </ToggleButtonGroup>
          </Box>

          <Box>
            <FormControlLabel control={<Switch checked={coast} onChange={(e) => setCoast(e.target.checked)} data-testid="heightmap-coast" />} label="Also set the coast from it" />
            {coast && (
              <Box sx={{ px: 1 }}>
                <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
                  <Typography variant="caption" color="text.secondary">
                    Sea level
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                    grey {sea}
                  </Typography>
                </Stack>
                <Slider size="small" min={0} max={254} value={sea} onChange={(_, v) => setSea(v as number)} data-testid="heightmap-sea" aria-label="Sea level" />
              </Box>
            )}
            <Typography variant="caption" color="text.secondary" component="div">
              {coast
                ? mode === 'replace'
                  ? 'Grey at or below the sea level becomes sea and the rest land; heights are stretched so the coast is 0 and white is the highest peak.'
                  : 'Land above the sea level is added to the coast you have; heights are stretched so the coast is 0 and white is the highest peak.'
                : 'Your coast stays. Grey maps straight to height (black = sea level); heights show on land only.'}
            </Typography>
          </Box>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void apply()} disabled={!img || busy} startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined} data-testid="heightmap-apply">
          Import
        </Button>
      </DialogActions>
    </Dialog>
  );
}
