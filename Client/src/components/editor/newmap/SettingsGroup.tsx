/** One settings group of the New map screen (Plan 12 S1): a header that shows the group's current
 * values in one line while it is closed, and its controls when open. The screen keeps exactly one
 * open; anything past the essentials goes under "More ▸" (Plan/11's essentials-first rule). */
import { useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Collapse from '@mui/material/Collapse';
import IconButton from '@mui/material/IconButton';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import RemoveIcon from '@mui/icons-material/Remove';
import { su } from '../../../theme/uiScale';

export function SettingsGroup({ id, title, summary, open, onToggle, children, more, testId }: { id: string; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode; more?: ReactNode; /** The header's test id (default `new-map-group-<id>`). */ testId?: string }) {
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <ButtonBase
        onClick={onToggle}
        aria-expanded={open}
        data-testid={testId ?? `new-map-group-${id}`}
        sx={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 2,
          py: `${su(10)}px`,
          textAlign: 'left',
          '&:hover': { bgcolor: 'action.hover' },
        }}
      >
        <Typography variant="subtitle2" sx={{ flexShrink: 0, fontWeight: 600 }}>
          {title}
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          noWrap
          sx={{
            flex: 1,
            minWidth: 0,
            textAlign: 'right',
            opacity: open ? 0 : 1,
            transition: 'opacity 120ms',
          }}
        >
          {summary}
        </Typography>
        <ExpandMoreIcon
          fontSize="small"
          sx={{
            color: 'text.secondary',
            transform: open ? 'rotate(180deg)' : 'none',
            transition: 'transform 150ms',
          }}
        />
      </ButtonBase>
      <Collapse in={open} unmountOnExit>
        <Stack spacing={1.5} sx={{ px: 2, pb: 2, pt: 0.5 }}>
          {children}
          {more && (
            <>
              <ButtonBase
                onClick={() => setMoreOpen((v) => !v)}
                sx={{
                  alignSelf: 'flex-start',
                  borderRadius: 1,
                  px: 0.5,
                  color: 'text.secondary',
                  typography: 'caption',
                }}
                data-testid={`new-map-more-${id}`}
              >
                {moreOpen ? 'Less ▾' : 'More ▸'}
              </ButtonBase>
              {moreOpen && more}
            </>
          )}
        </Stack>
      </Collapse>
    </Box>
  );
}

/** A labelled slider with its value on the right ("Land vs sea   34% land"); `ends` names the two
 * ends under the track ("All similar ... One giant"). */
export function SliderRow({
  label,
  value,
  display,
  min,
  max,
  step = 1,
  onChange,
  testId,
  marks,
  ends,
  disabled = false,
  hint,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  testId?: string;
  marks?: Array<{ value: number; label: string }>;
  ends?: [string, string];
  disabled?: boolean;
  /** Replaces `display` while disabled - says why the slider does nothing. */
  hint?: string;
}) {
  return (
    <Box sx={{ opacity: disabled ? 0.55 : 1 }}>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="body2" color="text.secondary" data-testid={testId ? `${testId}-value` : undefined}>
          {disabled && hint ? hint : display}
        </Typography>
      </Stack>
      <Slider
        size="small"
        value={value}
        min={min}
        max={max}
        step={step}
        marks={marks}
        disabled={disabled}
        onChange={(_, v) => onChange(v as number)}
        slotProps={{
          input: {
            'aria-label': label,
            ...(testId ? { 'data-testid': testId } : {}),
          } as Record<string, unknown>,
        }}
        sx={{
          mt: -0.5,
          mb: marks ? 1 : ends ? -1 : -0.5,
          '& .MuiSlider-markLabel': {
            fontSize: '0.7rem',
            color: 'text.secondary',
          },
        }}
      />
      {ends && (
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
            {ends[0]}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
            {ends[1]}
          </Typography>
        </Stack>
      )}
    </Box>
  );
}

/** A labelled two-thumb slider (low, high) - SliderRow's look for a span ("Latitudes  62° N – 22° N"). */
export function RangeRow({
  label,
  value,
  display,
  min,
  max,
  step = 1,
  minDistance = 1,
  onChange,
  testId,
  ends,
}: {
  label: string;
  value: [number, number];
  display: string;
  min: number;
  max: number;
  step?: number;
  minDistance?: number;
  onChange: (v: [number, number]) => void;
  testId: string;
  ends?: [string, string];
}) {
  return (
    <Box>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="body2" color="text.secondary" data-testid={`${testId}-value`}>
          {display}
        </Typography>
      </Stack>
      <Slider
        size="small"
        value={value}
        min={min}
        max={max}
        step={step}
        disableSwap
        data-testid={testId}
        getAriaLabel={(i) => (i === 0 ? `${label}: low end` : `${label}: high end`)}
        onChange={(_, v, thumb) => {
          const [a, b] = v as number[];
          // keep the two ends apart, moving only the thumb being dragged
          if (b - a < minDistance) onChange(thumb === 0 ? [Math.min(a, max - minDistance), Math.min(a, max - minDistance) + minDistance] : [Math.max(b, min + minDistance) - minDistance, Math.max(b, min + minDistance)]);
          else onChange([a, b]);
        }}
        sx={{ mt: -0.5, mb: ends ? -1 : -0.5 }}
      />
      {ends && (
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
            {ends[0]}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
            {ends[1]}
          </Typography>
        </Stack>
      )}
    </Box>
  );
}

/** A labelled − n + stepper ("Continents   − 4 +"). Arrow keys on the value step it too. */
export function StepperRow({ label, value, min, max, onChange, testId, unit }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; testId: string; unit?: (v: number) => string }) {
  const set = (v: number) => onChange(Math.max(min, Math.min(max, v)));
  const btn = {
    width: su(28),
    height: su(28),
    border: 1,
    borderColor: 'divider',
    borderRadius: 1,
  } as const;
  return (
    <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="body2">{label}</Typography>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
        <IconButton size="small" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => set(value - 1)} data-testid={`${testId}-dec`} sx={btn}>
          <RemoveIcon sx={{ fontSize: su(16) }} />
        </IconButton>
        <Box
          role="spinbutton"
          tabIndex={0}
          aria-label={label}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(value + 1);
            else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(value - 1);
            else if (e.key === 'Home') set(min);
            else if (e.key === 'End') set(max);
            else return;
            e.preventDefault();
          }}
          data-testid={`${testId}-value`}
          sx={{
            minWidth: su(unit ? 64 : 28),
            textAlign: 'center',
            typography: 'subtitle2',
            fontVariantNumeric: 'tabular-nums',
            borderRadius: 1,
            outline: 'none',
            '&:focus-visible': { boxShadow: (t) => `0 0 0 2px ${t.palette.primary.main}` },
          }}
        >
          {unit ? unit(value) : value}
        </Box>
        <IconButton size="small" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => set(value + 1)} data-testid={`${testId}-inc`} sx={btn}>
          <AddIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Stack>
    </Stack>
  );
}
