import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import LockIcon from '@mui/icons-material/Lock';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import type { Layer, LayerGroup, LayerGroupId } from '../../editor/core/document/types';
import {
  buildLayerTree,
  canDeleteLayer,
  canMoveLayer,
  findRow,
  groupRowByNumber,
  horizontalMove,
  layerItemCount,
  moveFocus,
  showOnlyLayer,
  type LayerTreeRow,
  type ShownFilter,
} from '../../editor/core/document/layerTree';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { AddFilterMenuItems } from './LightToolOptions';
import { newLayerMaterials } from '../../editor/core/paint/materials';
import { rgbaColourParams } from '../../editor/core/paint/colourLayer';
import { AddPinGroupMenu, GmOnlyToggle } from './PinGroupControls';
import { EditorFloorSwitcher } from './EditorFloorSwitcher';
import { layersOnActiveFloor } from '../../editor/core/battle/floors';
import { LayerContextMenu, type LayerMenuTarget } from './LayerContextMenu';
import { LayerDetailsCard } from './LayerDetailsCard';

/** The inspector's Layers tab (Plan/06 §1, Plan/03 §3; Plan/11 UI2 made it a tab rather than the
 * bottom half of a stacked panel). Typed layers inside fixed Wonderdraft-style groups; the top of
 * the list draws on top, so groups and layers are listed in reverse draw order. Every change is
 * one named undo step (U4). Empty groups are hidden.
 *
 * UI3 (Plan/11 §3.4 + §3.11, closing ED9a 13 / 06 U10 / U12) made it a real tree:
 *
 * - **Calm rows.** At rest a row is the eye, the name, its badges and its count. Lock, GM-only,
 *   up / down and delete fade in on hover or keyboard focus - kept MOUNTED at `opacity: 0` so
 *   their aria-labels stay findable and the row never changes width when the pointer arrives.
 * - **`role="tree"` with a roving tabindex**, so the whole panel is one tab stop and the arrows
 *   walk it. The row maths is pure and unit-tested in `document/layerTree.ts`.
 * - **Every key this tree handles must `preventDefault` AND `stopPropagation`**: the editor's
 *   hotkeys listen on `window` and `editorKeyBlocked()` only shields form fields, not a focused
 *   `div` - without that, Space would also toggle a tool and Delete would delete a stamp.
 * - The active layer's settings moved out of the row into `LayerDetailsCard` under the list.
 *
 * `data-testid="layer-panel"` deliberately covers the floor switcher, the header and the tree but
 * NOT the details card: the card repeats the active layer's name, and the flows locate a row by
 * `getByTestId('layer-panel').getByText('<name>')`, which is strict about matching twice. */
