import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { SHAPE_MODE_LABEL, SHAPE_TOOL_ID, deleteShapes, duplicateShape, hitShape, optionsFromShape, orderShape, selectShape, selectedShape, shapeLayerBlocker, worldTol } from '../../editor/core/vector/shapeActions';
import { useEditor } from './EditorContext';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;

/** Right-click on a shape (U10), with the shape tool active: selects it and offers properties
 * (the tool options panel, which restyles the selection), bring forward / send backward,
 * duplicate and delete. Every action is shapeActions.ts - the same code as the keys and the
 * automation commands. Listens on the editor canvas like ObjectContextMenu. */
export function ShapeContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      if (!isCanvas(e.target) || editor.activeToolId !== SHAPE_TOOL_ID) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = hitShape(editor, world.x, world.y, worldTol(editor, 6));
      if (!hit) return;
      editor.setToolOptions(SHAPE_TOOL_ID, optionsFromShape(hit));
      selectShape(editor, hit.id);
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
  const s = menu ? selectedShape(editor) : undefined;
  const blocked = s ? shapeLayerBlocker(editor, s) : null;
  const item = (label: string, keys: string, fn: () => unknown, testId: string) => (
    <MenuItem
      key={testId}
      dense
      disabled={!!blocked}
      onClick={() => {
        close();
        void fn();
      }}
      data-testid={`shapemenu-${testId}`}
    >
      <ListItemText>{label}</ListItemText>
      {keys && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {keys}
        </Typography>
      )}
    </MenuItem>
  );

  return (
    <Menu
      open={!!menu && !!s}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Shape actions' } as Record<string, unknown> }}
      data-testid="shape-context-menu"
    >
      {s && [
        <MenuItem key="title" disabled dense>
          <Typography variant="caption">{blocked ?? `${SHAPE_MODE_LABEL[s.kind]} selected`}</Typography>
        </MenuItem>,
        <MenuItem key="props" dense onClick={close} data-testid="shapemenu-properties">
          <ListItemText>Properties (tool options panel)</ListItemText>
        </MenuItem>,
        <Divider key="d1" />,
        item('Bring to front', 'Shift+]', () => orderShape(editor, s.id, 'front'), 'front'),
        item('Bring forward', ']', () => orderShape(editor, s.id, 'forward'), 'forward'),
        item('Send backward', '[', () => orderShape(editor, s.id, 'backward'), 'backward'),
        item('Send to back', 'Shift+[', () => orderShape(editor, s.id, 'back'), 'back'),
        <Divider key="d2" />,
        item('Duplicate', 'Ctrl+D', () => duplicateShape(editor, s.id), 'duplicate'),
        item('Delete', 'Del', () => deleteShapes(editor, [s.id]), 'delete'),
      ]}
    </Menu>
  );
}
