import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import {
  SELECT_TOOL_ID,
  copySelection,
  deleteSelection,
  duplicateSelection,
  groupSelection,
  hitObject,
  objectClipboard,
  orderSelection,
  pasteClipboard,
  selectAll,
  transformSelection,
  ungroupSelection,
} from '../../editor/core/objects/objectActions';
import { objectSelection, selectedObjects, selectObjects } from '../../editor/core/objects/objectSelection';
import { pickBattleItem } from '../../editor/core/battle/battlePick';
import { useEditor } from './EditorContext';
import { openSaveStampDialog, SaveStampDialog } from './SaveStampDialog';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;

/** Right-click on placed objects (U10), with the select tool active: right-clicking an object
 * selects it (unless it is already selected) and opens the selection's actions; on empty space
 * the menu offers Paste and Select all. Right-DRAG still pans - only a click opens the menu.
 * Listens on the editor canvas (`data-testid="editor-canvas"`) itself, so CanvasInput is
 * untouched. Every action is the same one the keys and the properties panel run. */
export function ObjectContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number; world: { x: number; y: number }; onObject: boolean } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      if (!isCanvas(e.target) || editor.activeToolId !== SELECT_TOOL_ID) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const canvas = e.target as HTMLCanvasElement;
      const r = canvas.getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const opts = editor.toolOptions(SELECT_TOOL_ID);
      // ED7a 1: a wall / door / light under the pointer gets its own menu (Wall / LightContextMenu).
      if (pickBattleItem(editor, world.x, world.y)) return;
      const hit = hitObject(editor, world.x, world.y, { allLayers: (opts.allLayers ?? 0) >= 0.5 });
      if (hit) {
        const sel = objectSelection(editor);
        if (!(sel.layerId === hit.layerId && sel.has(hit.obj.id))) {
          if (hit.layerId !== editor.activeLayerId) editor.setActiveLayer(hit.layerId);
          selectObjects(editor, hit.layerId, [hit.obj.id]);
        }
      }
      setMenu({ x: e.clientX, y: e.clientY, world, onObject: !!hit });
    };
    // Capture: CanvasInput's own contextmenu handler only prevents the browser menu.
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
  const objs = menu ? selectedObjects(editor) : [];
  const n = objs.length;
  const clip = objectClipboard(editor);
  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false) => (
    <MenuItem key={testId} dense onClick={act(fn)} disabled={disabled} data-testid={`objmenu-${testId}`}>
      <ListItemText>{label}</ListItemText>
      {keys && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {keys}
        </Typography>
      )}
    </MenuItem>
  );

  return (
    <>
    <SaveStampDialog />
    <Menu
      open={!!menu}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Object actions' } as Record<string, unknown> }}
      data-testid="object-context-menu"
    >
      {menu?.onObject && n > 0
        ? [
            <MenuItem key="title" disabled dense>
              <Typography variant="caption">{`${n} object${n === 1 ? '' : 's'} selected`}</Typography>
            </MenuItem>,
            item('Copy', 'Ctrl+C', () => copySelection(editor), 'copy'),
            item('Duplicate', 'Ctrl+D', () => duplicateSelection(editor), 'duplicate'),
            item('Delete', 'Del', () => deleteSelection(editor), 'delete'),
            <Divider key="d1" />,
            item('Bring to front', 'Shift+]', () => orderSelection(editor, 'front'), 'front'),
            item('Bring forward', ']', () => orderSelection(editor, 'forward'), 'forward'),
            item('Send backward', '[', () => orderSelection(editor, 'backward'), 'backward'),
            item('Send to back', 'Shift+[', () => orderSelection(editor, 'back'), 'back'),
            <Divider key="d2" />,
            item('Flip left-right', 'Shift+H', () => transformSelection(editor, { flipX: true }, `Flip ${n} object${n === 1 ? '' : 's'} left-right`), 'flip-x'),
            item('Flip top-bottom', 'Shift+V', () => transformSelection(editor, { flipY: true }, `Flip ${n} object${n === 1 ? '' : 's'} top-bottom`), 'flip-y'),
            item('Rotate 90° clockwise', 'Shift+.', () => transformSelection(editor, { rotate: 90 }), 'rotate'),
            <Divider key="d3" />,
            item('Group', 'Ctrl+G', () => groupSelection(editor), 'group', n < 2),
            item('Ungroup', 'Ctrl+Shift+G', () => ungroupSelection(editor), 'ungroup', !objs.some((o) => o.group)),
            <Divider key="d4" />,
            item('Save as stamp…', '', () => openSaveStampDialog(), 'save-stamp'),
          ]
        : [
            item(clip ? `Paste ${clip.count} here` : 'Paste', 'Ctrl+V', () => pasteClipboard(editor, menu?.world), 'paste', !clip),
            item('Select all on this layer', 'Ctrl+A', () => selectAll(editor), 'select-all'),
          ]}
    </Menu>
    </>
  );
}
