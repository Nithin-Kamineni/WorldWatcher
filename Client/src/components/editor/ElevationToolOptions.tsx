import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import LayersClearIcon from '@mui/icons-material/LayersClear';
import { ELEVATION_INTERVAL_MAX, ELEVATION_INTERVAL_MIN, elevationParams, findElevationLayer, setElevationParams, type ElevationParams } from '../../editor/core/document/elevation';
import { clearElevation, generateElevationFromLand } from '../../editor/core/procgen/applyElevation';
import { ELEVATION_GEN_DEFAULTS } from '../../editor/core/procgen/elevation';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { ToolField } from './ToolFields';

/** AU5: the elevation layer's display (contours on/off, spacing, hill shading, height tint) and the
 * one-click "Generate from land". Display changes are layer params - one undo step each, saved with
 * the map; slider drags commit on release so a drag is one step, not fifty.
 *
 * Plan/11 UI2 (D8 b): the display controls stay in this tool rather than moving to Style, but only
 * the Contours switch and "Generate from land" are essentials - spacing, strength, hill shading,
 * height tint, ruggedness and "Flatten everything" live under More. The section headings and the
 * "layer is hidden" warning are not controls, so they always show. */
export function ElevationToolOptions() {
  const editor = useEditor();
  const layer = findElevationLayer(editor.doc);
  const p = elevationParams(layer);
  const [draft, setDraft] = useState<Partial<ElevationParams>>({});
  const [busy, setBusy] = useState(false);
  const [seed, setSeed] = useState(1);
  const [rugged, setRugged] = useState(ELEVATION_GEN_DEFAULTS.ruggedness);
  const v = { ...p, ...draft };
  const set = (patch: Partial<ElevationParams>) => {
    setDraft({});
    void setElevationParams(editor, patch);
  };
  const slider = (key: 'interval' | 'hillshade' | 'tint' | 'contourOpacity', label: string, hint: string, min: number, max: number, step: number, fmt: (n: number) => string) => (
    <Tooltip title={hint} placement="left">
      <Box>
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption" color="text.secondary">
            {label}
          </Typography>
          <Typography variant="caption">{fmt(v[key])}</Typography>
        </Stack>
        <Slider
          size="small"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={v[key]}
          onChange={(_, n) => setDraft((d) => ({ ...d, [key]: n as number }))}
          onChangeCommitted={(_, n) => set({ [key]: n as number })}
        />
      </Box>
    </Tooltip>
  );
  const hasHeights = editor.rasterFor('elevation').tileCount > 0;
  return (
    <Stack spacing={1} sx={{ mt: 1.5 }} data-testid="elevation-options">
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5 }}>
        Relief display
      </Typography>
      <ToolField id="contours">
        <FormControlLabel
          control={<Switch size="small" checked={v.contours} onChange={(e) => set({ contours: e.target.checked })} data-testid="elevation-contours" />}
          label={<Typography variant="body2">Contour lines</Typography>}
        />
      </ToolField>
      {v.contours && <ToolField id="interval">{slider('interval', 'Contour spacing', 'Height between two contour lines - lower is more lines', ELEVATION_INTERVAL_MIN, ELEVATION_INTERVAL_MAX, 2, (n) => `${Math.round(255 / n)} lines`)}</ToolField>}
      {v.contours && <ToolField id="contourOpacity">{slider('contourOpacity', 'Contour strength', 'How dark the contour lines are', 0.1, 1, 0.05, (n) => `${Math.round(n * 100)}%`)}</ToolField>}
      <ToolField id="hillshade">{slider('hillshade', 'Hill shading', 'Light and shadow on slopes (0 = off)', 0, 1, 0.05, (n) => (n ? `${Math.round(n * 100)}%` : 'off'))}</ToolField>
      <ToolField id="tint">{slider('tint', 'Height colours', 'Green lowlands, tan uplands, snowy peaks (0 = off)', 0, 1, 0.05, (n) => (n ? `${Math.round(n * 100)}%` : 'off'))}</ToolField>
      {!layer?.visible && layer && (
        <Typography variant="caption" color="warning.main">
          The Elevation layer is hidden (Layers panel).
        </Typography>
      )}
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5, pt: 0.5 }}>
        Generate
      </Typography>
      <ToolField id="ruggedness">
        <Tooltip title="How much of the height is mountain ridges rather than a smooth rise inland" placement="left">
          <Box>
            <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
              <Typography variant="caption" color="text.secondary">
                Ruggedness
              </Typography>
              <Typography variant="caption">{Math.round(rugged * 100)}%</Typography>
            </Stack>
            <Slider size="small" aria-label="Ruggedness" min={0} max={1} step={0.05} value={rugged} onChange={(_, n) => setRugged(n as number)} />
          </Box>
        </Tooltip>
      </ToolField>
      <ToolField id="generate">
        <Button
          size="small"
          variant="contained"
          startIcon={<AutoAwesomeIcon fontSize="small" />}
          disabled={busy}
          data-testid="elevation-generate"
          fullWidth
          sx={{ textTransform: 'none' }}
          onClick={() => {
            setBusy(true);
            void generateElevationFromLand(editor, { seed, ruggedness: rugged })
              .then((r) => {
                if (r.applied) {
                  setSeed((s) => s + 1);
                  editor.notify('Elevation generated from the land - paint with Raise / Lower to shape it. Undo to go back.', 'success');
                }
              })
              .finally(() => setBusy(false));
          }}
        >
          {hasHeights ? 'Regenerate from land (new shape)' : 'Generate from land'}
        </Button>
      </ToolField>
      <ToolField id="flatten">
        <Button
          size="small"
          variant="outlined"
          startIcon={<LayersClearIcon fontSize="small" />}
          disabled={busy || !hasHeights}
          fullWidth
          sx={{ textTransform: 'none', fontSize: su(12) }}
          onClick={() => void clearElevation(editor)}
        >
          Flatten everything
        </Button>
      </ToolField>
    </Stack>
  );
}
