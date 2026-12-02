/** The ▾ half of the top bar's output button (Plan/11 §3.7 item 6).
 *
 * Everything that turns this map into a picture someone else sees is here, behind the button that
 * does the common one. Before UI1 that was an "Export" button, an "Export ▾" arrow and a Publish
 * button side by side, which asked the DM to know the difference between publishing and exporting
 * before they could pick. Now: Publish (or Send to map) does the usual thing, and the ▾ is
 * everything else.
 *
 * `export-options`, `export-options-open` and `print-tiles-open` keep their test ids at the new
 * place, as the plan's testid table says. On atlas maps the last item is the publish setting:
 * "Publish when I leave" (`output-publish-on-leave`, `useEditorUiStore.publishOnLeave`). */
import { useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import Divider from '@mui/material/Divider';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import PrintIcon from '@mui/icons-material/Print';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import HistoryEduIcon from '@mui/icons-material/HistoryEdu';
import MenuBookIcon from '@mui/icons-material/MenuBook';
import { atlasPath } from '../../routes/paths';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';
import { MenuKey } from './MenuBits';
import { useEditor } from './EditorContext';
import { useEditorKeymap } from './editorKeymap';

export function OutputMenuButton({
  worldId,
  onExport,
  disabled,
  onAtlas,
  extra,
  onOutput,
  atlas,
}: {
  worldId: string;
  onExport: (opts?: { options?: boolean; tab?: 'image' | 'print' }) => void;
  disabled?: boolean;
  /** Atlas maps: offer "View on the Atlas" (hidden on battlemaps, which have no Atlas page). */
  onAtlas?: boolean;
  /** Mode-specific items (battlemaps: save to library, Universal VTT). */
  extra?: (close: () => void) => ReactNode;
  /** Plan 12 S11: the handout (F7) and atlas book (F21) dialogs; the book only on atlas maps. */
  onOutput?: (kind: 'handout' | 'book') => void;
  atlas?: boolean;
}) {
  const editor = useEditor();
  const keys = useEditorKeymap();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const publishOnLeave = useEditorUiStore((s) => s.publishOnLeave);
  const setPublishOnLeave = useEditorUiStore((s) => s.setPublishOnLeave);
  const close = () => setAnchor(null);
  const run = (tab: 'image' | 'print') => {
    close();
    onExport({ options: true, tab });
  };
  return (
    <>
      <Tooltip title="Export, print tiles and the rest of this map's output">
        <span>
          <IconButton
            size="small"
            aria-label="Output menu"
            aria-haspopup="menu"
            disabled={disabled}
            onClick={(e) => setAnchor(e.currentTarget)}
            data-testid="export-options"
            data-split-of="publish-button"
            sx={{ ml: '-1px', borderRadius: `0 ${su(4)}px ${su(4)}px 0`, border: 1, borderColor: 'divider', py: 0.25 }}
          >
            <ArrowDropDownIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close}>
        {onAtlas && (
          <MenuItem component={RouterLink} to={atlasPath(worldId, editor.projectId)} onClick={close} data-testid="output-view-atlas">
            <ListItemIcon>
              <TravelExploreIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="View on the Atlas" secondary="The page your players see" />
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            close();
            onExport();
          }}
          data-testid="output-export-image"
        >
          <ListItemIcon>
            <FileDownloadIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Export image" secondary="The whole map, full size, as a PNG" />
          <MenuKey k={keys.keyFor('project.export')} />
        </MenuItem>
        <MenuItem onClick={() => run('image')} data-testid="export-options-open">
          <ListItemIcon />
          <ListItemText primary="Export options…" secondary="Size, region, layers, format, 16K" />
        </MenuItem>
        <MenuItem onClick={() => run('print')} data-testid="print-tiles-open">
          <ListItemIcon>
            <PrintIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Print tiles (PDF)…" secondary="A4 / A3 / Letter pages to tape together" />
        </MenuItem>
        {onOutput && (
          <MenuItem
            onClick={() => {
              close();
              onOutput('handout');
            }}
            data-testid="output-handout"
          >
            <ListItemIcon>
              <HistoryEduIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Handout map…" secondary="The players' copy on old paper, explored parts only" />
          </MenuItem>
        )}
        {onOutput && atlas && (
          <MenuItem
            onClick={() => {
              close();
              onOutput('book');
            }}
            data-testid="output-atlas-book"
          >
            <ListItemIcon>
              <MenuBookIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Atlas book (PDF)…" secondary="Every map of the world, legends and an index" />
          </MenuItem>
        )}
        {extra?.(close)}
        {/* Publish settings (§3.7 item 6): a switch, so the menu stays open and the DM sees it flip. */}
        {onAtlas && <Divider />}
        {onAtlas && (
          <MenuItem
            onClick={() => setPublishOnLeave(!publishOnLeave)}
            role="menuitemcheckbox"
            aria-checked={publishOnLeave}
            data-testid="output-publish-on-leave"
            data-checked={publishOnLeave ? 'true' : 'false'}
          >
            <ListItemIcon>
              <Switch size="small" edge="start" checked={publishOnLeave} tabIndex={-1} slotProps={{ input: { 'aria-hidden': true } }} />
            </ListItemIcon>
            <ListItemText
              primary="Publish when I leave"
              secondary={publishOnLeave ? 'Leaving the editor updates the Atlas first' : 'Off - the Atlas changes only when you press Publish'}
            />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}
