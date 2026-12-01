import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import PaletteIcon from '@mui/icons-material/Palette';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import {
  BUILTIN_THEMES,
  COAST_STYLES,
  COAST_STYLE_LABELS,
  DEPTH_STYLES,
  DEPTH_STYLE_LABELS,
  GROUND_TEXTURES,
  WATER_TEXTURES,
  effectiveThemeId,
  resetLook,
  resolveLook,
  setLook,
  setLookPreview,
  setTheme,
  themeSwatches,
  type LookSettings,
} from '../../editor/core/theme';
import type { Editor } from '../../editor/core/Editor';
import type { GridSpec } from '../../editor/core/document/types';
import { setGrid, setGridPreview, type GridPatch } from '../../editor/core/overlay/gridActions';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { ThemeManagerDialog } from './ThemeManagerDialog';
import { ColourField, EnumField, GradeStops, NativeColour, NumberField } from './lookFields';

/** The inspector's **Style** tab (Plan/11 UI2 §3.4, wireframe W6): the map's whole look in one
 * place - the 9 theme tiles, then accordions for Coast, Water & depth, Land, Freshwater, Finish
 * and Grid. It replaces the old always-stacked `EditorLookPanel` and `EditorGridPanel`; the aside,
 * the tab row and the scroll container are `EditorInspector`'s, so this is a plain scrolling box.
 *
 * **One section is open at a time**, remembered in `useEditorUiStore.styleSection` (persist v3;
 * `null` = all closed, which is also what a fresh or legacy record gives). The view cluster's `#`
 * right-click asks for Grid - the inspector handles that request and sets the section, so nothing
 * here subscribes to `gridPanelRequest`. A closed section is unmounted, so its sliders cost
 * nothing.
 *
 * Two rules hold for every control, look or grid (they are why this panel is cheap during a drag):
 * - **one undo step per change** - a commit is a single `setLook` / `setGrid` on the document,
 *   never one per pointer move;
 * - **preview while dragging** - sliders and colour inputs stay uncontrolled (`key={value}` +
 *   `defaultValue`) and push live values through `setLookPreview` / `setGridPreview`, which the
 *   scene reads per frame; `onChangeCommitted` is the one write to history. Both previews are
 *   cleared when the tab unmounts. Do not turn any of them into controlled React state. */
/** What the Depth bands switch turns on to the first time (a visible shelf without washing the
 * water texture out). */
const DEPTH_DEFAULT_STRENGTH = 0.45;

