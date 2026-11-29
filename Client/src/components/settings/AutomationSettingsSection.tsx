import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RefreshIcon from '@mui/icons-material/Refresh';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import { getDesktopShell, type AutomationSettings } from '../../desktop/shellApi';
import { AUTOMATION_BROWSER_API } from '../../automation/enabled';

/** What the shell's getSettings returns beyond the contract: whether the server actually bound
 * its port, and why not. */
type Settings = AutomationSettings & { listening?: boolean; error?: string | null };

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '0.85em' } as const;

function CodeBlock({ text }: { text: string }) {
  return (
    <Box
      component="pre"
      sx={{ ...mono, m: 0, p: 1.5, borderRadius: 1, bgcolor: 'action.hover', overflowX: 'auto', whiteSpace: 'pre', userSelect: 'all' }}
      data-testid="automation-snippet"
    >
      {text}
    </Box>
  );
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

/** Settings > Automation (Plan/06 §4, Plan/04 §2.3): the AI automation bridge. Desktop only -
 * in a browser it explains that, and points dev builds at `window.worldwatcher.automation`. */
export function AutomationSettingsSection() {
  const shell = getDesktopShell();
  const available = !!shell?.capabilities.automation;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (!available || !shell) return;
    let cancelled = false;
    shell.automation
      .getSettings()
      .then((s) => !cancelled && setSettings(s))
      .catch((e: unknown) => !cancelled && setError(String(e instanceof Error ? e.message : e)));
    return () => {
      cancelled = true;
    };
  }, [available, shell]);

  const act = async (fn: () => Promise<AutomationSettings>) => {
    setBusy(true);
    setError(null);
    try {
      setSettings(await fn());
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  const markCopied = (what: string, text: string) => {
    copy(text);
    setCopied(what);
    setTimeout(() => setCopied((c) => (c === what ? null : c)), 1500);
  };

  const header = (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
      <SmartToyIcon fontSize="small" />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="subtitle2">AI automation bridge</Typography>
        <Typography variant="body2" color="text.secondary">
          Lets an AI agent or a script drive the map editor through the same commands the UI uses - with undo, on this computer only.
        </Typography>
      </Box>
      {available && settings && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            {settings.enabled ? 'On' : 'Off'}
          </Typography>
          <Switch
            size="small"
            checked={settings.enabled}
            disabled={busy}
            onChange={(e) => void act(() => shell!.automation.setEnabled(e.target.checked))}
            slotProps={{ input: { 'aria-label': 'Enable the AI automation bridge' } }}
            data-testid="automation-toggle"
          />
        </Stack>
      )}
    </Stack>
  );

  if (!available) {
    return (
      <Stack spacing={1.5} sx={{ p: 2 }} data-testid="automation-settings">
        {header}
        <Alert severity="info">
          The automation bridge is part of WorldWatcher Desktop: it runs a token-protected server on 127.0.0.1 that a browser tab cannot open.
          {AUTOMATION_BROWSER_API && (
            <>
              {' '}
              This is a development build, so the same commands are available in the browser console as <Box component="code" sx={mono}>window.worldwatcher.automation</Box> (
              <Box component="code" sx={mono}>schema()</Box>, <Box component="code" sx={mono}>command([...])</Box>, <Box component="code" sx={mono}>document(select)</Box>).
            </>
          )}
        </Alert>
      </Stack>
    );
  }

  const base = settings ? `http://127.0.0.1:${settings.port}/automation` : '';
  const masked = settings ? `${settings.token.slice(0, 4)}${'•'.repeat(20)}${settings.token.slice(-4)}` : '';
  const snippet = settings
    ? [
        `# PowerShell: $env:WW_TOKEN = "<token>"   bash: export WW_TOKEN=<token>`,
        `curl -H "Authorization: Bearer $WW_TOKEN" ${base}/schema`,
        `curl -H "Authorization: Bearer $WW_TOKEN" "${base}/document?select=layers,camera"`,
        `curl -X POST -H "Authorization: Bearer $WW_TOKEN" -H "Content-Type: application/json" ${base}/command \\`,
        `     -d '{"commands":[{"name":"layer.add","args":{"kind":"colourPaint","name":"Forest"}}]}'`,
        `curl -H "Authorization: Bearer $WW_TOKEN" -o canvas.png ${base}/screenshot`,
        `# events: ws://127.0.0.1:${settings.port}/automation/events?token=$WW_TOKEN`,
      ].join('\n')
    : '';

  return (
    <Stack spacing={1.5} sx={{ p: 2 }} data-testid="automation-settings">
      {header}
      {error && <Alert severity="error">{error}</Alert>}
      {settings?.error && <Alert severity="error">Could not open port {settings.port}: {settings.error}</Alert>}
      {settings && (
        <>
          <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
            <Typography variant="body2">
              Address:{' '}
              <Box component="span" sx={mono}>
                {base}
              </Box>
              {settings.enabled && (settings.listening === false ? ' (not listening)' : ' (listening)')}
            </Typography>
            <Typography variant="body2" data-testid="automation-devtools">
              DevTools port:{' '}
              <Box component="span" sx={mono}>
                {settings.devtoolsPort ? `127.0.0.1:${settings.devtoolsPort}` : 'closed'}
              </Box>
            </Typography>
          </Stack>

          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Typography variant="body2">Token:</Typography>
            <Box component="span" sx={{ ...mono, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-testid="automation-token">
              {reveal ? settings.token : masked}
            </Box>
            <Tooltip title={reveal ? 'Hide token' : 'Show token'}>
              <IconButton size="small" aria-label={reveal ? 'Hide token' : 'Show token'} onClick={() => setReveal((r) => !r)}>
                {reveal ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
              </IconButton>
            </Tooltip>
            <Tooltip title={copied === 'token' ? 'Copied' : 'Copy token'}>
              <IconButton size="small" aria-label="Copy token" onClick={() => markCopied('token', settings.token)}>
                <ContentCopyIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Button size="small" startIcon={<RefreshIcon fontSize="small" />} disabled={busy} onClick={() => void act(() => shell!.automation.resetToken())}>
              Reset
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            Anyone with the token can edit your maps while the bridge is on. Resetting it disconnects every client.
          </Typography>

          {settings.restartRequired && (
            <Alert severity="warning" data-testid="automation-restart">
              Restart WorldWatcher Desktop to {settings.enabled ? 'open' : 'close'} the DevTools debugging port (for Playwright and browser-automation tools). The bridge itself is already{' '}
              {settings.enabled ? 'on' : 'off'}.
            </Alert>
          )}

          <Stack spacing={0.5}>
            <Stack direction="row" sx={{ alignItems: 'center' }}>
              <Typography variant="body2" sx={{ flex: 1 }}>
                How to connect
              </Typography>
              <Tooltip title={copied === 'snippet' ? 'Copied' : 'Copy'}>
                <IconButton size="small" aria-label="Copy example" onClick={() => markCopied('snippet', snippet)}>
                  <ContentCopyIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
            <CodeBlock text={snippet} />
            <Typography variant="caption" color="text.secondary">
              Every automated step is logged to automation.log in the app's data folder and shows in the editor's history as "(via automation)". A whole request is one undo step.
            </Typography>
          </Stack>
        </>
      )}
    </Stack>
  );
}
