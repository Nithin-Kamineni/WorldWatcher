import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { findLayer } from '../../editor/core/document/createDocument';
import { canDeleteLayer, canMoveLayer, showAllLayers, showOnlyLayer, type ShownFilter } from '../../editor/core/document/layerTree';
import { SELECT_TOOL_ID, selectAll } from '../../editor/core/objects/objectActions';
import type { Layer } from '../../editor/core/document/types';
import { useEditor } from './EditorContext';

/** Right-click (or Shift+F10 / the Menu key) on a layer row: every action the calm row no longer
 * shows at rest, in wireframe W5's order (U10, Plan/11 §3.11; ED9a 13).
 *
 * Shaped like `ObjectContextMenu` - anchored at the pointer, a dense list, a right-aligned key
 * hint per item - but opened by React's `onContextMenu` on the row rather than a window listener:
 * this is a panel, not the canvas, so there is nothing to hit-test and nothing to tell apart from
 * a right-drag pan.
 *
 * The key hints here are literals on purpose: these are the Layers tree's own keys, handled by the
 * panel itself, not remappable keymap bindings - so there is no `keyFor()` to read them from, and
 * this file is deliberately not on `menuKeys.test.ts`'s chrome list (T6 is about hints that CAN go
 * stale when a binding is remapped). */
export interface LayerMenuTarget {
  x: number;
  y: number;
  layerId: string;
}

export function LayerContextMenu({
  target,
  shown,
  onClose,
  onRename,
  onDelete,
}: {
  target: LayerMenuTarget | null;
  /** What the panel is listing (the battlemap floor filter) - "show only" is scoped to it. */
  shown: ShownFilter;
  onClose: () => void;
  onRename: (layerId: string) => void;
  /** The panel owns the confirm dialog, so Delete here just asks for it. */
  onDelete: (layer: Layer) => void;
}) {
  const editor = useEditor();
  const layer = target ? findLayer(editor.doc, target.layerId) : undefined;
  const act = (fn: () => unknown) => () => {
    onClose();
    void fn();
  };

  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false, reason = '') => (
    <MenuItem key={testId} dense onClick={act(fn)} disabled={disabled} title={disabled ? reason : undefined} data-testid={`layermenu-${testId}`}>
      <ListItemText>{label}</ListItemText>
      {(disabled && reason ? reason : keys) && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {disabled && reason ? reason : keys}
        </Typography>
      )}
    </MenuItem>
  );

  // Phase 8: GM-only is an atlas idea, and the map's own layers are never hidden from players.
  const gmOk = editor.doc.mode === 'atlas' && !!layer && layer.kind !== 'land' && layer.kind !== 'freshwater' && layer.kind !== 'unexplored';
  const canMove = !!layer && canMoveLayer(editor.doc, layer);
  const index = layer ? (editor.doc.groups.find((g) => g.layers.some((l) => l.id === layer.id))?.layers.indexOf(layer) ?? -1) : -1;
  const size = layer ? (editor.doc.groups.find((g) => g.layers.some((l) => l.id === layer.id))?.layers.length ?? 0) : 0;
  // Session 5 owns selection for labels, paths and territories; only stamps have the machinery
  // today (objects/objectActions.ts), so the rest say why rather than pretending.
  const selectable = layer?.kind === 'stamps';

  const selectEverything = () => {
    if (!layer) return;
    editor.setActiveLayer(layer.id);
    editor.setTool(SELECT_TOOL_ID);
    const n = selectAll(editor, layer.id);
    editor.notify(n ? `Selected ${n} stamp${n === 1 ? '' : 's'} on "${layer.name}".` : `"${layer.name}" has nothing on it yet.`, n ? 'info' : 'warning');
  };

  return (
    <Menu
      open={!!layer}
      onClose={onClose}
      // The panel puts focus back on the row itself (`onClose`). MUI's own restore runs when the
      // exit transition ends, ~200 ms later, which would land AFTER "Rename" has focused the
      // name field and quietly take the focus back off it.
      disableRestoreFocus
      anchorReference="anchorPosition"
      anchorPosition={target ? { top: target.y, left: target.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Layer actions' } as Record<string, unknown> }}
      data-testid="layer-context-menu"
    >
      {layer
        ? [
            <MenuItem key="title" disabled dense>
              <Typography variant="caption" noWrap>
                {layer.name}
              </Typography>
            </MenuItem>,
            item('Rename', 'F2', () => onRename(layer.id), 'rename'),
            item('Show only this layer', '', () => showOnlyLayer(editor, layer.id, shown, layer.name), 'show-only'),
            item('Show all layers', '', () => showAllLayers(editor, shown), 'show-all'),
            item(layer.locked ? 'Unlock' : 'Lock', 'L', () => editor.setLayer(layer.id, { locked: !layer.locked }), 'lock'),
            item(
              layer.gmOnly ? 'Show to players' : 'GM-only',
              'G',
              () => editor.setLayer(layer.id, { gmOnly: !layer.gmOnly }, layer.gmOnly ? `Show "${layer.name}" to players` : `Make "${layer.name}" GM-only`),
              'gm',
              !gmOk,
              editor.doc.mode === 'atlas' ? 'always shown' : 'atlas maps',
            ),
            item('Move up', 'Alt+↑', () => editor.moveLayer(layer.id, index + 1), 'move-up', !canMove || index >= size - 1),
            item('Move down', 'Alt+↓', () => editor.moveLayer(layer.id, index - 1), 'move-down', !canMove || index <= 0),
            item('Select everything on this layer', '', selectEverything, 'select-all', !selectable, 'stamps layers'),
            item('Duplicate layer', '', () => undefined, 'duplicate', true, 'coming later'),
            <Divider key="d1" />,
            item('Delete layer', 'Del', () => onDelete(layer), 'delete', !canDeleteLayer(layer), 'kept by the map'),
          ]
        : null}
    </Menu>
  );
}
