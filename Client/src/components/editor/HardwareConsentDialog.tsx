import { useState } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { PROFILES, PROFILE_ORDER, formatBytes, type ProfileId } from '../../engine/hardware';
import { useHardwareDetection } from '../../hooks/useHardwareDetection';
import { useEditorUiStore } from '../../store/useEditorUiStore';

/** "Use this PC's graphics card?" - asked once, before the editor or the GPU play map uses the
 * hardware heavily (Plan/04 §2.1, Plan/06 §4). Browsers have no GPU permission prompt, so we
 * ask ourselves. Detection + the 2-second benchmark run while it is open; the suggested profile
 * is preselected and the DM can pick another. */
export function HardwareConsentDialog({ open }: { open: boolean }) {
  const facts = useEditorUiStore((s) => s.facts);
  const bench = useEditorUiStore((s) => s.bench);
  const recommended = useEditorUiStore((s) => s.recommended);
  const reasons = useEditorUiStore((s) => s.recommendedReasons);
  const setConsent = useEditorUiStore((s) => s.setConsent);
  const setProfileOverride = useEditorUiStore((s) => s.setProfileOverride);
  const { running } = useHardwareDetection(open);
  const [picked, setPicked] = useState<ProfileId | null>(null);
  const [remember, setRemember] = useState(true);
  const profile = picked ?? recommended ?? 'balanced';

  const detected = facts
    ? [
        facts.gpuName ?? 'Unknown graphics',
        facts.webgpu ? 'WebGPU' : facts.webgl2 ? 'WebGL2' : 'no GPU path',
        facts.cpuThreads ? `${facts.cpuThreads} CPU threads` : null,
        facts.deviceMemoryGb ? `${facts.deviceMemoryGb}+ GB RAM` : null,
      ]
        .filter(Boolean)
        .join('  ·  ')
    : null;

  const allow = () => {
    setProfileOverride(picked && picked !== recommended ? picked : null);
    setConsent('allowed', remember);
  };

  return (
    <Dialog open={open} maxWidth="sm" fullWidth aria-labelledby="hw-consent-title" data-testid="hardware-consent-dialog">
      <DialogTitle id="hw-consent-title">Use this PC&apos;s graphics card?</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2">The map editor and the play map run fastest on your graphics card.</Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Typography variant="body2" color="text.secondary" sx={{ minWidth: '5.5em' }}>
              Detected:
            </Typography>
            {running && !facts ? (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <CircularProgress size="1em" />
                <Typography variant="body2">Checking this PC (about 2 seconds)…</Typography>
              </Stack>
            ) : (
              <Typography variant="body2" data-testid="hardware-detected">
                {detected ?? 'Not checked'}
              </Typography>
            )}
          </Stack>
          <Stack direction="row" spacing={1}>
            <Typography variant="body2" color="text.secondary" sx={{ minWidth: '5.5em', pt: 1 }}>
              Profile:
            </Typography>
            <RadioGroup value={profile} onChange={(e) => setPicked(e.target.value as ProfileId)} aria-label="Performance profile">
              {PROFILE_ORDER.map((id) => {
                const p = PROFILES[id];
                return (
                  <FormControlLabel
                    key={id}
                    value={id}
                    control={<Radio size="small" />}
                    label={
                      <Typography variant="body2">
                        <b>{p.label}</b> ({p.defaultMapSize === 8192 ? '8K' : '4K'} default, {formatBytes(p.gpuCacheBytes)} GPU cache)
                        {id === recommended ? ' - suggested' : ''}
                      </Typography>
                    }
                  />
                );
              })}
            </RadioGroup>
          </Stack>
          {recommended && reasons.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              Why {PROFILES[recommended].label}: {reasons.join('; ')}
              {bench ? ` (benchmark ${Math.round(bench.spritesPerMs).toLocaleString()} sprites/ms on ${bench.renderer === 'webgpu' ? 'WebGPU' : 'WebGL2'})` : ''}
            </Typography>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'space-between', px: 3 }}>
        <FormControlLabel control={<Checkbox size="small" checked={remember} onChange={(e) => setRemember(e.target.checked)} />} label="Remember on this PC" />
        <Stack direction="row" spacing={1}>
          <Button onClick={() => setConsent('basic', remember)}>Not now - use basic mode</Button>
          <Button variant="contained" onClick={allow} disabled={running && !facts}>
            Allow
          </Button>
        </Stack>
      </DialogActions>
    </Dialog>
  );
}
