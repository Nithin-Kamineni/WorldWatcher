import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { PATH_STYLE_INFO, type PathStyle } from '../../editor/core/document/vector';
import {
  PATH_TOOL_ID,
  commitPathLook,
  deletePathPoint,
  joinPathsAction,
  nearestJoin,
  pathModeDefaults,
  pathStyleOrder,
  pathToolLook,
  previewPathLook,
  removePaths,
  reversePathAction,
  setPathLook,
  splitPathAt,
  type PathLook,
} from '../../editor/core/vector/pathActions';
import { pathSelection, selectPath, selectedPath } from '../../editor/core/vector/pathSelection';
import { clearPathDraft, commitPathDraft, pathDraftOf } from '../../editor/core/tools/pathTool';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { BlocksSightSwitch } from './BlocksSightSwitch';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';

/** Options for the path tool (P) and edit points (Shift+P), Plan/03 §7 + Plan/06 U5: style (all
 * 15; Wonderdraft's first on atlas maps, the textured ones first on battlemaps), colour, width,
 * roughness, draw over objects, sharp corners. Remembered per map mode. With a path selected the
 * same controls edit THAT path: a click is one undo step, a slider drag is one step on release.
 * Plan/11 UI2: style / colour / width / roughness are the essentials, the two toggles sit under
 * "More", and a selected path opens a SelectionCard above them whose actions row (Split / Join /
 * Reverse / Delete point) is edit-points' own essential. Below: the draft's progress (path tool).
 * Re-renders once per editor notification, never per pointer move. */
