/** Settings › Map chat (Plan/11 UI9, §5.10): is Claude Code on this PC ready, which model the map
 * chat asks for, and exactly what leaves the PC when you send. The chat runs on your own Claude
 * login through Claude Code - there is no API key. */
import { useCallback, useEffect, useRef, useState } from 'react';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import RefreshIcon from '@mui/icons-material/Refresh';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import TerminalIcon from '@mui/icons-material/Terminal';
import { deleteMapChatGenerator, getMapChatStatus, listMapChatGenerators } from '../../api/resources/mapChat';
import type { MapChatStatus, SavedGenerator } from '../editor/chat/mapChatProtocol';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';

/** Claude Code's model aliases; anything else can be typed. */
const MODEL_OPTIONS = ['sonnet', 'opus', 'haiku'];

const STATE_LABEL: Record<string, { label: string; tone: 'success' | 'warning' | 'error' | 'info' }> = {
  ready: { label: 'Ready', tone: 'success' },
  checking: { label: 'Checking…', tone: 'info' },
  not_installed: { label: 'Claude Code not found', tone: 'warning' },
  not_signed_in: { label: 'Not signed in', tone: 'warning' },
  usage_limit: { label: 'Usage limit reached', tone: 'warning' },
  offline: { label: 'Offline', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'error' },
  disabled: { label: 'Turned off', tone: 'info' },
};

const SENT = [
  'What you type, and the pictures you attach - shrunk to at most 1024 px on the long edge first.',
  "A short text summary of the map: its size, theme, layers, counts and place names. Not the map's picture.",
  'The list of editor commands the chat may use, once per chat.',
  'A picture of the map only when you press “Let Claude look” (one 512 px view).',
];

export function MapChatSettingsSection({ focus = false }: { focus?: boolean }) {
  const model = useEditorUiStore((s) => s.chatModel);
  const setModel = useEditorUiStore((s) => s.setChatModel);
  const [status, setStatus] = useState<MapChatStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(model ?? '');
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async (refresh: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await getMapChatStatus(refresh));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);
  useEffect(() => {
    if (focus) ref.current?.scrollIntoView({ block: 'center' });
  }, [focus]);
  useEffect(() => setDraft(model ?? ''), [model]);

  const info = status ? (STATE_LABEL[status.state] ?? { label: status.state, tone: 'info' as const }) : null;
  const commit = (v: string | null) => {
    const t = (v ?? '').trim();
    setModel(t || null);
  };

  return (
    <Stack ref={ref} spacing={1.5} sx={{ p: 2 }} data-testid="map-chat-settings">
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
        <AutoAwesomeIcon fontSize="small" color="primary" />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle2">Map chat</Typography>
          <Typography variant="body2" color="text.secondary">
            Describe a map in the editor and preview the plan. It runs on Claude Code on this PC, signed in with your own Claude account - no API key.
          </Typography>
        </Box>
      </Stack>

      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Box
          data-testid="map-chat-status"
          data-state={status?.state ?? (error ? 'error' : 'loading')}
          sx={{
            flex: 1,
            minWidth: 0,
            px: 1.25,
            py: 0.75,
            borderRadius: 1.5,
            border: 1,
            borderColor: (t: Theme) => alpha(t.palette[info?.tone ?? (error ? 'error' : 'info')].main, 0.4),
            bgcolor: (t: Theme) => alpha(t.palette[info?.tone ?? (error ? 'error' : 'info')].main, 0.06),
          }}
        >
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {error ? "Can't reach WorldWatcher's backend" : (info?.label ?? 'Checking…')}
            {status?.version ? (
              <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>
                {' '}
                · Claude Code {status.version}
              </Box>
            ) : null}
            {status?.authMethod ? (
              <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>
                {' '}
                · {status.authMethod}
              </Box>
            ) : null}
          </Typography>
          {(error || (status && status.state !== 'ready')) && (
            <Typography variant="body2" color="text.secondary">
              {error ?? status?.message}
            </Typography>
          )}
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={() => void load(true)} disabled={busy} data-testid="map-chat-refresh" sx={{ textTransform: 'none', flex: '0 0 auto' }}>
          Refresh
        </Button>
      </Stack>

      <Autocomplete
        freeSolo
        options={MODEL_OPTIONS}
        inputValue={draft}
        onInputChange={(_, v) => setDraft(v)}
        onChange={(_, v) => commit(typeof v === 'string' ? v : null)}
        renderInput={(params) => (
          <TextField
            {...params}
            size="small"
            label="Model"
            placeholder="Claude Code's own default"
            helperText="Leave empty to use whatever your Claude Code uses. A smaller model (haiku) answers faster for small changes."
            onBlur={() => commit(draft)}
            slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, 'data-testid': 'map-chat-model' } }}
          />
        )}
      />

      <SavedGenerators />

      <Box>
        <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.25 }}>
          What is sent
        </Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.5, '& li': { fontSize: su(13), color: 'text.secondary', mb: 0.25 } }}>
          {SENT.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          It goes to Claude through Claude Code, on your own Claude login, and counts against your Claude plan. Claude never edits the map itself: it proposes a plan, and nothing changes until you preview or keep it.
        </Typography>
      </Box>
    </Stack>
  );
}

/** UI10: scripts kept with "Save as a generator" in a map chat - WorldWatcher tools Claude can run
 * without writing code. Delete asks first. */
function SavedGenerators() {
  const [list, setList] = useState<SavedGenerator[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    listMapChatGenerators()
      .then((g) => alive && setList(g))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);
  const remove = async (g: SavedGenerator) => {
    if (!window.confirm(`Delete the generator "${g.name}"? Its files go too; maps made with it are not changed.`)) return;
    try {
      await deleteMapChatGenerator(g.slug);
      setList((l) => (l ?? []).filter((x) => x.slug !== g.slug));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Box data-testid="map-chat-generators">
      <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>
        Saved generators
      </Typography>
      {error && (
        <Typography variant="body2" color="error">
          {error}
        </Typography>
      )}
      {!list && !error && (
        <Typography variant="body2" color="text.secondary">
          Loading…
        </Typography>
      )}
      {list && !list.length && (
        <Typography variant="body2" color="text.secondary" data-testid="map-chat-generators-empty">
          Scripts you keep with 'Save as a generator' in a map chat appear here. Claude can run them without writing code.
        </Typography>
      )}
      {!!list?.length && (
        <Stack spacing={0.75}>
          {list.map((g) => (
            <Stack
              key={g.slug}
              direction="row"
              spacing={1}
              data-testid="map-chat-generator"
              sx={{ alignItems: 'flex-start', px: 1.25, py: 0.75, borderRadius: 1.5, border: 1, borderColor: 'divider' }}
            >
              <TerminalIcon fontSize="small" sx={{ mt: 0.25, color: 'text.secondary' }} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {g.name}
                </Typography>
                {g.description && (
                  <Typography variant="body2" color="text.secondary">
                    {g.description}
                  </Typography>
                )}
                <Typography noWrap title={g.files.join(', ')} sx={{ fontSize: su(12), color: 'text.secondary', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' }}>
                  {(g.files.length ? g.files : [g.script]).join(' · ')}
                </Typography>
              </Box>
              <Tooltip title={`Delete ${g.name}`}>
                <IconButton size="small" aria-label={`Delete ${g.name}`} data-testid="map-chat-generator-delete" onClick={() => void remove(g)}>
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
          ))}
        </Stack>
      )}
    </Box>
  );
}
