import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { compassAssets, isSearchable } from '../../editor/core/assets/catalog';
import type { EditorAssetInfo } from '../../editor/core/assets/types';
import { FRAME_TEXTURES, frameOf } from '../../editor/core/document/overlays';
import { DEFAULT_FONT } from '../../editor/core/labels/fonts';
import { textureTitle } from '../../editor/core/overlay/nineSlice';
import { CARTO_MODES, CARTO_MODE_LABEL, clearFrame, commitOverlayField, overlayFieldValue as overlayValue, overlayLayerName, overlayUi, panelTarget, setCartoMode, setFrame, type CartoMode } from '../../editor/core/overlay/overlayActions';
import { UNIT_NAMES, scaleBarLength } from '../../editor/core/overlay/scaleBar';
import { daysKmPerPx, scaleBarDays } from '../../editor/core/overlay/scaleBarDays';
import { overlayContextOf } from '../../editor/core/overlay/geometry';
import { DEFAULT_PACE, isTravelPace, TRAVEL_PACES } from '../../utils/travelPaces';
import type { TravelPace } from '../../types/tableTop';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { NinePatchPicker, OverlayColour, OverlaySlider, OverlayText } from './OverlayFields';
import { FontPicker } from './FontPicker';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';

const MODE_HINT: Record<CartoMode, string> = {
  compass: 'Click to place a compass rose; drag it to move, corners resize, the knob rotates',
  windrose: 'Click to place rhumb lines (they reach past the map edge); drag the centre to move',
  scaleBar: 'Click to place a scale bar tied to the map units; drag its right end to change the distance',
};

/** Compass stamps in the catalogue (WD's compass_roses set and any pack's compasses). */

/** Cartography tool options (Plan/03 §8, WD screenshots 23): the sub-mode (compass / rhumb lines /
 * scale bar) with its fields, and the map frame (on / off, style, tint, scale). Fields edit the
 * selected item of the mode's kind (ONE undo step each, sliders when let go), otherwise the next
 * item's template. Plan/11 UI2: Mode plus that mode's Style / Size / Colour are the essentials -
 * each sub-mode names its own three - and everything else, the map frame included, is under
 * "More". There is no "place" button: an item is placed by clicking the map. */
export function CartographyToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const mode = overlayUi(editor).mode;
  const sel = panelTarget(editor, mode);
  const frame = frameOf(editor.doc.overlays);
  return (
    <Box sx={{ mt: 1 }} data-testid="cartography-options">
      {sel && (
        <SelectionCard
          title={CARTO_MODE_LABEL[mode].toLowerCase()}
          count={1}
          testId="carto-selection"
          subtitle={`on ${overlayLayerName(editor, sel)} · the options below edit it`}
        />
      )}
      <ToolField id="mode">
        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v: CartoMode | null) => v && setCartoMode(editor, v)} aria-label="Cartography item">
          {CARTO_MODES.map((m) => (
            <Tooltip key={m} title={MODE_HINT[m]}>
              <ToggleButton value={m} data-testid={`carto-mode-${m}`} sx={{ py: 0, px: 1, fontSize: 'caption.fontSize' }}>
                {CARTO_MODE_LABEL[m]}
              </ToggleButton>
            </Tooltip>
          ))}
        </ToggleButtonGroup>
      </ToolField>
      {mode === 'compass' && <CompassFields />}
      {mode === 'windrose' && <WindroseFields />}
      {mode === 'scaleBar' && <ScaleBarFields />}
      {!sel && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
          {`${MODE_HINT[mode]}. Snaps to the edge margins and centre lines (Alt: off).`}
        </Typography>
      )}

      <Divider sx={{ my: 1 }} />
      <ToolField id="frame">
        <Tooltip title="A 9-patch frame round the whole map (one per map; exported)" placement="left">
          <FormControlLabel
            control={<Switch size="small" checked={!!frame} onChange={(_, on) => void (on ? setFrame(editor, {}) : clearFrame(editor))} data-testid="carto-frame" />}
            label={<Typography variant="caption">Map frame</Typography>}
          />
        </Tooltip>
        <NinePatchPicker
          names={FRAME_TEXTURES}
          kindOf={() => 'frames'}
          value={overlayValue<string>(editor, 'frame', 'texture', 'celtic_dotted')}
          title={textureTitle}
          onPick={(n) => void (frame ? commitOverlayField(editor, 'frame', { texture: n }, 'Change frame style') : setFrame(editor, { texture: n }))}
          testId="frame-style"
        />
      </ToolField>
      <ToolField id="frameTint">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <Typography variant="caption">Tint</Typography>
          <OverlayColour editor={editor} kind="frame" field="tint" label="Frame tint" fallback="#ffffff" />
        </Stack>
      </ToolField>
      <ToolField id="frameScale">
        <OverlaySlider editor={editor} kind="frame" field="scale" label="Frame scale" min={0.25} max={4} step={0.05} fallback={1} hint="Frame thickness (1 = about 3 % of the map's long edge)" />
      </ToolField>
    </Box>
  );
}

