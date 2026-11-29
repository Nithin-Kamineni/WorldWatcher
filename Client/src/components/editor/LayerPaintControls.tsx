import { useState } from 'react';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { BLEND_MODES, type BlendMode, type Layer } from '../../editor/core/document/types';
import { COLOUR_TARGETS, colourTarget, isRgbaColourLayer, type ColourTarget } from '../../editor/core/paint/colourLayer';
import { MATERIAL_SCALE_MAX, MATERIAL_SCALE_MIN, SPLAT_TARGETS, materialScale, splatTarget, type SplatTarget } from '../../editor/core/paint/splat';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

const BLEND_LABEL: Record<BlendMode, string> = { normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', softLight: 'Soft light' };
const TARGET_LABEL: Record<ColourTarget, string> = { land: 'Land', water: 'Water', all: 'Everywhere' };

/** The active paint layer's blend mode (Plan/03 §3) and, for a per-pixel colour layer, what it
 * tints (land / water / everywhere - Wonderdraft's ground vs water colour painter). A texture layer
 * gets the same "applies to" clip plus its material scale. Each change is one named undo step. */
export function LayerPaintControls({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const rgba = isRgbaColourLayer(layer);
  const texture = layer.kind === 'texturePaint';
  const selectSx = { fontSize: 'caption.fontSize', height: su(26), minWidth: su(96) };
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1, pl: 1, pr: 1, pb: 0.5, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
      <Typography variant="caption" color="text.secondary">
        Blend
      </Typography>
      <Select
        size="small"
        variant="standard"
        value={layer.blend ?? 'normal'}
        inputProps={{ 'aria-label': `Blend mode of ${layer.name}`, 'data-testid': `layer-blend-${layer.id}` }}
        onChange={(e) => void editor.setLayer(layer.id, { blend: e.target.value as BlendMode }, `Blend of "${layer.name}"`)}
        sx={selectSx}
      >
        {BLEND_MODES.map((m) => (
          <MenuItem key={m} value={m} dense>
            {BLEND_LABEL[m]}
          </MenuItem>
        ))}
      </Select>
      {rgba && editor.doc.mode === 'atlas' && (
        <>
          <Tooltip title="What this colour layer may tint">
            <Typography variant="caption" color="text.secondary">
              Tints
            </Typography>
          </Tooltip>
          <Select
            size="small"
            variant="standard"
            value={colourTarget(layer, editor.doc)}
            inputProps={{ 'aria-label': `What ${layer.name} tints`, 'data-testid': `layer-target-${layer.id}` }}
            onChange={(e) => void editor.setLayer(layer.id, { params: { ...layer.params, target: e.target.value } }, `"${layer.name}" tints ${TARGET_LABEL[e.target.value as ColourTarget].toLowerCase()}`)}
            sx={selectSx}
          >
            {COLOUR_TARGETS.map((t) => (
              <MenuItem key={t} value={t} dense>
                {TARGET_LABEL[t]}
              </MenuItem>
            ))}
          </Select>
        </>
      )}
      {texture && editor.doc.mode === 'atlas' && (
        <>
          <Tooltip title="Where this layer's materials show - clipped on the drawn coastline, so redrawing the land moves it">
            <Typography variant="caption" color="text.secondary">
              Applies to
            </Typography>
          </Tooltip>
          <Select
            size="small"
            variant="standard"
            value={splatTarget(layer, editor.doc)}
            inputProps={{ 'aria-label': `Where ${layer.name} applies`, 'data-testid': `layer-target-${layer.id}` }}
            onChange={(e) => void editor.setLayer(layer.id, { params: { ...layer.params, target: e.target.value } }, `"${layer.name}" applies to ${TARGET_LABEL[e.target.value as SplatTarget].toLowerCase()}`)}
            sx={selectSx}
          >
            {SPLAT_TARGETS.map((t) => (
              <MenuItem key={t} value={t} dense>
                {TARGET_LABEL[t]}
              </MenuItem>
            ))}
          </Select>
        </>
      )}
      {texture && <MaterialScaleSlider layer={layer} />}
    </Stack>
  );
}

/** Slider position <-> scale: log2, so 0.25 and 4 are as far from 1 as each other. */
const toPos = (scale: number) => Math.log2(scale);
const fromPos = (pos: number) => Math.round(2 ** pos * 100) / 100;

/** `params.materialScale` - a multiplier on each material's repeat (1 = native battlemap size).
 * One undo step per drag. */
function MaterialScaleSlider({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const [drag, setDrag] = useState<number | null>(null);
  const value = drag ?? toPos(materialScale(layer, editor.doc));
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1, width: '100%' }}>
      <Tooltip title="Size of the material textures: 1x is battlemap size, smaller reads as terrain on a world map">
        <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
          Texture size
        </Typography>
      </Tooltip>
      <Slider
        size="small"
        aria-label={`Texture size of ${layer.name}`}
        data-testid={`layer-material-scale-${layer.id}`}
        min={toPos(MATERIAL_SCALE_MIN)}
        max={toPos(MATERIAL_SCALE_MAX)}
        step={0.05}
        value={value}
        scale={fromPos}
        valueLabelDisplay="auto"
        valueLabelFormat={(v) => `${v}x`}
        onChange={(_, v) => setDrag(v as number)}
        onChangeCommitted={(_, v) => {
          setDrag(null);
          void editor.setLayer(layer.id, { params: { ...layer.params, materialScale: fromPos(v as number) } }, `Texture size of "${layer.name}"`);
        }}
      />
      <Typography variant="caption" color="text.secondary" sx={{ minWidth: su(34), textAlign: 'right' }}>
        {fromPos(value)}x
      </Typography>
    </Stack>
  );
}
