import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { PATH_STYLE_INFO } from '../../editor/core/document/vector';
import { hitControlPoint } from '../../editor/core/vector/pathEdit';
import {
  PATH_CURVE_PX,
  PATH_EDIT_TOOL_ID,
  PATH_HANDLE_PX,
  PATH_TOOL_ID,
  deletePathPoint,
  hitPath,
  insertPathPoint,
  joinPathsAction,
  nearestJoin,
  removePaths,
  reversePathAction,
  screenToWorldPx,
  setPathClosed,
  setPathOverObjects,
  splitPathHere,
} from '../../editor/core/vector/pathActions';
import { selectPath } from '../../editor/core/vector/pathSelection';
import { pathDraftOf } from '../../editor/core/tools/pathTool';
import { useEditor } from './EditorContext';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;

/** Right-click on a path (U10) while the path tool or edit points is active: selects the path and
 * offers split here, delete / insert point, reverse, join with the nearest end, over / under
 * objects, close / open, delete. Same pattern as ObjectContextMenu (listens on the editor canvas
 * itself; right-DRAG still pans). Every entry is the action the keys and panel run
 * (vector/pathActions.ts). */
export function PathContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number; world: { x: number; y: number }; id: string; point: number } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      const tool = editor.activeToolId;
      if (!isCanvas(e.target) || (tool !== PATH_TOOL_ID && tool !== PATH_EDIT_TOOL_ID)) return;
      if (tool === PATH_TOOL_ID && pathDraftOf(editor).points.length) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = hitPath(editor, world.x, world.y, screenToWorldPx(editor, PATH_CURVE_PX + 2));
      if (!hit) return;
      const point = hitControlPoint(hit.points, world.x, world.y, screenToWorldPx(editor, PATH_HANDLE_PX + 1));
      if (hit.layer !== editor.activeLayerId) editor.setActiveLayer(hit.layer);
      selectPath(editor, hit.id, point);
      setMenu({ x: e.clientX, y: e.clientY, world, id: hit.id, point });
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('contextmenu', onContext, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('contextmenu', onContext, true);
    };
  }, [editor]);

  const close = () => setMenu(null);
  const act = (fn: () => unknown) => () => {
    close();
    void fn();
  };
  const p = menu ? editor.vectorItem('paths', menu.id) : undefined;
  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false) => (
    <MenuItem key={testId} dense onClick={act(fn)} disabled={disabled} data-testid={`pathmenu-${testId}`}>
      <ListItemText>{label}</ListItemText>
      {keys && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {keys}
        </Typography>
      )}
    </MenuItem>
  );

  const tol = screenToWorldPx(editor, PATH_HANDLE_PX + 1);
  const canJoin = !!p && !p.closed && !!nearestJoin(editor, p);
  return (
    <Menu
      open={!!menu && !!p}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Path actions' } as Record<string, unknown> }}
      data-testid="path-context-menu"
    >
      {menu && p
        ? [
            <MenuItem key="title" disabled dense>
              <Typography variant="caption">{`${PATH_STYLE_INFO[p.style].label} path · ${p.points.length >> 1} points`}</Typography>
            </MenuItem>,
            item('Split here', menu.point >= 0 ? 'X' : '', () => splitPathHere(editor, p.id, menu.world.x, menu.world.y, tol), 'split'),
            item('Delete point', 'Del', () => deletePathPoint(editor, p.id, menu.point), 'delete-point', menu.point < 0),
            item('Insert point here', '', () => insertPathPoint(editor, p.id, menu.world.x, menu.world.y), 'insert-point', menu.point >= 0),
            <Divider key="d1" />,
            item('Reverse direction', '', () => reversePathAction(editor, p.id), 'reverse'),
            item('Join with nearest end', 'J', () => joinPathsAction(editor, p.id), 'join', !canJoin),
            item(p.closed ? 'Open the loop' : 'Close into a loop', '', () => setPathClosed(editor, p.id, !p.closed), 'close', !p.closed && p.points.length < 6),
            item(p.overObjects ? 'Draw under objects' : 'Draw over objects', '', () => setPathOverObjects(editor, p.id, !p.overObjects), 'over-objects'),
            <Divider key="d2" />,
            item('Delete path', menu.point < 0 ? 'Del' : '', () => removePaths(editor, [p.id]), 'delete'),
          ]
        : []}
    </Menu>
  );
}
