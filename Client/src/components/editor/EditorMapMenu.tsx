/** The Map menu (Plan/11 §3.2, W3) - THE menu of things you do to the map itself.
 *
 * Before UI1 these were spread over a Map menu, a Detail map ▾, a Snapshots popover, an Export ▾
 * and a Wonderdraft chip, five of the top bar's fifteen slots. They are one menu now, in sections,
 * and every item is also in Ctrl+K. View state is NOT here - it is the view cluster on the canvas
 * and the View menu beside this one (D1 b).
 *
 * Items that can never apply to this map are hidden ("Make globe-ready" on a map that already is,
 * the detail-map parent items on a top-level map); items that could apply after an action stay
 * visible and disabled with the reason (U6). Key hints come from the keymap, never from a literal
 * here (T6, pinned by menuKeys.test.ts). */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import AspectRatioIcon from '@mui/icons-material/AspectRatio';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CropIcon from '@mui/icons-material/Crop';
import CropFreeIcon from '@mui/icons-material/CropFree';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import HistoryIcon from '@mui/icons-material/History';
import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PublicIcon from '@mui/icons-material/Public';
import SummarizeIcon from '@mui/icons-material/Summarize';
import SyncIcon from '@mui/icons-material/Sync';
import WallpaperIcon from '@mui/icons-material/Wallpaper';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { su } from '../../theme/uiScale';
import { duplicateProject, saveAsTemplate } from '../../editor/io/docOps';
import { globeReadyHint, openCanvasSize, openGlobeReady, startCanvasCrop } from './canvasUi';
import { useDetailMapActions } from './detailMapActions';
import { MenuKey, MenuSection } from './MenuBits';
import { NameDialog } from './ProjectOpsDialogs';
import { unexploredMenuItems } from './unexploredMenuItems';
import { pickTraceImage } from './traceUpload';
import { useEditor, useEditorVersion } from './EditorContext';
import { useEditorKeymap } from './editorKeymap';

export function EditorMapMenu({ worldId, onNotice, onImportReport }: { worldId: string; onNotice: (msg: string, severity?: 'success' | 'info' | 'warning' | 'error') => void; onImportReport?: () => void }) {
  const editor = useEditor();
  useEditorVersion();
  const navigate = useNavigate();
  const keys = useEditorKeymap();
  const openHistory = useEditorChromeStore((s) => s.openHistory);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const battle = editor.doc.mode === 'battlemap';
  // Phase 9: duplicate / save as template ask for a name first.
  const [naming, setNaming] = useState<'duplicate' | 'template' | null>(null);
  const detail = useDetailMapActions(editor, navigate, worldId, onNotice);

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
      {detail.progress && (
        <Box sx={{ position: 'fixed', top: su(56), left: '50%', transform: 'translateX(-50%)', zIndex: 1300, px: 2, py: 1, borderRadius: 2, bgcolor: 'editor.glass', backdropFilter: (t) => t.palette.editor.glassBlur, boxShadow: (t) => t.palette.editor.glassShadow }} data-testid="detail-progress">
          <Typography variant="caption">
            {detail.progress.message} {Math.round(detail.progress.progress * 100)}%
          </Typography>
        </Box>
      )}
      <Button size="small" onClick={(e) => setAnchor(e.currentTarget)} endIcon={<ArrowDropDownIcon />} data-testid="map-menu" aria-haspopup="menu">
        Map
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close} slotProps={{ paper: { sx: { minWidth: 280 } } }}>
        <MenuSection label="Map" first />
        <MenuItem
          data-testid="map-menu-rename"
          onClick={() => {
            close();
            // The rename IS the title button (one home per thing, §3.1); this is the menu's
            // way of pointing at it rather than a second rename.
            document.querySelector<HTMLElement>('[data-testid="editor-title-button"]')?.click();
          }}
        >
          <ListItemIcon>
            <DriveFileRenameOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Rename…" />
        </MenuItem>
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
          <ListItemText primary="Duplicate…" />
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
        <MenuItem
          data-testid="map-menu-snapshots"
          onClick={() => {
            close();
            openHistory();
          }}
        >
          <ListItemIcon>
            <HistoryIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Snapshots…" secondary="Named copies of the map you can go back to" />
          <MenuKey k={keys.keyFor('history.open')} />
        </MenuItem>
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
        {!battle && editor.doc.canvas.projection !== 'equirect' && (
          <MenuItem
            data-testid="map-menu-globe-ready"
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

        {!battle && <Divider />}
        {!battle && <MenuSection label="Detail maps" />}
        {!battle && (
          <MenuItem
            data-testid="detail-from-selection"
            disabled={!!detail.progress}
            onClick={() => {
              close();
              detail.fromSelection();
            }}
          >
            <ListItemIcon>
              <CropFreeIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Detail map from selection…" secondary={detail.progress ? `${detail.progress.message} ${Math.round(detail.progress.progress * 100)}%` : 'Drag a rectangle; it becomes a new map at higher resolution'} />
          </MenuItem>
        )}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="detail-open-parent"
            onClick={() => {
              close();
              detail.openParent();
            }}
          >
            <ListItemIcon>
              <OpenInNewIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Open parent map" />
          </MenuItem>
        )}
        {!battle && detail.hasParent && (
          <MenuItem
            data-testid="detail-repull"
            disabled={!!detail.progress}
            onClick={() => {
              close();
              detail.repull();
            }}
          >
            <ListItemIcon>
              <SyncIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Re-pull terrain from parent" secondary="Land, water and paint from the parent's saved map; paths, stamps and labels stay" />
          </MenuItem>
        )}

        {/* Plan/10 GLB1: the Unexplored blackout (atlas maps). The brush and the preview are on
            the rail and the view cluster; these are the whole-map actions. */}
        {!battle && <Divider />}
        {!battle && <MenuSection label="Unexplored" />}
        {unexploredMenuItems(editor, close)}

        <Divider />
        <MenuSection label="Reference" />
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
          <ListItemText primary="Trace image…" secondary="A reference picture to trace over; never exported. Select it to change it" />
        </MenuItem>
        {onImportReport && (
          <MenuItem
            data-testid="map-menu-import-report"
            onClick={() => {
              close();
              onImportReport();
            }}
          >
            <ListItemIcon>
              <SummarizeIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Wonderdraft import report" secondary="What came across, and what was substituted" />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}
