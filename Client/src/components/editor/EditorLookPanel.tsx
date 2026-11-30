import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import PaletteIcon from '@mui/icons-material/Palette';
import { ThemeManagerDialog } from './ThemeManagerDialog';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import {
  BUILTIN_THEMES,
  COAST_STYLES,
  COAST_STYLE_LABELS,
  GROUND_TEXTURES,
  LOOK_FIELDS,
  WATER_TEXTURES,
  effectiveThemeId,
  parseColour,
  resetLook,
  resolveLook,
  setLook,
  setLookPreview,
  setTheme,
  themeSwatches,
  toHex,
  type LookKey,
  type LookOverrides,
  type LookSettings,
} from '../../editor/core/theme';
import type { Editor } from '../../editor/core/Editor';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

/** Right panel: the map's look (Plan/03 §4 coastline FX + water style, §11 themes / grading).
 *
 * Every change is ONE undoable `editor.patch` on themeId / themeOverrides. Sliders and colour
 * pickers preview live through `setLookPreview` (the scene reads it per frame) and commit on
 * release - no React state and no history entry per pointer move (S1). The panel re-renders
 * only when the theme or its overrides change, not on every brush dab. */
export function EditorLookPanel() {
  const editor = useEditor();
  const themeId = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.themeId);
  const overrides = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.themeOverrides);
  const mode = editor.doc.mode;
  const [open, setOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const look = resolveLook(themeId, overrides, mode);
  const active = effectiveThemeId(themeId, mode);
  const activeName = BUILTIN_THEMES.find((t) => t.id === active)?.name ?? 'No theme';
  const atlas = mode === 'atlas';

  useEffect(() => () => setLookPreview(editor, null), [editor]);

  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', minHeight: 0, maxHeight: open ? '60%' : 'none', flex: '0 0 auto' }} data-testid="look-panel">
      <Stack direction="row" sx={{ alignItems: 'center', px: 1.5, py: 0.5 }}>
        <Typography variant="overline" color="text.secondary" sx={{ flex: 1 }}>
          Look · {activeName}
        </Typography>
        <Tooltip title="Themes: apply in parts, save, import / export">
          <IconButton size="small" aria-label="Theme manager" onClick={() => setManagerOpen(true)} data-testid="theme-manager-open">
            <PaletteIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <ThemeManagerDialog open={managerOpen} onClose={() => setManagerOpen(false)} onNotice={(m, sev) => editor.notify(m, sev === 'error' ? 'error' : sev === 'warning' ? 'warning' : 'info')} />
        <IconButton size="small" aria-label={open ? 'Collapse look panel' : 'Expand look panel'} onClick={() => setOpen(!open)} data-testid="look-toggle">
          {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
        </IconButton>
      </Stack>
      {open && (
        <Box sx={{ overflow: 'auto', px: 1.5, pb: 1.5 }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 0.75, mb: 1 }} role="radiogroup" aria-label="Theme">
            {BUILTIN_THEMES.map((t) => (
              <Tooltip key={t.id} title={`${t.name}: ${COAST_STYLE_LABELS[resolveLook(t.id, {}).coastStyle].toLowerCase()} coast`}>
                <ButtonBase
                  role="radio"
                  aria-checked={t.id === active}
                  data-testid={`theme-${t.id}`}
                  onClick={() => void setTheme(editor, t.id)}
                  sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', borderRadius: 1, border: 2, borderColor: t.id === active ? 'primary.main' : 'divider', overflow: 'hidden' }}
                >
                  <Box sx={{ display: 'flex', height: su(18) }}>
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

          {atlas && (
            <Section title="Coastline">
              <EnumField editor={editor} k="coastStyle" look={look} options={COAST_STYLES.map((s) => [s, COAST_STYLE_LABELS[s]])} testId="look-coast-style" />
              <NumberField editor={editor} k="coastFxDistance" look={look} />
              <ColourField editor={editor} k="coastColour" look={look} />
              <NumberField editor={editor} k="glow" look={look} />
              <ColourField editor={editor} k="glowColour" look={look} />
              <NumberField editor={editor} k="outlineWidth" look={look} unit="px" />
              <ColourField editor={editor} k="outlineColour" look={look} />
              <NumberField editor={editor} k="outlineBlend" look={look} />
            </Section>
          )}
          {atlas && (
            <Section
              title="Water style"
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
            </Section>
          )}
          {atlas && (
            <Section title="Freshwater">
              <ColourField editor={editor} k="freshwaterColour" look={look} />
              <ColourField editor={editor} k="freshwaterOutlineColour" look={look} />
              <NumberField editor={editor} k="freshwaterOutlineWidth" look={look} unit="px" />
              <NumberField editor={editor} k="freshwaterGlow" look={look} />
            </Section>
          )}
          {atlas && (
            <Section title="Ground">
              <EnumField editor={editor} k="groundTexture" look={look} options={GROUND_TEXTURES.map((t) => [t, t === 'none' ? 'Flat colour' : t])} />
              <ColourField editor={editor} k="groundColour" look={look} />
              <NumberField editor={editor} k="textureScale" look={look} unit="×" />
            </Section>
          )}
          <Section title="Finish">
            <NumberField editor={editor} k="vignette" look={look} />
            <NumberField editor={editor} k="gradeAmount" look={look} />
            <GradeStops editor={editor} look={look} />
            <NumberField editor={editor} k="paper" look={look} />
          </Section>
          <Button size="small" startIcon={<RestartAltIcon />} disabled={!Object.keys(overrides ?? {}).length} onClick={() => void resetLook(editor)} sx={{ mt: 1 }}>
            Reset to {activeName}
          </Button>
        </Box>
      )}
    </Box>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ mt: 1 }}>
      <Stack direction="row" sx={{ alignItems: 'center', minHeight: su(32) }}>
        <Typography variant="subtitle2" sx={{ flex: 1 }}>
          {title}
        </Typography>
        {action}
      </Stack>
      <Stack spacing={0.5}>{children}</Stack>
    </Box>
  );
}