function CompassFields() {
  const editor = useEditor();
  const catalog = editor.assets;
  const [list, setList] = useState<EditorAssetInfo[]>([]);
  useEffect(() => {
    if (!isSearchable(catalog)) return;
    let live = true;
    // Plan/09 §5.6: a server search, not the whole catalogue.
    compassAssets(catalog)
      .then((rows) => live && setList(rows))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [catalog]);
  const assetId = overlayValue<string | null>(editor, 'compass', 'assetId', null);
  const info = assetId ? catalog.get(assetId) : undefined;
  return (
    <Box sx={{ mt: 1 }}>
      <ToolField id="style">
        <Typography variant="caption" component="div">
          Rose
        </Typography>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }} data-testid="compass-style">
          <Tooltip title="Drawn rose (built in)">
            <Box component="button" type="button" aria-label="Drawn rose" aria-pressed={!assetId} data-testid="compass-style-builtin" onClick={() => void commitOverlayField(editor, 'compass', { assetId: null }, 'Change compass rose')} sx={swatch(!assetId)}>
              <Typography variant="caption">✦</Typography>
            </Box>
          </Tooltip>
          {list.map((a) => (
            <Tooltip key={a.id} title={a.name}>
              <Box
                component="button"
                type="button"
                aria-label={a.name}
                aria-pressed={a.id === assetId}
                data-testid={`compass-style-${a.name}`}
                onClick={() => void commitOverlayField(editor, 'compass', { assetId: a.id }, 'Change compass rose')}
                sx={{ ...swatch(a.id === assetId), backgroundImage: `url("${a.thumbUrl}")`, backgroundSize: 'contain', backgroundRepeat: 'no-repeat', backgroundPosition: 'center' }}
              />
            </Tooltip>
          ))}
        </Stack>
      </ToolField>
      <ToolField id="size">
        <OverlaySlider editor={editor} kind="compass" field="size" label="Size" min={64} max={Math.round(Math.max(editor.doc.canvas.width, editor.doc.canvas.height) * 0.4)} step={8} fallback={600} hint="Diameter, image px" fmt={(v) => `${Math.round(v)}px`} />
      </ToolField>
      <ToolField id="rotation">
        <OverlaySlider editor={editor} kind="compass" field="rot" label="Rotation" min={-180} max={180} step={1} fallback={0} scale={Math.PI / 180} hint="Degrees clockwise (Shift while dragging the knob = 15° steps)" fmt={(v) => `${Math.round(v)}°`} />
      </ToolField>
      <ToolField id="colour">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <Typography variant="caption">Tint</Typography>
          <OverlayColour editor={editor} kind="compass" field="tint" label="Compass tint" fallback="#ffffff" />
          {info && info.customColours > 0 && (
            <>
              <Typography variant="caption">Colours</Typography>
              {Array.from({ length: Math.min(3, info.customColours) }, (_, i) => (
                <OverlayColour key={i} editor={editor} kind="compass" field="colours" index={i} label={`Compass colour ${i + 1}`} fallback={['#2b2118', '#f2e8d0', '#8a2b1e'][i]} />
              ))}
            </>
          )}
        </Stack>
      </ToolField>
      <ToolField id="opacity">
        <OverlaySlider editor={editor} kind="compass" field="opacity" label="Opacity" min={0.05} max={1} step={0.05} fallback={1} hint="Compass opacity" />
      </ToolField>
    </Box>
  );
}

