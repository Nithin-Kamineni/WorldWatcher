import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { getActiveEditor } from '../../automation/activeEditor';
import { planGlobeReady } from '../../editor/core/canvas/globeReady';
import { MAX_CANVAS } from '../../editor/core/document/createDocument';
import { makeGlobeReady } from '../../editor/io/docOps';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { setCanvasUi, useCanvasUi } from './canvasUi';

const fmt = (n: number) => n.toLocaleString('en-US');
const pct = (v: number, of: number) => `${(v / of) * 100}%`;

/** Mounted by CanvasSizeHost; the Map menu opens it (canvasUi.openGlobeReady). */
export function GlobeReadyHost({ onNotice }: { onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void }) {
  const ui = useCanvasUi();
  if (!ui.globeReady) return null;
  return <GlobeReadyDialog onClose={() => setCanvasUi({ globeReady: false })} onNotice={onNotice} />;
}

/** A one-off thumbnail of the map as it is now (one renderRegion readback when the dialog opens). */
function useMapThumbnail(width: number, height: number): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const scene = getActiveEditor()?.scene;
    if (!scene || scene.stale) return;
    const scale = 640 / Math.max(width, height);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    try {
      const px = scene.renderRegion(0, 0, w, h, scale);
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      cv.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, w * h * 4), w, h), 0, 0);
      setUrl(cv.toDataURL('image/png'));
    } catch {
      setUrl(null); // graphics restarting: the preview shows the outline only
    }
  }, [width, height]);
  return url;
}

/** "Make globe-ready" (Plan/10 GLB3): pad an atlas map to 2:1 with ocean (optionally marked
 * Unexplored) and make it a globe map. Saves and snapshots first; one undo step. */
