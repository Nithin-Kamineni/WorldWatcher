import { useState } from 'react';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CheckIcon from '@mui/icons-material/Check';
import GridOnIcon from '@mui/icons-material/GridOn';
import StraightenIcon from '@mui/icons-material/Straighten';
import WallpaperIcon from '@mui/icons-material/Wallpaper';
import { toggleGrid } from '../../editor/core/overlay/gridActions';
import { traceItems } from '../../editor/core/overlay/traceActions';
import { MEASURE_TOOL_ID } from '../../editor/core/tools/measureTool';
import { TRACE_TOOL_ID } from '../../editor/core/tools/traceTool';
import { useEditor, useEditorVersion } from './EditorContext';
import { pickTraceImage } from './traceUpload';

/** Top bar "Map" menu (Plan/06 §2 Overlay group): show / hide the grid (#), measure (M), and the
 * trace image ("Trace image…" uploads one; "Trace image options" opens the trace tool). */
export function EditorMapMenu() {
  const editor = useEditor();
  useEditorVersion();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const g = editor.doc.canvas.grid;
  const shown = g.kind !== 'none' && g.visible;
  const traces = traceItems(editor).length;
  const close = () => setAnchor(null);
  return (
    <>
      <Button size="small" onClick={(e) => setAnchor(e.currentTarget)} endIcon={<ArrowDropDownIcon />} data-testid="map-menu" aria-haspopup="menu">
        Map
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close}>
        <MenuItem
          data-testid="map-menu-grid"
          onClick={() => {
            close();
            void toggleGrid(editor);
          }}
        >
          <ListItemIcon>{shown ? <CheckIcon fontSize="small" /> : <GridOnIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Show grid" secondary="#" />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-measure"
          onClick={() => {
            close();
            editor.setTool(MEASURE_TOOL_ID);
          }}
        >
          <ListItemIcon>
            <StraightenIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Measure" secondary="M" />
        </MenuItem>
        <Divider />
        <MenuItem
          data-testid="map-menu-trace"
          onClick={() => {
            close();
            void pickTraceImage(editor);
          }}
        >
          <ListItemIcon>
            <WallpaperIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Trace image…" secondary="A reference picture to trace over; never exported" />
        </MenuItem>
        <MenuItem
          disabled={!traces}
          data-testid="map-menu-trace-options"
          onClick={() => {
            close();
            editor.setTool(TRACE_TOOL_ID);
          }}
        >
          <ListItemIcon />
          <ListItemText primary="Trace image options" />
        </MenuItem>
      </Menu>
    </>
  );
}

/** The arrow beside Export: export once with or without the grid, whatever the map's own
 * "include in exports" setting says (EditorScene.exportGrid for that one export). */
export function ExportOptionsButton({ onExport, disabled }: { onExport: (opts?: { grid?: boolean }) => void; disabled?: boolean }) {
  const editor = useEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const g = editor.doc.canvas.grid;
  const close = () => setAnchor(null);
  const run = (grid: boolean) => {
    close();
    onExport({ grid });
  };
  return (
    <>
      <Tooltip title="Export options">
        <span>
          <IconButton size="small" aria-label="Export options" disabled={disabled} onClick={(e) => setAnchor(e.currentTarget)} data-testid="export-options">
            <ArrowDropDownIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close}>
        <MenuItem onClick={() => run(true)} data-testid="export-with-grid" disabled={g.kind === 'none'}>
          <ListItemText primary="Export with the grid" secondary={g.exported ? 'Same as Export' : undefined} />
        </MenuItem>
        <MenuItem onClick={() => run(false)} data-testid="export-without-grid">
          <ListItemText primary="Export without the grid" secondary={!g.exported || g.kind === 'none' ? 'Same as Export' : undefined} />
        </MenuItem>
      </Menu>
    </>
  );
}
