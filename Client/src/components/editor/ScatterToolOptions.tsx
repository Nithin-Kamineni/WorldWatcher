import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { scatterAssets, scatterProgress, scatterSpacingPx } from '../../editor/core/scatter/applyScatter';
import { CLICK_FILL_NAMES } from '../../editor/core/tools/areaFillTool';
import { AREA_FILL_TOOL_ID, SCATTER_TOOL_ID, scatterCapacity, scatterOptionsFrom } from '../../editor/core/tools/scatterTool';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

function Choice({ label, hint, value, options, onChange }: { label: string; hint: string; value: number; options: ReadonlyArray<string>; onChange: (v: number) => void }) {
  return (
    <Tooltip title={hint} placement="left">
      <Box>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <ToggleButtonGroup size="small" exclusive fullWidth value={value} onChange={(_, v) => v !== null && onChange(v as number)} aria-label={label}>
          {options.map((o, i) => (
            <ToggleButton key={o} value={i} sx={{ py: 0.25, minHeight: su(26), textTransform: 'none', fontSize: su(12) }}>
              {o}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Box>
    </Tooltip>
  );
}

/** The scatter brush's / area fill's switches under their sliders: spray, clip, what blocks,
 * what a click fills, plus the density readout (Plan/06 U2) and a big fill's progress.
 * Re-renders with EditorToolOptions (once per editor notification, never per pointer move). */
export function ScatterToolOptions({ toolId }: { toolId: string }) {
  const editor = useEditor();
  const v = editor.toolOptions(toolId);
  const o = scatterOptionsFrom(v);
  const assets = scatterAssets(editor);
  const set = (k: string, n: number) => editor.setToolOptions(toolId, { [k]: n });
  const spacing = scatterSpacingPx(editor, assets, o);
  const perCircle = toolId === SCATTER_TOOL_ID ? scatterCapacity(editor, v.size / 2, o, assets) : 0;
  const per1k = Math.round(((0.6 * 1_000_000) / (spacing * spacing)) * o.density);
  return (
    <Box sx={{ mt: 1 }} data-testid="scatter-options">
      <Stack spacing={0.75}>
        {toolId === SCATTER_TOOL_ID && (
          <Tooltip title="On: scatter inside the brush circle. Off (Wonderdraft's default): one symbol at a time along the stroke." placement="left">
            <FormControlLabel
              sx={{ m: 0, justifyContent: 'space-between' }}
              labelPlacement="start"
              label={<Typography variant="caption">Spray brush</Typography>}
              control={<Switch size="small" checked={(v.spray ?? 0) >= 0.5} onChange={(_, on) => set('spray', on ? 1 : 0)} slotProps={{ input: { 'aria-label': 'Spray brush' } }} />}
            />
          </Tooltip>
        )}
        {toolId === AREA_FILL_TOOL_ID && (
          <Choice label="Click fills" hint="With no lasso selection, a click fills this. Dragging always fills the lasso you draw." value={Math.round(v.clickFill ?? 0)} options={['Patch', 'Land', 'Water', 'All']} onChange={(n) => set('clickFill', Math.min(CLICK_FILL_NAMES.length - 1, n))} />
        )}
        <Choice label="Only on" hint="Keep symbols on land, on water or anywhere" value={Math.round(v.clip ?? 0)} options={['Anywhere', 'Land', 'Water']} onChange={(n) => set('clip', n)} />
        <Choice label="Keep clear of" hint="Existing objects closer than the spacing block new ones" value={Math.round(v.avoid ?? 1)} options={['Nothing', 'This layer', 'All stamps']} onChange={(n) => set('avoid', n)} />
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }} data-testid="scatter-density">
        {assets.length === 0
          ? 'Pick stamps in the asset browser (A) - several mix.'
          : `${assets.length} stamp${assets.length === 1 ? '' : 's'} · spacing ${Math.round(spacing)} px · ≈ ${toolId === SCATTER_TOOL_ID ? `${perCircle.toLocaleString('en-US')} per brush circle` : `${per1k.toLocaleString('en-US')} per 1000 px square`}`}
      </Typography>
      {scatterProgress.active && (
        <Box sx={{ mt: 0.5 }}>
          <LinearProgress variant="determinate" value={(100 * scatterProgress.done) / Math.max(1, scatterProgress.total)} />
          <Typography variant="caption" color="text.secondary">
            Placing {scatterProgress.done.toLocaleString('en-US')} / {scatterProgress.total.toLocaleString('en-US')}
          </Typography>
        </Box>
      )}
    </Box>
  );
}