export function PathToolOptions({ toolId }: { toolId: string }) {
  const editor = useEditor();
  useEditorVersion();
  const sel = pathSelection(editor);
  const p = selectedPath(editor);
  const tool = pathToolLook(editor);
  // A selected path shows its own look; otherwise the look the next path gets.
  const look: PathLook = p ? { style: p.style, colour: p.colour, width: p.width, roughness: p.roughness ?? 0, overObjects: !!p.overObjects, sharp: !!p.sharp } : tool;
  const d = pathDraftOf(editor);
  const n = d.points.length >> 1;
  const grid = pathModeDefaults(editor);
  const maxWidth = editor.doc.mode === 'atlas' ? 64 : Math.max(64, Math.round(grid.width * 4));

  const toggle = (key: 'overObjects' | 'sharp', label: string, hint: string) => (
    <Tooltip title={hint} placement="left">
      <FormControlLabel
        sx={{ m: 0, justifyContent: 'space-between' }}
        labelPlacement="start"
        label={<Typography variant="caption">{label}</Typography>}
        control={<Switch size="small" checked={look[key]} onChange={(_, v) => void setPathLook(editor, { [key]: v })} slotProps={{ input: { 'aria-label': label } }} data-testid={`path-${key}`} />}
      />
    </Tooltip>
  );

  // Plan/11 UI2 §3.4 (5): the selected path's own card, above the tool's essentials.
  const selectionActions = p && (
    <ToolField id="actions">
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5 }} data-testid="path-actions">
        <Action label="Reverse" why={null} hint="Reverse the direction (arrow styles point the other way)" onClick={() => reversePathAction(editor, p.id)} testId="reverse" />
        <Action label="Split" why={sel.point < 0 ? 'Select a point first (Edit points, Shift+P)' : null} hint="Split at the selected point (X)" onClick={() => splitPathAt(editor, p.id, sel.point)} testId="split" />
        <Action label="Join" why={p.closed ? 'A closed path cannot be joined' : !nearestJoin(editor, p) ? 'There is no other open path' : null} hint="Join with the nearest path end (J)" onClick={() => joinPathsAction(editor, p.id)} testId="join" />
        <Action label="Delete point" why={sel.point < 0 ? 'Select a point first' : null} hint="Delete the selected point (Del)" onClick={() => deletePathPoint(editor, p.id, sel.point)} testId="delete-point" />
        <Action label="Delete path" why={null} hint="Delete the whole path" onClick={() => removePaths(editor, [p.id])} testId="delete" />
        <Action label="Deselect" why={null} hint="Deselect (Esc) - the options then set the next path's look" onClick={() => selectPath(editor, null)} testId="deselect" />
      </Stack>
    </ToolField>
  );

  return (
    <Box sx={{ mt: 1 }} data-testid="path-options">
      {p ? (
        <SelectionCard
          title="path"
          count={1}
          testId="path-selection"
          subtitle={`${p.points.length >> 1} points${sel.point >= 0 ? ` · point ${sel.point + 1}` : ''} · the options below edit it`}
          actions={selectionActions}
        >
          <BlocksSightSwitch coll="paths" item={p} />
        </SelectionCard>
      ) : (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
          New paths
        </Typography>
      )}
      <Stack spacing={1}>
        <ToolField id="style">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" sx={{ minWidth: su(48) }}>
              Style
            </Typography>
            <Select
              size="small"
              value={look.style}
              onChange={(e) => void setPathLook(editor, { style: e.target.value as PathStyle })}
              inputProps={{ 'aria-label': 'Path style', 'data-testid': 'path-style' }}
              sx={{ flex: 1, fontSize: '0.8rem' }}
            >
              {pathStyleOrder(editor).map((s) => (
                <MenuItem key={s} value={s} dense data-testid={`path-style-${s}`}>
                  {PATH_STYLE_INFO[s].label}
                  {PATH_STYLE_INFO[s].textured ? ' (textured)' : ''}
                </MenuItem>
              ))}
            </Select>
          </Stack>
        </ToolField>
        <ToolField id="colour">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" sx={{ minWidth: su(48) }}>
              Colour
            </Typography>
            <Tooltip title={PATH_STYLE_INFO[look.style].textured ? 'Tints the texture (white = its own colour)' : 'Line colour'}>
              <Box
                component="input"
                type="color"
                aria-label="Path colour"
                data-testid="path-colour"
                value={look.colour}
                // Live while dragging the picker; one undo step when it is let go.
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => previewPathLook(editor, { colour: e.target.value })}
                onBlur={() => void commitPathLook(editor)}
                sx={{ width: su(36), height: su(24), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
              />
            </Tooltip>
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
              {look.colour}
            </Typography>
          </Stack>
        </ToolField>
        <ToolField id="width">
          <SliderRow label="Width" value={`${Math.round(look.width)}px`} hint="Line width in image px">
            <Slider
              size="small"
              aria-label="Path width"
              min={1}
              max={maxWidth}
              step={1}
              value={Math.min(maxWidth, look.width)}
              onChange={(_, v) => previewPathLook(editor, { width: v as number })}
              onChangeCommitted={() => void commitPathLook(editor)}
            />
          </SliderRow>
        </ToolField>
        <ToolField id="roughness">
          <SliderRow label="Roughness" value={look.roughness.toFixed(2)} hint="Hand-drawn wobble along the path">
            <Slider
              size="small"
              aria-label="Path roughness"
              min={0}
              max={1}
              step={0.05}
              value={look.roughness}
              onChange={(_, v) => previewPathLook(editor, { roughness: v as number })}
              onChangeCommitted={() => void commitPathLook(editor)}
            />
          </SliderRow>
        </ToolField>
        <Stack spacing={0.25}>
          <ToolField id="overObjects">{toggle('overObjects', 'Draw over objects', 'Draw the path above stamps (bridges, walls over trees) instead of under them')}</ToolField>
          <ToolField id="sharpCorners">{toggle('sharp', 'Sharp corners', 'Straight segments between points instead of a smooth curve')}</ToolField>
        </Stack>
      </Stack>

      {toolId === PATH_TOOL_ID && (
        <>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }} data-testid="path-draft-status">
            {n === 0 ? 'Click to start a path, or drag to draw one freehand' : n === 1 ? 'Click the next point' : `${n} points · Enter or double-click finishes · click the first point to close · Backspace removes a point · Esc cancels`}
          </Typography>
          {n > 0 && (
            <Stack direction="row" spacing={0.5} sx={{ mt: 0.5 }}>
              <Tooltip title={n < 2 ? 'Click at least two points first' : 'Finish the path (Enter)'}>
                <span>
                  <Button size="small" variant="contained" disabled={n < 2} onClick={() => void commitPathDraft(editor)} sx={{ minHeight: su(28) }} data-testid="path-commit">
                    Finish
                  </Button>
                </span>
              </Tooltip>
              <Tooltip title="Cancel (Esc)">
                <Button size="small" onClick={() => clearPathDraft(editor)} sx={{ minHeight: su(28) }}>
                  Cancel
                </Button>
              </Tooltip>
            </Stack>
          )}
        </>
      )}

    </Box>
  );
}

function Action({ label, hint, why, onClick, testId }: { label: string; hint: string; why: string | null; onClick: () => unknown; testId: string }) {
  return (
    <Tooltip title={why ?? hint}>
      <span>
        <Button size="small" variant="outlined" disabled={!!why} onClick={() => void onClick()} sx={{ minHeight: su(26), px: 1, fontSize: '0.72rem' }} data-testid={`path-${testId}`}>
          {label}
        </Button>
      </span>
    </Tooltip>
  );
}

function SliderRow({ label, value, hint, children }: { label: string; value: string; hint: string; children: React.ReactNode }) {
  return (
    <Tooltip title={hint} placement="left">
      <Box>
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption">{label}</Typography>
          <Typography variant="caption" color="text.secondary">
            {value}
          </Typography>
        </Stack>
        {children}
      </Box>
    </Tooltip>
  );
}
