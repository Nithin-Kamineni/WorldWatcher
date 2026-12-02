import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { PATH_STYLES, PATH_STYLE_INFO } from '../../editor/core/document/vector';
import { MATERIALS } from '../../editor/core/paint/materials';
import { themePalette } from '../../editor/core/paint/colourPalette';
import { formatArea } from '../../editor/core/vector/polygon';
import { shapeGeometry } from '../../editor/core/vector/geometry';
import {
  SHAPE_DEFAULTS,
  SHAPE_MODES,
  SHAPE_MODE_LABEL,
  SHAPE_TOOL_ID,
  commitShapeOptions,
  hexOf,
  materialOfOption,
  numOf,
  previewShapeOptions,
  selectedShape,
  setShapeOptions,
  shapeLayerName,
  shapeModeOf,
} from '../../editor/core/vector/shapeActions';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { BlocksSightSwitch } from './BlocksSightSwitch';
import { MaterialSwatch } from './TexturePaintOptions';
import { SelectionCard } from './SelectionCard';
import { CityBuildingCard } from './CityCards';
import { cityBuildingInfo } from '../../editor/core/worldgen/applyCity';
import { ToolField } from './ToolFields';

const MODE_HINT: Record<string, string> = {
  polygon: 'Click points; Enter, double-click or the first point finishes, Backspace removes the last',
  rect: 'Drag a box: Shift = square, Alt = from the centre',
  ellipse: 'Drag a box: Shift = circle, Alt = from the centre',
};

/** Shape tool options (Plan/03 §7): mode, fill (material or flat colour, opacity, material
 * scale) and border (style, colour, width). Remembered per tool (U5). With a shape selected,
 * every change restyles it as ONE undo step - sliders and the colour picker preview live and
 * commit when let go, and the shape itself opens a SelectionCard above the options (Plan/11 UI2).
 * Kind / Fill / Border are the essentials; opacity and material scale sit under "More". */
