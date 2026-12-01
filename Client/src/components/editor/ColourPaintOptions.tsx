import { useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { COLOUR_BRUSH_ID, COLOUR_ERASER_ID, COLOUR_FILL_ID, FILL_MODE_ORDER, brushColour, setBrushColour } from '../../editor/core/paint/colourActions';
import { toHex } from '../../editor/core/paint/colourBlend';
import { COLOUR_TIPS, type ColourTip } from '../../editor/core/paint/colourBrush';
import type { FillMode } from '../../editor/core/paint/colourFill';
import { colourTarget, isRgbaColourLayer } from '../../editor/core/paint/colourLayer';
import { recentColours, subscribeRecent, themePalette } from '../../editor/core/paint/colourPalette';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { ToolField } from './ToolFields';

const TIP_LABEL: Record<ColourTip, string> = { soft: 'Soft', hard: 'Hard', cloud: 'Cloud' };
/** CSS previews of the generated tips (paint/colourBrush.ts tipAlpha). */
const TIP_PREVIEW: Record<ColourTip, string> = {
  soft: 'radial-gradient(circle, currentColor 0%, transparent 70%)',
  hard: 'radial-gradient(circle, currentColor 0 62%, transparent 66%)',
  cloud:
    'radial-gradient(circle at 35% 40%, currentColor 0 18%, transparent 32%), radial-gradient(circle at 62% 35%, currentColor 0 14%, transparent 30%), radial-gradient(circle at 50% 62%, currentColor 0 20%, transparent 36%), radial-gradient(circle, currentColor 0%, transparent 55%)',
};
const FILL_LABEL: Record<FillMode, { label: string; hint: string }> = {
  region: { label: 'Area', hint: 'The connected area of similar colour you click (stops at the coast)' },
  land: { label: 'Land', hint: 'All land' },
  water: { label: 'Water', hint: 'All sea' },
  selection: { label: 'Selection', hint: 'The lasso selection' },
};

/** Tool options for the colour brush / eraser, bucket fill and eyedropper (Plan/03 §5): tip,
 * fill mode, the brush colour and the palette - the active theme's Wonderdraft palette plus
 * recent colours. Option changes are tool options (remembered, never undo steps).
 *
 * Plan/11 UI2: the picker and its swatches are ONE field ('colour') - a palette without the
 * picker it feeds is not a control anyone can use. The closing line is guidance, so it is not a
 * field and never disappears (the AU rule: a tool must say why it does nothing). */
export function ColourPaintOptions({ toolId }: { toolId: string }) {
  const editor = useEditor();
  useEditorVersion();
  const recent = useSyncExternalStore(subscribeRecent, recentColours, recentColours);
  const colour = toHex(brushColour(editor));
  const layer = editor.activeLayer;
  const rgba = isRgbaColourLayer(layer);
  const water = rgba && layer ? colourTarget(layer, editor.doc) === 'water' : false;
  const palette = themePalette(editor.doc);
  const swatches = water ? palette.water : palette.ground;
  const tip = COLOUR_TIPS[Math.round(editor.toolOptions(COLOUR_BRUSH_ID).tip ?? 0)] ?? 'soft';
  const fillMode = FILL_MODE_ORDER[Math.round(editor.toolOptions(COLOUR_FILL_ID).mode ?? 0)] ?? 'region';
  const showTips = toolId === COLOUR_BRUSH_ID || toolId === COLOUR_ERASER_ID;
  const showColour = toolId !== COLOUR_ERASER_ID;

  return (
    <Box sx={{ mt: 1 }} data-testid="colour-options">
      {showTips && (
        <ToolField id="tip">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 1 }}>
            <Typography variant="caption" sx={{ minWidth: su(48) }}>
              Tip
            </Typography>
            <ToggleButtonGroup size="small" exclusive value={tip} onChange={(_, v: ColourTip | null) => v && editor.setToolOptions(COLOUR_BRUSH_ID, { tip: COLOUR_TIPS.indexOf(v) })}>
              {COLOUR_TIPS.map((t) => (
                <Tooltip key={t} title={`${TIP_LABEL[t]} tip`}>
                  <ToggleButton value={t} aria-label={`${TIP_LABEL[t]} tip`} data-testid={`colour-tip-${t}`} sx={{ width: su(36), height: su(32), p: 0.5 }}>
                    <Box sx={{ width: su(20), height: su(20), borderRadius: '50%', color: 'text.primary', background: TIP_PREVIEW[t] }} />
                  </ToggleButton>
                </Tooltip>
              ))}
            </ToggleButtonGroup>
          </Stack>
        </ToolField>
      )}
      {toolId === COLOUR_FILL_ID && (
        <ToolField id="mode">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 1, flexWrap: 'wrap' }}>
            <Typography variant="caption" sx={{ minWidth: su(48) }}>
              Fill
            </Typography>
            <ToggleButtonGroup size="small" exclusive value={fillMode} onChange={(_, v: FillMode | null) => v && editor.setToolOptions(COLOUR_FILL_ID, { mode: FILL_MODE_ORDER.indexOf(v) })}>
              {FILL_MODE_ORDER.map((m) => (
                <Tooltip key={m} title={FILL_LABEL[m].hint}>
                  <ToggleButton value={m} data-testid={`colour-fill-${m}`} sx={{ px: 1, py: 0.25, textTransform: 'none', fontSize: 'caption.fontSize' }}>
                    {FILL_LABEL[m].label}
                  </ToggleButton>
                </Tooltip>
              ))}
            </ToggleButtonGroup>
          </Stack>
        </ToolField>
      )}
      {showColour && (
        <ToolField id="colour">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" sx={{ minWidth: su(48) }}>
              Colour
            </Typography>
            <Tooltip title="Pick a colour (or Alt+click the map, or I)">
              <Box
                component="input"
                type="color"
                aria-label="Brush colour"
                data-testid="colour-input"
                value={colour}
                // Live while dragging the picker; remembered as recent only once it is let go.
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBrushColour(editor, e.target.value, false)}
                onBlur={(e: React.FocusEvent<HTMLInputElement>) => setBrushColour(editor, e.target.value, true)}
                sx={{ width: su(36), height: su(24), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
              />
            </Tooltip>
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
              {colour}
            </Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
            {palette.themeName} {water ? 'water' : 'ground'} palette
          </Typography>
          <Swatches colours={swatches} current={colour} onPick={(c) => setBrushColour(editor, c)} testId="palette" />
          {recent.length > 0 && (
            <>
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
                Recent
              </Typography>
              <Swatches colours={recent} current={colour} onPick={(c) => setBrushColour(editor, c)} testId="recent" />
            </>
          )}
        </ToolField>
      )}
      <Typography variant="caption" color={rgba ? 'text.secondary' : 'warning.main'} component="div" sx={{ mt: 1 }}>
        {rgba
          ? `${layer!.name} tints ${colourTarget(layer!, editor.doc) === 'all' ? 'everything' : colourTarget(layer!, editor.doc)} · Alt+click picks a colour`
          : 'Pick a colour layer (Layers panel, + > Colour paint layer)'}
      </Typography>
    </Box>
  );
}

function Swatches({ colours, current, onPick, testId }: { colours: readonly string[]; current: string; onPick: (c: string) => void; testId: string }) {
  return (
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }} data-testid={`colour-${testId}`}>
      {colours.map((c, i) => (
        <Tooltip key={`${c}-${i}`} title={c}>
          <Box
            component="button"
            type="button"
            aria-label={`Use colour ${c}`}
            onClick={() => onPick(c)}
            sx={{
              width: su(24),
              height: su(24),
              borderRadius: 1,
              p: 0,
              cursor: 'pointer',
              bgcolor: c,
              border: '2px solid',
              borderColor: c.toLowerCase() === current.toLowerCase() ? 'primary.main' : 'divider',
            }}
          />
        </Tooltip>
      ))}
    </Stack>
  );
}