function WindroseFields() {
  const editor = useEditor();
  const diag = Math.round(Math.hypot(editor.doc.canvas.width, editor.doc.canvas.height));
  return (
    <Box sx={{ mt: 1 }}>
      <ToolField id="colour">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <Typography variant="caption">Colour</Typography>
          <OverlayColour editor={editor} kind="windrose" field="colour" label="Rhumb line colour" fallback="#3e3728" />
        </Stack>
      </ToolField>
      <ToolField id="style">
        <OverlaySlider editor={editor} kind="windrose" field="divisions" label="Lines" min={4} max={64} step={4} fallback={16} hint="Number of rays (WD divisions)" />
      </ToolField>
      <ToolField id="size">
        <OverlaySlider editor={editor} kind="windrose" field="outerRadius" label="Reach" min={64} max={diag * 2} step={16} fallback={diag} hint="Rays end here (the default reaches past the map edge)" fmt={(v) => `${Math.round(v)}px`} />
      </ToolField>
      <ToolField id="lineWidth">
        <OverlaySlider editor={editor} kind="windrose" field="lineWidth" label="Line width" min={0.5} max={24} step={0.5} fallback={3} hint="Image px" fmt={(v) => `${v}px`} />
      </ToolField>
      <ToolField id="innerRadius">
        <OverlaySlider editor={editor} kind="windrose" field="innerRadius" label="Inner radius" min={0} max={Math.round(diag / 4)} step={4} fallback={0} hint="Rays start this far from the centre" fmt={(v) => `${Math.round(v)}px`} />
      </ToolField>
      <ToolField id="fadeOut">
        <OverlaySlider editor={editor} kind="windrose" field="fadeOut" label="Fade out" min={0} max={1} step={0.05} fallback={0.5} hint="How much of each ray's far end fades away" />
      </ToolField>
      <ToolField id="circles">
        <OverlaySlider editor={editor} kind="windrose" field="circles" label="Circles" min={0} max={8} step={1} fallback={0} hint="Concentric circles round the centre" />
      </ToolField>
      <ToolField id="rotation">
        <OverlaySlider editor={editor} kind="windrose" field="rot" label="Rotation" min={-180} max={180} step={1} fallback={0} scale={Math.PI / 180} hint="Degrees clockwise" fmt={(v) => `${Math.round(v)}°`} />
      </ToolField>
      <ToolField id="opacity">
        <OverlaySlider editor={editor} kind="windrose" field="opacity" label="Opacity" min={0.05} max={1} step={0.05} fallback={1} hint="Rhumb line opacity" />
      </ToolField>
    </Box>
  );
}

function ScaleBarFields() {
  const editor = useEditor();
  const units = editor.doc.canvas.units;
  const numbers = overlayValue<string>(editor, 'scaleBar', 'numbers', 'all');
  const font = overlayValue<string>(editor, 'scaleBar', 'font', DEFAULT_FONT);
  const segments = overlayValue<number>(editor, 'scaleBar', 'segments', 4);
  const per = overlayValue<number>(editor, 'scaleBar', 'segmentUnits', 10);
  return (
    <Box sx={{ mt: 1 }}>
      <ToolField id="style">
        <OverlaySlider editor={editor} kind="scaleBar" field="segments" label="Segments" min={1} max={12} step={1} fallback={4} hint="Alternating blocks" />
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <OverlayText editor={editor} kind="scaleBar" field="segmentUnits" label={`${UNIT_NAMES[units.name]} / segment`} fallback={10} numeric width={110} />
          <OverlayText editor={editor} kind="scaleBar" field="unitLabel" label="Unit label" fallback="" width={110} />
        </Stack>
        <Typography variant="caption" color="text.secondary" component="div">
          {segments * per} {units.name} = {Math.round(scaleBarLength({ segments, segmentUnits: per }, units.perPixel))} px · empty label = {UNIT_NAMES[units.name]}
        </Typography>
      </ToolField>
      <ToolField id="travelDays">
        <ScaleBarDaysField />
      </ToolField>
      <ToolField id="size">
        <OverlaySlider editor={editor} kind="scaleBar" field="height" label="Height" min={2} max={256} step={1} fallback={24} hint="Bar height, image px" fmt={(v) => `${v}px`} />
      </ToolField>
      <ToolField id="lineWidth">
        <OverlaySlider editor={editor} kind="scaleBar" field="lineWidth" label="Line width" min={0} max={32} step={0.5} fallback={3} hint="Outline and ticks, image px" fmt={(v) => `${v}px`} />
      </ToolField>
      <ToolField id="colour">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, mt: 1 }}>
          <Typography variant="caption">Colours</Typography>
          {[0, 1, 2].map((i) => (
            <OverlayColour key={i} editor={editor} kind="scaleBar" field="colours" index={i} label={['Segment colour A', 'Segment colour B', 'Line colour'][i]} fallback={['#2b2118', '#f2e8d0', '#2b2118'][i]} />
          ))}
        </Stack>
      </ToolField>
      <ToolField id="numbers">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <Select size="small" value={numbers} onChange={(e) => void commitOverlayField(editor, 'scaleBar', { numbers: e.target.value }, 'Change scale bar numbers')} sx={{ flex: 1, fontSize: 'caption.fontSize' }} inputProps={{ 'aria-label': 'Numbers', 'data-testid': 'overlay-scaleBar-numbers' }}>
            <MenuItem value="all">All numbers</MenuItem>
            <MenuItem value="ends">Ends only</MenuItem>
            <MenuItem value="none">No numbers</MenuItem>
          </Select>
          <FontPicker value={font} onChange={(f) => void commitOverlayField(editor, 'scaleBar', { font: f }, 'Change scale bar font')} testId="overlay-scaleBar-font" />
        </Stack>
      </ToolField>
      <ToolField id="fontSize">
        <OverlaySlider editor={editor} kind="scaleBar" field="fontSize" label="Font size" min={8} max={400} step={1} fallback={48} hint="Image px" fmt={(v) => `${v}px`} />
      </ToolField>
      <ToolField id="fontColour">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 0.5 }}>
          <Typography variant="caption">Font colour</Typography>
          <OverlayColour editor={editor} kind="scaleBar" field="fontColour" label="Font colour" fallback="#2b2118" />
        </Stack>
      </ToolField>
    </Box>
  );
}

