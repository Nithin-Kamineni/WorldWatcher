import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { BOX_TEXTURES } from '../../editor/core/document/overlays';
import { textureTitle } from '../../editor/core/overlay/nineSlice';
import {
  BOX_TOOL_ID,
  CARTO_TOOL_ID,
  OVERLAY_KIND_LABEL,
  clearFrame,
  deleteOverlays,
  duplicateOverlay,
  hitOverlay,
  orderOverlay,
  overlayLayerBlocker,
  patchOverlay,
  selectOverlay,
  selectedOverlay,
  setCartoMode,
  worldTol,
} from '../../editor/core/overlay/overlayActions';
import { useEditor } from './EditorContext';

const CLICK_PX = 4;

/** Right-click on a box, the frame, a compass, rhumb lines or a scale bar (U10), with the box or
 * Cartography tool active: selects it and offers edit (its options panel), a quick style list for
 * boxes, order, duplicate and delete. Every action is overlayActions.ts - the same code as the
 * keys and the automation commands. Listens on the editor canvas like ShapeContextMenu. */
export function OverlayContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      const tool = editor.activeToolId;
      if (!isCanvas(e.target) || (tool !== BOX_TOOL_ID && tool !== CARTO_TOOL_ID)) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = hitOverlay(editor, world.x, world.y, worldTol(editor, 6));
      if (!hit) return;
      selectOverlay(editor, hit.id);
      setMenu({ x: e.clientX, y: e.clientY });
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('contextmenu', onContext, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('contextmenu', onContext, true);
    };
  }, [editor]);

  const close = () => setMenu(null);
  const o = menu ? selectedOverlay(editor) : undefined;
  const blocked = o ? overlayLayerBlocker(editor, o) : null;
  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false) => (
    <MenuItem
      key={testId}
      dense
      disabled={!!blocked || disabled}
      onClick={() => {
        close();
        void fn();
      }}
      data-testid={`overlaymenu-${testId}`}
    >
      <ListItemText>{label}</ListItemText>
      {keys && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {keys}
        </Typography>
      )}
    </MenuItem>
  );
  const edit = () => {
    if (!o) return;
    if (o.kind === 'box') editor.setTool(BOX_TOOL_ID);
    else {
      if (o.kind === 'compass' || o.kind === 'windrose' || o.kind === 'scaleBar') setCartoMode(editor, o.kind);
      editor.setTool(CARTO_TOOL_ID);
    }
    selectOverlay(editor, o.id);
  };

  return (
    <Menu
      open={!!menu && !!o}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Overlay actions' } as Record<string, unknown> }}
      data-testid="overlay-context-menu"
    >
      {o && [
        <MenuItem key="title" disabled dense>
          <Typography variant="caption">{blocked ?? `${OVERLAY_KIND_LABEL[o.kind]} selected`}</Typography>
        </MenuItem>,
        item('Edit (tool options panel)', '', edit, 'edit'),
        ...(o.kind === 'box'
          ? [<Divider key="ds" />, ...BOX_TEXTURES.map((t) => item(`Style: ${textureTitle(t)}`, o.texture === t ? '✓' : '', () => patchOverlay(editor, o.id, { texture: t }, 'Change box style'), `style-${t}`))]
          : []),
        <Divider key="d1" />,
        item('Bring to front', 'Shift+]', () => orderOverlay(editor, o.id, 'front'), 'front', o.kind === 'frame'),
        item('Bring forward', ']', () => orderOverlay(editor, o.id, 'forward'), 'forward', o.kind === 'frame'),
        item('Send backward', '[', () => orderOverlay(editor, o.id, 'backward'), 'backward', o.kind === 'frame'),
        item('Send to back', 'Shift+[', () => orderOverlay(editor, o.id, 'back'), 'back', o.kind === 'frame'),
        <Divider key="d2" />,
        item('Duplicate', 'Ctrl+D', () => duplicateOverlay(editor, o.id), 'duplicate', o.kind === 'frame'),
        item(o.kind === 'frame' ? 'Remove frame' : 'Delete', 'Del', () => (o.kind === 'frame' ? clearFrame(editor) : deleteOverlays(editor, [o.id])), 'delete'),
      ]}
    </Menu>
  );
}
