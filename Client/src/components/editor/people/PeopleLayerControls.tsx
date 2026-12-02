/** Plan 12 S6: the layer params the people stage introduced, in the Layers tab's details card
 * (LayerDetailsCard) - compact, one undo step per change through `editor.setLayer`:
 *
 *   regions -> Fill / Border switches, Domain (overlap) and, on a domain layer, its fade;
 *   labels  -> "Hide when zoomed out" (`params.minZoom`, R2 thinning) as Never / Far / Medium / Close;
 *   pins    -> "Show from tier" (`params.showFromTier`, the landmark density view).
 *
 * View params only: none of them is a visibility rule (the player filter ignores them). */
import { useState } from 'react';
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { Editor } from '../../../editor/core/Editor';
import type { Layer } from '../../../editor/core/document/types';
import { layerShowFromTier } from '../../../editor/core/document/pins';
import { domainFade, isDomainLayer, regionLayerShowsBorder, regionLayerShowsFill } from '../../../editor/core/document/vector';
import { labelLayerMinZoom } from '../../../editor/core/view/labelThinning';
import type { LandmarkTier } from '../../../editor/core/worldgen/people/types';
import { su } from '../../../theme/uiScale';
import { useEditor } from '../EditorContext';
import { TIER_NAMES, ZOOM_PRESETS, minZoomPreset, zoomForScreens } from './peopleUi';

/** Write one param (undefined = remove it): ONE undo step. */
function setParam(editor: Editor, layer: Layer, key: string, value: unknown, label: string): void {
  const params = { ...layer.params };
  if (value === undefined) delete params[key];
  else params[key] = value;
  void editor.setLayer(layer.id, { params }, label);
}

const rowSx = { ml: 0, mr: 0, justifyContent: 'space-between', '& .MuiFormControlLabel-label': { typography: 'caption' } } as const;

function ParamSwitch({ checked, label, testId, onChange }: { checked: boolean; label: string; testId: string; onChange: (v: boolean) => void }) {
  return (
    <FormControlLabel
      sx={rowSx}
      labelPlacement="start"
      label={label}
      control={<Switch size="small" checked={checked} onChange={(_, v) => onChange(v)} slotProps={{ input: { 'data-testid': testId, 'aria-label': label } as Record<string, unknown> }} />}
    />
  );
}

/** A territories layer: fill / border / domain (+ fade). */
export function RegionLayerControls({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const domain = isDomainLayer(layer);
  const [fade, setFade] = useState<number | null>(null);
  return (
    <Stack spacing={0} sx={{ px: 1, pt: 0.25 }} data-testid="region-layer-controls">
      <ParamSwitch checked={regionLayerShowsFill(layer)} label="Fill" testId="region-layer-fill" onChange={(v) => setParam(editor, layer, 'fill', v ? undefined : false, `${v ? 'Show' : 'Hide'} the fill of "${layer.name}"`)} />
      <ParamSwitch checked={regionLayerShowsBorder(layer)} label="Border" testId="region-layer-border" onChange={(v) => setParam(editor, layer, 'border', v ? undefined : false, `${v ? 'Show' : 'Hide'} the borders of "${layer.name}"`)} />
      <ParamSwitch checked={domain} label="Domain (territories overlap and blend)" testId="region-layer-domain" onChange={(v) => setParam(editor, layer, 'domain', v ? true : undefined, `${v ? 'Make' : 'Unmake'} "${layer.name}" a domain layer`)} />
      {domain && (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, pl: 0.25 }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
            Fade from the core
          </Typography>
          <Slider
            size="small"
            min={0}
            max={1}
            step={0.05}
            value={fade ?? domainFade(layer)}
            onChange={(_, v) => setFade(v as number)}
            // one undo step per drag (U4)
            onChangeCommitted={(_, v) => {
              setFade(null);
              setParam(editor, layer, 'domainFade', (v as number) > 0 ? v : undefined, `Fade of "${layer.name}"`);
            }}
            slotProps={{ input: { 'aria-label': `Fade of ${layer.name}`, 'data-testid': 'region-layer-fade' } as Record<string, unknown> }}
          />
        </Stack>
      )}
    </Stack>
  );
}

/** A labels layer: "Hide when zoomed out". */
export function LabelLayerZoomControl({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const width = editor.doc.canvas.width;
  const current = labelLayerMinZoom(layer);
  const value = minZoomPreset(current, width);
  return (
    <Box sx={{ px: 1, pt: 0.75, pb: 0.25 }}>
      <TextField
        select
        fullWidth
        size="small"
        label="Hide when zoomed out"
        value={value}
        onChange={(e) => {
          const id = e.target.value;
          if (id === 'custom') return;
          const p = ZOOM_PRESETS.find((z) => z.id === id);
          setParam(editor, layer, 'minZoom', p ? zoomForScreens(p.screens, width) : undefined, `Zoom thinning of "${layer.name}"`);
        }}
        slotProps={{ htmlInput: { 'data-testid': 'label-layer-min-zoom' } }}
        helperText={value === 'never' ? 'Always shown' : 'Shown once you zoom in - the map stays readable from afar'}
      >
        <MenuItem value="never" dense>
          Never
        </MenuItem>
        {ZOOM_PRESETS.map((p) => (
          <MenuItem key={p.id} value={p.id} dense>
            {p.label} - shown from {p.screens === 1 ? 'a whole-map view' : `${p.screens}× closer`}
          </MenuItem>
        ))}
        {value === 'custom' && (
          <MenuItem value="custom" dense disabled>
            Custom ({current})
          </MenuItem>
        )}
      </TextField>
    </Box>
  );
}

/** A pins layer: "Show from tier" (pins carrying a tier finer than it are hidden in the editor). */
export function PinTierControl({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const tier = layerShowFromTier(layer);
  const hasTiers = editor.doc.pins.some((p) => p.layer === layer.id && p.tier !== undefined);
  if (!hasTiers && tier === null) return null;
  return (
    <Box sx={{ px: 1, pb: 0.5 }}>
      <TextField
        select
        fullWidth
        size="small"
        label="Show from tier"
        value={tier === null ? 'all' : String(Math.min(5, Math.max(1, Math.round(tier))))}
        onChange={(e) => setParam(editor, layer, 'showFromTier', e.target.value === 'all' ? undefined : Number(e.target.value), `Tiers shown in "${layer.name}"`)}
        slotProps={{ htmlInput: { 'data-testid': 'pin-layer-tier' } }}
        sx={{ '& .MuiSelect-select': { py: su(6) / 8 } }}
      >
        <MenuItem value="all" dense>
          All tiers
        </MenuItem>
        {([1, 2, 3, 4, 5] as LandmarkTier[]).map((t) => (
          <MenuItem key={t} value={String(t)} dense>
            {t === 1 ? `Tier 1 · ${TIER_NAMES[1]} only` : `Tier ${t} · ${TIER_NAMES[t]} and above`}
          </MenuItem>
        ))}
      </TextField>
    </Box>
  );
}
