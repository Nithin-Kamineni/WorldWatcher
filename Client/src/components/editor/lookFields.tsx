import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import {
  LOOK_FIELDS,
  parseColour,
  setLook,
  setLookPreview,
  toHex,
  type LookKey,
  type LookOverrides,
  type LookSettings,
} from '../../editor/core/theme';
import type { Editor } from '../../editor/core/Editor';
import { su } from '../../theme/uiScale';

/** The look fields themselves (Plan/03 §4 / §11), split out of the old `EditorLookPanel` when
 * Plan/11 UI2 merged Look and Grid into `StylePanel`. Nothing here knows about the panel's
 * layout, so the Style tab's accordions and the grid section can share them.
 *
 * Two rules hold for every control in this file:
 * - **one undo step per change** - a commit is a single `setLook` (`editor.patch` on themeId /
 *   themeOverrides), never one per pointer move;
 * - **preview while dragging** - sliders and colour inputs stay uncontrolled and push live values
 *   through `setLookPreview` (the scene reads the preview per frame); `onChangeCommitted` /
 *   the native `change` event is what writes history. A caller must clear the preview when it
 *   unmounts (`useEffect(() => () => setLookPreview(editor, null), [editor])`). */

/** A preview while dragging, one commit on release. */
function preview(editor: Editor, k: LookKey, v: unknown): void {
  setLookPreview(editor, { [k]: v } as LookOverrides);
}
function commit(editor: Editor, k: LookKey, v: unknown): void {
  void setLook(editor, { [k]: v } as LookOverrides).finally(() => setLookPreview(editor, null));
}

export function NumberField({ editor, k, look, unit }: { editor: Editor; k: LookKey; look: LookSettings; unit?: string }) {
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

export function EnumField({ editor, k, look, options, testId }: { editor: Editor; k: LookKey; look: LookSettings; options: Array<[string, string]>; testId?: string }) {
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
export function ColourField({ editor, k, look }: { editor: Editor; k: LookKey; look: LookSettings }) {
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

export function GradeStops({ editor, look }: { editor: Editor; look: LookSettings }) {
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
