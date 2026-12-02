/** Plan 12 S8: the Magic controls shared by the editor's Map › World › Magic… dialog and the New map
 * screen's Magic group - so the two say the same thing the same way. Built on the New map's row
 * look (SettingsGroup's SliderRow / StepperRow): label left, value right. */
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import { leyAmountLabel, ZONE_LEVEL_WORDS } from '../../../editor/core/worldgen/magic/settings';
import type { MagicSettings } from '../../../editor/core/worldgen/magic/types';
import { su } from '../../../theme/uiScale';
import { SliderRow, StepperRow } from '../newmap/SettingsGroup';

type MagicValues = Omit<MagicSettings, 'seed'>;
type ZoneKey = 'wild' | 'dead' | 'planar';

const ZONES: Array<{ key: ZoneKey; label: string; hint: string }> = [
  { key: 'wild', label: 'Wild', hint: 'Wild magic: spells surge' },
  { key: 'dead', label: 'Dead', hint: 'Dead magic: spells fail' },
  { key: 'planar', label: 'Planar', hint: 'Thin places to other planes' },
];

/** One zone kind as a compact column: caption on top, − Few + below. */
function ZoneStepper({ label, hint, value, onChange, testId }: { label: string; hint: string; value: number; onChange: (v: number) => void; testId: string }) {
  const set = (v: number) => onChange(Math.max(0, Math.min(3, v)));
  const btn = { width: su(24), height: su(24), border: 1, borderColor: 'divider', borderRadius: 1 } as const;
  return (
    <Box data-testid={testId} data-value={value} sx={{ flex: 1, minWidth: 0 }} title={hint}>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ textAlign: 'center', lineHeight: 1.4 }}>
        {label}
      </Typography>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'center', gap: 0.25 }}>
        <IconButton size="small" aria-label={`Fewer ${label.toLowerCase()} zones`} disabled={value <= 0} onClick={() => set(value - 1)} data-testid={`${testId}-dec`} sx={btn}>
          <RemoveIcon sx={{ fontSize: su(14) }} />
        </IconButton>
        <Box
          role="spinbutton"
          tabIndex={0}
          aria-label={`${label} zones`}
          aria-valuenow={value}
          aria-valuetext={ZONE_LEVEL_WORDS[value]}
          aria-valuemin={0}
          aria-valuemax={3}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(value + 1);
            else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(value - 1);
            else if (e.key === 'Home') set(0);
            else if (e.key === 'End') set(3);
            else return;
            e.preventDefault();
          }}
          data-testid={`${testId}-value`}
          sx={{
            minWidth: su(44),
            textAlign: 'center',
            typography: 'body2',
            fontWeight: 600,
            color: value ? 'text.primary' : 'text.disabled',
            borderRadius: 1,
            outline: 'none',
            '&:focus-visible': { boxShadow: (t) => `0 0 0 2px ${t.palette.primary.main}` },
          }}
        >
          {ZONE_LEVEL_WORDS[value] ?? ZONE_LEVEL_WORDS[0]}
        </Box>
        <IconButton size="small" aria-label={`More ${label.toLowerCase()} zones`} disabled={value >= 3} onClick={() => set(value + 1)} data-testid={`${testId}-inc`} sx={btn}>
          <AddIcon sx={{ fontSize: su(14) }} />
        </IconButton>
      </Stack>
    </Box>
  );
}

/** "Zones" - wild / dead / planar, each None · Few · Some · Many, in ONE row. */
export function ZoneLevelsRow({ value, onChange, testIdPrefix }: { value: MagicValues; onChange: (patch: Partial<MagicValues>) => void; testIdPrefix: string }) {
  return (
    <Box>
      <Typography variant="body2">Zones</Typography>
      <Stack direction="row" sx={{ gap: 0.5, mt: 0.25 }}>
        {ZONES.map((z) => (
          <ZoneStepper key={z.key} label={z.label} hint={z.hint} value={value[z.key]} onChange={(v) => onChange({ [z.key]: v })} testId={`${testIdPrefix}-${z.key}`} />
        ))}
      </Stack>
    </Box>
  );
}

/** Ley lines · Zones · Floating islands: the three rows both Magic UIs show at rest. */
export function MagicFields({ value, onChange, testIdPrefix }: { value: MagicValues; onChange: (patch: Partial<MagicValues>) => void; testIdPrefix: string }) {
  return (
    <>
      <SliderRow label="Ley lines" value={value.ley} display={leyAmountLabel(value.ley)} min={0} max={1} step={0.05} ends={['None', 'Dense web']} onChange={(v) => onChange({ ley: v })} testId={`${testIdPrefix}-ley`} />
      <ZoneLevelsRow value={value} onChange={onChange} testIdPrefix={testIdPrefix} />
      <StepperRow label="Floating islands" value={value.islands} min={0} max={8} onChange={(v) => onChange({ islands: v })} testId={`${testIdPrefix}-islands`} />
    </>
  );
}
