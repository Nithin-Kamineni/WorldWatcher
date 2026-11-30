/** Plan/10 GLB1: the Map menu's Unexplored entries (atlas maps) - see UnexploredControls.tsx. Every
 * action calls core/unexplored/unexploredActions.ts. */
import type { ReactElement } from 'react';
import Divider from '@mui/material/Divider';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import { findUnexploredLayer } from '../../editor/core/document/unexplored';
import type { Editor } from '../../editor/core/Editor';
import { hideArea, revealArea, setUnexploredPreview, unexploredUi } from '../../editor/core/unexplored/unexploredActions';
import { UNEXPLORED_HIDE_TOOL_ID, UNEXPLORED_REVEAL_TOOL_ID } from '../../editor/core/tools/unexploredTools';

/** The Map menu's Unexplored entries (atlas maps). An array so MUI's Menu keeps its children flat. */
export function unexploredMenuItems(editor: Editor, close: () => void): ReactElement[] {
  if (editor.doc.mode !== 'atlas') return [];
  const has = !!findUnexploredLayer(editor.doc);
  const preview = unexploredUi(editor).preview;
  const run = (fn: () => unknown) => () => {
    close();
    void fn();
  };
  return [
    <Divider key="ue-d" />,
    <MenuItem key="ue-brush" data-testid="map-menu-unexplored" onClick={run(() => editor.setTool(has ? UNEXPLORED_REVEAL_TOOL_ID : UNEXPLORED_HIDE_TOOL_ID))}>
      <ListItemIcon>
        <TravelExploreIcon fontSize="small" />
      </ListItemIcon>
      <ListItemText primary="Unexplored areas…" secondary="Reveal (F) / hide (Shift+F) brush and options" />
    </MenuItem>,
    <MenuItem key="ue-hide" data-testid="map-menu-unexplored-hide-all" onClick={run(() => hideArea(editor, { kind: 'all' }))}>
      <ListItemIcon />
      <ListItemText primary="Hide everything" secondary="Players see only what you reveal" />
    </MenuItem>,
    <MenuItem key="ue-reveal" data-testid="map-menu-unexplored-reveal-all" disabled={!has} onClick={run(() => revealArea(editor, { kind: 'all' }))}>
      <ListItemIcon />
      <ListItemText primary="Reveal everything" />
    </MenuItem>,
    <MenuItem key="ue-sel" data-testid="map-menu-unexplored-reveal-selection" disabled={!has || !editor.selection.active} onClick={run(() => revealArea(editor, { kind: 'selection' }))}>
      <ListItemIcon />
      <ListItemText primary="Reveal selection" secondary={editor.selection.active ? undefined : 'Draw a lasso (L) first'} />
    </MenuItem>,
    <MenuItem key="ue-preview" data-testid="map-menu-unexplored-preview" disabled={!has} onClick={run(() => setUnexploredPreview(editor, !preview))}>
      <ListItemIcon>{preview ? <VisibilityIcon fontSize="small" /> : <VisibilityOffIcon fontSize="small" />}</ListItemIcon>
      <ListItemText primary={preview ? 'Back to the GM view' : 'Preview as players'} />
    </MenuItem>,
  ];
}
