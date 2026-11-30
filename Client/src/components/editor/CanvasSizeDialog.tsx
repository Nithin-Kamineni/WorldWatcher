import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import LinkIcon from '@mui/icons-material/Link';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import { ANCHORS, keptRect, planCrop, planResize, type Anchor, type ResizePlan } from '../../editor/core/canvas/resize';
import { MAX_CANVAS, MIN_CANVAS } from '../../editor/core/document/createDocument';
import { resizeCanvas } from '../../editor/io/docOps';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { setCanvasUi as set, useCanvasUi, type CanvasUi } from './canvasUi';
import { GlobeReadyHost } from './GlobeReadyDialog';

const fmt = (n: number) => n.toLocaleString('en-US');
const ARROWS: Record<Anchor, string> = { nw: '↖', n: '↑', ne: '↗', w: '←', c: '•', e: '→', sw: '↙', s: '↓', se: '↘' };

// ------------------------------------------------------------------------------ preview

/** The new canvas (outline) with the old map placed in it (filled), to scale. */
function Preview({ plan }: { plan: ResizePlan }) {
  const box = su(220);
  const W = Math.max(plan.to.width, plan.scaleContent ? plan.to.width : plan.from.width + Math.abs(plan.ox));
  const H = Math.max(plan.to.height, plan.scaleContent ? plan.to.height : plan.from.height + Math.abs(plan.oy));
  const k = box / Math.max(W, H);
  const minX = Math.min(0, plan.ox);
  const minY = Math.min(0, plan.oy);
  const old = plan.scaleContent ? { x: 0, y: 0, width: plan.to.width, height: plan.to.height } : { x: plan.ox, y: plan.oy, width: plan.from.width, height: plan.from.height };
  const kept = keptRect(plan);
  const r = (x: number, y: number, w: number, h: number) => ({ left: (x - minX) * k, top: (y - minY) * k, width: Math.max(1, w * k), height: Math.max(1, h * k) });
  return (
    <Box sx={{ position: 'relative', width: (Math.max(plan.to.width, old.x + old.width) - minX) * k, height: (Math.max(plan.to.height, old.y + old.height) - minY) * k, mx: 'auto' }} data-testid="canvas-size-preview">
      {/* The old map: what falls outside the new canvas is dimmed (cropped away). */}
      <Box sx={{ position: 'absolute', ...r(old.x, old.y, old.width, old.height), bgcolor: 'rgba(120, 150, 110, 0.25)', border: '1px dashed', borderColor: 'text.disabled', borderRadius: 0.5 }} />
      {kept && <Box sx={{ position: 'absolute', ...r(kept.x, kept.y, kept.width, kept.height), bgcolor: 'rgba(120, 170, 110, 0.75)', backgroundImage: 'linear-gradient(135deg, rgba(255,255,255,0.18), transparent)' }} />}
      {/* The new canvas. */}
      <Box sx={{ position: 'absolute', ...r(0, 0, plan.to.width, plan.to.height), border: '2px solid', borderColor: 'primary.main', borderRadius: 0.5, boxShadow: '0 0 0 1px rgba(0,0,0,0.3)' }} />
    </Box>
  );
}

// ------------------------------------------------------------------------------ dialog

/** Canvas size / crop (Phase 9): a 9-way anchor and keep-vs-scale content. Saves and takes an
 * automatic snapshot first; the change itself is ONE undo step (canvas/resizeCommand.ts). */
export function CanvasSizeHost({ onNotice }: { onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void }) {
  const editor = useEditor();
  const ui = useCanvasUi();
  return (
    <>
      <CropOverlay />
      <GlobeReadyHost onNotice={onNotice} />
      {ui.dialog && <CanvasSizeDialog key={JSON.stringify(ui.dialog)} dialog={ui.dialog} onClose={() => set({ dialog: null, dragRect: null })} onNotice={onNotice} canvas={editor.doc.canvas} />}
    </>
  );
}