export function StylePanel() {
  const editor = useEditor();
  const themeId = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.themeId);
  const overrides = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.themeOverrides);
  const grid = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.canvas.grid);
  const mode = editor.doc.mode;
  const section = useEditorUiStore((s) => s.styleSection);
  const setSection = useEditorUiStore((s) => s.setStyleSection);
  const [managerOpen, setManagerOpen] = useState(false);
  const look = resolveLook(themeId, overrides, mode);
  const active = effectiveThemeId(themeId, mode);
  const activeName = BUILTIN_THEMES.find((t) => t.id === active)?.name ?? 'No theme';
  const atlas = mode === 'atlas';

  useEffect(() => () => setLookPreview(editor, null), [editor]);
  useEffect(() => () => setGridPreview(editor, null), [editor]);

  const toggle = (id: string) => setSection(section === id ? null : id);
  const sectionProps = (id: string) => ({ id, open: section === id, onToggle: () => toggle(id) });

  return (
    <Box data-testid="style-panel" sx={{ p: 1.5 }}>
      <Typography variant="overline" color="text.secondary">
        Theme
      </Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 0.75, mb: 1 }} role="radiogroup" aria-label="Theme">
        {BUILTIN_THEMES.map((t) => (
          <Tooltip key={t.id} title={`${t.name}: ${COAST_STYLE_LABELS[resolveLook(t.id, {}).coastStyle].toLowerCase()} coast`}>
            <ButtonBase
              role="radio"
              aria-checked={t.id === active}
              data-testid={`theme-${t.id}`}
              onClick={() => void setTheme(editor, t.id)}
              sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', borderRadius: 1, border: 2, borderColor: t.id === active ? 'primary.main' : 'divider', overflow: 'hidden' }}
            >
              <Box sx={{ display: 'flex', height: su(22) }}>
                {themeSwatches(t).map((c, i) => (
                  <Box key={i} sx={{ flex: 1, bgcolor: c }} />
                ))}
              </Box>
              <Typography variant="caption" noWrap sx={{ px: 0.5, textAlign: 'center' }}>
                {t.name}
              </Typography>
            </ButtonBase>
          </Tooltip>
        ))}
      </Box>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}>
        <Button size="small" startIcon={<PaletteIcon fontSize="small" />} onClick={() => setManagerOpen(true)} data-testid="theme-manager-open">
          Theme manager…
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button size="small" startIcon={<RestartAltIcon fontSize="small" />} disabled={!Object.keys(overrides ?? {}).length} onClick={() => void resetLook(editor)}>
          Reset to {activeName}
        </Button>
      </Stack>
      <ThemeManagerDialog open={managerOpen} onClose={() => setManagerOpen(false)} onNotice={(m, sev) => editor.notify(m, sev === 'error' ? 'error' : sev === 'warning' ? 'warning' : 'info')} />

      {atlas && (
        <StyleSection {...sectionProps('coast')} title="Coast">
          <EnumField editor={editor} k="coastStyle" look={look} options={COAST_STYLES.map((s) => [s, COAST_STYLE_LABELS[s]])} testId="look-coast-style" />
          <NumberField editor={editor} k="coastFxDistance" look={look} />
          <ColourField editor={editor} k="coastColour" look={look} />
          <NumberField editor={editor} k="glow" look={look} />
          <ColourField editor={editor} k="glowColour" look={look} />
          <NumberField editor={editor} k="outlineWidth" look={look} unit="px" />
          <ColourField editor={editor} k="outlineColour" look={look} />
          <NumberField editor={editor} k="outlineBlend" look={look} />
        </StyleSection>
      )}
      {atlas && (
        <StyleSection
          {...sectionProps('water')}
          title="Water & depth"
          action={
            <Tooltip title="Randomise the water texture">
              <IconButton size="small" aria-label="Randomise water" onClick={() => void setLook(editor, { waterSeed: 1 + Math.floor(Math.random() * 9998) }, 'Randomise water')}>
                <CasinoIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          }
        >
          <EnumField editor={editor} k="waterTexture" look={look} options={WATER_TEXTURES.map((t) => [t, t === 'none' ? 'Flat colour' : t])} />
          <NumberField editor={editor} k="waterHue" look={look} />
          <NumberField editor={editor} k="waterSaturation" look={look} />
          <NumberField editor={editor} k="waterValue" look={look} />
          <NumberField editor={editor} k="waterStain" look={look} />
          <DepthBandsSection editor={editor} look={look} />
        </StyleSection>
      )}
      {atlas && (
        <StyleSection {...sectionProps('land')} title="Land">
          <EnumField editor={editor} k="groundTexture" look={look} options={GROUND_TEXTURES.map((t) => [t, t === 'none' ? 'Flat colour' : t])} />
          <ColourField editor={editor} k="groundColour" look={look} />
          <NumberField editor={editor} k="textureScale" look={look} unit="×" />
        </StyleSection>
      )}
      {atlas && (
        <StyleSection {...sectionProps('freshwater')} title="Freshwater">
          <ColourField editor={editor} k="freshwaterColour" look={look} />
          <ColourField editor={editor} k="freshwaterOutlineColour" look={look} />
          <NumberField editor={editor} k="freshwaterOutlineWidth" look={look} unit="px" />
          <NumberField editor={editor} k="freshwaterGlow" look={look} />
        </StyleSection>
      )}
      <StyleSection {...sectionProps('finish')} title="Finish">
        <NumberField editor={editor} k="vignette" look={look} />
        <NumberField editor={editor} k="gradeAmount" look={look} />
        <GradeStops editor={editor} look={look} />
        <NumberField editor={editor} k="paper" look={look} />
      </StyleSection>
      <StyleSection {...sectionProps('grid')} title="Grid" hint={gridHint(grid)}>
        <GridFields editor={editor} grid={grid} battlemap={mode === 'battlemap'} />
      </StyleSection>
    </Box>
  );
}

/** Sea depth bands (AU5, Plan/11 §3.4 and W6). The bands are stepped off the SAME signed coast
 * distance field the coast FX read, so v1 stores no new raster - `editor/core/theme/depthBands.ts`
 * is the reference the terrain shader mirrors.
 *
 * `depthBands` is the strength, and 0 is off: the switch flips it between 0 and the value it had
 * (or the default), which is why the rest of the controls only appear once it is on. Painting
 * depth by hand is a later data change, so that row is present but disabled rather than missing -
 * the AU rule is that nothing is silently absent. */
