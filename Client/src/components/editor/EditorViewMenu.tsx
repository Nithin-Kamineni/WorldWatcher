import { useState } from 'react';
import Button from '@mui/material/Button';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CheckIcon from '@mui/icons-material/Check';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import PictureInPictureIcon from '@mui/icons-material/PictureInPicture';
import ViewSidebarIcon from '@mui/icons-material/ViewSidebar';
import { getActiveEditor } from '../../automation/activeEditor';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { useEditor } from './EditorContext';

/** Top bar "View" menu (Phase 9): the minimap, the side panels and fit-to-window. */
export function EditorViewMenu() {
  const editor = useEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const minimap = useEditorUiStore((s) => s.minimapVisible);
  const setMinimap = useEditorUiStore((s) => s.setMinimapVisible);
  const panelsHidden = useEditorUiStore((s) => s.panelsHidden);
  const setPanelsHidden = useEditorUiStore((s) => s.setPanelsHidden);
  const close = () => setAnchor(null);
  return (
    <>
      <Button size="small" onClick={(e) => setAnchor(e.currentTarget)} endIcon={<ArrowDropDownIcon />} data-testid="view-menu" aria-haspopup="menu">
        View
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close}>
        <MenuItem
          data-testid="view-menu-minimap"
          onClick={() => {
            close();
            setMinimap(!minimap);
          }}
        >
          <ListItemIcon>{minimap ? <CheckIcon fontSize="small" /> : <PictureInPictureIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Minimap" secondary="Bottom-right · drag it to pan" />
        </MenuItem>
        <MenuItem
          data-testid="view-menu-panels"
          onClick={() => {
            close();
            setPanelsHidden(!panelsHidden);
          }}
        >
          <ListItemIcon>{!panelsHidden ? <CheckIcon fontSize="small" /> : <ViewSidebarIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Side panels" secondary="Tab" />
        </MenuItem>
        <MenuItem
          data-testid="view-menu-fit"
          onClick={() => {
            close();
            const view = getActiveEditor()?.scene.viewSize;
            if (view) editor.camera.fit({ x: 0, y: 0, width: editor.doc.canvas.width, height: editor.doc.canvas.height }, view.width, view.height, 32);
          }}
        >
          <ListItemIcon>
            <FitScreenIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Fit the map to the window" secondary="Ctrl+0" />
        </MenuItem>
      </Menu>
    </>
  );
}
