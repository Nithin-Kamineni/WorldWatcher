import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { FILTER_KINDS, FILTER_LABEL, LIGHT_FLICKERS, LIGHT_PRESETS, filterParams, type FilterKind, type LightFlicker, type LightItem } from '../../editor/core/document/battle';
import type { Layer } from '../../editor/core/document/types';
import { lightUi, selectedLight, setLightDraft, setLightPreview, setLights, type LightDraft } from '../../editor/core/battle/lightActions';
import { addFilterLayer, clearFilterMask, setFilterParams, targetFilterLayer } from '../../editor/core/battle/filterActions';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { useLightUiVersion } from './lightUiHooks';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';


const FLICKER_LABEL: Record<LightFlicker, string> = { none: 'Steady', torch: 'Torch flicker', pulse: 'Slow pulse' };

function presetOf(l: Pick<LightItem, 'bright' | 'dim' | 'colour' | 'flicker'>): string {
  const p = LIGHT_PRESETS.find((x) => x.bright === l.bright && x.dim === l.dim && x.colour.toLowerCase() === l.colour.toLowerCase() && (x.flicker ?? 'none') === (l.flicker ?? 'none'));
  return p?.name ?? '';
}

/** "Preview lighting" (lights + night drawn live in the editor). View state, on by default. */
export function LightPreviewToggle() {
  const editor = useEditor();
  useLightUiVersion(editor);
  const on = lightUi(editor).preview;
  return (
    <FormControlLabel
      control={<Switch size="small" checked={on} onChange={(_, v) => setLightPreview(editor, v)} slotProps={{ input: { 'aria-label': 'Preview lighting', 'data-testid': 'light-preview-toggle' } as Record<string, unknown> }} />}
      label={<Typography variant="body2">Preview lighting</Typography>}
    />
  );
}

/** The light tool's panel (O): with a light selected it edits IT (one undo step per change); else
 * it sets up the next light. Presets fill bright / dim / colour / flicker; any field can be custom.
 * Plan/11 UI2: those five are the essentials and open in a SelectionCard while a light is
 * selected; intensity, "walls block light", GM-only and the lighting preview are under "More". */
export function LightToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  useLightUiVersion(editor);
  const sel = selectedLight(editor);
  const draft = lightUi(editor).draft;
  const v: LightDraft = sel
    ? { preset: presetOf(sel) || null, bright: sel.bright, dim: sel.dim, colour: sel.colour, intensity: sel.intensity ?? 1, flicker: sel.flicker ?? 'none', ignoreWalls: !!sel.ignoreWalls, gmOnly: !!sel.gmOnly }
    : draft;
  const change = (c: Partial<LightDraft>) => {
    if (!sel) {
      setLightDraft(editor, c);
      return;
    }
    const { preset, ...rest } = c;
    void setLights(editor, [sel.id], preset ? { preset } : rest);
  };
  const fields = (
    <Stack spacing={1.25}>
      <ToolField id="preset">
        <TextField select fullWidth size="small" label="Preset" value={v.preset ?? ''} onChange={(e) => change({ preset: e.target.value })} slotProps={{ htmlInput: { 'data-testid': 'light-preset' } }}>
          <MenuItem value="" disabled>
            Custom
          </MenuItem>
          {LIGHT_PRESETS.map((p) => (
            <MenuItem key={p.name} value={p.name}>
              {p.name} - {p.bright}/{p.dim} ft
            </MenuItem>
          ))}
        </TextField>
      </ToolField>
      <Stack direction="row" spacing={1} sx={{ '& > div': { flex: 1, minWidth: 0 } }}>
        <ToolField id="bright">
          <FeetField label="Bright (ft)" value={v.bright} onChange={(n) => change({ bright: n, dim: Math.max(n, v.dim) })} testId="light-bright" />
        </ToolField>
        <ToolField id="dim">
          <FeetField label="Dim (ft)" value={v.dim} onChange={(n) => change({ dim: Math.max(n, v.bright) })} testId="light-dim" />
        </ToolField>
      </Stack>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', '& > div:last-of-type': { flex: 1, minWidth: 0 } }}>
        <ToolField id="colour">
          <TextField type="color" size="small" label="Colour" value={v.colour} onChange={(e) => change({ colour: e.target.value })} sx={{ width: su(110) }} slotProps={{ htmlInput: { 'data-testid': 'light-colour' } }} />
        </ToolField>
        <ToolField id="flicker">
          <TextField select fullWidth size="small" label="Flicker" value={v.flicker} onChange={(e) => change({ flicker: e.target.value as LightFlicker })}>
            {LIGHT_FLICKERS.map((f) => (
              <MenuItem key={f} value={f}>
                {FLICKER_LABEL[f]}
              </MenuItem>
            ))}
          </TextField>
        </ToolField>
      </Stack>
      <ToolField id="intensity">
        <Stack>
          <Typography variant="caption" color="text.secondary">
            Intensity {Math.round(v.intensity * 100)}%
          </Typography>
          <Slider size="small" aria-label="Light intensity" min={0.1} max={1} step={0.05} key={`${sel?.id ?? 'draft'}-${v.intensity}`} defaultValue={v.intensity} onChangeCommitted={(_, n) => change({ intensity: n as number })} />
        </Stack>
      </ToolField>
      <ToolField id="wallsBlock">
        <FormControlLabel control={<Switch size="small" checked={!v.ignoreWalls} onChange={(_, on) => change({ ignoreWalls: !on })} />} label={<Typography variant="body2">Walls block light</Typography>} />
      </ToolField>
      <ToolField id="gmOnly">
        <FormControlLabel control={<Switch size="small" checked={v.gmOnly} onChange={(_, on) => change({ gmOnly: on })} />} label={<Typography variant="body2">GM only (hidden from players)</Typography>} />
      </ToolField>
      <ToolField id="previewLighting">
        <LightPreviewToggle />
      </ToolField>
    </Stack>
  );
  return (
    <Stack spacing={1.25} sx={{ mt: 1 }} data-testid="light-options">
      {sel ? (
        <SelectionCard title="light" count={1} testId="light-selection" subtitle="The options below edit it · Del removes it">
          {fields}
        </SelectionCard>
      ) : (
        <>
          <Typography variant="caption" color="text.secondary">
            Next light
          </Typography>
          {fields}
        </>
      )}
      <Typography variant="caption" color="text.secondary">
        Lights are drawn live on the play map, never baked into the image.
      </Typography>
    </Stack>
  );
}