/** A preview while dragging, one commit on release. */
function preview(editor: Editor, k: LookKey, v: unknown): void {
  setLookPreview(editor, { [k]: v } as LookOverrides);
}
function commit(editor: Editor, k: LookKey, v: unknown): void {
  void setLook(editor, { [k]: v } as LookOverrides).finally(() => setLookPreview(editor, null));
}

function NumberField({ editor, k, look, unit }: { editor: Editor; k: LookKey; look: LookSettings; unit?: string }) {
  const f = LOOK_FIELDS[k];
  if (f.kind !== 'number') return null;
  const value = look[k] as number;
  const fmt = (v: number) => `${f.int ? v : v.toFixed(f.step >= 1 ? 0 : 2)}${unit ?? ''}`;
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {f.label}
      </Typography>
      <Slider
        // Uncontrolled while dragging (no React writes per move); re-keyed when the doc changes.
        key={value}
        size="small"
        aria-label={f.label}
        data-testid={`look-${k}`}
        min={f.min}
        max={f.max}
        step={f.step}
        defaultValue={value}
        valueLabelDisplay="auto"
        valueLabelFormat={fmt}
        onChange={(_, v) => preview(editor, k, v as number)}
        onChangeCommitted={(_, v) => commit(editor, k, v as number)}
      />
    </Box>
  );
}

