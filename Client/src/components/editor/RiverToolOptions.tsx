import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { RIVER_TOOL_ID, clearRiverDraft, commitRiverDraft, riverDraftOf } from '../../editor/core/tools/riverTool';
// Side effect: big rivers rasterise in a worker from here on.
import '../../editor/workers/riverWorker';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { ToolField } from './ToolFields';

/** The river tool's switches and actions, under its sliders (Plan/03 §4: source fade-in, width
 * tapering - both on by default, as in Wonderdraft). Re-renders with EditorToolOptions (once per
 * editor notification, never per pointer move).
 *
 * Plan/11 UI2: Width / Meander / Roughness (the sliders EditorToolOptions draws) and the
 * Lay / Cancel pair ('commit') are the essentials; fade-in and tapering sit under More. The
 * draft hint and the "can't be edited yet" line (ED3a 5) are guidance, so they always show. */
export function RiverToolOptions() {
  const editor = useEditor();
  const o = editor.toolOptions(RIVER_TOOL_ID);
  const draft = riverDraftOf(editor);
  const n = draft.points.length;
  const toggle = (key: 'fadeIn' | 'taper', label: string, hint: string) => (
    <ToolField key={key} id={key}>
      <Tooltip title={hint} placement="left">
        <FormControlLabel
          // width: the ToolField wrapper is a block, so the label no longer stretches as a Stack
          // child - without this, "space-between" would collapse onto the switch.
          sx={{ m: 0, justifyContent: 'space-between', width: '100%' }}
          labelPlacement="start"
          label={<Typography variant="caption">{label}</Typography>}
          control={<Switch size="small" checked={(o[key] ?? 1) >= 0.5} onChange={(_, v) => editor.setToolOptions(RIVER_TOOL_ID, { [key]: v ? 1 : 0 })} slotProps={{ input: { 'aria-label': label } }} />}
        />
      </Tooltip>
    </ToolField>
  );
  return (
    <Box sx={{ mt: 1 }} data-testid="river-options">
      <Stack spacing={0.25}>
        {toggle('fadeIn', 'Source fade-in', 'The river starts as a hairline and widens from its source')}
        {toggle('taper', 'Width tapering', 'Narrow at the source, full width at the mouth')}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {n === 0 ? 'Click the source of the river' : n === 1 ? 'Now click its course toward the mouth' : `${n} points · Enter or double-click lays it · Backspace removes a point · Esc cancels`}
      </Typography>
      <ToolField id="commit">
        <Stack direction="row" spacing={0.5} sx={{ mt: 0.5 }}>
          <Tooltip title={n < 2 ? 'Click at least two points first' : 'Lay the river (Enter)'}>
            <span>
              <Button size="small" variant="contained" disabled={n < 2} onClick={() => void commitRiverDraft(editor)} sx={{ minHeight: su(28) }} data-testid="river-commit">
                Lay river
              </Button>
            </span>
          </Tooltip>
          <Tooltip title={n === 0 ? 'Nothing to cancel' : 'Cancel (Esc)'}>
            <span>
              <Button size="small" disabled={n === 0} onClick={() => clearRiverDraft(editor)} sx={{ minHeight: su(28) }}>
                Cancel
              </Button>
            </span>
          </Tooltip>
        </Stack>
      </ToolField>
      {/* ED3a 5: say it plainly until a placed river becomes a selectable item (Plan/11 §7). */}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.75 }} data-testid="river-no-edit">
        Rivers can&apos;t be edited after placing yet - undo (Ctrl+Z), or erase with the freshwater eraser (Shift+W).
      </Typography>
    </Box>
  );
}
