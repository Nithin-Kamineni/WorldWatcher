import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Slider from '@mui/material/Slider';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import FlipToFrontIcon from '@mui/icons-material/FlipToFront';
import LockIcon from '@mui/icons-material/Lock';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import type { TraceBlend } from '../../editor/core/document/overlays';
import { overlayContextOf, overlayGeometry } from '../../editor/core/overlay/geometry';
import { TRACE_BLENDS, patchTrace, removeTrace, traceItem, traceSelection, updateTrace, type TracePatch } from '../../editor/core/overlay/traceActions';
import { TRACE_TOOL_ID } from '../../editor/core/tools/traceTool';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

const BLEND_LABEL: Record<TraceBlend, string> = { normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay' };

/** Plan/11 UI4 (W13): the floating bar under a selected trace image - opacity, blend, lock,
 * above / below and remove, where the picture is, instead of across the inspector. The options
 * panel keeps all of it (and scale / rotation), so this is a shortcut, never the only route
 * (§3.1 "one home per control": the trace's home is the Tool tab; the bar is the alternate).
 *
 * It follows the camera on a frame compare, like the detail-map overlay, and takes the pointer
 * only on the bar itself. The handles it belongs to are drawn by OverlayRenderer. */
export function TraceMiniBar() {
  const editor = useEditor();
  useEditorVersion();
  const active = editor.activeToolId === TRACE_TOOL_ID;
  const t = traceItem(editor, traceSelection(editor).id);
  const [, setCam] = useState(-1);
  useEffect(() => {
    if (!active || !t) return;
    let raf = 0;
    let last = -1;
    const loop = () => {
      if (editor.camera.version !== last) {
        last = editor.camera.version;
        setCam(last);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [editor, active, t]);
  if (!active || !t) return null;

  const bounds = overlayGeometry(t, overlayContextOf(editor.doc)).bounds;
  const mid = editor.camera.worldToScreen({ x: (bounds.minX + bounds.maxX) / 2, y: bounds.maxY });
  const set = (p: TracePatch) => void updateTrace(editor, t.id, p);
  // A slider drag is live on the canvas and one undo step on release, as in the options panel.
  const live = (p: TracePatch) => {
    if (!editor.vectorStroking && !editor.beginVectorStroke('overlays', t.layer, 'Change trace image opacity')) return;
    const cur = traceItem(editor, t.id);
    if (cur) editor.vectorStrokeAdd({ put: [patchTrace(cur, p)], remove: [] });
  };
  const done = (p: TracePatch) => {
    if (editor.vectorStroking) {
      live(p);
      void editor.endVectorStroke();
    } else set(p);
  };

  return (
    <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      <Paper
        elevation={6}
        data-testid="trace-mini-bar"
        sx={{
          position: 'absolute',
          left: mid.x,
          top: mid.y + su(12),
          transform: 'translateX(-50%)',
          px: 1,
          py: 0.5,
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          pointerEvents: 'auto',
          borderRadius: `${su(18)}px`,
          bgcolor: 'editor.glass',
          backdropFilter: (th) => th.palette.editor.glassBlur,
          border: 1,
          borderColor: 'editor.glassBorder',
        }}
      >
        <Typography variant="caption" sx={{ pl: 0.5 }}>
          Opacity
        </Typography>
        <Slider
          size="small"
          aria-label="Trace opacity"
          data-testid="trace-bar-opacity"
          min={0}
          max={1}
          step={0.01}
          value={t.opacity ?? 0.5}
          onChange={(_, v) => live({ opacity: v as number })}
          onChangeCommitted={(_, v) => done({ opacity: v as number })}
          sx={{ width: su(90) }}
        />
        <Typography variant="caption" color="text.secondary" sx={{ minWidth: su(30) }}>
          {Math.round((t.opacity ?? 0.5) * 100)}%
        </Typography>
        <TextField
          select
          size="small"
          variant="standard"
          aria-label="Trace blend"
          value={t.blend ?? 'normal'}
          onChange={(e) => set({ blend: e.target.value as TraceBlend })}
          slotProps={{ htmlInput: { 'data-testid': 'trace-bar-blend' } }}
          sx={{ width: su(108) }}
        >
          {TRACE_BLENDS.map((b) => (
            <MenuItem key={b} value={b}>
              {BLEND_LABEL[b]}
            </MenuItem>
          ))}
        </TextField>
        <Tooltip title={t.locked ? 'Unlock: let it be dragged again' : "Lock: it won't be dragged while you draw"}>
          <IconButton size="small" aria-label="Lock trace image" data-testid="trace-bar-lock" color={t.locked ? 'primary' : 'default'} onClick={() => set({ locked: !t.locked })}>
            {t.locked ? <LockIcon fontSize="small" /> : <LockOpenIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
        <Tooltip title={t.above ? 'Above everything - click to put it under the map' : 'Under the map - click to put it above everything'}>
          <IconButton size="small" aria-label="Trace above everything" data-testid="trace-bar-above" color={t.above ? 'primary' : 'default'} onClick={() => set({ above: !t.above })}>
            <FlipToFrontIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Remove this trace image">
          <IconButton size="small" aria-label="Remove trace image" data-testid="trace-bar-remove" onClick={() => void removeTrace(editor, t.id)}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Paper>
    </Box>
  );
}