function DepthBandsSection({ editor, look }: { editor: Editor; look: LookSettings }) {
  const on = look.depthBands > 0;
  const last = useRef(look.depthBands || DEPTH_DEFAULT_STRENGTH);
  if (on) last.current = look.depthBands;
  return (
    <Box sx={{ mt: 0.5, pt: 0.5, borderTop: 1, borderColor: 'editor.chromeBorder' }}>
      <FormControlLabel
        control={
          <Switch
            size="small"
            checked={on}
            data-testid="look-depth-toggle"
            onChange={(_, v) => void setLook(editor, { depthBands: v ? last.current : 0 }, v ? 'Depth bands on' : 'Depth bands off')}
          />
        }
        label={<Typography variant="caption">Depth bands</Typography>}
      />
      {on && (
        <Stack spacing={0.5}>
          <NumberField editor={editor} k="depthBands" look={look} />
          <NumberField editor={editor} k="depthCount" look={look} />
          <NumberField editor={editor} k="depthSpacing" look={look} unit=" px" />
          <EnumField editor={editor} k="depthStyle" look={look} options={DEPTH_STYLES.map((d) => [d, DEPTH_STYLE_LABELS[d]])} testId="look-depth-style" />
          <ColourField editor={editor} k="depthShallow" look={look} />
          <ColourField editor={editor} k="depthDeep" look={look} />
          <Typography variant="caption" color="text.secondary">
            Measured from the coast; the sea beyond {look.depthCount * look.depthSpacing} px is all the deep colour.
          </Typography>
          <Tooltip title="Painting where the sea is deep needs a depth layer - a later step (checklist AU5).">
            <FormControlLabel
              disabled
              control={<Switch size="small" checked={false} data-testid="look-depth-painted" />}
              label={<Typography variant="caption">Follow painted depth (later)</Typography>}
            />
          </Tooltip>
        </Stack>
      )}
    </Box>
  );
}

/** One accordion. The header is a button plus an optional action *beside* it (a button inside a
 * button is invalid), and a closed section renders nothing at all. */
function StyleSection({ id, title, hint, open, onToggle, action, children }: { id: string; title: string; hint?: string; open: boolean; onToggle: () => void; action?: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ borderTop: 1, borderColor: 'editor.chromeBorder' }}>
      <Stack direction="row" sx={{ alignItems: 'center' }}>
        <ButtonBase data-testid={`style-section-${id}`} aria-expanded={open} onClick={onToggle} sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start', gap: 0.5, minHeight: su(34), px: 0.5, borderRadius: 1 }}>
          {open ? <ExpandMoreIcon fontSize="small" color="action" /> : <ChevronRightIcon fontSize="small" color="action" />}
          <Typography variant="subtitle2" noWrap sx={{ flex: '0 1 auto' }}>
            {title}
          </Typography>
          {hint && (
            <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 1, textAlign: 'right' }}>
              {hint}
            </Typography>
          )}
        </ButtonBase>
        {action}
      </Stack>
      {open && (
        // pt: a select's floating label sits ABOVE its box, and with no top padding it printed
        // over the section header.
        <Stack spacing={0.5} sx={{ px: 0.5, pt: 1, pb: 1 }}>
          {children}
        </Stack>
      )}
    </Box>
  );
}

// --- Grid (Plan/03 §8, WD's grid panel) ----------------------------------------------------

type GridType = 'none' | 'square' | 'flat' | 'pointed';

const TYPES: Array<[GridType, string]> = [
  ['none', 'None'],
  ['square', 'Square'],
  ['flat', 'Flat hex'],
  ['pointed', 'Pointed hex'],
];

function typeOf(g: GridSpec): GridType {
  return g.kind === 'hex' ? g.hexOrientation : g.kind;
}

function patchForType(t: GridType): GridPatch {
  if (t === 'none') return { kind: 'none' };
  if (t === 'square') return { kind: 'square', visible: true };
  return { kind: 'hex', hexOrientation: t, visible: true };
}

function gridHint(g: GridSpec): string {
  const label = TYPES.find(([k]) => k === typeOf(g))![1];
  return g.kind !== 'none' && !g.visible ? `${label} (hidden)` : label;
}

