import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import ImageSearchIcon from '@mui/icons-material/ImageSearch';
import type { DoorItem, WallItem } from '../../editor/core/document/battle';
import {
  DOOR_TOOL_ID,
  WALL_TOOL_ID,
  acceptCandidates,
  floorDoors,
  floorWalls,
  rejectCandidates,
  removeWallsAndDoors,
  setDoor,
} from '../../editor/core/battle/wallActions';
import { autoWallsFromGeometry } from '../../editor/core/battle/autoWalls';
import { detectWallsFromRender, hasWallDetect, type WallDetectMode } from '../../editor/core/battle/wallDetect';
import { wallUi } from '../../editor/core/battle/wallUi';
import { clearWallDraft, commitWallDraft } from '../../editor/core/tools/wallTool';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

const CAND_GEOMETRY = '#ffb300';
const CAND_OPENCV = '#c084fc';

/** Options for the wall tool (W), edit walls (Shift+W) and the door tool (D) - Phase 7, Plan/03
 * §10. Top: the tool's own switches (polyline / rectangle room, half squares; a door's starts open
 * / secret). Then the selected wall or door. Then auto-walls: "Auto-walls from map" (the editor's
 * own geometry) and "Detect walls from render" (OpenCV on a render of the floor), both appending
 * highlighted candidates, with Accept all / Delete all. Re-renders on editor notifications only. */
