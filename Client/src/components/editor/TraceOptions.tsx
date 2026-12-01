import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate';
import DeleteIcon from '@mui/icons-material/Delete';
import type { Editor } from '../../editor/core/Editor';
import type { TraceBlend, TraceItem } from '../../editor/core/document/overlays';
import { TRACE_BLENDS, activeTrace, patchTrace, removeTrace, selectTrace, traceItem, traceItems, updateTrace, type TracePatch } from '../../editor/core/overlay/traceActions';
import { useEditor, useEditorVersion } from './EditorContext';
import { pickTraceImage } from './traceUpload';
import { ToolField } from './ToolFields';

const BLEND_LABEL: Record<TraceBlend, string> = { normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay' };

/** The trace image's options (WD trace panel): opacity, scale, rotation, blend, above / below,
 * lock, remove - for the trace the tool picked (or the topmost). Every change is one undo step:
 * a slider drag is a vector stroke (live on the canvas, quiet for React, one step on release).
 * Plan/11 UI2: Image, Opacity and Lock are the essentials; scale, rotation, blend, "above
 * everything" and Remove sit under "More". */
export function TraceOptions() {
  const editor = useEditor();
  useEditorVersion();
  const all = traceItems(editor);
  const t = activeTrace(editor);
  return (
    <Box sx={{ mt: 1 }} data-testid="trace-options">
      <ToolField id="image">
        <Button size="small" variant="outlined" startIcon={<AddPhotoAlternateIcon />} onClick={() => void pickTraceImage(editor)} data-testid="trace-add" fullWidth>
          Trace image…
        </Button>
      </ToolField>
      {all.length > 1 && t && (
        <ToolField id="whichImage">
          <TextField select fullWidth size="small" label="Trace image" value={t.id} onChange={(e) => (selectTrace(editor, e.target.value), editor.emit())} sx={{ mt: 1 }}>
            {all.map((x, i) => (
              <MenuItem key={x.id} value={x.id}>
                Image {i + 1}
              </MenuItem>
            ))}
          </TextField>
        </ToolField>
      )}
      {t ? <TraceFields editor={editor} t={t} /> : <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>No trace image yet. It is a reference to trace over; it is never exported.</Typography>}
    </Box>
  );
}

function TraceFields({ editor, t }: { editor: Editor; t: TraceItem }) {
  const set = (p: TracePatch) => void updateTrace(editor, t.id, p);
  // Slider drags: live through a vector stroke, recorded once on release.
  const live = (p: TracePatch, label: string) => {
    if (!editor.vectorStroking && !editor.beginVectorStroke('overlays', t.layer, label)) return;
    const cur = traceItem(editor, t.id);
    if (cur) editor.vectorStrokeAdd({ put: [patchTrace(cur, p)], remove: [] });
  };
  const done = (p: TracePatch) => {
    if (editor.vectorStroking) {
      live(p, '');
      void editor.endVectorStroke();
    } else set(p);
  };
  const deg = Math.round(((t.rot ?? 0) * 180) / Math.PI);
  return (
    <Stack spacing={0.5} sx={{ mt: 1 }}>
      <ToolField id="opacity">
        <Field label="Opacity" value={t.opacity ?? 0.5} min={0} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onPreview={(v) => live({ opacity: v }, 'Trace opacity')} onCommit={(v) => done({ opacity: v })} testId="trace-opacity" />
      </ToolField>
      <ToolField id="scale">
        <Field label="Scale" value={t.scale} min={0.05} max={Math.max(8, t.scale)} step={0.01} fmt={(v) => `${v.toFixed(2)}×`} onPreview={(v) => live({ scale: v }, 'Scale trace image')} onCommit={(v) => done({ scale: v })} testId="trace-scale" />
      </ToolField>
      <ToolField id="rotation">
        <Field label="Rotation" value={deg} min={-180} max={180} step={1} fmt={(v) => `${v}°`} onPreview={(v) => live({ rot: (v * Math.PI) / 180 }, 'Rotate trace image')} onCommit={(v) => done({ rot: (v * Math.PI) / 180 })} testId="trace-rotation" />
      </ToolField>
      <ToolField id="blend">
        <TextField select fullWidth size="small" label="Blend" value={t.blend ?? 'normal'} onChange={(e) => set({ blend: e.target.value as TraceBlend })} slotProps={{ htmlInput: { 'data-testid': 'trace-blend' } }} sx={{ my: 0.5 }}>
          {TRACE_BLENDS.map((b) => (
            <MenuItem key={b} value={b}>
              {BLEND_LABEL[b]}
            </MenuItem>
          ))}
        </TextField>
      </ToolField>
      <ToolField id="above">
        <FormControlLabel
          control={<Switch size="small" checked={!!t.above} onChange={(e) => set({ above: e.target.checked })} slotProps={{ input: { 'aria-label': 'Trace above everything' } }} />}
          label={<Typography variant="caption">Above everything</Typography>}
        />
      </ToolField>
      <ToolField id="lock">
        <FormControlLabel
          control={<Switch size="small" checked={!!t.locked} onChange={(e) => set({ locked: e.target.checked })} slotProps={{ input: { 'aria-label': 'Lock trace image' } }} />}
          label={<Typography variant="caption">Lock (can't be dragged)</Typography>}
        />
      </ToolField>
      <ToolField id="remove">
        <Button fullWidth size="small" color="error" startIcon={<DeleteIcon />} onClick={() => void removeTrace(editor, t.id)} data-testid="trace-remove">
          Remove trace image
        </Button>
      </ToolField>
      <Typography variant="caption" color="text.secondary">
        Drag the picture to move it. Never exported.
      </Typography>
    </Stack>
  );
}

function Field({ label, value, min, max, step, fmt, onPreview, onCommit, testId }: { label: string; value: number; min: number; max: number; step: number; fmt: (v: number) => string; onPreview: (v: number) => void; onCommit: (v: number) => void; testId?: string }) {
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {fmt(value)}
        </Typography>
      </Stack>
      <Slider
        key={value}
        size="small"
        aria-label={label}
        data-testid={testId}
        min={min}
        max={max}
        step={step}
        defaultValue={value}
        valueLabelDisplay="auto"
        valueLabelFormat={fmt}
        onChange={(_, v) => onPreview(v as number)}
        onChangeCommitted={(_, v) => onCommit(v as number)}
      />
    </Box>
  );
}
