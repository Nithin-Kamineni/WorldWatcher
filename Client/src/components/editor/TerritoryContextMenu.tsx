import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { deleteTerritoryPoint, hoveredTerritoryPoint, isDrawingTerritory, refreshTerritoryOverlay, startNewTerritory } from '../../editor/core/tools/territoryTool';
import {
  TERRITORY_TOOL_ID,
  deleteTerritory,
  hitTerritory,
  moveTerritory,
  renameTerritory,
  selectTerritory,
  sortAfterMove,
  territoryAreaText,
} from '../../editor/core/vector/regionActions';
import { useEditor } from './EditorContext';
import { openFactionPicker } from './atlasUi';
import { linkTerritoryFaction } from '../../editor/core/atlas/territoryFaction';
import { findUnexploredLayer } from '../../editor/core/document/unexplored';
import { hideArea, revealArea } from '../../editor/core/unexplored/unexploredActions';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;
const HIT_PX = 6;

/** Right-click on a territory (U10) while the territory tool is active: selects it and offers
 * rename, bring forward / send backward (sort order), properties (the options panel edits the
 * selection) and delete. Same pattern as ObjectContextMenu; every entry is the action the keys,
 * the panel and automation run (vector/regionActions.ts). */
export function TerritoryContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number; id: string; point: number } | null>(null);
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      if (!isCanvas(e.target) || editor.activeToolId !== TERRITORY_TOOL_ID || isDrawingTerritory(editor)) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = hitTerritory(editor, world.x, world.y, HIT_PX / editor.camera.zoom);
      if (!hit) return;
      if (hit.layer !== editor.activeLayerId) editor.setActiveLayer(hit.layer);
      selectTerritory(editor, hit.id);
      refreshTerritoryOverlay(editor);
      // W12: Alt+click no longer deletes a point, so the menu offers it for the point under the
      // cursor. `hoveredTerritoryPoint` is only set once the territory is the selected one, so a
      // right-click that selects a different territory offers no point - as it should.
      setMenu({ x: e.clientX, y: e.clientY, id: hit.id, point: hoveredTerritoryPoint(editor) });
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
    void Promise.resolve(fn()).then(() => refreshTerritoryOverlay(editor));
  };
  const t = menu ? editor.vectorItem('regions', menu.id) : undefined;
  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false) => (
    <MenuItem key={testId} dense onClick={act(fn)} disabled={disabled} data-testid={`territorymenu-${testId}`}>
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
      <Menu
        open={!!menu && !!t}
        onClose={close}
        anchorReference="anchorPosition"
        anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
        slotProps={{ list: { dense: true, 'aria-label': 'Territory actions' } as Record<string, unknown> }}
        data-testid="territory-context-menu"
      >
        {t && [
          <MenuItem key="title" disabled dense>
            <Typography variant="caption">{`${t.name ? `"${t.name}"` : 'Territory'} · ${territoryAreaText(editor, t)}`}</Typography>
          </MenuItem>,
          item('Rename…', '', () => setRename({ id: t.id, name: t.name ?? '' }), 'rename'),
          item('Properties', '', () => editor.emit(), 'properties'),
          // Plan/11 UI4 (W12).
          item('Delete point', 'Del', () => (menu && menu.point >= 0 ? deleteTerritoryPoint(editor, t.id, menu.point) : undefined), 'delete-point', !menu || menu.point < 0),
          item('New territory here', 'Ctrl+click', () => startNewTerritory(editor), 'new'),
          // Phase 8: territories <-> factions (atlas maps).
          ...(editor.doc.mode === 'atlas'
            ? [
                <Divider key="df" />,
                item(t.factionId ? 'Change faction…' : 'Link faction…', '', () => menu && openFactionPicker(editor, t.id, { x: menu.x, y: menu.y }), 'link-faction'),
                item(t.gmOnly ? 'GM-only (secret faction) ✓' : 'GM-only (secret faction)', '', () => linkTerritoryFaction(editor, t.id, undefined, !t.gmOnly), 'gm-only'),
                item('Clear faction', '', () => linkTerritoryFaction(editor, t.id, null), 'clear-faction', !t.factionId),
                // Plan/10 GLB1: the Unexplored blackout, along this territory's outline.
                <Divider key="du" />,
                item('Reveal territory (unexplored)', '', () => revealArea(editor, { kind: 'territory', id: t.id }), 'reveal-unexplored', !findUnexploredLayer(editor.doc)),
                item('Hide territory (unexplored)', '', () => hideArea(editor, { kind: 'territory', id: t.id }), 'hide-unexplored'),
              ]
            : []),
          <Divider key="d1" />,
          item('Bring to front', '', () => moveTerritory(editor, t.id, 'front'), 'front', sortAfterMove(editor, t, 'front') === null),
          item('Bring forward', ']', () => moveTerritory(editor, t.id, 'forward'), 'forward', sortAfterMove(editor, t, 'forward') === null),
          item('Send backward', '[', () => moveTerritory(editor, t.id, 'backward'), 'backward', sortAfterMove(editor, t, 'backward') === null),
          item('Send to back', '', () => moveTerritory(editor, t.id, 'back'), 'back', sortAfterMove(editor, t, 'back') === null),
          <Divider key="d2" />,
          item('Delete', 'Del', () => deleteTerritory(editor, t.id), 'delete'),
        ]}
      </Menu>
      <Dialog open={!!rename} onClose={() => setRename(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Rename territory</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            margin="dense"
            label="Name"
            value={rename?.name ?? ''}
            onChange={(e) => setRename((r) => (r ? { ...r, name: e.target.value } : r))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && rename) {
                void renameTerritory(editor, rename.id, rename.name);
                setRename(null);
              }
            }}
            slotProps={{ htmlInput: { 'data-testid': 'territory-rename-input' } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRename(null)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={() => {
              if (rename) void renameTerritory(editor, rename.id, rename.name);
              setRename(null);
            }}
          >
            Rename
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
