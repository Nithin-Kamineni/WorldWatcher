import { useState } from 'react';
import Box from '@mui/material/Box';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { layerKindLabel } from '../../editor/core/document/layerTree';
import type { Layer } from '../../editor/core/document/types';
import { isRgbaColourLayer } from '../../editor/core/paint/colourLayer';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { LayerPaintControls } from './LayerPaintControls';
import { LayerMaterials } from './TexturePaintOptions';
import { StampLayerControls } from './StampLayerControls';
import { FilterLayerControls, LightPreviewToggle } from './LightToolOptions';
import { PinGroupLayerControls } from './PinGroupControls';
import { LabelLayerZoomControl, PinTierControl, RegionLayerControls } from './people/PeopleLayerControls';

/** The active layer's settings, in a card under the list instead of inside its row (UI3, Plan/11
 * §3.4 and wireframe W5). Same controls, same props, same test ids as the row used to render -
 * what changed is only where they are, which is what makes a row calm enough to scan.
 *
 * Opacity stays a paint-layer control, as it was: `setLayer({ opacity })` is honoured by the paint
 * shaders, and offering the slider on a kind whose renderer ignores it would be a control that
 * silently does nothing (the AU "nothing silent" rule). */
export function LayerDetailsCard({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const [opacity, setOpacity] = useState<number | null>(null);
  const isPaint = layer.kind === 'colourPaint' || layer.kind === 'texturePaint';
  // The flat-colour swatch moved off the row with everything else; an RGBA colour layer paints
  // real colour per pixel and has no single layer colour.
  const swatch = isPaint && !isRgbaColourLayer(layer) && layer.kind !== 'texturePaint';
  const hasControls = isPaint || layer.kind === 'stamps' || layer.kind === 'pins' || layer.kind === 'filter' || layer.kind === 'lights' || layer.kind === 'regions' || layer.kind === 'labels';

  return (
    <Box
      data-testid="layer-details"
      sx={{ mx: 1, mt: 0.5, p: 1, borderTop: '1px solid', borderColor: 'editor.chromeBorder', bgcolor: 'action.hover', borderRadius: 1 }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75, pb: 0.5 }}>
        <Typography variant="overline" color="text.primary" noWrap sx={{ lineHeight: 1.4, minWidth: 0 }}>
          {layer.name}
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 1 }}>
          ({layerKindLabel(layer.kind)})
        </Typography>
        {swatch && (
          <Tooltip title="Layer colour">
            <Box
              component="input"
              type="color"
              aria-label={`Colour of ${layer.name}`}
              // Uncontrolled + commit on blur: the picker fires on every drag tick, and each of
              // those must not become its own undo step (U4).
              key={String(layer.params.colour)}
              defaultValue={typeof layer.params.colour === 'string' ? layer.params.colour : '#808080'}
              onBlur={(e: React.FocusEvent<HTMLInputElement>) => {
                if (e.target.value !== layer.params.colour) void editor.setLayer(layer.id, { params: { ...layer.params, colour: e.target.value } }, `Colour of "${layer.name}"`);
              }}
              sx={{ width: su(18), height: su(18), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer', flex: '0 0 auto' }}
            />
          </Tooltip>
        )}
      </Stack>
      {isPaint && (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, pl: 1, pr: 1 }}>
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
      {isPaint && <LayerPaintControls layer={layer} />}
      {layer.kind === 'texturePaint' && <LayerMaterials layer={layer} />}
      {layer.kind === 'stamps' && <StampLayerControls layer={layer} />}
      {layer.kind === 'pins' && <PinGroupLayerControls layer={layer} />}
      {layer.kind === 'pins' && <PinTierControl layer={layer} />}
      {layer.kind === 'regions' && <RegionLayerControls layer={layer} />}
      {layer.kind === 'labels' && <LabelLayerZoomControl layer={layer} />}
      {layer.kind === 'filter' && <FilterLayerControls layer={layer} />}
      {layer.kind === 'lights' && <LightPreviewToggle />}
      {!hasControls && (
        <Typography variant="caption" color="text.secondary" sx={{ pl: 1 }}>
          Nothing to set on this layer - its items carry their own settings.
        </Typography>
      )}
    </Box>
  );
}
