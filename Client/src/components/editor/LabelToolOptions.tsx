import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import SaveAsIcon from '@mui/icons-material/SaveAs';
import SaveIcon from '@mui/icons-material/Save';
import { DEFAULT_LINE_HEIGHT, type LabelAlign, type LabelShadow, type LabelStroke } from '../../editor/core/document/labels';
import { FontPicker } from './FontPicker';
import {
  activePreset,
  applyPresetToLabel,
  beginLabelEdit,
  commitLabelPanel,
  deletePreset,
  isOwnPreset,
  labelUi,
  nameKindFor,
  panelLabel,
  panelStyle,
  patchLabel,
  presetShadowsTheme,
  previewLabelPanel,
  replaceEditText,
  savePreset,
  selectedLabel,
  setActivePreset,
  setLabelPanel,
  setLabelPicking,
  straightenLabel,
  panelStyleFields,
  updatePreset,
  fitLabelToPath,
  type LabelPatch,
} from '../../editor/core/labels/labelActions';
import { selectedPath } from '../../editor/core/vector/pathSelection';
import { selectedTerritory } from '../../editor/core/vector/regionActions';
import { mapLabelPresets } from '../../editor/core/theme/labelPresets';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { NameGeneratorButton } from './NameGeneratorButton';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';
import { setLabelFeature, syncFeatureFromLabel } from '../../editor/core/atlas/featureActions';
import type { FeatureKind } from '../../editor/core/document/featureNames';

/** "Names a feature" choices ('region' is kept for features named elsewhere, e.g. by automation). */
const FEATURE_OPTIONS: ReadonlyArray<[string, string]> = [
  ['none', 'None'],
  ['river', 'River'],
  ['range', 'Range'],
  ['sea', 'Sea'],
  ['lake', 'Lake'],
  ['region', 'Other'],
];

const DEG = 180 / Math.PI;

/** Label tool options (Plan/03 §8, Wonderdraft's label panel): preset (+ save as / update / delete
 * the map's own), font, size, colour, opacity, outline, glow, shadow, align, letter spacing, line
 * height, curvature, rotation, Fit to path / Straighten and the name generator. With a label
 * selected (or being typed) every control edits THAT label - a click is one undo step, a slider
 * drag one step on release; with none, they set the next label's style on top of the preset.
 * Plan/11 UI2 (W4): the selected label opens a SelectionCard above the options (edit text, Fit to
 * path, Straighten), and Preset / Text (the name roll - text itself is typed on the canvas) /
 * Font / Size / Colour / Curve are the essentials; the rest is under "More". */