/** Plan 12 S10 R12: "Travel days" - a caption + day ticks under the bar at the chosen pace. */
function ScaleBarDaysField() {
  const editor = useEditor();
  const stored = overlayValue<string | null>(editor, 'scaleBar', 'daysPace', null);
  const pace = isTravelPace(stored) ? stored : null;
  const [lastPace, setLastPace] = useState<TravelPace>(pace ?? DEFAULT_PACE);
  const ctx = overlayContextOf(editor.doc);
  const noScale = daysKmPerPx(ctx) === null ? 'This map has no real distance (its units are feet or metres) - set km or miles in the map size settings first' : null;
  const segments = overlayValue<number>(editor, 'scaleBar', 'segments', 4);
  const per = overlayValue<number>(editor, 'scaleBar', 'segmentUnits', 10);
  const days = pace ? scaleBarDays({ segments, segmentUnits: per, daysPace: pace }, ctx) : null;
  const set = (p: TravelPace | null) => {
    if (p) setLastPace(p);
    void commitOverlayField(editor, 'scaleBar', { daysPace: p }, p ? 'Scale bar travel days' : 'Scale bar travel days off');
  };
  return (
    <Box sx={{ mt: 1 }}>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        <Tooltip title={noScale ?? 'Say under the bar how many days its length takes to travel'}>
          <FormControlLabel
            sx={{ mr: 0 }}
            control={<Switch size="small" checked={!!pace} disabled={!!noScale && !pace} onChange={(_, on) => set(on ? lastPace : null)} slotProps={{ input: { 'aria-label': 'Travel days', 'data-testid': 'overlay-scaleBar-days' } as Record<string, unknown> }} />}
            label={<Typography variant="caption">Travel days</Typography>}
          />
        </Tooltip>
        {pace && (
          <Select size="small" value={pace} onChange={(e) => set(e.target.value as TravelPace)} sx={{ flex: 1, fontSize: 'caption.fontSize' }} inputProps={{ 'aria-label': 'Travel pace', 'data-testid': 'overlay-scaleBar-pace' }}>
            {TRAVEL_PACES.map((p) => (
              <MenuItem key={p.id} value={p.id}>
                {p.label} · {p.note}
              </MenuItem>
            ))}
          </Select>
        )}
      </Stack>
      {pace && (
        <Typography variant="caption" color="text.secondary" component="div" data-testid="overlay-scaleBar-days-text">
          {days ? days.text : noScale}
        </Typography>
      )}
    </Box>
  );
}

const swatch = (on: boolean) => ({
  width: su(40),
  height: su(40),
  p: 0,
  cursor: 'pointer',
  borderRadius: 0.5,
  border: '2px solid',
  borderColor: on ? 'primary.main' : 'divider',
  bgcolor: 'grey.800',
  color: 'common.white',
});
