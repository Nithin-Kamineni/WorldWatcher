import { useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import LockIcon from '@mui/icons-material/Lock';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import { GROUP_LABELS, type Layer } from '../../editor/core/document/types';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { LayerPaintControls } from './LayerPaintControls';
import { LayerMaterials } from './TexturePaintOptions';
import { StampLayerControls } from './StampLayerControls';
import { AddFilterMenuItems, FilterLayerControls, LightPreviewToggle } from './LightToolOptions';
import { newLayerMaterials } from '../../editor/core/paint/materials';
import { isRgbaColourLayer, rgbaColourParams } from '../../editor/core/paint/colourLayer';
import { AddPinGroupMenu, GmOnlyToggle, PinGroupLayerControls } from './PinGroupControls';
import { EditorFloorSwitcher } from './EditorFloorSwitcher';
import { layersOnActiveFloor } from '../../editor/core/battle/floors';

/** The inspector's Layers tab (Plan/06 §1, Plan/03 §3; Plan/11 UI2 made it a tab rather than the
 * bottom half of a stacked panel). Typed layers inside fixed Wonderdraft-style groups; top of the
 * list draws on top, so groups and layers are listed in reverse draw order. Every change is one
 * named undo step (U4). Empty groups are hidden.
 *
 * The calm rows (actions on hover / focus, a right-click menu, keyboard navigation) are UI3's. */
export function EditorLayerPanel() {
  const editor = useEditor();
  useEditorVersion();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const doc = editor.doc;
  // Phase 7: a battlemap lists the shown floor's layers only (EditorFloorSwitcher above).
  const groups = [...doc.groups].reverse().map((g) => ({ g, shown: layersOnActiveFloor(editor, g.layers) })).filter((e) => e.shown.length > 0);

  return (
    <Box sx={{ flex: '1 1 auto', minHeight: 0, pb: 1 }} data-testid="layer-panel">
      {doc.mode === 'battlemap' && <EditorFloorSwitcher />}
      <Stack direction="row" sx={{ alignItems: 'center', px: 1.5, pt: 1 }}>
        <Typography variant="overline" color="text.secondary" sx={{ flex: 1 }}>
          Layers
        </Typography>
        <Tooltip title="Add a layer">
          <IconButton size="small" aria-label="Add layer" onClick={(e) => setMenu(e.currentTarget)}>
            <AddIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
          <MenuItem
            onClick={() => {
              setMenu(null);
              void editor.addLayer('colourPaint', undefined, rgbaColourParams('land', '#6b8f47'));
            }}
          >
            Colour paint layer
          </MenuItem>
          {doc.mode === 'atlas' && (
            <MenuItem
              onClick={() => {
                setMenu(null);
                void editor.addLayer('colourPaint', 'Water colour', rgbaColourParams('water', '#5d8fa0'));
              }}
            >
              Water colour layer
            </MenuItem>
          )}
          <MenuItem
            onClick={() => {
              setMenu(null);
              void editor.addLayer('texturePaint', undefined, { colour: '#8a7f6e', materials: newLayerMaterials(editor.doc.mode) });
            }}
          >
            Texture paint layer (materials)
          </MenuItem>
          <MenuItem
            data-testid="add-layer-labels"
            onClick={() => {
              setMenu(null);
              void editor.addLayer('labels', 'Labels').then((id) => editor.setActiveLayer(id));
            }}
          >
            Labels layer
          </MenuItem>
          <MenuItem
            data-testid="add-layer-overlays"
            onClick={() => {
              setMenu(null);
              void editor.addLayer('overlays', 'Overlays').then((id) => editor.setActiveLayer(id));
            }}
          >
            Overlays layer (boxes, frame, compass, scale bar)
          </MenuItem>
          {/* Phase 8: pin groups are pins layers (atlas maps). */}
          {doc.mode === 'atlas' && <AddPinGroupMenu variant="items" onDone={() => setMenu(null)} />}
          {/* Phase 7: filter layers (night, mist, underwater, vignette, grade) on battlemaps. */}
          {doc.mode === 'battlemap' && <AddFilterMenuItems onDone={() => setMenu(null)} />}
        </Menu>
      </Stack>
      {groups.map(({ g, shown }) => (
        <Box key={g.id} sx={{ px: 1, pb: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ px: 0.5, fontWeight: 600 }}>
            {GROUP_LABELS[g.id]}
          </Typography>
          {[...shown].reverse().map((layer) => (
            <LayerRow key={layer.id} layer={layer} index={g.layers.indexOf(layer)} count={g.layers.length} />
          ))}
        </Box>
      ))}
    </Box>
  );
}

function LayerRow({ layer, index, count }: { layer: Layer; index: number; count: number }) {
  const editor = useEditor();
  const active = editor.activeLayerId === layer.id;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(layer.name);
  const [opacity, setOpacity] = useState<number | null>(null);
  const isPaint = layer.kind === 'colourPaint' || layer.kind === 'texturePaint';
  const commitName = () => {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== layer.name) void editor.setLayer(layer.id, { name });
    else setDraft(layer.name);
  };
  return (
    <Box
      data-testid={`layer-${layer.id}`}
      onClick={() => editor.setActiveLayer(layer.id)}
      sx={{
        borderRadius: 1,
        px: 0.5,
        py: 0.25,
        mb: 0.25,
        cursor: 'pointer',
        bgcolor: active ? 'action.selected' : 'transparent',
        '&:hover': { bgcolor: active ? 'action.selected' : 'action.hover' },
        opacity: layer.visible ? 1 : 0.6,
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.25 }}>
        <Tooltip title={layer.visible ? 'Hide' : 'Show'}>
          <IconButton size="small" aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`} onClick={(e) => (e.stopPropagation(), void editor.setLayer(layer.id, { visible: !layer.visible }))}>
            {layer.visible ? <VisibilityIcon sx={{ fontSize: su(16) }} /> : <VisibilityOffIcon sx={{ fontSize: su(16) }} />}
          </IconButton>
        </Tooltip>
        <Tooltip title={layer.locked ? 'Unlock' : 'Lock'}>
          <IconButton size="small" aria-label={layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`} onClick={(e) => (e.stopPropagation(), void editor.setLayer(layer.id, { locked: !layer.locked }))}>
            {layer.locked ? <LockIcon sx={{ fontSize: su(16) }} /> : <LockOpenIcon sx={{ fontSize: su(16), opacity: 0.5 }} />}
          </IconButton>
        </Tooltip>
        {/* Phase 8: every layer can be GM-only on an atlas map (hidden from players). */}
        {editor.doc.mode === 'atlas' && layer.kind !== 'land' && layer.kind !== 'freshwater' && layer.kind !== 'unexplored' && <GmOnlyToggle layer={layer} />}
        {isPaint && !isRgbaColourLayer(layer) && layer.kind !== 'texturePaint' && (
          <Tooltip title="Layer colour">
            <Box
              component="input"
              type="color"
              aria-label={`Colour of ${layer.name}`}
              // Uncontrolled + commit on blur: the picker fires on every drag tick, and each of
              // those must not become its own undo step (U4).
              key={String(layer.params.colour)}
              defaultValue={typeof layer.params.colour === 'string' ? layer.params.colour : '#808080'}
              onClick={(e: React.MouseEvent) => e.stopPropagation()}
              onBlur={(e: React.FocusEvent<HTMLInputElement>) => {
                if (e.target.value !== layer.params.colour) void editor.setLayer(layer.id, { params: { ...layer.params, colour: e.target.value } }, `Colour of "${layer.name}"`);
              }}
              sx={{ width: su(18), height: su(18), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
            />
          </Tooltip>
        )}
        {editing ? (
          <InputBase
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
              if (e.key === 'Escape') {
                setDraft(layer.name);
                setEditing(false);
              }
              e.stopPropagation();
            }}
            inputProps={{ 'aria-label': 'Layer name' }}
            sx={{ flex: 1, fontSize: 'body2.fontSize' }}
          />
        ) : (
          <Typography variant="body2" noWrap sx={{ flex: 1 }} onDoubleClick={() => setEditing(true)} title="Double-click to rename">
            {layer.name}
          </Typography>
        )}
        {layer.kind !== 'land' && layer.kind !== 'freshwater' && (
          <>
            <IconButton size="small" aria-label={`Move ${layer.name} up`} disabled={index === count - 1} onClick={(e) => (e.stopPropagation(), void editor.moveLayer(layer.id, index + 1))}>
              <KeyboardArrowUpIcon sx={{ fontSize: su(16) }} />
            </IconButton>
            <IconButton size="small" aria-label={`Move ${layer.name} down`} disabled={index === 0} onClick={(e) => (e.stopPropagation(), void editor.moveLayer(layer.id, index - 1))}>
              <KeyboardArrowDownIcon sx={{ fontSize: su(16) }} />
            </IconButton>
            <Tooltip title="Delete layer (undoable)">
              <IconButton size="small" aria-label={`Delete ${layer.name}`} onClick={(e) => (e.stopPropagation(), void editor.deleteLayer(layer.id))}>
                <DeleteIcon sx={{ fontSize: su(16) }} />
              </IconButton>
            </Tooltip>
          </>
        )}
      </Stack>
      {active && isPaint && (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, pl: 1, pr: 1 }} onClick={(e) => e.stopPropagation()}>
          <Typography variant="caption" color="text.secondary">
            Opacity
          </Typography>
          <Slider
            size="small"
            aria-label={`Opacity of ${layer.name}`}
            min={0}
            max={1}
            step={0.05}
            value={opacity ?? layer.opacity}
            onChange={(_, v) => setOpacity(v as number)}
            // One undo step per drag, not one per pixel (U4).
            onChangeCommitted={(_, v) => {
              setOpacity(null);
              void editor.setLayer(layer.id, { opacity: v as number });
            }}
          />
        </Stack>
      )}
      {active && isPaint && <LayerPaintControls layer={layer} />}
      {active && layer.kind === 'texturePaint' && <LayerMaterials layer={layer} />}
      {active && layer.kind === 'stamps' && <StampLayerControls layer={layer} />}
      {active && layer.kind === 'pins' && <PinGroupLayerControls layer={layer} />}
      {active && layer.kind === 'filter' && <FilterLayerControls layer={layer} />}
      {active && layer.kind === 'lights' && <LightPreviewToggle />}
    </Box>
  );
}