export function LabelToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const ui = labelUi(editor);
  const sel = selectedLabel(editor);
  const target = panelLabel(editor);
  const st = panelStyle(editor);
  const preset = activePreset(editor);
  const presets = mapLabelPresets(editor.doc);
  const [naming, setNaming] = useState<string | null>(null);
  const preview = (patch: LabelPatch) => previewLabelPanel(editor, patch);
  const commit = () => void commitLabelPanel(editor);
  const set = (patch: LabelPatch) => void setLabelPanel(editor, patch);
  const maxSize = Math.max(256, Math.round(Math.max(editor.doc.canvas.width, editor.doc.canvas.height) / 12));
  const maxStroke = Math.max(16, Math.round(st.size * 0.4));
  const hasSpline = !!target?.spline;
  const currentPresetId = target?.preset ?? preset.id;
  const ownPreset = isOwnPreset(editor, currentPresetId);
  const fitSource = selectedPath(editor) ?? selectedTerritory(editor);

  const stroke = (key: 'outline' | 'glow', label: string, hint: string, def: LabelStroke) => {
    const v = st[key] ?? null;
    return (
      <Box>
        <Tooltip title={hint} placement="left">
          <FormControlLabel
            sx={{ m: 0, justifyContent: 'space-between', width: '100%' }}
            labelPlacement="start"
            label={<Typography variant="caption">{label}</Typography>}
            control={<Switch size="small" checked={!!v} onChange={(_, on) => set({ [key]: on ? def : null })} slotProps={{ input: { 'aria-label': label } }} data-testid={`label-${key}`} />}
          />
        </Tooltip>
        {v && (
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <Box sx={{ flex: 1 }}>
              <SliderRow label="Width" value={v.width} min={0.5} max={maxStroke} step={0.5} fmt={(n) => `${n}px`} onPreview={(n) => preview({ [key]: { ...v, width: n } })} onCommit={commit} hint={`${label} width, image px`} />
            </Box>
            <ColourInput label={`${label} colour`} value={v.colour} onPreview={(c) => preview({ [key]: { ...v, colour: c } })} onCommit={commit} />
          </Stack>
        )}
      </Box>
    );
  };

  const shadow: LabelShadow | null = st.shadow ?? null;
  const defShadow: LabelShadow = { dx: Math.max(1, Math.round(st.size * 0.04)), dy: Math.max(1, Math.round(st.size * 0.04)), blur: Math.max(1, Math.round(st.size * 0.06)), colour: '#000000', opacity: 0.5 };

  return (
    <Box sx={{ mt: 1 }} data-testid="label-options">
      {sel && (
        <SelectionCard
          title="label"
          count={1}
          testId="label-selection"
          subtitle={`"${sel.text.split('\n')[0]}" · the options below edit it`}
          actions={
            <>
              <Tooltip title={fitSource ? `Copy the selected ${'style' in fitSource ? 'path' : 'territory'}'s shape into this label (once - no live link)` : 'Then click a path or territory (Esc cancels)'}>
                <span>
                  <Button
                    size="small"
                    variant={ui.picking ? 'contained' : 'outlined'}
                    disabled={!!ui.edit}
                    data-testid="label-fit"
                    onClick={() => {
                      if (fitSource) void fitLabelToPath(editor, sel.id, fitSource.id);
                      else setLabelPicking(editor, !ui.picking);
                    }}
                    sx={{ textTransform: 'none' }}
                  >
                    {ui.picking ? 'Click a path…' : 'Fit to path'}
                  </Button>
                </span>
              </Tooltip>
              <Tooltip title="Remove the curve (spline and curvature)">
                <span>
                  <Button size="small" variant="outlined" disabled={!!ui.edit || (!sel.spline && !sel.curve)} data-testid="label-straighten" onClick={() => void straightenLabel(editor, sel.id)} sx={{ textTransform: 'none' }}>
                    Straighten
                  </Button>
                </span>
              </Tooltip>
            </>
          }
        >
          <Typography variant="caption" color="text.secondary" component="div">
            <Box component="span" role="button" tabIndex={0} sx={{ textDecoration: 'underline', cursor: 'pointer' }} onClick={() => beginLabelEdit(editor, sel.id)}>
              edit text
            </Box>{' '}
            (Enter / double-click)
          </Typography>
          {/* R9 (Plan 12 S5): a label that names a feature keeps that name on every map of the chain. */}
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 0.5 }}>
            <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
              Names a feature
            </Typography>
            <Tooltip title="A river, range, sea or lake keeps one name on every map of the chain; renaming it here renames it everywhere" placement="left">
              <Select
                size="small"
                variant="standard"
                value={(sel.featureId && editor.doc.featureNames?.[sel.featureId]?.kind) || (sel.featureId ? 'region' : 'none')}
                onChange={(e) => void setLabelFeature(editor, sel.id, e.target.value === 'none' ? null : (e.target.value as FeatureKind))}
                inputProps={{ 'aria-label': 'Names a feature', 'data-testid': 'label-feature' }}
                sx={{ fontSize: 'caption.fontSize', minWidth: su(90) }}
              >
                {FEATURE_OPTIONS.map(([v, l]) => (
                  <MenuItem key={v} value={v} dense data-testid={`label-feature-${v}`}>
                    {l}
                  </MenuItem>
                ))}
              </Select>
            </Tooltip>
          </Stack>
        </SelectionCard>
      )}
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, '& > div:first-of-type': { flex: 1, minWidth: 0 } }}>
        <ToolField id="preset">
          <Select
            size="small"
            value={presets.some((p) => p.id === currentPresetId) ? currentPresetId : ''}
            displayEmpty
            onChange={(e) => {
              const id = e.target.value;
              if (!id) return;
              if (sel && !ui.edit) void applyPresetToLabel(editor, sel.id, id);
              setActivePreset(editor, id);
            }}
            sx={{ width: '100%', minWidth: 0, fontSize: 'caption.fontSize' }}
            inputProps={{ 'aria-label': 'Label preset' }}
            data-testid="label-preset"
          >
            <MenuItem value="" disabled dense>
              Preset
            </MenuItem>
            {presets.map((p) => (
              <MenuItem key={p.id} value={p.id} dense data-testid={`label-preset-${p.id}`}>
                {p.name}
                {isOwnPreset(editor, p.id) ? ' *' : ''}
              </MenuItem>
            ))}
          </Select>
        </ToolField>
        <ToolField id="presetActions">
          <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
            <Tooltip title="Save this style as a new preset on this map">
              <IconButton size="small" aria-label="Save as preset" data-testid="label-preset-save" onClick={() => setNaming('')} sx={{ width: su(30), height: su(30) }}>
                <SaveAsIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title={`Update "${presets.find((p) => p.id === currentPresetId)?.name ?? 'preset'}" to this style (labels already placed keep their look)`}>
              <span>
                <IconButton size="small" aria-label="Update preset" data-testid="label-preset-update" onClick={() => void updatePreset(editor, currentPresetId, panelStyleFields(editor))} sx={{ width: su(30), height: su(30) }}>
                  <SaveIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={ownPreset ? (presetShadowsTheme(editor, currentPresetId) ? 'Revert to the theme preset' : 'Delete this preset') : 'Theme presets cannot be deleted (update makes a map copy)'}>
              <span>
                <IconButton size="small" aria-label="Delete preset" data-testid="label-preset-delete" disabled={!ownPreset} onClick={() => void deletePreset(editor, currentPresetId)} sx={{ width: su(30), height: su(30) }}>
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          </Stack>
        </ToolField>
      </Stack>
      {naming !== null && (
        <ToolField id="presetName">
          <Stack direction="row" sx={{ gap: 0.5, mt: 0.5 }}>
            <TextField
              size="small"
              autoFocus
              placeholder="Preset name"
              value={naming}
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && naming.trim()) {
                  void savePreset(editor, naming, panelStyleFields(editor));
                  setNaming(null);
                } else if (e.key === 'Escape') setNaming(null);
              }}
              slotProps={{ htmlInput: { 'aria-label': 'Preset name', 'data-testid': 'label-preset-name' } }}
              sx={{ flex: 1 }}
            />
            <Button
              size="small"
              disabled={!naming.trim()}
              onClick={() => {
                void savePreset(editor, naming, panelStyleFields(editor));
                setNaming(null);
              }}
            >
              Save
            </Button>
          </Stack>
        </ToolField>
      )}

      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1, '& > div:first-of-type': { flex: 1, minWidth: 0 } }}>
        <ToolField id="font">
          <FontPicker value={st.font} onChange={(font) => set({ font })} testId="label-font" sx={{ width: '100%' }} />
        </ToolField>
        <ToolField id="colour">
          <ColourInput label="Text colour" value={st.colour} onPreview={(c) => preview({ colour: c })} onCommit={commit} testId="label-colour" />
        </ToolField>
      </Stack>
      <ToolField id="size">
        <SliderRow label="Size" value={st.size} min={4} max={maxSize} step={1} fmt={(n) => `${n}px`} onPreview={(n) => preview({ size: n })} onCommit={commit} hint="Em size in image px" testId="label-size" />
      </ToolField>
      <ToolField id="opacity">
        <SliderRow label="Opacity" value={st.opacity ?? 1} min={0.05} max={1} step={0.05} onPreview={(n) => preview({ opacity: n })} onCommit={commit} hint="Everything about the label" />
      </ToolField>
      <ToolField id="outline">{stroke('outline', 'Outline', 'A stroke around every letter', { width: Math.max(1, Math.round(st.size * 0.06)), colour: '#f2e8d0' })}</ToolField>
      <ToolField id="glow">{stroke('glow', 'Glow', 'A soft wide halo behind the outline', { width: Math.max(2, Math.round(st.size * 0.15)), colour: '#ffffff', opacity: 0.6 })}</ToolField>
      <ToolField id="shadow">
        <Tooltip title="A soft drop shadow" placement="left">
          <FormControlLabel
            sx={{ m: 0, justifyContent: 'space-between', width: '100%' }}
            labelPlacement="start"
            label={<Typography variant="caption">Shadow</Typography>}
            control={<Switch size="small" checked={!!shadow} onChange={(_, on) => set({ shadow: on ? defShadow : null })} slotProps={{ input: { 'aria-label': 'Shadow' } }} data-testid="label-shadow" />}
          />
        </Tooltip>
        {shadow && (
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            <Box sx={{ flex: 1 }}>
              <SliderRow label="Softness" value={shadow.blur} min={0} max={Math.max(8, Math.round(st.size * 0.3))} step={0.5} fmt={(n) => `${n}px`} onPreview={(n) => preview({ shadow: { ...shadow, blur: n } })} onCommit={commit} hint="Shadow blur, image px" />
            </Box>
            <ColourInput label="Shadow colour" value={shadow.colour} onPreview={(c) => preview({ shadow: { ...shadow, colour: c } })} onCommit={commit} />
          </Stack>
        )}
      </ToolField>

      <ToolField id="align">
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mt: 0.5 }}>
          <Typography variant="caption">Align</Typography>
          <ToggleButtonGroup size="small" exclusive value={st.align ?? 'center'} onChange={(_, v: LabelAlign | null) => v && set({ align: v === 'center' ? null : v })} aria-label="Align">
            {(['left', 'center', 'right'] as const).map((a) => (
              <ToggleButton key={a} value={a} data-testid={`label-align-${a}`} sx={{ py: 0, px: 1, fontSize: 'caption.fontSize', textTransform: 'none' }}>
                {a[0].toUpperCase() + a.slice(1)}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Stack>
      </ToolField>
      <ToolField id="letterSpacing">
        <SliderRow label="Letter spacing" value={st.letterSpacing ?? 0} min={-0.2} max={1.5} step={0.01} onPreview={(n) => preview({ letterSpacing: n || null })} onCommit={commit} hint="Extra space between letters, in em" />
      </ToolField>
      <ToolField id="lineHeight">
        <SliderRow label="Line height" value={st.lineHeight ?? DEFAULT_LINE_HEIGHT} min={0.6} max={3} step={0.05} onPreview={(n) => preview({ lineHeight: n === DEFAULT_LINE_HEIGHT ? null : n })} onCommit={commit} hint="Distance between lines (Shift+Enter while typing), in em" />
      </ToolField>
      <ToolField id="curve">
        <SliderRow
          label="Curvature"
          value={target?.curve ?? st.curve ?? 0}
          min={-1}
          max={1}
          step={0.01}
          disabled={hasSpline}
          onPreview={(n) => preview({ curve: Math.abs(n) < 0.01 ? null : n })}
          onCommit={commit}
          hint={hasSpline ? 'This label follows its own curve - Straighten first' : 'Wonderdraft curvature: + arches up, - sags (or drag the diamond under a selected label)'}
          testId="label-curve"
        />
      </ToolField>
      <ToolField id="rotation">
        <SliderRow
          label="Rotation"
          value={Math.round((target?.rotation ?? 0) * DEG)}
          min={-180}
          max={180}
          step={1}
          disabled={hasSpline || !target}
          fmt={(n) => `${n}°`}
          onPreview={(n) => preview({ rotation: n ? n / DEG : null })}
          onCommit={commit}
          hint={hasSpline ? 'A label on a curve follows the curve' : 'Degrees clockwise (or drag the knob above a selected label; Shift = 15° steps)'}
        />
      </ToolField>

      {/* The label's text is typed on the canvas, so the panel's "text" control is the name roll. */}
      <ToolField id="text">
        <Stack direction="row" sx={{ gap: 0.5, mt: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          <NameGeneratorButton
            kind={nameKindFor(editor, target)}
            testId="label-name"
            onAccept={(text) => {
              if (labelUi(editor).edit) replaceEditText(editor, text);
              else if (sel) void patchLabel(editor, sel.id, { text }, 'Generate label name').then((ok) => ok && syncFeatureFromLabel(editor, editor.vectorItem('labels', sel.id) ?? null));
              else editor.notify('Click the map to place a label, then generate its name.', 'info');
            }}
          />
        </Stack>
      </ToolField>

      {(ui.edit || !sel) && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
          {ui.edit ? 'Typing - Enter commits, Shift+Enter new line, Esc cancels' : `Click the map to place a ${preset.name} label and type. Alt: no snapping.`}
        </Typography>
      )}
    </Box>
  );
}

function ColourInput({ label, value, onPreview, onCommit, testId }: { label: string; value: string; onPreview: (hex: string) => void; onCommit: () => void; testId?: string }) {
  return (
    <Tooltip title={label}>
      <Box
        component="input"
        type="color"
        aria-label={label}
        data-testid={testId}
        value={value}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => onPreview(e.target.value)}
        onBlur={onCommit}
        sx={{ width: su(32), height: su(26), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer', flexShrink: 0 }}
      />
    </Tooltip>
  );
}

function SliderRow({ label, value, min, max, step, onPreview, onCommit, hint, fmt, disabled, testId }: { label: string; value: number; min: number; max: number; step: number; onPreview: (v: number) => void; onCommit: () => void; hint: string; fmt?: (v: number) => string; disabled?: boolean; testId?: string }) {
  return (
    <Tooltip title={hint} placement="left">
      <Box sx={{ mt: 0.5 }}>
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption" color={disabled ? 'text.disabled' : undefined}>
            {label}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {fmt ? fmt(value) : value.toFixed(2)}
          </Typography>
        </Stack>
        <Slider size="small" aria-label={label} data-testid={testId} disabled={disabled} min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))} onChange={(_, v) => onPreview(v as number)} onChangeCommitted={onCommit} />
      </Box>
    </Tooltip>
  );
}
