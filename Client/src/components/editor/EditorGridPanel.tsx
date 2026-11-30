import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { Editor } from '../../editor/core/Editor';
import type { GridSpec } from '../../editor/core/document/types';
import { setGrid, setGridPreview, type GridPatch } from '../../editor/core/overlay/gridActions';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { useEditor } from './EditorContext';
import { NativeColour } from './EditorLookPanel';

type GridType = 'none' | 'square' | 'flat' | 'pointed';

const TYPES: Array<[GridType, string]> = [
  ['none', 'None'],
  ['square', 'Square'],
  ['flat', 'Flat hex'],
  ['pointed', 'Pointed hex'],
];

function typeOf(g: GridSpec): GridType {
  return g.kind === 'hex' ? g.hexOrientation : g.kind;
}

function patchForType(t: GridType): GridPatch {
  if (t === 'none') return { kind: 'none' };
  if (t === 'square') return { kind: 'square', visible: true };
  return { kind: 'hex', hexOrientation: t, visible: true };
}

/** A preview while dragging, one undo step on release (like the Look panel). */
function preview(editor: Editor, p: GridPatch): void {
  setGridPreview(editor, p);
}
function commit(editor: Editor, p: GridPatch): void {
  void setGrid(editor, p).finally(() => setGridPreview(editor, null));
}

/** Right panel: the map grid (Plan/03 §8, WD's grid panel) - type (none / square / flat hex /
 * pointed hex), size, line width, colour, opacity, offset, above or below the objects, and whether
 * exports include it. `doc.canvas.grid` is document content: each change is ONE undo step;
 * sliders preview live through `setGridPreview` and commit on release. # shows / hides the grid.
 * Re-renders only when the grid spec changes. */
export function EditorGridPanel() {
  const editor = useEditor();
  const grid = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.canvas.grid);
  const [open, setOpen] = useState(false);
  // Plan/11 UI1: right-clicking `#` in the view cluster asks for the grid settings (the toggle
  // itself is the cluster's job now), so the panel opens itself.
  const gridRequest = useEditorChromeStore((s) => s.gridPanelRequest);
  const seenRequest = useRef(gridRequest);
  useEffect(() => {
    if (gridRequest === seenRequest.current) return;
    seenRequest.current = gridRequest;
    setOpen(true);
  }, [gridRequest]);
  const t = typeOf(grid);
  const has = grid.kind !== 'none';
  const battlemap = editor.doc.mode === 'battlemap';

  useEffect(() => () => setGridPreview(editor, null), [editor]);

  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', minHeight: 0, maxHeight: open ? '45%' : 'none', flex: '0 0 auto' }} data-testid="grid-panel">
      <Stack direction="row" sx={{ alignItems: 'center', px: 1.5, py: 0.5 }}>
        <Typography variant="overline" color="text.secondary" sx={{ flex: 1 }}>
          Grid · {TYPES.find(([k]) => k === t)![1]}
          {has && !grid.visible ? ' (hidden)' : ''}
        </Typography>
        <IconButton size="small" aria-label={open ? 'Collapse grid panel' : 'Expand grid panel'} onClick={() => setOpen(!open)} data-testid="grid-toggle-panel">
          {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
        </IconButton>
      </Stack>
      {open && (
        <Box sx={{ overflow: 'auto', px: 1.5, pb: 1.5 }}>
          <TextField
            select
            fullWidth
            size="small"
            label="Type"
            value={t}
            onChange={(e) => commit(editor, patchForType(e.target.value as GridType))}
            slotProps={{ htmlInput: { 'data-testid': 'grid-type' } }}
            sx={{ my: 0.5 }}
          >
            {TYPES.map(([k, label]) => (
              <MenuItem key={k} value={k} data-testid={`grid-type-${k}`}>
                {label}
              </MenuItem>
            ))}
          </TextField>
          {has && (
            <Stack spacing={0.25}>
              <FormControlLabel
                control={<Switch size="small" checked={grid.visible} onChange={(e) => commit(editor, { visible: e.target.checked })} slotProps={{ input: { 'aria-label': 'Show grid' } }} />}
                label={<Typography variant="caption">Show (#)</Typography>}
              />
              <NumberSlider editor={editor} k="pxPerSquare" label={grid.kind === 'hex' ? 'Size (flat to flat)' : 'Size'} value={grid.pxPerSquare} min={8} max={1024} step={1} unit="px" testId="grid-size" />
              {battlemap && <NumberSlider editor={editor} k="feetPerSquare" label="Feet per cell" value={grid.feetPerSquare} min={1} max={100} step={0.5} unit=" ft" />}
              <NumberSlider editor={editor} k="lineWidth" label="Line width" value={grid.lineWidth} min={0.25} max={32} step={0.25} unit="px" />
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center', py: 0.5 }}>
                <NativeColour value={grid.colour} label="Grid colour" onPreview={(c) => preview(editor, { colour: c })} onCommit={(c) => commit(editor, { colour: c })} />
                <Typography variant="caption" color="text.secondary">
                  Colour
                </Typography>
              </Stack>
              <NumberSlider editor={editor} k="opacity" label="Opacity" value={grid.opacity} min={0} max={1} step={0.01} />
              <NumberSlider editor={editor} k="offsetX" label="Offset X" value={grid.offsetX} min={-grid.pxPerSquare} max={grid.pxPerSquare} step={1} unit="px" />
              <NumberSlider editor={editor} k="offsetY" label="Offset Y" value={grid.offsetY} min={-grid.pxPerSquare} max={grid.pxPerSquare} step={1} unit="px" />
              <FormControlLabel
                control={<Switch size="small" checked={grid.aboveObjects} onChange={(e) => commit(editor, { aboveObjects: e.target.checked })} slotProps={{ input: { 'aria-label': 'Grid above objects' } }} />}
                label={<Typography variant="caption">Above objects</Typography>}
              />
              <FormControlLabel
                control={<Switch size="small" checked={grid.exported} onChange={(e) => commit(editor, { exported: e.target.checked })} slotProps={{ input: { 'aria-label': 'Include grid in exports' } }} />}
                label={<Typography variant="caption">Include in exports</Typography>}
              />
            </Stack>
          )}
        </Box>
      )}
    </Box>
  );
}

function NumberSlider({ editor, k, label, value, min, max, step, unit, testId }: { editor: Editor; k: keyof GridSpec; label: string; value: number; min: number; max: number; step: number; unit?: string; testId?: string }) {
  const fmt = (v: number) => `${step >= 1 ? Math.round(v) : v.toFixed(2)}${unit ?? ''}`;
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
        // Uncontrolled while dragging (no React writes per move); re-keyed when the doc changes.
        key={value}
        size="small"
        aria-label={label}
        data-testid={testId}
        min={min}
        max={Math.max(max, value)}
        step={step}
        defaultValue={value}
        valueLabelDisplay="auto"
        valueLabelFormat={fmt}
        onChange={(_, v) => preview(editor, { [k]: v as number })}
        onChangeCommitted={(_, v) => commit(editor, { [k]: v as number })}
      />
    </Box>
  );
}