function EnumField({ editor, k, look, options, testId }: { editor: Editor; k: LookKey; look: LookSettings; options: Array<[string, string]>; testId?: string }) {
  return (
    <TextField
      select
      size="small"
      label={LOOK_FIELDS[k].label}
      value={look[k] as string}
      onChange={(e) => commit(editor, k, e.target.value)}
      slotProps={{ htmlInput: { 'data-testid': testId } }}
      sx={{ my: 0.5 }}
    >
      {options.map(([v, label]) => (
        <MenuItem key={v} value={v}>
          {label}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** Native colour input (live `input` = preview, `change` = commit) + an opacity slider when the
 * setting has alpha. */
function ColourField({ editor, k, look }: { editor: Editor; k: LookKey; look: LookSettings }) {
  const f = LOOK_FIELDS[k];
  const rgba = parseColour(look[k]) ?? [0, 0, 0, 1];
  const alpha = f.kind === 'colour' && f.alpha;
  const hex = (rgb: string, a: number) => (alpha ? `${rgb}${toHex([0, 0, 0, a], true).slice(7)}` : rgb);
  const rgb = toHex(rgba);
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <NativeColour value={rgb} label={f.label} onPreview={(c) => preview(editor, k, hex(c, rgba[3]))} onCommit={(c) => commit(editor, k, hex(c, rgba[3]))} />
      <Typography variant="caption" color="text.secondary" sx={{ flex: alpha ? '0 0 auto' : 1 }}>
        {f.label}
      </Typography>
      {alpha && (
        <Slider
          key={rgba[3]}
          size="small"
          aria-label={`${f.label} opacity`}
          min={0}
          max={1}
          step={0.01}
          defaultValue={rgba[3]}
          onChange={(_, v) => preview(editor, k, hex(rgb, v as number))}
          onChangeCommitted={(_, v) => commit(editor, k, hex(rgb, v as number))}
        />
      )}
    </Stack>
  );
}

export function NativeColour({ value, label, onPreview, onCommit }: { value: string; label: string; onPreview: (hex: string) => void; onCommit: (hex: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const cbs = useRef({ onPreview, onCommit });
  useEffect(() => {
    cbs.current = { onPreview, onCommit };
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.value = value;
    const onInput = () => cbs.current.onPreview(el.value);
    const onChange = () => cbs.current.onCommit(el.value);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => {
      el.removeEventListener('input', onInput);
      el.removeEventListener('change', onChange);
    };
  }, [value]);
  return (
    <Box
      component="input"
      ref={ref}
      type="color"
      aria-label={label}
      defaultValue={value}
      sx={{ width: su(36), height: su(24), p: 0, border: 1, borderColor: 'divider', borderRadius: 0.5, bgcolor: 'transparent', cursor: 'pointer', flex: '0 0 auto' }}
    />
  );
}

function GradeStops({ editor, look }: { editor: Editor; look: LookSettings }) {
  const stops = look.gradeStops;
  const set = (i: number, c: string, final: boolean) => {
    const next = stops.map((s, j) => (j === i ? c : s));
    if (final) commit(editor, 'gradeStops', next);
    else preview(editor, 'gradeStops', next);
  };
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {LOOK_FIELDS.gradeStops.label}
      </Typography>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
        <Box sx={{ flex: 1, height: su(16), borderRadius: 0.5, background: `linear-gradient(90deg, ${stops.join(', ')})` }} />
        {stops.map((s, i) => (
          <NativeColour key={i} value={s} label={`Grading stop ${i + 1}`} onPreview={(c) => set(i, c, false)} onCommit={(c) => set(i, c, true)} />
        ))}
        {stops.length < 4 && (
          <Button size="small" sx={{ minWidth: 0 }} aria-label="Add a grading stop" onClick={() => commit(editor, 'gradeStops', [...stops.slice(0, -1), mid(stops[stops.length - 2], stops[stops.length - 1]), stops[stops.length - 1]])}>
            +
          </Button>
        )}
        {stops.length > 2 && (
          <Button size="small" sx={{ minWidth: 0 }} aria-label="Remove a grading stop" onClick={() => commit(editor, 'gradeStops', [...stops.slice(0, -2), stops[stops.length - 1]])}>
            −
          </Button>
        )}
      </Stack>
    </Box>
  );
}

function mid(a: string, b: string): string {
  const x = parseColour(a) ?? [0, 0, 0, 1];
  const y = parseColour(b) ?? [1, 1, 1, 1];
  return toHex([(x[0] + y[0]) / 2, (x[1] + y[1]) / 2, (x[2] + y[2]) / 2, 1]);
}