export function WallToolOptions({ toolId }: { toolId: string }) {
  const editor = useEditor();
  useEditorVersion();
  const [busy, setBusy] = useState<'geometry' | 'render' | null>(null);
  const [detectMode, setDetectMode] = useState<WallDetectMode>('painted');
  const [sensitivity, setSensitivity] = useState(50);
  const ui = wallUi(editor);
  const o = editor.toolOptions(toolId);
  const walls = floorWalls(editor);
  const doors = floorDoors(editor);
  const candidates = walls.filter((w) => w.candidate);
  const geo = candidates.filter((w) => w.candidate === 'geometry').length;
  const cv = candidates.length - geo;
  const sel = ui.selected ? editor.vectorItem(ui.selected.coll, ui.selected.id) : undefined;

  const sw = (tool: string, key: string, label: string, hint: string) => (
    <Tooltip title={hint} placement="left">
      <FormControlLabel
        control={<Switch size="small" checked={(editor.toolOptions(tool)[key] ?? 0) >= 0.5} onChange={(e) => editor.setToolOptions(tool, { [key]: e.target.checked ? 1 : 0 })} slotProps={{ input: { 'aria-label': label } }} data-testid={`wall-opt-${key}`} />}
        label={<Typography variant="caption">{label}</Typography>}
      />
    </Tooltip>
  );

  const runGeometry = async () => {
    setBusy('geometry');
    try {
      await autoWallsFromGeometry(editor);
    } finally {
      setBusy(null);
    }
  };
  const runRender = async () => {
    setBusy('render');
    try {
      await detectWallsFromRender(editor, { mode: detectMode, sensitivity });
    } catch (e) {
      editor.notify(`Wall detection failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box sx={{ mt: 1 }} data-testid="wall-options">
      <Stack spacing={0.75}>
        {toolId === WALL_TOOL_ID && (
          <>
            <ToggleButtonGroup size="small" exclusive value={(o.rect ?? 0) >= 0.5 ? 'rect' : 'line'} onChange={(_, v: string | null) => v && editor.setToolOptions(WALL_TOOL_ID, { rect: v === 'rect' ? 1 : 0 })} aria-label="Wall mode">
              <Tooltip title="Click corners; Enter or double-click finishes, click the first point to close a room">
                <ToggleButton value="line" data-testid="wall-mode-line" sx={{ py: 0, px: 1, fontSize: 'caption.fontSize' }}>
                  Walls
                </ToggleButton>
              </Tooltip>
              <Tooltip title="Drag a box: a closed room of four walls">
                <ToggleButton value="rect" data-testid="wall-mode-rect" sx={{ py: 0, px: 1, fontSize: 'caption.fontSize' }}>
                  Rectangle room
                </ToggleButton>
              </Tooltip>
            </ToggleButtonGroup>
            {sw(WALL_TOOL_ID, 'halfSquares', 'Half squares', 'Snap to edge midpoints as well as square corners (Alt: no snapping at all)')}
            {ui.draft.length > 0 && (
              <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
                <Typography variant="caption" sx={{ flex: 1 }} data-testid="wall-draft-count">
                  {ui.draft.length >> 1} point{ui.draft.length === 2 ? '' : 's'} · Enter finishes
                </Typography>
                <Button size="small" onClick={() => void commitWallDraft(editor)} disabled={ui.draft.length < 4}>
                  Finish
                </Button>
                <Button size="small" color="inherit" onClick={() => clearWallDraft(editor)}>
                  Cancel
                </Button>
              </Stack>
            )}
          </>
        )}
        {toolId === DOOR_TOOL_ID && (
          <>
            {sw(DOOR_TOOL_ID, 'open', 'Starts open', 'New doors start open on the play map')}
            {sw(DOOR_TOOL_ID, 'secret', 'Secret door', 'Players see a plain wall until it is opened')}
          </>
        )}

        {sel && ui.selected?.coll === 'doors' && <DoorSection door={sel as DoorItem} />}
        {sel && ui.selected?.coll === 'walls' && <WallSection wall={sel as WallItem} point={ui.point} />}

        <Divider />
        <Typography variant="caption" color="text.secondary" data-testid="wall-counts">
          This floor: {walls.length} wall{walls.length === 1 ? '' : 's'} · {doors.length} door{doors.length === 1 ? '' : 's'}
        </Typography>
        <Tooltip title="Walls along paths and shapes marked 'Blocks sight' (stone walls and cliff edges by default), wall stamps, and the edges of painted floor. Added as candidates for you to accept." placement="left">
          <span>
            <Button fullWidth size="small" variant="outlined" startIcon={busy === 'geometry' ? <CircularProgress size={su(14)} /> : <AutoFixHighIcon fontSize="small" />} disabled={!!busy} onClick={() => void runGeometry()} data-testid="auto-walls-geometry">
              Auto-walls from map
            </Button>
          </span>
        </Tooltip>
        <Tooltip title="Renders this floor (without the grid) and traces walls out of the picture with OpenCV. Best on line-art maps; check the result." placement="left">
          <span>
            <Button fullWidth size="small" variant="outlined" startIcon={busy === 'render' ? <CircularProgress size={su(14)} /> : <ImageSearchIcon fontSize="small" />} disabled={!!busy || !hasWallDetect(editor)} onClick={() => void runRender()} data-testid="auto-walls-render">
              Detect walls from render
            </Button>
          </span>
        </Tooltip>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" sx={{ minWidth: su(64) }}>
            Map style
          </Typography>
          <Select size="small" fullWidth value={detectMode} onChange={(e) => setDetectMode(e.target.value as WallDetectMode)} sx={{ fontSize: 'caption.fontSize' }} aria-label="Detection mode">
            <MenuItem value="painted">Painted</MenuItem>
            <MenuItem value="lineart">Line art</MenuItem>
          </Select>
        </Stack>
        <Tooltip title="Higher finds fainter edges (and more noise)" placement="left">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" sx={{ minWidth: su(64) }}>
              Sensitivity
            </Typography>
            <Slider size="small" min={5} max={95} step={5} value={sensitivity} onChange={(_, v) => setSensitivity(v as number)} aria-label="Detection sensitivity" />
          </Stack>
        </Tooltip>
        {candidates.length > 0 && (
          <Box sx={{ p: 1, borderRadius: 1, bgcolor: 'action.hover' }} data-testid="wall-candidates">
            <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, flexWrap: 'wrap', mb: 0.5 }}>
              <Typography variant="caption" sx={{ fontWeight: 600, mr: 0.5 }}>
                {candidates.length} to review
              </Typography>
              {geo > 0 && <Chip size="small" label={`${geo} from map`} sx={{ height: su(20), fontSize: 'caption.fontSize', borderLeft: `${su(4)}px solid ${CAND_GEOMETRY}` }} />}
              {cv > 0 && <Chip size="small" label={`${cv} detected`} sx={{ height: su(20), fontSize: 'caption.fontSize', borderLeft: `${su(4)}px solid ${CAND_OPENCV}` }} />}
            </Stack>
            <Stack direction="row" sx={{ gap: 1 }}>
              <Button size="small" variant="contained" onClick={() => void acceptCandidates(editor)} data-testid="accept-all-candidates">
                Accept all
              </Button>
              <Button size="small" color="inherit" onClick={() => void rejectCandidates(editor)} data-testid="reject-all-candidates">
                Delete all
              </Button>
            </Stack>
          </Box>
        )}
      </Stack>
    </Box>
  );
}

function DoorSection({ door }: { door: DoorItem }) {
  const editor = useEditor();
  return (
    <Box sx={{ p: 1, borderRadius: 1, border: 1, borderColor: 'divider' }} data-testid="door-selected">
      <Typography variant="caption" sx={{ fontWeight: 600 }} component="div">
        Selected door
      </Typography>
      <FormControlLabel
        control={<Switch size="small" checked={!!door.open} onChange={(e) => void setDoor(editor, door.id, { open: e.target.checked })} slotProps={{ input: { 'aria-label': 'Door starts open' } }} />}
        label={<Typography variant="caption">Starts open</Typography>}
      />
      <FormControlLabel
        control={<Switch size="small" checked={!!door.secret} onChange={(e) => void setDoor(editor, door.id, { secret: e.target.checked })} slotProps={{ input: { 'aria-label': 'Secret door' } }} />}
        label={<Typography variant="caption">Secret</Typography>}
      />
      <Button size="small" color="error" onClick={() => void removeWallsAndDoors(editor, [], [door.id])}>
        Delete door
      </Button>
    </Box>
  );
}

function WallSection({ wall, point }: { wall: WallItem; point: number }) {
  const editor = useEditor();
  return (
    <Box sx={{ p: 1, borderRadius: 1, border: 1, borderColor: 'divider' }} data-testid="wall-selected">
      <Typography variant="caption" sx={{ fontWeight: 600 }} component="div">
        Selected wall · {wall.points.length >> 1} points{point >= 0 ? ` · point ${point + 1}` : ''}
      </Typography>
      {wall.candidate && (
        <Typography variant="caption" color="text.secondary" component="div">
          Candidate ({wall.candidate === 'opencv' ? 'detected in the render' : 'from the map'})
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
        Del deletes · X split · J join · right-click: door here
      </Typography>
      <Stack direction="row" sx={{ gap: 1 }}>
        {wall.candidate && (
          <Button size="small" variant="contained" onClick={() => void acceptCandidates(editor, [wall.id])}>
            Accept
          </Button>
        )}
        <Button size="small" color="error" onClick={() => void removeWallsAndDoors(editor, [wall.id], [])}>
          Delete wall
        </Button>
      </Stack>
    </Box>
  );
}
