/** One settings group of the New map screen (Plan 12 S1): a header that shows the group's current
 * values in one line while it is closed, and its controls when open. The screen keeps exactly one
 * open; anything past the essentials goes under "More ▸" (Plan/11's essentials-first rule). */
import { useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Collapse from '@mui/material/Collapse';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { su } from '../../../theme/uiScale';

export function SettingsGroup({ id, title, summary, open, onToggle, children, more }: { id: string; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode; more?: ReactNode }) {
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <ButtonBase
        onClick={onToggle}
        aria-expanded={open}
        data-testid={`new-map-group-${id}`}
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

/** A labelled slider with its value on the right ("Land vs sea   34% land"). */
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
}) {
  return (
    <Box>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="body2" color="text.secondary" data-testid={testId ? `${testId}-value` : undefined}>
          {display}
        </Typography>
      </Stack>
      <Slider
        size="small"
        value={value}
        min={min}
        max={max}
        step={step}
        marks={marks}
        onChange={(_, v) => onChange(v as number)}
        slotProps={{
          input: {
            'aria-label': label,
            ...(testId ? { 'data-testid': testId } : {}),
          } as Record<string, unknown>,
        }}
        sx={{
          mt: -0.5,
          mb: marks ? 1 : -0.5,
          '& .MuiSlider-markLabel': {
            fontSize: '0.7rem',
            color: 'text.secondary',
          },
        }}
      />
    </Box>
  );
}
