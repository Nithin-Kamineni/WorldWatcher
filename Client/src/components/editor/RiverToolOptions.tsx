import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { RIVER_TOOL_ID, clearRiverDraft, commitRiverDraft, riverDownhillOn, riverDraftOf } from '../../editor/core/tools/riverTool';
import { selectedRiver } from '../../editor/core/tools/riverPick';
import { RiverSelectionCard } from './RiverSelectionCard';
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
 * draft hint is guidance, so it always shows.
 *
 * Plan/11 UI4 (ED3a 5): with a PLACED river picked up, its own card opens above all of that
 * (RiverSelectionCard) - what it was, and a re-draw of it.
 *
 * Plan 12 R3: Downhill (first essential) - one click on land and the river finds its own way to
 * the sea. With it on and no Shift+click draft going there is nothing to lay or cancel, so the
 * Lay / Cancel pair hides until a draft exists. */
export function RiverToolOptions() {
  const editor = useEditor();
  const o = editor.toolOptions(RIVER_TOOL_ID);
  const draft = riverDraftOf(editor);
  const n = draft.points.length;
  const downhill = riverDownhillOn(editor);
  const toggle = (key: 'fadeIn' | 'taper' | 'downhill', label: string, hint: string) => (
    <ToolField key={key} id={key}>
      <Tooltip title={hint} placement="left">
        <FormControlLabel
          // width: the ToolField wrapper is a block, so the label no longer stretches as a Stack
          // child - without this, "space-between" would collapse onto the switch.
          sx={{ m: 0, justifyContent: 'space-between', width: '100%' }}
          labelPlacement="start"
          label={<Typography variant="caption">{label}</Typography>}
          control={<Switch size="small" checked={(o[key] ?? 1) >= 0.5} onChange={(_, v) => editor.setToolOptions(RIVER_TOOL_ID, { [key]: v ? 1 : 0 })} slotProps={{ input: { 'aria-label': label } }} data-testid={`river-opt-${key}`} />}
        />
      </Tooltip>
    </ToolField>
  );
  const picked = selectedRiver(editor);
  return (
    <Box sx={{ mt: 1 }} data-testid="river-options">
      {picked && <RiverSelectionCard />}
      <Stack spacing={0.25}>
        {toggle('downhill', 'Downhill', 'Click a source on land and the river runs downhill on its own, to the sea or the river it meets. Shift+click draws one point by point.')}
        {toggle('fadeIn', 'Source fade-in', 'The river starts as a hairline and widens from its source')}
        {toggle('taper', 'Width tapering', 'Narrow at the source, full width at the mouth')}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {n === 0
          ? picked
            ? 'Drag a handle to move the course · click elsewhere to start a new river'
            : downhill
              ? 'Click a source on land - the river finds its own way down · Shift+click to draw one point by point'
              : 'Click the source of the river · or click a river you have laid to change it'
          : n === 1
            ? 'Now click its course toward the mouth'
            : `${n} points · Enter or double-click lays it · Backspace removes a point · Esc cancels`}
      </Typography>
      {(!downhill || n > 0) && (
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
      )}
    </Box>
  );
}