function GlobeReadyDialog({ onClose, onNotice }: { onClose: () => void; onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void }) {
  const editor = useEditor();
  const { width, height } = editor.doc.canvas;
  const ocean = editor.doc.background.colour;
  const [frac, setFrac] = useState(0.5);
  const [mark, setMark] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const across = width < 2 * height; // the width grows (else the height does)
  const gp = useMemo(() => planGlobeReady({ width, height }, across ? { x: frac, y: 0.5 } : { x: 0.5, y: frac }), [width, height, across, frac]);
  const thumb = useMapThumbnail(width, height);
  const startedRef = useRef(false);

  const apply = async () => {
    if (startedRef.current) return;
    startedRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const out = await makeGlobeReady(editor, { position: across ? { x: frac, y: 0.5 } : { x: 0.5, y: frac }, markUnexplored: mark });
      onClose();
      onNotice(
        out.action === 'flipped'
          ? 'This is a globe map now: it wraps left to right.'
          : `Padded to ${fmt(out.width)} × ${fmt(out.height)} - a globe map now${mark ? ', the new ocean marked unexplored' : ''}. Undo (Ctrl+Z) or the automatic snapshot brings it back.`,
        'success',
      );
    } catch (e) {
      startedRef.current = false;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const T = gp.to;
  const padLook = mark
    ? { bgcolor: '#d9c69c', backgroundImage: 'repeating-linear-gradient(135deg, rgba(110, 80, 35, 0.32) 0 1px, transparent 1px 7px)' }
    : { bgcolor: ocean, backgroundImage: 'repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.14) 0 1px, transparent 1px 9px)' };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="md" fullWidth data-testid="globe-ready-dialog">
      <DialogTitle>Make globe-ready</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {gp.tooBig ? (
            <Alert severity="error">
              A 2:1 globe of this map would be {fmt(T.width)} × {fmt(T.height)} px - over the {fmt(MAX_CANVAS)} px limit. Crop it or scale it down first (Map › Canvas size).
            </Alert>
          ) : gp.already ? (
            <Typography variant="body2" color="text.secondary">
              This map is already 2:1, so nothing is padded: it just becomes a globe map - it wraps left to right, and new land generates on the sphere.
            </Typography>
          ) : (
            <Typography variant="body2" color="text.secondary">
              A globe needs a 2:1 map. The canvas grows to{' '}
              <Box component="strong" sx={{ color: 'text.primary' }}>
                {fmt(T.width)} × {fmt(T.height)}
              </Box>
              ; nothing on the map is scaled or moved relative to itself.
            </Typography>
          )}

          {!gp.tooBig && (
            <Box sx={{ bgcolor: 'rgba(0, 0, 0, 0.35)', borderRadius: 1, p: `${su(12)}px`, display: 'flex', justifyContent: 'center' }}>
              <Box data-testid="globe-ready-preview" sx={{ position: 'relative', width: '100%', maxWidth: su(900), aspectRatio: '2 / 1', overflow: 'hidden', boxShadow: '0 2px 12px rgba(0, 0, 0, 0.5)' }}>
                {gp.padding.map((r, i) => (
                  <Box
                    key={i}
                    sx={{ position: 'absolute', left: pct(r.x, T.width), top: pct(r.y, T.height), width: pct(r.width, T.width), height: pct(r.height, T.height), ...padLook, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  >
                    {r.width / T.width > 0.08 && r.height / T.height > 0.12 && (
                      <Typography variant="caption" sx={{ color: mark ? 'rgba(80, 56, 20, 0.9)' : 'rgba(255, 255, 255, 0.85)', textAlign: 'center', lineHeight: 1.25, fontStyle: 'italic', px: 0.5 }}>
                        new ocean{mark ? ', unexplored' : ''}
                      </Typography>
                    )}
                  </Box>
                ))}
                <Box
                  sx={{
                    position: 'absolute',
                    left: pct(gp.kept.x, T.width),
                    top: pct(gp.kept.y, T.height),
                    width: pct(gp.kept.width, T.width),
                    height: pct(gp.kept.height, T.height),
                    bgcolor: ocean,
                    backgroundImage: thumb ? `url(${thumb})` : undefined,
                    backgroundSize: '100% 100%',
                    outline: gp.already ? undefined : '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: '-1px',
                    transition: 'left 120ms ease-out, top 120ms ease-out',
                  }}
                >
                  {!gp.already && (
                    <Typography variant="caption" sx={{ position: 'absolute', bottom: su(6), left: 0, right: 0, textAlign: 'center', color: '#fff', textShadow: '0 1px 3px rgba(0, 0, 0, 0.9)' }}>
                      your map · {fmt(width)} × {fmt(height)}
                    </Typography>
                  )}
                </Box>
              </Box>
            </Box>
          )}

          {!gp.tooBig && !gp.already && (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3} sx={{ alignItems: { sm: 'center' } }}>
              <Stack direction="row" spacing={2} sx={{ alignItems: 'center', flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>
                  {across ? 'Position across' : 'Position down'}
                </Typography>
                <Slider
                  size="small"
                  min={0}
                  max={1}
                  step={0.01}
                  value={frac}
                  onChange={(_, v) => setFrac(v as number)}
                  marks={[{ value: 0 }, { value: 0.5 }, { value: 1 }]}
                  aria-label={across ? 'Position across' : 'Position down'}
                  data-testid="globe-ready-position"
                  sx={{ minWidth: su(160) }}
                />
              </Stack>
              <FormControlLabel control={<Checkbox checked={mark} onChange={(e) => setMark(e.target.checked)} data-testid="globe-ready-unexplored" />} label="Mark the new area unexplored" />
            </Stack>
          )}
          {!gp.tooBig && !gp.already && (
            <Typography variant="caption" color="text.secondary">
              The padding is ocean{mark ? ', blacked out for players until you reveal it (F)' : ''}. A snapshot is taken first. One undo step.
            </Typography>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void apply()} disabled={busy || gp.tooBig} data-testid="globe-ready-apply">
          {busy ? 'Working…' : gp.already ? 'Make it a globe map' : 'Pad to 2:1'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
