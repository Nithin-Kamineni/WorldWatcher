import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { BLEND_MODES, type BlendMode, type Layer } from '../../editor/core/document/types';
import { COLOUR_TARGETS, colourTarget, isRgbaColourLayer, type ColourTarget } from '../../editor/core/paint/colourLayer';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

const BLEND_LABEL: Record<BlendMode, string> = { normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', softLight: 'Soft light' };
const TARGET_LABEL: Record<ColourTarget, string> = { land: 'Land', water: 'Water', all: 'Everywhere' };

/** The active paint layer's blend mode (Plan/03 §3) and, for a per-pixel colour layer, what it
 * tints (land / water / everywhere - Wonderdraft's ground vs water colour painter). Each change is
 * one named undo step. */
export function LayerPaintControls({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const rgba = isRgbaColourLayer(layer);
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
    </Stack>
  );
}
