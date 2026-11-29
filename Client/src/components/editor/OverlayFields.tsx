import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { Editor } from '../../editor/core/Editor';
import { commitOverlayField, overlayFieldValue as overlayValue, previewOverlayField, type CartoKind } from '../../editor/core/overlay/overlayActions';
import { themeTextureUrl } from '../../editor/render/themeTextures';
import { su } from '../../theme/uiScale';

/** Shared fields of the box / Cartography option panels. Each edits the panel's target (the
 * selected item of that kind, or the frame) with a live preview and ONE undo step when let go,
 * or - nothing selected - the template the next item is made from (overlayActions.ts). */

export function OverlaySlider({ editor, kind, field, label, min, max, step, fallback, hint, fmt, scale = 1 }: { editor: Editor; kind: CartoKind; field: string; label: string; min: number; max: number; step: number; fallback: number; hint: string; fmt?: (v: number) => string; scale?: number }) {
  const raw = overlayValue<number>(editor, kind, field, fallback);
  const value = raw / scale;
  return (
    <Tooltip title={hint} placement="left">
      <Box sx={{ mt: 0.5 }}>
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption">{label}</Typography>
          <Typography variant="caption" color="text.secondary">
            {fmt ? fmt(value) : Number.isInteger(step) ? Math.round(value) : value.toFixed(2)}
          </Typography>
        </Stack>
        <Slider
          size="small"
          aria-label={label}
          data-testid={`overlay-${kind}-${field}`}
          min={min}
          max={max}
          step={step}
          value={Math.min(max, Math.max(min, value))}
          onChange={(_, v) => previewOverlayField(editor, kind, { [field]: (v as number) * scale })}
          onChangeCommitted={(_, v) => void commitOverlayField(editor, kind, { [field]: (v as number) * scale })}
        />
      </Box>
    </Tooltip>
  );
}

export function OverlayColour({ editor, kind, field, label, fallback, index }: { editor: Editor; kind: CartoKind; field: string; label: string; fallback: string; index?: number }) {
  const raw = overlayValue<unknown>(editor, kind, field, fallback);
  const list = Array.isArray(raw) ? (raw as string[]) : null;
  const value = index !== undefined ? (list?.[index] ?? fallback) : typeof raw === 'string' ? raw : fallback;
  const patch = (c: string) => {
    if (index === undefined) return { [field]: c };
    const next = [...(list ?? [fallback, fallback, fallback])];
    next[index] = c;
    return { [field]: next };
  };
  const [pending, setPending] = useState<string | null>(null);
  return (
    <Tooltip title={label}>
      <Box
        component="input"
        type="color"
        aria-label={label}
        data-testid={`overlay-${kind}-${field}${index !== undefined ? `-${index}` : ''}`}
        value={pending ?? value}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
          setPending(e.target.value);
          previewOverlayField(editor, kind, patch(e.target.value));
        }}
        onBlur={() => {
          if (pending) void commitOverlayField(editor, kind, patch(pending));
          setPending(null);
        }}
        sx={{ width: su(32), height: su(26), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
      />
    </Tooltip>
  );
}

/** A number / text field committed on Enter or blur (one undo step). */
export function OverlayText({ editor, kind, field, label, fallback, numeric, width = 96 }: { editor: Editor; kind: CartoKind; field: string; label: string; fallback: string | number; numeric?: boolean; width?: number }) {
  const value = overlayValue<string | number>(editor, kind, field, fallback);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const v = numeric ? Number(draft) : draft;
    if (numeric && !(Number.isFinite(v as number) && (v as number) > 0)) return setDraft(String(value));
    if (v !== value) void commitOverlayField(editor, kind, { [field]: v });
  };
  return (
    <TextField
      size="small"
      label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        e.stopPropagation();
      }}
      slotProps={{ htmlInput: { 'data-testid': `overlay-${kind}-${field}`, inputMode: numeric ? 'decimal' : undefined } }}
      sx={{ width: su(width), '& input': { fontSize: 'caption.fontSize' } }}
    />
  );
}

/** A grid of 9-patch style thumbnails (the WD textures themselves, served by the backend). */
export function NinePatchPicker({ names, kindOf, value, onPick, title, testId }: { names: readonly string[]; kindOf: (name: string) => 'boxes' | 'frames'; value: string; onPick: (name: string) => void; title: (name: string) => string; testId: string }) {
  return (
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }} data-testid={testId}>
      {names.map((n) => (
        <Tooltip key={n} title={title(n)}>
          <Box
            component="button"
            type="button"
            aria-label={title(n)}
            aria-pressed={n === value}
            data-testid={`${testId}-${n}`}
            onClick={() => onPick(n)}
            sx={{
              width: su(40),
              height: su(40),
              p: 0,
              cursor: 'pointer',
              borderRadius: 0.5,
              border: '2px solid',
              borderColor: n === value ? 'primary.main' : 'divider',
              bgcolor: 'grey.800',
              backgroundImage: `url("${themeTextureUrl(kindOf(n), n)}")`,
              backgroundSize: 'cover',
            }}
          />
        </Tooltip>
      ))}
    </Stack>
  );
}