export function EditorLayerPanel() {
  const editor = useEditor();
  useEditorVersion();
  const doc = editor.doc;
  const [addMenu, setAddMenu] = useState<HTMLElement | null>(null);
  /** Collapsed groups are a VIEW toggle, so they are component state and not `LayerGroup.collapsed`
   * in the document: collapsing a group must never become an undo step (U4) or a dirty save. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<LayerGroupId>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<LayerMenuTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Layer | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const wantFocus = useRef<string | null>(null);

  // Phase 7: a battlemap lists the shown floor's layers only (EditorFloorSwitcher above).
  const shown: ShownFilter = useCallback((g: LayerGroup) => layersOnActiveFloor(editor, g.layers), [editor]);
  const rows = buildLayerTree(doc, shown, collapsed);
  // Roving tabindex: exactly one row is tabbable, so Tab enters the tree once and the arrows do
  // the rest. A row that has gone (deleted, or on another floor) hands it back to the first.
  const tabbableId = (findRow(rows, focusId) ?? rows[0])?.id ?? null;

  const focusRow = useCallback((id: string | null) => {
    if (!id) return;
    setFocusId(id);
    wantFocus.current = id;
  }, []);

  useEffect(() => {
    const id = wantFocus.current;
    if (!id) return;
    wantFocus.current = null;
    treeRef.current?.querySelector<HTMLElement>(`[data-rowid="${CSS.escape(id)}"]`)?.focus();
  });

  const setCollapsedFor = (groupId: LayerGroupId, value: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (value) next.add(groupId);
      else next.delete(groupId);
      return next;
    });

  const openMenuAt = (layerId: string, x: number, y: number) => {
    focusRow(layerId);
    setMenu({ x, y, layerId });
  };

  const askDelete = (layer: Layer) => {
    // Land and freshwater refuse with the editor's own notice, exactly as the row's button did.
    if (!canDeleteLayer(layer)) void editor.deleteLayer(layer.id);
    else setConfirmDelete(layer);
  };

  const cancelDelete = () => {
    focusRow(confirmDelete?.id ?? null);
    setConfirmDelete(null);
  };

  const runDelete = async (layer: Layer) => {
    const at = rows.findIndex((r) => r.id === layer.id);
    const next = rows[at + 1] ?? rows[at - 1] ?? null;
    setConfirmDelete(null);
    await editor.deleteLayer(layer.id);
    focusRow(next?.id ?? null);
  };

  /** Shift+F10 / the Menu key: anchor the menu on the focused row, wherever it is. */
  const openMenuAtRow = (rowId: string) => {
    const row = findRow(rows, rowId);
    if (!row?.layer) return;
    const r = treeRef.current?.querySelector<HTMLElement>(`[data-rowid="${CSS.escape(rowId)}"]`)?.getBoundingClientRect();
    openMenuAt(row.layer.id, r ? r.left + r.width / 2 : 0, r ? r.bottom : 0);
  };

  const moveFocused = (row: LayerTreeRow, delta: 1 | -1) => {
    const layer = row.layer;
    if (!layer || !canMoveLayer(doc, layer)) return;
    const to = (row.index ?? 0) + delta;
    if (to < 0 || to > (row.groupSize ?? 1) - 1) return;
    void editor.moveLayer(layer.id, to);
  };

  /** Plan/11 §3.11's table. Anything this tree claims is swallowed whole; anything else (Ctrl+Z,
   * Ctrl+S, a tool key) falls through to the window handler untouched. */
  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    // The rename field and the colour swatch own their keys.
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
    if (e.ctrlKey || e.metaKey) return;
    const row = findRow(rows, tabbableId);
    const layer = row?.layer;
    const eat = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    if (e.altKey) {
      if (/^[1-8]$/.test(e.key)) {
        focusRow(groupRowByNumber(rows, Number(e.key)));
        return eat();
      }
      // On screen "up" is later in the group's array - the top of the list draws on top.
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (row) moveFocused(row, e.key === 'ArrowUp' ? 1 : -1);
        return eat();
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        focusRow(moveFocus(rows, tabbableId, e.key === 'ArrowDown' ? 1 : -1));
        return eat();
      case 'ArrowLeft':
      case 'ArrowRight': {
        const move = horizontalMove(rows, tabbableId, e.key === 'ArrowRight' ? 1 : -1);
        if (move?.type === 'focus') focusRow(move.id);
        else if (move) setCollapsedFor(move.groupId, move.type === 'collapse');
        return eat();
      }
      case 'Enter':
        if (layer) editor.setActiveLayer(layer.id);
        else if (row) setCollapsedFor(row.groupId, !collapsed.has(row.groupId));
        return eat();
      case ' ':
        if (layer) void editor.setLayer(layer.id, { visible: !layer.visible });
        return eat();
      case 'F2':
        if (layer) setRenamingId(layer.id);
        return eat();
      case 'Delete':
        if (layer) askDelete(layer);
        return eat();
      case 'F10':
        if (!e.shiftKey || !row) return;
        openMenuAtRow(row.id);
        return eat();
      case 'ContextMenu':
        if (row) openMenuAtRow(row.id);
        return eat();
      default:
        break;
    }

    const letter = e.key.toLowerCase();
    if (letter === 'l' && layer) {
      void editor.setLayer(layer.id, { locked: !layer.locked });
      return eat();
    }
    if (letter === 'g' && layer) {
      if (gmOnlyAllowed(editor.doc.mode, layer)) void editor.setLayer(layer.id, { gmOnly: !layer.gmOnly }, layer.gmOnly ? `Show "${layer.name}" to players` : `Make "${layer.name}" GM-only`);
      else editor.notify(editor.doc.mode === 'atlas' ? `"${layer.name}" is part of the map itself - it is never hidden from players.` : 'GM-only is an atlas map setting.', 'warning');
      return eat();
    }
  };

  return (
    <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', pb: 1 }} data-testid="layer-panel">
        {doc.mode === 'battlemap' && <EditorFloorSwitcher />}
        <Stack direction="row" sx={{ alignItems: 'center', px: 1.5, pt: 1 }}>
          <Typography variant="overline" color="text.secondary" sx={{ flex: 1 }}>
            Layers
          </Typography>
          <Tooltip title="Add a layer">
            <IconButton size="small" aria-label="Add layer" onClick={(e) => setAddMenu(e.currentTarget)}>
              <AddIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Menu anchorEl={addMenu} open={!!addMenu} onClose={() => setAddMenu(null)}>
            <MenuItem
              onClick={() => {
                setAddMenu(null);
                void editor.addLayer('colourPaint', undefined, rgbaColourParams('land', '#6b8f47'));
              }}
            >
              Colour paint layer
            </MenuItem>
            {doc.mode === 'atlas' && (
              <MenuItem
                onClick={() => {
                  setAddMenu(null);
                  void editor.addLayer('colourPaint', 'Water colour', rgbaColourParams('water', '#5d8fa0'));
                }}
              >
                Water colour layer
              </MenuItem>
            )}
            <MenuItem
              onClick={() => {
                setAddMenu(null);
                void editor.addLayer('texturePaint', undefined, { colour: '#8a7f6e', materials: newLayerMaterials(editor.doc.mode) });
              }}
            >
              Texture paint layer (materials)
            </MenuItem>
            <MenuItem
              data-testid="add-layer-labels"
              onClick={() => {
                setAddMenu(null);
                void editor.addLayer('labels', 'Labels').then((id) => editor.setActiveLayer(id));
              }}
            >
              Labels layer
            </MenuItem>
            <MenuItem
              data-testid="add-layer-overlays"
              onClick={() => {
                setAddMenu(null);
                void editor.addLayer('overlays', 'Overlays').then((id) => editor.setActiveLayer(id));
              }}
            >
              Overlays layer (boxes, frame, compass, scale bar)
            </MenuItem>
            {/* Phase 8: pin groups are pins layers (atlas maps). */}
            {doc.mode === 'atlas' && <AddPinGroupMenu variant="items" onDone={() => setAddMenu(null)} />}
            {/* Phase 7: filter layers (night, mist, underwater, vignette, grade) on battlemaps. */}
            {doc.mode === 'battlemap' && <AddFilterMenuItems onDone={() => setAddMenu(null)} />}
          </Menu>
        </Stack>
        <Box ref={treeRef} role="tree" aria-label="Layers" onKeyDown={onTreeKeyDown} sx={{ px: 1 }}>
          {rows.map((row) =>
            row.kind === 'group' ? (
              <GroupRow
                key={row.id}
                row={row}
                tabbable={row.id === tabbableId}
                onFocus={() => setFocusId(row.id)}
                onToggle={() => {
                  setCollapsedFor(row.groupId, !row.collapsed);
                  focusRow(row.id);
                }}
              />
            ) : (
              <LayerRow
                key={row.id}
                row={row}
                shown={shown}
                tabbable={row.id === tabbableId}
                renaming={renamingId === row.id}
                onFocus={() => setFocusId(row.id)}
                onStartRename={() => setRenamingId(row.id)}
                onEndRename={(refocus) => {
                  setRenamingId(null);
                  // Enter / Escape hand the keyboard back to the row; a blur does not, or clicking
                  // another row would commit the name and then snatch the focus back.
                  if (refocus) focusRow(row.id);
                }}
                onContextMenu={(x, y) => openMenuAt(row.id, x, y)}
                onDelete={askDelete}
              />
            ),
          )}
        </Box>
      </Box>
      {/* UI3: the active layer's settings, in a card under the list (W5). Only when it is one of
          the listed layers - a battlemap's active layer may live on a floor that is not shown. */}
      {rows.some((r) => r.kind === 'layer' && r.id === editor.activeLayerId) && editor.activeLayer && <LayerDetailsCard layer={editor.activeLayer} />}
      <LayerContextMenu
        target={menu}
        shown={shown}
        onClose={() => {
          // We restore the focus ourselves (the menu has `disableRestoreFocus`), so closing it by
          // any route - Escape, an item, a click away - leaves the keyboard where it was.
          focusRow(menu?.layerId ?? null);
          setMenu(null);
        }}
        onRename={(id) => {
          // ...except for Rename, where the name field's own autoFocus must win: `onClose` ran
          // first and asked for the row.
          wantFocus.current = null;
          setRenamingId(id);
          setFocusId(id);
        }}
        onDelete={askDelete}
      />
      {/* Delete asks first (Plan/11 §3.11) - from the keys, the row's button and the menu alike.
          Focus is ours to put back, like the context menu's. */}
      <Dialog open={!!confirmDelete} onClose={cancelDelete} disableRestoreFocus data-testid="layer-delete-confirm">
        <DialogTitle>{confirmDelete ? `Delete ${confirmDelete.name}?` : ''}</DialogTitle>
        <DialogContent>
          <DialogContentText variant="body2">Its pixels and everything on it go with it. Undo (Ctrl+Z) brings it all back.</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={cancelDelete}>Cancel</Button>
          <Button color="error" onClick={() => confirmDelete && void runDelete(confirmDelete)}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

/** Phase 8: every layer can be GM-only on an atlas map, except the ones that ARE the map. */
function gmOnlyAllowed(mode: string, layer: Layer): boolean {
  return mode === 'atlas' && layer.kind !== 'land' && layer.kind !== 'freshwater' && layer.kind !== 'unexplored';
}

const ROW_SX = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.25,
  minHeight: su(30),
  borderRadius: 1,
  px: 0.5,
  mb: 0.25,
  cursor: 'pointer',
  outline: 'none',
  // currentColor rather than a palette path: `outlineColor` is not an MUI system prop, so
  // 'primary.main' would reach the DOM unresolved.
  '&:focus-visible': { outline: '2px solid', outlineOffset: '-2px' },
} as const;

