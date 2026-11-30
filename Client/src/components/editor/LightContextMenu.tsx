import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { LIGHT_PRESETS } from '../../editor/core/document/battle';
import { LIGHT_TOOL_ID, deleteLights, duplicateLight, hitLight, lightName, selectLight, selectedLight, setLights } from '../../editor/core/battle/lightActions';
import { pickBattleItem } from '../../editor/core/battle/battlePick';
import { SELECT_TOOL_ID } from '../../editor/core/objects/objectActions';
import { useEditor } from './EditorContext';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;

/** Right-click on a light with the light tool (U10): presets, GM only, duplicate, delete. Every
 * action is lightActions.ts - the same code as the keys and the automation commands. Listens on
 * the editor canvas like ShapeContextMenu. */
export function LightContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      // ED7a 1: with Select (V) too - pickBattleItem gives lights first, like a left click.
      if (!isCanvas(e.target) || (editor.activeToolId !== LIGHT_TOOL_ID && editor.activeToolId !== SELECT_TOOL_ID)) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = hitLight(editor, world.x, world.y);
      if (!hit) return;
      if (editor.activeToolId === SELECT_TOOL_ID && pickBattleItem(editor, world.x, world.y)?.tool !== LIGHT_TOOL_ID) return;
      selectLight(editor, hit.id);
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
  const l = menu ? selectedLight(editor) : null;
  const item = (label: string, keys: string, fn: () => unknown, testId: string, selected = false) => (
    <MenuItem
      key={testId}
      dense
      selected={selected}
      onClick={() => {
        close();
        void fn();
      }}
      data-testid={`lightmenu-${testId}`}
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
      open={!!menu && !!l}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Light actions' } as Record<string, unknown> }}
      data-testid="light-context-menu"
    >
      {l && [
        <MenuItem key="title" disabled dense>
          <Typography variant="caption">{lightName(l)}</Typography>
        </MenuItem>,
        ...LIGHT_PRESETS.map((p) =>
          item(`${p.name} (${p.bright}/${p.dim} ft)`, '', () => setLights(editor, [l.id], { preset: p.name }, `Make light a ${p.name.toLowerCase()}`), `preset-${p.name.toLowerCase().replace(/[^a-z]+/g, '-')}`, p.bright === l.bright && p.dim === l.dim && p.colour === l.colour),
        ),
        <Divider key="d1" />,
        item(l.gmOnly ? 'Show to players' : 'GM only', '', () => setLights(editor, [l.id], { gmOnly: !l.gmOnly }, l.gmOnly ? 'Show light to players' : 'Make light GM only'), 'gm'),
        item(l.ignoreWalls ? 'Walls block it' : 'Shine through walls', '', () => setLights(editor, [l.id], { ignoreWalls: !l.ignoreWalls }), 'walls'),
        <Divider key="d2" />,
        item('Duplicate', 'Ctrl+D', () => duplicateLight(editor, l.id), 'duplicate'),
        item('Delete', 'Del', () => deleteLights(editor, [l.id]), 'delete'),
      ]}
    </Menu>
  );
}
