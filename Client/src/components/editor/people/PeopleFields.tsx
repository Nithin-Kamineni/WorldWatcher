/** Plan 12 S6: the People controls shared by the editor's "People and kingdoms" dialog and the New
 * map screen's People group - so the two say the same thing the same way. Built on the New map's
 * row look (SettingsGroup's SliderRow / StepperRow): label left, value right. */
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import { PEOPLE_LIMITS } from '../../../editor/core/worldgen/people/settings';
import { su } from '../../../theme/uiScale';

/** Where a stepper starts when Auto is switched off by pressing − or +. */
const MANUAL_START = 5;

/** "Kingdoms   [Auto]  − 5 +": Auto = from the land and the scale; − / + leave Auto. */
export function KingdomsRow({ value, onChange, testId, start = MANUAL_START }: { value: number | null; onChange: (v: number | null) => void; testId: string; start?: number }) {
  const [lo, hi] = PEOPLE_LIMITS.kingdoms;
  const auto = value === null;
  const cur = value ?? start;
  const set = (v: number) => onChange(Math.max(lo, Math.min(hi, v)));
  const btn = { width: su(28), height: su(28), border: 1, borderColor: 'divider', borderRadius: 1 } as const;
  return (
    <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
      <Typography variant="body2">Kingdoms</Typography>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
        <ToggleButton
          size="small"
          value="auto"
          color="primary"
          selected={auto}
          onChange={() => onChange(auto ? start : null)}
          data-testid={`${testId}-auto`}
          aria-label="Automatic kingdom count"
          sx={{ textTransform: 'none', py: 0, px: 1, height: su(28), typography: 'caption', fontWeight: 600 }}
        >
          Auto
        </ToggleButton>
        <IconButton size="small" aria-label="Fewer kingdoms" disabled={!auto && cur <= lo} onClick={() => set(auto ? start - 1 : cur - 1)} data-testid={`${testId}-dec`} sx={btn}>
          <RemoveIcon sx={{ fontSize: su(16) }} />
        </IconButton>
        <Box
          role="spinbutton"
          tabIndex={0}
          aria-label="Kingdoms"
          aria-valuenow={auto ? undefined : cur}
          aria-valuetext={auto ? 'Automatic' : String(cur)}
          aria-valuemin={lo}
          aria-valuemax={hi}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(cur + 1);
            else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(cur - 1);
            else if (e.key === 'Home') set(lo);
            else if (e.key === 'End') set(hi);
            else return;
            e.preventDefault();
          }}
          data-testid={`${testId}-value`}
          data-auto={auto ? 'true' : 'false'}
          sx={{
            minWidth: su(28),
            textAlign: 'center',
            typography: 'subtitle2',
            fontVariantNumeric: 'tabular-nums',
            color: auto ? 'text.disabled' : 'text.primary',
            borderRadius: 1,
            outline: 'none',
            '&:focus-visible': { boxShadow: (t) => `0 0 0 2px ${t.palette.primary.main}` },
          }}
        >
          {auto ? '–' : cur}
        </Box>
        <IconButton size="small" aria-label="More kingdoms" disabled={!auto && cur >= hi} onClick={() => set(auto ? start + 1 : cur + 1)} data-testid={`${testId}-inc`} sx={btn}>
          <AddIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Stack>
    </Stack>
  );
}