function GroupRow({ row, tabbable, onFocus, onToggle }: { row: LayerTreeRow; tabbable: boolean; onFocus: () => void; onToggle: () => void }) {
  return (
    <Box
      data-rowid={row.id}
      data-testid={`layer-group-${row.groupId}`}
      role="treeitem"
      aria-level={1}
      aria-expanded={!row.collapsed}
      aria-label={row.label}
      tabIndex={tabbable ? 0 : -1}
      onFocus={onFocus}
      onClick={onToggle}
      sx={{ ...ROW_SX, minHeight: su(24), mt: 0.5 }}
    >
      {row.collapsed ? <KeyboardArrowRightIcon sx={{ fontSize: su(14), color: 'text.disabled' }} /> : <KeyboardArrowDownIcon sx={{ fontSize: su(14), color: 'text.disabled' }} />}
      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
        {row.label}
      </Typography>
    </Box>
  );
}

function LayerRow({
  row,
  shown,
  tabbable,
  renaming,
  onFocus,
  onStartRename,
  onEndRename,
  onContextMenu,
  onDelete,
}: {
  row: LayerTreeRow;
  shown: ShownFilter;
  tabbable: boolean;
  renaming: boolean;
  onFocus: () => void;
  onStartRename: () => void;
  onEndRename: (refocus: boolean) => void;
  onContextMenu: (x: number, y: number) => void;
  onDelete: (layer: Layer) => void;
}) {
  const editor = useEditor();
  const layer = row.layer!;
  const active = editor.activeLayerId === layer.id;
  const [draft, setDraft] = useState(layer.name);
  const count = layerItemCount(editor.doc, layer);
  const index = row.index ?? 0;
  const size = row.groupSize ?? 1;
  const movable = canMoveLayer(editor.doc, layer);
  const deletable = canDeleteLayer(layer);

  useEffect(() => {
    if (renaming) setDraft(layer.name);
  }, [renaming, layer.name]);

  const commitName = (refocus: boolean) => {
    const name = draft.trim();
    if (name && name !== layer.name) void editor.setLayer(layer.id, { name });
    onEndRename(refocus);
  };

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <Box
      data-rowid={row.id}
      data-testid={`layer-${layer.id}`}
      role="treeitem"
      aria-level={2}
      aria-selected={active}
      aria-label={layer.name}
      tabIndex={tabbable ? 0 : -1}
      onFocus={onFocus}
      onClick={() => editor.setActiveLayer(layer.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e.clientX, e.clientY);
      }}
      sx={{
        ...ROW_SX,
        pl: `${su(12)}px`,
        bgcolor: active ? 'action.selected' : 'transparent',
        // The active layer keeps W5's amber bar, so "what am I painting on" survives the calm.
        borderLeft: '2px solid',
        borderColor: active ? 'warning.main' : 'transparent',
        '&:hover': { bgcolor: active ? 'action.selected' : 'action.hover' },
        opacity: layer.visible ? 1 : 0.6,
        // Calm at rest (Plan/11 §3.4): the actions are mounted but invisible and untouchable, so
        // the row keeps its width and their aria-labels stay findable. The badges say the same
        // thing as the lock / GM buttons, so they step aside (keeping their space) when those
        // appear - no second lock icon, and no reflow under the pointer.
        '& .layer-row-actions': { opacity: 0, pointerEvents: 'none', transition: 'opacity 120ms' },
        '&:hover .layer-row-actions, &:focus-within .layer-row-actions': { opacity: 1, pointerEvents: 'auto' },
        '&:hover .layer-row-badges, &:focus-within .layer-row-badges': { visibility: 'hidden' },
      }}
    >
      <Tooltip title={layer.visible ? 'Hide (Alt+click: only this layer)' : 'Show (Alt+click: only this layer)'}>
        <IconButton
          size="small"
          aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
          onClick={(e) => {
            e.stopPropagation();
            // Plan/11 §3.11: Alt+click on the eye is "show only this layer".
            if (e.altKey) void showOnlyLayer(editor, layer.id, shown, layer.name);
            else void editor.setLayer(layer.id, { visible: !layer.visible });
          }}
        >
          {layer.visible ? <VisibilityIcon sx={{ fontSize: su(16) }} /> : <VisibilityOffIcon sx={{ fontSize: su(16) }} />}
        </IconButton>
      </Tooltip>
      {renaming ? (
        <InputBase
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commitName(false)}
          onClick={stop}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitName(true);
            if (e.key === 'Escape') {
              setDraft(layer.name);
              onEndRename(true);
            }
            e.stopPropagation();
          }}
          inputProps={{ 'aria-label': 'Layer name' }}
          sx={{ flex: 1, fontSize: 'body2.fontSize' }}
        />
      ) : (
        <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }} onDoubleClick={onStartRename} title="Double-click to rename">
          {layer.name}
        </Typography>
      )}
      <Stack className="layer-row-badges" direction="row" sx={{ alignItems: 'center', gap: 0.25, flex: '0 0 auto' }}>
        {layer.locked && (
          <Tooltip title="Locked">
            <LockIcon sx={{ fontSize: su(12), color: 'text.disabled' }} />
          </Tooltip>
        )}
        {layer.gmOnly && (
          <Tooltip title="GM-only - hidden from players">
            <Typography variant="caption" sx={{ fontWeight: 700, color: 'warning.main', lineHeight: 1 }}>
              GM
            </Typography>
          </Tooltip>
        )}
      </Stack>
      {count !== null && (
        <Typography variant="caption" color="text.disabled" sx={{ flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' }}>
          ({count})
        </Typography>
      )}
      <Stack className="layer-row-actions" direction="row" sx={{ alignItems: 'center', gap: 0.25, flex: '0 0 auto' }}>
        <Tooltip title={layer.locked ? 'Unlock' : 'Lock'}>
          <IconButton size="small" aria-label={layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`} onClick={(e) => (e.stopPropagation(), void editor.setLayer(layer.id, { locked: !layer.locked }))}>
            {layer.locked ? <LockIcon sx={{ fontSize: su(16) }} /> : <LockOpenIcon sx={{ fontSize: su(16), opacity: 0.5 }} />}
          </IconButton>
        </Tooltip>
        {/* Phase 8: every layer can be GM-only on an atlas map (hidden from players). */}
        {gmOnlyAllowed(editor.doc.mode, layer) && <GmOnlyToggle layer={layer} />}
        {deletable && (
          <>
            <IconButton size="small" aria-label={`Move ${layer.name} up`} disabled={!movable || index === size - 1} onClick={(e) => (e.stopPropagation(), void editor.moveLayer(layer.id, index + 1))}>
              <KeyboardArrowUpIcon sx={{ fontSize: su(16) }} />
            </IconButton>
            <IconButton size="small" aria-label={`Move ${layer.name} down`} disabled={!movable || index === 0} onClick={(e) => (e.stopPropagation(), void editor.moveLayer(layer.id, index - 1))}>
              <KeyboardArrowDownIcon sx={{ fontSize: su(16) }} />
            </IconButton>
            <Tooltip title="Delete layer (undoable)">
              <IconButton size="small" aria-label={`Delete ${layer.name}`} onClick={(e) => (e.stopPropagation(), onDelete(layer))}>
                <DeleteIcon sx={{ fontSize: su(16) }} />
              </IconButton>
            </Tooltip>
          </>
        )}
      </Stack>
    </Box>
  );
}
