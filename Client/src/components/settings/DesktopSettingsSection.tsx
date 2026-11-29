import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import ListItem from '@mui/material/ListItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import DesktopWindowsIcon from '@mui/icons-material/DesktopWindows';
import {
  canPickAssetFolderInBrowser,
  describeGpuAdapter,
  getDesktopShell,
  scanWonderdraftAssets,
  type GpuAdapterSummary,
  type WonderdraftScan,
} from '../../desktop/shell';
import { su } from '../../theme/uiScale';

type BackendStatus = Awaited<ReturnType<NonNullable<ReturnType<typeof getDesktopShell>>['backendStatus']>>;

function gpuLine(gpu: GpuAdapterSummary | null): string {
  if (!gpu) return 'GPU: checking…';
  const name = gpu.description || gpu.webglRenderer || [gpu.vendor, gpu.architecture].filter(Boolean).join(' ') || 'unknown';
  return `GPU: ${name}${gpu.webgpu ? ' (WebGPU)' : ' (no WebGPU)'}${gpu.fallback ? ' - software fallback' : ''}`;
}

function backendLine(b: BackendStatus | null): string {
  if (!b) return 'Backend: checking…';
  const who = b.adopted ? 'already running, adopted' : 'started by the app';
  return `Backend: ${b.running ? 'running' : 'not answering'} on port ${b.port} (${who}${b.restarts ? `, ${b.restarts} restart${b.restarts === 1 ? '' : 's'}` : ''})`;
}

/** Settings > WorldWatcher Desktop (Phase 1b): shell version, backend supervisor, the GPU this page
 * actually got, and the Wonderdraft asset packs. In a browser it says what is shell-only and what
 * the fallback is - every shell capability has one (Plan/04 §2.2). A ListItem, like the other
 * Settings rows, so it drops into either Settings page's List. */
export function DesktopSettingsSection() {
  const shell = getDesktopShell();
  const [gpu, setGpu] = useState<GpuAdapterSummary | null>(null);
  const [backend, setBackend] = useState<BackendStatus | null>(null);
  const [scan, setScan] = useState<{ busy: boolean; result: WonderdraftScan | null; message: string | null }>({ busy: false, result: null, message: null });

  useEffect(() => {
    let alive = true;
    void describeGpuAdapter().then((g) => alive && setGpu(g));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!shell) return;
    let alive = true;
    const tick = () => void shell.backendStatus().then((b) => alive && setBackend(b), () => undefined);
    tick();
    const t = window.setInterval(tick, 5000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [shell]);

  const runScan = async () => {
    setScan({ busy: true, result: null, message: null });
    try {
      const result = await scanWonderdraftAssets();
      setScan({
        busy: false,
        result,
        message: result ? (result.root ? null : 'No Wonderdraft assets folder (%APPDATA%\\Wonderdraft\\assets) on this PC.') : shell ? null : 'Cancelled.',
      });
    } catch (e) {
      setScan({ busy: false, result: null, message: e instanceof Error ? e.message : String(e) });
    }
  };

  const browserPicker = !shell && canPickAssetFolderInBrowser();
  const secondary = shell
    ? [`Version ${shell.version}`, backendLine(backend), gpuLine(gpu)].join(' · ')
    : ['Native save dialogs, Wonderdraft asset folders, the forced discrete GPU and the automation bridge are available in WorldWatcher Desktop.', gpuLine(gpu)].join(' · ');

  return (
    <ListItem sx={{ flexWrap: 'wrap', rowGap: 1, alignItems: 'flex-start' }} data-testid="desktop-setting">
      <ListItemIcon sx={{ minWidth: su(36), mt: 0.5 }}>
        <DesktopWindowsIcon fontSize="small" />
      </ListItemIcon>
      <ListItemText primary={shell ? 'WorldWatcher Desktop' : 'WorldWatcher Desktop (not running)'} secondary={secondary} sx={{ minWidth: '18em' }} />
      <Stack spacing={1} sx={{ width: '100%', pl: su(36) }}>
        {!shell && (
          <Typography variant="caption" color="text.secondary">
            In the browser: an export&apos;s PNG saves through the browser&apos;s save picker or a download, and Wonderdraft packs are read by
            {browserPicker ? ' picking the assets folder by hand.' : ' picking the folder - which this browser cannot do (use Chrome or Edge).'}
          </Typography>
        )}
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
          <Button
            size="small"
            onClick={() => void runScan()}
            disabled={scan.busy || (!shell && !browserPicker)}
            startIcon={scan.busy ? <CircularProgress size="1em" /> : undefined}
            data-testid="desktop-wonderdraft-scan"
          >
            {shell ? 'Find Wonderdraft asset packs' : 'Pick the Wonderdraft assets folder…'}
          </Button>
          {scan.message && (
            <Typography variant="caption" color="text.secondary">
              {scan.message}
            </Typography>
          )}
        </Stack>
        {scan.result?.root && (
          <Box data-testid="desktop-wonderdraft-packs">
            <Typography variant="caption" color="text.secondary" component="div" sx={{ wordBreak: 'break-all' }}>
              {scan.result.root} - {scan.result.packs.length} pack{scan.result.packs.length === 1 ? '' : 's'}
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 2, maxHeight: su(160), overflowY: 'auto' }}>
              {scan.result.packs.map((p) => (
                <Typography key={p.path} component="li" variant="caption">
                  {p.name} - {p.fileCount.toLocaleString()} image{p.fileCount === 1 ? '' : 's'}
                </Typography>
              ))}
            </Box>
          </Box>
        )}
      </Stack>
    </ListItem>
  );
}