export function ShapeToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const o = editor.toolOptions(SHAPE_TOOL_ID);
  const val = (k: keyof typeof SHAPE_DEFAULTS) => (typeof o[k] === 'number' ? o[k] : SHAPE_DEFAULTS[k]);
  const mode = shapeModeOf(o);
  const material = materialOfOption(o);
  const border = val('border') >= 0.5;
  const sel = selectedShape(editor);
  // Plan 12 S12: a generated city building says what it is (and offers its battle map).
  const building = sel ? cityBuildingInfo(editor, sel.id) : null;
  const set = (values: Record<string, number>) => void setShapeOptions(editor, values);
  const preview = (values: Record<string, number>) => previewShapeOptions(editor, values);
  const commit = (keys: string[]) => void commitShapeOptions(editor, keys);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const pal = themePalette(editor.doc);
  const groups = [...new Set(MATERIALS.map((m) => m.group))];
  const units = editor.doc.canvas.units;

  return (
    <Box sx={{ mt: 1 }} data-testid="shape-options">
      {sel && (
        <SelectionCard
          title="shape"
          count={1}
          testId="shape-selection"
          subtitle={`${SHAPE_MODE_LABEL[sel.kind].toLowerCase()} on ${shapeLayerName(editor, sel)} · ${formatArea(shapeGeometry(sel).area, units.perPixel, units.name)} · the options below edit it`}
        >
          <BlocksSightSwitch coll="shapes" item={sel} />
          {building && <CityBuildingCard editor={editor} info={building} />}
        </SelectionCard>
      )}
      <ToolField id="kind">
        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v: string | null) => v && editor.setToolOptions(SHAPE_TOOL_ID, { mode: SHAPE_MODES.indexOf(v as never) })} aria-label="Shape kind">
          {SHAPE_MODES.map((m) => (
            <Tooltip key={m} title={MODE_HINT[m]}>
              <ToggleButton value={m} data-testid={`shape-mode-${m}`} sx={{ py: 0, px: 1, fontSize: 'caption.fontSize' }}>
                {SHAPE_MODE_LABEL[m]}
              </ToggleButton>
            </Tooltip>
          ))}
        </ToggleButtonGroup>
      </ToolField>

      <ToolField id="fill">
        <Typography variant="caption" component="div" sx={{ mt: 1 }}>
          Fill
        </Typography>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 0.5 }}>
          <Tooltip title="Fill material (tiled across the map, like a texture layer) - or a flat colour">
            <Button size="small" variant="outlined" onClick={(e) => setMenu(e.currentTarget)} data-testid="shape-material" sx={{ textTransform: 'none', minWidth: 0, gap: 1 }}>
              <Box sx={{ width: su(22), height: su(22), borderRadius: 0.5, overflow: 'hidden', flexShrink: 0, bgcolor: hexOf(val('colour')) }}>{material && <MaterialSwatch id={material} />}</Box>
              {material ? MATERIALS.find((m) => m.id === material)?.name : 'Flat colour'}
            </Button>
          </Tooltip>
          <Tooltip title="Flat colour (used when no material is picked)">
            <Box
              component="input"
              type="color"
              aria-label="Shape colour"
              data-testid="shape-colour"
              value={hexOf(val('colour'))}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => preview({ colour: numOf(e.target.value) })}
              onBlur={() => commit(['colour'])}
              sx={{ width: su(32), height: su(26), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
            />
          </Tooltip>
        </Stack>
        <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
          <MenuItem dense onClick={() => (setMenu(null), set({ material: -1 }))} data-testid="shape-material-none">
            Flat colour
          </MenuItem>
          {groups.flatMap((g) => [
            <ListSubheader key={`h-${g}`} sx={{ lineHeight: su(28) + 'px' }}>
              {g}
            </ListSubheader>,
            ...MATERIALS.filter((m) => m.group === g).map((m) => (
              <MenuItem key={m.id} dense selected={m.id === material} onClick={() => (setMenu(null), set({ material: MATERIALS.indexOf(m) }))} data-testid={`shape-material-${m.id}`}>
                <Box sx={{ width: su(20), height: su(20), mr: 1, borderRadius: 0.5, overflow: 'hidden', flexShrink: 0 }}>
                  <MaterialSwatch id={m.id} />
                </Box>
                {m.name}
              </MenuItem>
            )),
          ])}
        </Menu>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
          {[...pal.ground, ...pal.water].slice(0, 12).map((c, i) => (
            <Tooltip key={`${c}-${i}`} title={`${c} (flat colour)`}>
              <Box
                component="button"
                type="button"
                aria-label={`Use colour ${c}`}
                onClick={() => set({ colour: numOf(c), material: -1 })}
                sx={{ width: su(20), height: su(20), borderRadius: 0.5, p: 0, cursor: 'pointer', bgcolor: c, border: '2px solid', borderColor: !material && numOf(c) === val('colour') ? 'primary.main' : 'divider' }}
              />
            </Tooltip>
          ))}
        </Stack>
      </ToolField>
      <ToolField id="opacity">
        <SliderRow label="Opacity" value={val('opacity')} min={0.05} max={1} step={0.05} onPreview={(v) => preview({ opacity: v })} onCommit={() => commit(['opacity'])} hint="Fill opacity" />
      </ToolField>
      {material && (
        <ToolField id="materialScale">
          <SliderRow label="Material scale" value={val('materialScale')} min={0.1} max={4} step={0.05} onPreview={(v) => preview({ materialScale: v })} onCommit={() => commit(['materialScale'])} hint="Multiplies the material's repeat size" />
        </ToolField>
      )}

      {/* The border switch and the fields it reveals are one field: turning it on must show them. */}
      <ToolField id="border">
        <Tooltip title="A border strip along the outline (any path style)" placement="left">
          <FormControlLabel sx={{ mt: 0.5 }} control={<Switch size="small" checked={border} onChange={(_, on) => set({ border: on ? 1 : 0 })} data-testid="shape-border" />} label={<Typography variant="caption">Border</Typography>} />
        </Tooltip>
        {border && (
          <Box>
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
              <Select size="small" value={Math.round(val('borderStyle'))} onChange={(e) => set({ borderStyle: Number(e.target.value) })} sx={{ flex: 1, fontSize: 'caption.fontSize' }} inputProps={{ 'aria-label': 'Border style' }} data-testid="shape-border-style">
                {PATH_STYLES.map((st, i) => (
                  <MenuItem key={st} value={i} dense>
                    {PATH_STYLE_INFO[st].label}
                  </MenuItem>
                ))}
              </Select>
              <Tooltip title="Border colour">
                <Box
                  component="input"
                  type="color"
                  aria-label="Border colour"
                  value={hexOf(val('borderColour'))}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => preview({ borderColour: numOf(e.target.value) })}
                  onBlur={() => commit(['borderColour'])}
                  sx={{ width: su(32), height: su(26), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
                />
              </Tooltip>
            </Stack>
            <SliderRow label="Border width" value={val('borderWidth')} min={1} max={editor.doc.mode === 'battlemap' ? 140 : 40} step={1} onPreview={(v) => preview({ borderWidth: v })} onCommit={() => commit(['borderWidth'])} hint="Image px" fmt={(v) => `${v}px`} />
          </Box>
        )}
      </ToolField>

      {!sel && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
          {`${MODE_HINT[mode]}. Click a shape to select it (Ctrl draws over one). Alt: no snapping.`}
        </Typography>
      )}
    </Box>
  );
}

function SliderRow({ label, value, min, max, step, onPreview, onCommit, hint, fmt }: { label: string; value: number; min: number; max: number; step: number; onPreview: (v: number) => void; onCommit: () => void; hint: string; fmt?: (v: number) => string }) {
  return (
    <Tooltip title={hint} placement="left">
      <Box sx={{ mt: 0.5 }}>
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption">{label}</Typography>
          <Typography variant="caption" color="text.secondary">
            {fmt ? fmt(value) : value.toFixed(2)}
          </Typography>
        </Stack>
        <Slider size="small" aria-label={label} min={min} max={max} step={step} value={value} onChange={(_, v) => onPreview(v as number)} onChangeCommitted={onCommit} />
      </Box>
    </Tooltip>
  );
}