/** A preview while dragging, one undo step on release (like the look fields). */
function previewGrid(editor: Editor, p: GridPatch): void {
  setGridPreview(editor, p);
}
function commitGrid(editor: Editor, p: GridPatch): void {
  void setGrid(editor, p).finally(() => setGridPreview(editor, null));
}

/** Type (none / square / flat hex / pointed hex), size, line width, colour, opacity, offset,
 * above or below the objects, and whether exports include it. `doc.canvas.grid` is document
 * content, so each change is ONE undo step. `#` shows / hides the grid (the view cluster). */
function GridFields({ editor, grid, battlemap }: { editor: Editor; grid: GridSpec; battlemap: boolean }) {
  const t = typeOf(grid);
  const has = grid.kind !== 'none';
  return (
    <>
      <TextField
        select
        fullWidth
        size="small"
        label="Type"
        value={t}
        onChange={(e) => commitGrid(editor, patchForType(e.target.value as GridType))}
        slotProps={{ htmlInput: { 'data-testid': 'grid-type' } }}
        sx={{ my: 0.5 }}
      >
        {TYPES.map(([k, label]) => (
          <MenuItem key={k} value={k} data-testid={`grid-type-${k}`}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      {has && (
        <Stack spacing={0.25}>
          {/* Plan/11 §3.4 note 5 / T8: the grid's VISIBILITY has one home, the view cluster's `#`
              (and the View menu by name). This section is what the grid looks like. */}
          <GridSlider editor={editor} k="pxPerSquare" label={grid.kind === 'hex' ? 'Size (flat to flat)' : 'Size'} value={grid.pxPerSquare} min={8} max={1024} step={1} unit="px" testId="grid-size" />
          {battlemap && <GridSlider editor={editor} k="feetPerSquare" label="Feet per cell" value={grid.feetPerSquare} min={1} max={100} step={0.5} unit=" ft" />}
          <GridSlider editor={editor} k="lineWidth" label="Line width" value={grid.lineWidth} min={0.25} max={32} step={0.25} unit="px" />
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', py: 0.5 }}>
            <NativeColour value={grid.colour} label="Grid colour" onPreview={(c) => previewGrid(editor, { colour: c })} onCommit={(c) => commitGrid(editor, { colour: c })} />
            <Typography variant="caption" color="text.secondary">
              Colour
            </Typography>
          </Stack>
          <GridSlider editor={editor} k="opacity" label="Opacity" value={grid.opacity} min={0} max={1} step={0.01} />
          <GridSlider editor={editor} k="offsetX" label="Offset X" value={grid.offsetX} min={-grid.pxPerSquare} max={grid.pxPerSquare} step={1} unit="px" />
          <GridSlider editor={editor} k="offsetY" label="Offset Y" value={grid.offsetY} min={-grid.pxPerSquare} max={grid.pxPerSquare} step={1} unit="px" />
          <FormControlLabel
            control={<Switch size="small" checked={grid.aboveObjects} onChange={(e) => commitGrid(editor, { aboveObjects: e.target.checked })} slotProps={{ input: { 'aria-label': 'Grid above objects' } }} />}
            label={<Typography variant="caption">Above objects</Typography>}
          />
          <FormControlLabel
            control={<Switch size="small" checked={grid.exported} onChange={(e) => commitGrid(editor, { exported: e.target.checked })} slotProps={{ input: { 'aria-label': 'Include grid in exports' } }} />}
            label={<Typography variant="caption">Include in exports</Typography>}
          />
        </Stack>
      )}
    </>
  );
}

function GridSlider({ editor, k, label, value, min, max, step, unit, testId }: { editor: Editor; k: keyof GridSpec; label: string; value: number; min: number; max: number; step: number; unit?: string; testId?: string }) {
  const fmt = (v: number) => `${step >= 1 ? Math.round(v) : v.toFixed(2)}${unit ?? ''}`;
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {fmt(value)}
        </Typography>
      </Stack>
      <Slider
        // Uncontrolled while dragging (no React writes per move); re-keyed when the doc changes.
        key={value}
        size="small"
        aria-label={label}
        data-testid={testId}
        min={min}
        max={Math.max(max, value)}
        step={step}
        defaultValue={value}
        valueLabelDisplay="auto"
        valueLabelFormat={fmt}
        onChange={(_, v) => previewGrid(editor, { [k]: v as number })}
        onChangeCommitted={(_, v) => commitGrid(editor, { [k]: v as number })}
      />
    </Box>
  );
}
