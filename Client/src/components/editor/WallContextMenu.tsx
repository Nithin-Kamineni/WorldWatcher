import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import type { DoorItem, WallItem } from '../../editor/core/document/battle';
import {
  DOOR_TOOL_ID,
  WALL_EDIT_TOOL_ID,
  WALL_TOOL_ID,
  acceptCandidates,
  convertSegmentToDoor,
  deleteWallVertex,
  floorWalls,
  hitWallOrDoor,
  rejectCandidates,
  removeWallsAndDoors,
  setDoor,
  splitWall,
  worldPx,
} from '../../editor/core/battle/wallActions';
import { WALL_HANDLE_PX, WALL_HIT_PX, hitVertex, nearestSegment } from '../../editor/core/battle/walls';
import { selectWall, wallUi } from '../../editor/core/battle/wallUi';
import { pickBattleItem } from '../../editor/core/battle/battlePick';
import { SELECT_TOOL_ID } from '../../editor/core/objects/objectActions';
import { useEditor } from './EditorContext';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;
const TOOLS = new Set([WALL_TOOL_ID, WALL_EDIT_TOOL_ID, DOOR_TOOL_ID]);

/** Right-click on a wall or door (U10) while a wall tool is active: selects it and offers - for a
 * wall: accept (a candidate), accept / delete all candidates, split here, delete point, convert this
 * segment to a door, delete; for a door: starts open / closed, secret, delete. Same pattern as
 * PathContextMenu (listens on the editor canvas; right-DRAG still pans). Every entry is the action
 * the keys and panel run (core/battle/wallActions.ts). */
export function WallContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number; world: { x: number; y: number }; coll: 'walls' | 'doors'; id: string; point: number; seg: number } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      // ED7a 1: with Select (V) too, when the right-click is on a wall / door (not a stamp).
      const viaSelect = editor.activeToolId === SELECT_TOOL_ID;
      if (!isCanvas(e.target) || (!TOOLS.has(editor.activeToolId) && !viaSelect)) return;
      if (wallUi(editor).draft.length) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      if (viaSelect && pickBattleItem(editor, world.x, world.y)?.tool !== WALL_EDIT_TOOL_ID) return;
      const hit = hitWallOrDoor(editor, world.x, world.y, worldPx(editor, WALL_HIT_PX + 2));
      if (!hit) return;
      const point = hit.coll === 'walls' ? hitVertex(hit.item.points, world.x, world.y, worldPx(editor, WALL_HANDLE_PX + 1)) : -1;
      const seg = hit.coll === 'walls' ? (nearestSegment(hit.item.points, world.x, world.y)?.seg ?? -1) : -1;
      if (hit.item.layer !== editor.activeLayerId) editor.setActiveLayer(hit.item.layer);
      selectWall(editor, { coll: hit.coll, id: hit.item.id }, point);
      setMenu({ x: e.clientX, y: e.clientY, world, coll: hit.coll, id: hit.item.id, point, seg });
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
  const it = menu ? editor.vectorItem(menu.coll, menu.id) : undefined;
  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false) => (
    <MenuItem key={testId} dense onClick={act(fn)} disabled={disabled} data-testid={`wallmenu-${testId}`}>
      <ListItemText>{label}</ListItemText>
      {keys && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {keys}
        </Typography>
      )}
    </MenuItem>
  );

  let entries: React.ReactNode[] = [];
  if (menu && it && menu.coll === 'walls') {
    const w = it as WallItem;
    const nCand = floorWalls(editor).filter((x) => x.candidate).length;
    entries = [
      <MenuItem key="title" disabled dense>
        <Typography variant="caption">{`${w.candidate ? 'Wall candidate' : 'Wall'} · ${w.points.length >> 1} points`}</Typography>
      </MenuItem>,
      ...(w.candidate ? [item('Accept candidate', '', () => acceptCandidates(editor, [w.id]), 'accept')] : []),
      item(`Accept all candidates${nCand ? ` (${nCand})` : ''}`, '', () => acceptCandidates(editor), 'accept-all', !nCand),
      item('Delete all candidates', '', () => rejectCandidates(editor), 'reject-all', !nCand),
      <Divider key="d1" />,
      item('Make this segment a door', '', () => convertSegmentToDoor(editor, w.id, menu.seg), 'to-door', menu.seg < 0),
      item('Split here', menu.point >= 0 ? 'X' : '', () => splitWall(editor, w.id, menu.point >= 0 ? { index: menu.point } : menu.world), 'split'),
      item('Delete point', 'Del', () => deleteWallVertex(editor, w.id, menu.point), 'delete-point', menu.point < 0),
      <Divider key="d2" />,
      item('Delete wall', menu.point < 0 ? 'Del' : '', () => removeWallsAndDoors(editor, [w.id], []), 'delete'),
    ];
  } else if (menu && it) {
    const d = it as DoorItem;
    entries = [
      <MenuItem key="title" disabled dense>
        <Typography variant="caption">{`${d.secret ? 'Secret door' : 'Door'} · starts ${d.open ? 'open' : 'closed'}`}</Typography>
      </MenuItem>,
      item(d.open ? 'Starts closed' : 'Starts open', '', () => setDoor(editor, d.id, { open: !d.open }), 'toggle-open'),
      item(d.secret ? 'Not secret' : 'Make secret', '', () => setDoor(editor, d.id, { secret: !d.secret }), 'toggle-secret'),
      <Divider key="d1" />,
      item('Delete door', 'Del', () => removeWallsAndDoors(editor, [], [d.id]), 'delete'),
    ];
  }

  return (
    <Menu
      open={!!menu && !!it}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Wall actions' } as Record<string, unknown> }}
      data-testid="wall-context-menu"
    >
      {entries}
    </Menu>
  );
}
