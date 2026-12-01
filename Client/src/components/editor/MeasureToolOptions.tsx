import { useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { MEASURE_TOOL_ID, clearMeasure, measureOptions, measureReadout, measureState, onMeasurePoints } from '../../editor/core/tools/measureTool';
import { useEditor, useEditorVersion } from './EditorContext';
import { ToolField } from './ToolFields';

/** The measure tool's options (WD's measure panel): measure area, interval, clear, and the
 * committed measurement's total. Re-renders on clicks (committed points), never per pointer move -
 * the live rubber-band figure is the DOM label over the canvas (MeasureReadout). All three
 * controls are essentials (Plan/11 UI2), so this tool never grows a "More". */
export function MeasureToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  useSyncExternalStore(
    (cb) => onMeasurePoints(editor, cb),
    () => measureState(editor).pointsVersion,
  );
  const o = measureOptions(editor);
  const st = measureState(editor);
  const r = measureReadout(editor, st.points);
  const units = editor.doc.canvas.units.name;
  return (
    <Box sx={{ mt: 1 }} data-testid="measure-options">
      <Stack spacing={0.5}>
        <ToolField id="intervals">
          <FormControlLabel
            control={<Switch size="small" checked={o.area} onChange={(e) => editor.setToolOptions(MEASURE_TOOL_ID, { area: e.target.checked ? 1 : 0 })} slotProps={{ input: { 'aria-label': 'Measure area' } }} />}
            label={<Typography variant="caption">Measure area</Typography>}
          />
        </ToolField>
        <ToolField id="interval">
          <TextField
            size="small"
            fullWidth
            type="number"
            label={`Interval (${units}, 0 = off)`}
            value={o.interval}
            onChange={(e) => editor.setToolOptions(MEASURE_TOOL_ID, { interval: Math.max(0, Number(e.target.value) || 0) })}
            slotProps={{ htmlInput: { min: 0, step: 'any', 'data-testid': 'measure-interval' } }}
          />
        </ToolField>
        <Typography variant="caption" color="text.secondary" data-testid="measure-total">
          {r ? `${r.distance}${r.area ? ` · ${r.area}` : ''}` : 'Click points on the map to measure.'}
        </Typography>
        <ToolField id="clear">
          <Button fullWidth size="small" variant="outlined" disabled={!st.points.length} onClick={() => clearMeasure(editor)} data-testid="measure-clear">
            Clear
          </Button>
        </ToolField>
      </Stack>
    </Box>
  );
}