function CanvasSizeDialog({
  dialog,
  onClose,
  onNotice,
  canvas,
}: {
  dialog: NonNullable<CanvasUi['dialog']>;
  onClose: () => void;
  onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void;
  canvas: { width: number; height: number; grid: { kind: string; pxPerSquare: number } };
}) {
  const editor = useEditor();
  const crop = dialog.kind === 'crop' ? dialog.rect : null;
  const [width, setWidth] = useState(crop ? Math.round(crop.width) : canvas.width);
  const [height, setHeight] = useState(crop ? Math.round(crop.height) : canvas.height);
  const [scale, setScale] = useState(false);
  const [lock, setLock] = useState(true);
  const [anchor, setAnchor] = useState<Anchor>('c');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const from = { width: canvas.width, height: canvas.height };
  const plan = useMemo(() => (crop ? planCrop(from, crop) : planResize(from, { width, height }, anchor, scale)), [crop, from.width, from.height, width, height, anchor, scale]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = !crop && (width < MIN_CANVAS || height < MIN_CANVAS || width > MAX_CANVAS || height > MAX_CANVAS);
  const same = plan.to.width === from.width && plan.to.height === from.height && plan.ox === 0 && plan.oy === 0;
  const battle = editor.doc.mode === 'battlemap' && canvas.grid.kind !== 'none';
  const sq = canvas.grid.pxPerSquare * (plan.scaleContent ? plan.s : 1);

  const setW = (v: number) => {
    setWidth(v);
    if (scale && lock) setHeight(Math.round((v * from.height) / from.width));
  };
  const setH = (v: number) => {
    setHeight(v);
    if (scale && lock) setWidth(Math.round((v * from.width) / from.height));
  };
  const num = (s: string) => Math.max(0, Math.round(Number(s) || 0));

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const label = crop ? 'Crop canvas' : scale ? 'Scale canvas' : 'Canvas size';
      const out = await resizeCanvas(editor, plan, label);
      onClose();
      onNotice(`Canvas is now ${fmt(out.width)} × ${fmt(out.height)}${out.removed ? ` · ${out.removed} item${out.removed === 1 ? '' : 's'} outside removed` : ''}. Undo (Ctrl+Z) or the automatic snapshot brings it back.`, 'success');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth data-testid="canvas-size-dialog">
      <DialogTitle>{crop ? 'Crop the map' : 'Canvas size'}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {!crop && (
            <ToggleButtonGroup
              exclusive
              size="small"
              value={scale ? 'scale' : 'keep'}
              onChange={(_, v: string | null) => {
                if (!v) return;
                setScale(v === 'scale');
                if (v === 'scale' && lock) setHeight(Math.round((width * from.height) / from.width));
              }}
              aria-label="Content"
            >
              <ToggleButton value="keep" data-testid="canvas-keep">
                Keep content · crop or pad
              </ToggleButton>
              <ToggleButton value="scale" data-testid="canvas-scale">
                Scale content to fit
              </ToggleButton>
            </ToggleButtonGroup>
          )}
          <Stack direction="row" spacing={3} sx={{ alignItems: 'flex-start' }}>
            <Stack spacing={1.5} sx={{ flex: 1, minWidth: 0 }}>
              {crop ? (
                <Typography variant="body2">
                  Keep {fmt(plan.to.width)} × {fmt(plan.to.height)} px from ({fmt(-plan.ox)}, {fmt(-plan.oy)}). Everything outside is removed.
                </Typography>
              ) : (
                <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                  <TextField size="small" type="number" label="Width (px)" value={width} onChange={(e) => setW(num(e.target.value))} slotProps={{ htmlInput: { 'data-testid': 'canvas-width', min: MIN_CANVAS, max: MAX_CANVAS } }} />
                  <Tooltip title={!scale ? 'Aspect lock applies when scaling' : lock ? 'Unlock the aspect ratio' : 'Keep the aspect ratio'}>
                    <span>
                      <IconButton size="small" disabled={!scale} onClick={() => setLock(!lock)} aria-label="Lock aspect ratio">
                        {lock && scale ? <LinkIcon fontSize="small" /> : <LinkOffIcon fontSize="small" />}
                      </IconButton>
                    </span>
                  </Tooltip>
                  <TextField size="small" type="number" label="Height (px)" value={height} onChange={(e) => setH(num(e.target.value))} slotProps={{ htmlInput: { 'data-testid': 'canvas-height', min: MIN_CANVAS, max: MAX_CANVAS } }} />
                </Stack>
              )}
              {!crop && (
                <Box>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    {scale ? 'Anchor (not used when scaling)' : 'Anchor: where the current map sits'}
                  </Typography>
                  <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(3, ${su(52)}px)`, gap: `${su(4)}px` }} role="radiogroup" aria-label="Anchor">
                    {ANCHORS.map((a) => (
                      <Box
                        key={a}
                        component="button"
                        type="button"
                        role="radio"
                        aria-checked={anchor === a}
                        aria-label={`Anchor ${a}`}
                        data-testid={`canvas-anchor-${a}`}
                        disabled={scale}
                        onClick={() => setAnchor(a)}
                        sx={{
                          height: su(52),
                          border: 1,
                          borderColor: anchor === a && !scale ? 'primary.main' : 'divider',
                          borderRadius: 1,
                          bgcolor: anchor === a && !scale ? 'primary.main' : 'transparent',
                          color: anchor === a && !scale ? 'primary.contrastText' : 'text.secondary',
                          font: 'inherit',
                          fontSize: su(22),
                          cursor: scale ? 'default' : 'pointer',
                          opacity: scale ? 0.4 : 1,
                          transition: 'background-color 100ms',
                          '&:hover': scale ? undefined : { borderColor: 'primary.main' },
                        }}
                      >
                        {anchor === a ? '■' : ARROWS[a]}
                      </Box>
                    ))}
                  </Box>
                </Box>
              )}
              <Typography variant="body2" color="text.secondary">
                {fmt(from.width)} × {fmt(from.height)} → <b>{fmt(plan.to.width)} × {fmt(plan.to.height)}</b> px
                {battle && ` · ${(plan.to.width / sq).toFixed(1).replace(/\.0$/, '')} × ${(plan.to.height / sq).toFixed(1).replace(/\.0$/, '')} squares`}
                {plan.scaleContent && ` · content × ${plan.sx.toFixed(2)}${Math.abs(plan.sx - plan.sy) > 1e-6 ? ` / ${plan.sy.toFixed(2)}` : ''}`}
              </Typography>
            </Stack>
            <Box sx={{ flex: '0 0 auto', p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}>
              <Preview plan={plan} />
            </Box>
          </Stack>
          {bad && <Alert severity="error">Each side must be {MIN_CANVAS}..{fmt(MAX_CANVAS)} px.</Alert>}
          {!bad && Math.max(plan.to.width, plan.to.height) > 8192 && <Alert severity="info">Over 8K is experimental: it works, with tighter memory headroom.</Alert>}
          <Alert severity="info" variant="outlined">
            The map is saved and an automatic snapshot is kept first; the change is one undo step.
          </Alert>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" disabled={busy || bad || same} onClick={() => void apply()} data-testid="canvas-size-apply" startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}>
          {busy ? 'Resizing…' : crop ? 'Crop' : 'Resize'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------ crop drag

function canvasEl(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
}

function clampRect(ax: number, ay: number, bx: number, by: number, c: { width: number; height: number }) {
  const x0 = Math.max(0, Math.min(ax, bx));
  const y0 = Math.max(0, Math.min(ay, by));
  const x1 = Math.min(c.width, Math.max(ax, bx));
  const y1 = Math.min(c.height, Math.max(ay, by));
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

/** While cropping: drag a rectangle on the canvas (window capture, like the detail-map crop), the
 * outside dimmed; release opens the confirm dialog. Esc cancels. */
function CropOverlay() {
  const editor = useEditor();
  const ui = useCanvasUi();
  const [, setTick] = useState(0);
  const drag = useRef<{ ax: number; ay: number } | null>(null);

  useEffect(() => {
    if (!ui.cropping && !ui.dragRect) return;
    let raf = 0;
    let last = -1;
    const loop = () => {
      if (editor.camera.version !== last) {
        last = editor.camera.version;
        setTick((n) => n + 1);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [editor, ui.cropping, ui.dragRect]);

  useEffect(() => {
    if (!ui.cropping) return;
    const toWorld = (e: PointerEvent) => {
      const r = canvasEl()!.getBoundingClientRect();
      return editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
    };
    const down = (e: PointerEvent) => {
      const el = canvasEl();
      const t = e.target as Element | null;
      if (e.button !== 0 || !el || t?.closest?.('button, a, input, [role="dialog"], [role="menu"], .MuiPaper-root, [data-testid="editor-minimap"]')) return;
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const p = toWorld(e);
      drag.current = { ax: p.x, ay: p.y };
      set({ dragRect: clampRect(p.x, p.y, p.x, p.y, editor.doc.canvas) });
    };
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      e.stopImmediatePropagation();
      const p = toWorld(e);
      set({ dragRect: clampRect(drag.current.ax, drag.current.ay, p.x, p.y, editor.doc.canvas) });
    };
    const up = (e: PointerEvent) => {
      if (!drag.current) return;
      e.stopImmediatePropagation();
      const p = toWorld(e);
      const rect = clampRect(drag.current.ax, drag.current.ay, p.x, p.y, editor.doc.canvas);
      drag.current = null;
      if (rect.width < MIN_CANVAS / 4 || rect.height < MIN_CANVAS / 4) {
        set({ dragRect: null });
        return;
      }
      set({ cropping: false, dragRect: rect, dialog: { kind: 'crop', rect } });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      drag.current = null;
      set({ cropping: false, dragRect: null });
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('keydown', key, true);
    const el = canvasEl();
    const prev = el?.style.cursor ?? '';
    if (el) el.style.cursor = 'crosshair';
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('keydown', key, true);
      if (el) el.style.cursor = prev;
    };
  }, [editor, ui.cropping]);

  if (!ui.cropping && !ui.dragRect) return null;
  const r = ui.dragRect;
  const a = r ? editor.camera.worldToScreen({ x: r.x, y: r.y }) : null;
  const b = r ? editor.camera.worldToScreen({ x: r.x + r.width, y: r.y + r.height }) : null;
  return (
    <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 2 }} data-testid="canvas-crop-overlay">
      {a && b && (
        <Box
          sx={{
            position: 'absolute',
            left: a.x,
            top: a.y,
            width: b.x - a.x,
            height: b.y - a.y,
            border: '2px solid #ffd666',
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)',
            borderRadius: '2px',
          }}
        >
          <Box sx={{ position: 'absolute', left: 6, top: 6, px: 1, py: 0.25, borderRadius: 1, bgcolor: 'rgba(20,16,10,0.8)', color: '#fff', fontSize: su(20), fontWeight: 600 }}>
            {fmt(Math.round(r!.width))} × {fmt(Math.round(r!.height))}
          </Box>
        </Box>
      )}
      {ui.cropping && (
        <Box sx={{ position: 'absolute', left: '50%', top: 16, transform: 'translateX(-50%)', px: 2, py: 0.75, borderRadius: 2, bgcolor: 'rgba(20,16,10,0.82)', color: '#fff', boxShadow: 3 }}>
          <Typography variant="body2">Drag the part of the map to keep · Esc cancels</Typography>
        </Box>
      )}
    </Box>
  );
}
