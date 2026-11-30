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
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import PrintIcon from '@mui/icons-material/Print';
import { getActiveEditor } from '../../automation/activeEditor';
import { VttExportDialog } from './VttDialogs';
import { useVttImport } from './useVttImport';
import { toggleGrid } from '../../editor/core/overlay/gridActions';
import { traceItems } from '../../editor/core/overlay/traceActions';
import { MEASURE_TOOL_ID } from '../../editor/core/tools/measureTool';
import { TRACE_TOOL_ID } from '../../editor/core/tools/traceTool';
import { useEditor, useEditorVersion } from './EditorContext';
import { pickTraceImage } from './traceUpload';
import AspectRatioIcon from '@mui/icons-material/AspectRatio';
import CropIcon from '@mui/icons-material/Crop';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import { globeReadyHint, openCanvasSize, openGlobeReady, startCanvasCrop } from './canvasUi';
import PublicIcon from '@mui/icons-material/Public';
import { NameDialog } from './ProjectOpsDialogs';
import { unexploredMenuItems } from './unexploredMenuItems';
import { duplicateProject, saveAsTemplate } from '../../editor/io/docOps';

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
  // Phase 7: Universal VTT (.dd2vtt) export of a floor, import as a new battlemap.
  const [vttOpen, setVttOpen] = useState(false);
  const vttImport = useVttImport(() => {
    const a = getActiveEditor();
    return a ? { worldId: a.worldId, campaignId: a.campaignId } : null;
  });
  const battle = editor.doc.mode === 'battlemap';
  // Phase 9: duplicate / save as template ask for a name first.
  const [naming, setNaming] = useState<'duplicate' | 'template' | null>(null);
  return (
    <>
      {naming === 'duplicate' && (
        <NameDialog
          open
          testId="duplicate-dialog"
          title="Duplicate map"
          text="A full copy - layers, tiles, everything as saved - in this world. Your map stays open."
          initialName={`${editor.name} (copy)`}
          confirm="Duplicate"
          onClose={() => setNaming(null)}
          run={async (name) => {
            const copy = await duplicateProject(editor, name);
            editor.notify(`Copied to “${copy.name}” - find it with your other maps.`, 'success');
          }}
        />
      )}
      {naming === 'template' && (
        <NameDialog
          open
          testId="template-dialog"
          title="Save as template"
          text="Any world can start a new map from it (New map › From template). Later edits to this map don't change the template."
          initialName={editor.name}
          withDescription
          confirm="Save template"
          onClose={() => setNaming(null)}
          run={async (name, description) => {
            const t = await saveAsTemplate(editor, name, description || undefined);
            editor.notify(`Template “${t.name}” saved`, 'success');
          }}
        />
      )}
      {vttImport.element}
      {vttOpen && <VttExportDialog open onClose={() => setVttOpen(false)} />}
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
        <Divider />
        <MenuItem
          data-testid="map-menu-canvas-size"
          onClick={() => {
            close();
            openCanvasSize();
          }}
        >
          <ListItemIcon>
            <AspectRatioIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Canvas size…" secondary={`${editor.doc.canvas.width.toLocaleString('en-US')} × ${editor.doc.canvas.height.toLocaleString('en-US')} px · grow, shrink or scale`} />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-crop"
          onClick={() => {
            close();
            startCanvasCrop();
          }}
        >
          <ListItemIcon>
            <CropIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Crop to a rectangle…" secondary="Drag the part to keep" />
        </MenuItem>
        {!battle && (
          <MenuItem
            data-testid="map-menu-globe-ready"
            disabled={editor.doc.canvas.projection === 'equirect'}
            onClick={() => {
              close();
              openGlobeReady();
            }}
          >
            <ListItemIcon>
              <PublicIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Make globe-ready…" secondary={globeReadyHint(editor.doc.canvas)} />
          </MenuItem>
        )}
        <MenuItem
          data-testid="map-menu-duplicate"
          onClick={() => {
            close();
            setNaming('duplicate');
          }}
        >
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Duplicate map…" />
        </MenuItem>
        <MenuItem
          data-testid="map-menu-save-template"
          onClick={() => {
            close();
            setNaming('template');
          }}
        >
          <ListItemIcon>
            <LibraryAddIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Save as template…" secondary="Start new maps from this one" />
        </MenuItem>
        {/* Plan/10 GLB1: the Unexplored blackout (atlas maps). */}
        {unexploredMenuItems(editor, close)}
        {battle && <Divider />}
        {battle && (
          <MenuItem
            data-testid="map-menu-vtt-export"
            onClick={() => {
              close();
              setVttOpen(true);
            }}
          >
            <ListItemIcon>
              <FileDownloadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Universal VTT (.dd2vtt)…" secondary="For Foundry, Arkenforge, Owlbear…: picture, walls, doors, lights" />
          </MenuItem>
        )}
        {battle && (
          <MenuItem
            data-testid="map-menu-vtt-import"
            disabled={vttImport.busy}
            onClick={() => {
              close();
              vttImport.pick();
            }}
          >
            <ListItemIcon>
              <FileUploadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary={vttImport.busy ? 'Importing…' : 'Import Universal VTT…'} secondary={vttImport.error ?? 'Opens it as a new battlemap'} />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

/** The arrow beside Export (Phase 9): the export options dialog (size, region, layers, grid,
 * format, 16K) and print tiles (components/editor/ExportOptionsDialog.tsx). */
export function ExportOptionsButton({ onExport, disabled }: { onExport: (opts?: { options?: boolean; tab?: 'image' | 'print' }) => void; disabled?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const run = (tab: 'image' | 'print') => {
    close();
    onExport({ options: true, tab });
  };
  return (
    <>
      <Tooltip title="Export options and print tiles">
        <span>
          <IconButton size="small" aria-label="Export options" disabled={disabled} onClick={(e) => setAnchor(e.currentTarget)} data-testid="export-options">
            <ArrowDropDownIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close}>
        <MenuItem onClick={() => run('image')} data-testid="export-options-open">
          <ListItemIcon>
            <FileDownloadIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Export options…" secondary="Size, region, layers, format, 16K" />
        </MenuItem>
        <MenuItem onClick={() => run('print')} data-testid="print-tiles-open">
          <ListItemIcon>
            <PrintIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Print tiles (PDF)…" secondary="A4 / A3 / Letter pages to tape together" />
        </MenuItem>
      </Menu>
    </>
  );
}