function FeetField({ label, value, onChange, testId }: { label: string; value: number; onChange: (n: number) => void; testId: string }) {
  return (
    <TextField
      type="number"
      size="small"
      fullWidth
      label={label}
      value={value}
      onChange={(e) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n) && n >= 0 && n <= 1000) onChange(n);
      }}
      slotProps={{ htmlInput: { min: 0, max: 1000, step: 5, 'data-testid': testId } }}
      sx={{ flex: 1 }}
    />
  );
}

// ------------------------------------------------------------------------------ filters

/** "Add filter" items for the layers panel's add menu (battlemaps). */
export function AddFilterMenuItems({ onDone }: { onDone: () => void }) {
  const editor = useEditor();
  const done = onDone;
  return FILTER_KINDS.map((k) => (
    <MenuItem
      key={`filter-${k}`}
      data-testid={`add-filter-${k}`}
      onClick={() => {
        done();
        void addFilterLayer(editor, k).then((id) => editor.setActiveLayer(id));
      }}
    >
      Filter: {FILTER_LABEL[k]}
    </MenuItem>
  ));
}

/** A filter layer's controls: kind, strength, colours, mask brush + clear. One undo step each
 * (strength on release). Also rendered from the Layers tab, where `ToolField` is a no-op wrapper. */
export function FilterLayerControls({ layer }: { layer: Layer }) {
  const editor = useEditor();
  useEditorVersion();
  const p = filterParams(layer);
  const tiles = editor.raster.get(layer.id)?.tileCount ?? 0;
  return (
    <Stack spacing={1} sx={{ mt: 1 }} data-testid="filter-controls">
      <ToolField id="filter">
        <TextField select fullWidth size="small" label="Filter" value={p.filter} onChange={(e) => void setFilterParams(editor, layer.id, { filter: e.target.value as FilterKind })}>
          {FILTER_KINDS.map((k) => (
            <MenuItem key={k} value={k}>
              {FILTER_LABEL[k]}
            </MenuItem>
          ))}
        </TextField>
      </ToolField>
      <ToolField id="filterStrength">
        <Stack>
          <Typography variant="caption" color="text.secondary">
            Strength {Math.round(p.strength * 100)}%
          </Typography>
          <Slider size="small" aria-label="Filter strength" min={0} max={1} step={0.05} defaultValue={p.strength} key={`${layer.id}-${p.strength}`} onChangeCommitted={(_, n) => void setFilterParams(editor, layer.id, { strength: n as number })} />
        </Stack>
      </ToolField>
      <ToolField id="filterColour">
        <Stack direction="row" spacing={1}>
          <TextField type="color" size="small" label={p.filter === 'grade' ? 'Shadows' : 'Colour'} value={p.colour} onChange={(e) => void setFilterParams(editor, layer.id, { colour: e.target.value })} sx={{ flex: 1 }} />
          {p.filter === 'grade' && <TextField type="color" size="small" label="Highlights" value={p.colour2 ?? '#ffffff'} onChange={(e) => void setFilterParams(editor, layer.id, { colour2: e.target.value })} sx={{ flex: 1 }} />}
        </Stack>
      </ToolField>
      <ToolField id="maskActions">
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Button size="small" variant="outlined" onClick={() => editor.setTool('filterMask')}>
            Paint mask (Shift+O)
          </Button>
          <Button size="small" disabled={!tiles} onClick={() => void clearFilterMask(editor, layer.id)}>
            Clear mask
          </Button>
        </Stack>
      </ToolField>
      <Typography variant="caption" color="text.secondary">
        {p.filter === 'night' ? 'Becomes the floor’s darkness on the play map; lights cut through it.' : 'Baked into the image when sent to a campaign map.'}
      </Typography>
    </Stack>
  );
}

/** The filter-mask brush's panel: which filter it paints, and that filter's controls. Its own
 * essentials are the generic Size and Strength sliders (EditorToolOptions); everything here is
 * the filter layer's own setup, so Plan/11 UI2 puts it under "More". */
export function FilterMaskOptions() {
  const editor = useEditor();
  useEditorVersion();
  const layer = targetFilterLayer(editor);
  if (!layer)
    return (
      <Stack spacing={1} sx={{ mt: 1 }}>
        <Typography variant="body2" color="text.secondary">
          No filter on this floor yet.
        </Typography>
        <ToolField id="addFilter">
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
            {FILTER_KINDS.map((k) => (
              <Button key={k} size="small" variant="outlined" onClick={() => void addFilterLayer(editor, k).then((id) => editor.setActiveLayer(id))}>
                {FILTER_LABEL[k]}
              </Button>
            ))}
          </Stack>
        </ToolField>
      </Stack>
    );
  return (
    <Stack spacing={0.5} sx={{ mt: 1 }}>
      <Typography variant="caption" color="text.secondary">
        Painting where “{layer.name}” is removed (Alt or E: paint it back)
      </Typography>
      <FilterLayerControls layer={layer} />
      <ToolField id="previewLighting">
        <LightPreviewToggle />
      </ToolField>
    </Stack>
  );
}
