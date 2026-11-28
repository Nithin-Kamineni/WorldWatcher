import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import ListItem from '@mui/material/ListItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import SpeedIcon from '@mui/icons-material/Speed';
import { PROFILE_ORDER, PROFILES, formatBytes, type ProfileId } from '../../engine/hardware';
import { useHardwareDetection } from '../../hooks/useHardwareDetection';
import { useEditorUiStore, useEffectiveHardware } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';

/** Settings > Performance (Plan/06 §4): the profile in force, Force WebGL2, the performance
 * HUD, the graphics-card consent, and "run the benchmark again". Rendered on both Settings
 * pages, like UI scale - it describes this PC, not a world or a campaign. */
export function PerformanceSettingItem() {
  const facts = useEditorUiStore((s) => s.facts);
  const recommended = useEditorUiStore((s) => s.recommended);
  const profileOverride = useEditorUiStore((s) => s.profileOverride);
  const forceWebGL2 = useEditorUiStore((s) => s.forceWebGL2);
  const showHud = useEditorUiStore((s) => s.showHud);
  const setProfileOverride = useEditorUiStore((s) => s.setProfileOverride);
  const setForceWebGL2 = useEditorUiStore((s) => s.setForceWebGL2);
  const setShowHud = useEditorUiStore((s) => s.setShowHud);
  const resetConsent = useEditorUiStore((s) => s.resetConsent);
  const effective = useEffectiveHardware();
  const { running, run } = useHardwareDetection(false);

  const basic = effective.consent === 'basic';
  const current = profileOverride ?? recommended ?? 'balanced';
  const p = effective.profile;
  const secondary = [
    facts ? `${facts.gpuName ?? 'Unknown graphics'} (${facts.webgpu ? 'WebGPU' : facts.webgl2 ? 'WebGL2' : 'no GPU path'})` : 'Not checked yet',
    effective.consent === null ? 'graphics card not asked yet' : basic ? 'basic mode (graphics card declined)' : 'graphics card allowed',
    `GPU cache ${formatBytes(p.gpuCacheBytes)}, undo ${formatBytes(p.undoRamBytes)} RAM / ${formatBytes(p.undoDiskBytes)} disk`,
  ].join(' · ');

  return (
    <ListItem sx={{ flexWrap: 'wrap', rowGap: 1 }} data-testid="performance-setting">
      <ListItemIcon sx={{ minWidth: su(36) }}>
        <SpeedIcon fontSize="small" />
      </ListItemIcon>
      <ListItemText primary="Performance (map editor & play map)" secondary={secondary} sx={{ minWidth: '18em' }} />
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          value={basic ? 'low' : current}
          disabled={basic}
          onChange={(_, next: ProfileId | null) => next && setProfileOverride(next === recommended ? null : next)}
          aria-label="Performance profile"
        >
          {PROFILE_ORDER.map((id) => (
            <ToggleButton key={id} value={id} sx={{ px: 1.25 }}>
              {PROFILES[id].label}
              {id === recommended ? ' ★' : ''}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            Force WebGL2
          </Typography>
          <Switch size="small" checked={forceWebGL2} onChange={(e) => setForceWebGL2(e.target.checked)} slotProps={{ input: { 'aria-label': 'Force WebGL2' } }} />
        </Stack>
        <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            HUD
          </Typography>
          <Switch size="small" checked={showHud} onChange={(e) => setShowHud(e.target.checked)} slotProps={{ input: { 'aria-label': 'Show the performance HUD' } }} />
        </Stack>
        <Button size="small" onClick={() => void run()} disabled={running} startIcon={running ? <CircularProgress size="1em" /> : undefined}>
          {running ? 'Benchmarking…' : 'Run benchmark again'}
        </Button>
        {effective.consent !== null && (
          <Button size="small" onClick={resetConsent}>
            Ask about the graphics card again
          </Button>
        )}
      </Stack>
    </ListItem>
  );
}
