/** The View menu (Plan/11 §3.2, D1 b): every view control by NAME.
 *
 * Each of these also has a button in the view cluster on the canvas and a key - this menu is
 * where they can be found when you don't yet know the icon, and the one home for the things that
 * have no obvious button (the map chat's layout). It is the only menu besides Map (D3 a), and the
 * key hints come from the keymap, never from a literal (T6). */
import { useState } from 'react';
import Button from '@mui/material/Button';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CheckIcon from '@mui/icons-material/Check';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import GridOnIcon from '@mui/icons-material/GridOn';
import ListAltIcon from '@mui/icons-material/ListAlt';
import PictureInPictureIcon from '@mui/icons-material/PictureInPicture';
import PublicIcon from '@mui/icons-material/Public';
import VisibilityIcon from '@mui/icons-material/Visibility';
import ViewSidebarIcon from '@mui/icons-material/ViewSidebar';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { findUnexploredLayer } from '../../editor/core/document/unexplored';
import { globeAvailable, globeShown } from '../../editor/core/globe/globeState';
import { setUnexploredPreview, unexploredUi } from '../../editor/core/unexplored/unexploredActions';
import { CHAT_LAYOUTS, useEditorUiStore } from '../../store/useEditorUiStore';
import { CHAT_LAYOUT_LABELS, showChatAs, toggleChat } from './chat/chatDockState';
import { MenuKey, MenuSection } from './MenuBits';
import { useEditor, useEditorVersion } from './EditorContext';
import { useEditorKeymap } from './editorKeymap';

export function EditorViewMenu({ run }: { run: (binding: string) => void }) {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const minimap = useEditorUiStore((s) => s.minimapVisible);
  const setMinimap = useEditorUiStore((s) => s.setMinimapVisible);
  const legend = useEditorUiStore((s) => s.legendVisible);
  const setLegend = useEditorUiStore((s) => s.setLegendVisible);
  const panelsHidden = useEditorUiStore((s) => s.panelsHidden);
  const setPanelsHidden = useEditorUiStore((s) => s.setPanelsHidden);
  const chatOpen = useEditorUiStore((s) => s.chatOpen && !s.panelsHidden);
  const chatLayout = useEditorUiStore((s) => s.chatLayout);
  const close = () => setAnchor(null);
  const act = (fn: () => void) => () => {
    close();
    fn();
  };
  const grid = editor.doc.canvas.grid;
  const gridOn = grid.kind !== 'none' && grid.visible;
  const hasGlobe = globeAvailable(editor);
  const onGlobe = hasGlobe && globeShown(editor);
  const blackout = editor.doc.mode === 'atlas' && !!findUnexploredLayer(editor.doc);
  const asPlayers = blackout && unexploredUi(editor).preview;

  return (
    <>
      <Button size="small" onClick={(e) => setAnchor(e.currentTarget)} endIcon={<ArrowDropDownIcon />} data-testid="view-menu" aria-haspopup="menu">
        View
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close} slotProps={{ paper: { sx: { minWidth: 280 } } }}>
        <MenuSection label="Panels" first />
        <MenuItem data-testid="view-menu-panels" onClick={act(() => setPanelsHidden(!panelsHidden))}>
          <ListItemIcon>{!panelsHidden ? <CheckIcon fontSize="small" /> : <ViewSidebarIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Side panels" />
          <MenuKey k={keys.keyFor('view.panels')} />
        </MenuItem>
        <MenuItem data-testid="view-menu-minimap" onClick={act(() => setMinimap(!minimap))}>
          <ListItemIcon>{minimap ? <CheckIcon fontSize="small" /> : <PictureInPictureIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Minimap" secondary="Bottom-right · drag it to pan" />
        </MenuItem>
        <MenuItem data-testid="view-menu-legend" onClick={act(() => setLegend(!legend))}>
          <ListItemIcon>{legend ? <CheckIcon fontSize="small" /> : <ListAltIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Legend" secondary="A key to what is drawn, kept up to date" />
        </MenuItem>

        <MenuSection label="Map" />
        <MenuItem data-testid="view-menu-fit" onClick={act(() => run('view.fit'))}>
          <ListItemIcon>
            <FitScreenIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Fit the map to the window" />
          <MenuKey k={keys.keyFor('view.fit')} />
        </MenuItem>
        <MenuItem data-testid="view-menu-grid" onClick={act(() => run('grid.toggle'))}>
          <ListItemIcon>{gridOn ? <CheckIcon fontSize="small" /> : <GridOnIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Show grid" />
          <MenuKey k={keys.keyFor('grid.toggle')} />
        </MenuItem>
        {hasGlobe && (
          <MenuItem data-testid="view-menu-globe" onClick={act(() => run('view.globe'))}>
            <ListItemIcon>{onGlobe ? <CheckIcon fontSize="small" /> : <PublicIcon fontSize="small" />}</ListItemIcon>
            <ListItemText primary="Globe view" secondary={onGlobe ? 'Showing the globe' : 'The map wrapped on a sphere'} />
            <MenuKey k={keys.keyFor('view.globe')} />
          </MenuItem>
        )}
        {blackout && (
          <MenuItem data-testid="view-menu-players" onClick={act(() => setUnexploredPreview(editor, !asPlayers))}>
            <ListItemIcon>{asPlayers ? <CheckIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}</ListItemIcon>
            <ListItemText primary="Preview as players" secondary="Blackout, GM-only layers and GM-only pins as the player map shows them" />
          </MenuItem>
        )}

        <MenuSection label="Map chat" />
        <MenuItem data-testid="view-menu-chat-toggle" onClick={act(toggleChat)}>
          <ListItemIcon>{chatOpen ? <CheckIcon fontSize="small" /> : <AutoAwesomeIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary="Map chat" secondary="Preview · the Activity log works" />
          <MenuKey k={keys.keyFor('chat.toggle')} />
        </MenuItem>
        {CHAT_LAYOUTS.map((l) => (
          <MenuItem key={l} data-testid={`view-menu-chat-layout-${l}`} onClick={act(() => showChatAs(l))} sx={{ pl: 2 }}>
            <ListItemIcon>{chatOpen && chatLayout === l ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
            <ListItemText primary={CHAT_LAYOUT_LABELS[l].label} secondary={chatLayout === l && !chatOpen ? 'Opens here' : undefined} />
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
