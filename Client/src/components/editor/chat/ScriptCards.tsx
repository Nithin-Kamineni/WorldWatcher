/** Plan/11 UI10 (§5.10b, "Claude's own generators"): the cards a script run puts in the chat.
 *
 *  - `PermissionCard`: "Claude wants to run: `python gen_rivers.py --seed 3`" with the code behind a
 *    disclosure, Allow / Deny and "Allow python in this chat". Nothing runs until it is answered
 *    (the server takes 5 minutes of silence as Deny).
 *  - `RunCard`: one run, live - running, done (ms), failed / timed out / blocked (why), denied
 *    ("it never started") - with its output tail, thumbnails of the pictures it wrote, and
 *    "Save as a generator" (a named tool Claude can run later without writing code).
 *
 * What a run makes reaches the map only as a plan step (`land.fromImage` / `elevation.fromImage` /
 * `colour.fromImage` with the output's url), previewed and kept on the plan card like any other. */
import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import BookmarkAddedOutlinedIcon from '@mui/icons-material/BookmarkAddedOutlined';
import BookmarkAddOutlinedIcon from '@mui/icons-material/BookmarkAddOutlined';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CodeIcon from '@mui/icons-material/Code';
import { ApiError } from '../../../api/client';
import { mapChatFileUrl, saveMapChatGenerator } from '../../../api/resources/mapChat';
import { su } from '../../../theme/uiScale';
import { CHAT_MONO, Card, Mono } from './ChatCards';

const textBtn = { textTransform: 'none', fontSize: su(12), minWidth: 0 } as const;
import type { ChatSession } from './chatSession';
import type { PendingPermission } from './chatState';
import type { ScriptRun } from './mapChatProtocol';
import { canSaveRun, runExplanation, runStatus, suggestGeneratorName } from './scriptRuns';

/** The command line, as asked: a mono box that wraps rather than truncates (it is what runs). */
function CommandLine({ command }: { command: string }) {
  return (
    <Box
      data-testid="chat-run-command"
      sx={{ fontFamily: CHAT_MONO, fontSize: su(12), px: 0.75, py: 0.5, borderRadius: 1, bgcolor: 'background.paper', border: 1, borderColor: 'editor.chromeBorder', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}
    >
      {command}
    </Box>
  );
}

/** A disclosure ("Show the code ▸") over a scrollable mono block. */
function Disclosure({ label, open, onToggle, testid }: { label: string; open: boolean; onToggle: () => void; testid: string }) {
  return (
    <Button
      size="small"
      onClick={onToggle}
      aria-expanded={open}
      data-testid={testid}
      startIcon={<ChevronRightIcon sx={{ fontSize: `${su(15)}px !important`, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms' }} />}
      sx={{ ...textBtn, color: 'text.secondary', px: 0.5, py: 0, mt: 0.25, '& .MuiButton-startIcon': { mr: 0.25 } }}
    >
      {label}
    </Button>
  );
}

function CodeBlock({ text, testid, maxHeight }: { text: string; testid: string; maxHeight: number }) {
  return (
    <Box
      component="pre"
      data-testid={testid}
      tabIndex={0}
      sx={{ m: 0, mt: 0.25, maxHeight, overflow: 'auto', fontFamily: CHAT_MONO, fontSize: su(11), lineHeight: 1.45, px: 1, py: 0.75, borderRadius: 1, bgcolor: (t: Theme) => alpha(t.palette.text.primary, 0.05), border: 1, borderColor: 'editor.chromeBorder', whiteSpace: 'pre', tabSize: 4 }}
    >
      {text}
    </Box>
  );
}

const ANSWER_TEXT = { allow: 'Allowed · starting…', 'allow-always': 'Allowed for this chat · starting…', deny: 'Denied' } as const;

export function PermissionCard({ permission, session }: { permission: PendingPermission; session: ChatSession }) {
  const [open, setOpen] = useState(false);
  const { run, code, codeTruncated, answer } = permission;
  const lines = code ? code.split('\n').length : 0;
  const reply = (d: 'allow' | 'deny' | 'allow-always') => session.answerPermission(permission.requestId, d);
  return (
    <Card tone="warning" testid="chat-permission" state={answer ?? 'asking'} title={answer ? ANSWER_TEXT[answer] : 'Claude wants to run a script'} aside={<CodeIcon sx={{ fontSize: su(15), color: 'warning.main' }} />}>
      <Typography sx={{ fontSize: su(13), mb: 0.5 }}>Claude wants to run:</Typography>
      <CommandLine command={run.command} />
      {!!code && (
        <>
          <Disclosure label={open ? 'Hide the code' : `Show the code · ${run.script} · ${lines} line${lines === 1 ? '' : 's'}`} open={open} onToggle={() => setOpen((o) => !o)} testid="chat-permission-code-toggle" />
          {open && <CodeBlock text={codeTruncated ? `${code}\n…(the rest is cut off here; ${run.script} is longer)` : code} testid="chat-permission-code" maxHeight={su(260)} />}
        </>
      )}
      <Typography sx={{ fontSize: su(12), color: 'text.secondary', mt: 0.5 }}>It runs in this chat's scratch folder only, with no network. Nothing on your map changes until you keep a plan.</Typography>
      {!answer && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.75, flexWrap: 'wrap' }}>
          <Button size="small" onClick={() => reply('allow-always')} data-testid="chat-permission-always" sx={{ ...textBtn, mr: 'auto', px: 0.5 }}>
            Allow python in this chat
          </Button>
          <Button size="small" variant="outlined" color="inherit" onClick={() => reply('deny')} data-testid="chat-permission-deny" sx={textBtn}>
            Deny
          </Button>
          <Button size="small" variant="contained" color="warning" disableElevation onClick={() => reply('allow')} data-testid="chat-permission-allow" sx={textBtn}>
            Allow
          </Button>
        </Box>
      )}
    </Card>
  );
}

export function RunCard({ run, session }: { run: ScriptRun; session: ChatSession }) {
  const [outOpen, setOutOpen] = useState(run.status === 'failed' || run.status === 'timeout');
  const [saving, setSaving] = useState(false);
  const { label, tone } = runStatus(run);
  const why = runExplanation(run);
  const saved = session.savedRuns.get(run.runId);
  const outputs = run.outputs ?? [];
  return (
    <>
      <Card
        tone={tone}
        testid="chat-run"
        state={run.status}
        title={
          <Box component="span" sx={{ display: 'flex', gap: 0.75, minWidth: 0 }}>
            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {run.generator ? `Generator · ${run.generator}` : `Script · ${run.script}`}
            </Box>
            <Box component="span" data-testid="chat-run-status" sx={{ flex: '0 0 auto', fontWeight: 500, letterSpacing: 0, textTransform: 'none', color: 'text.secondary' }}>
              {label}
            </Box>
          </Box>
        }
      >
        <Box data-status={run.status} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Mono title={run.command}>{run.command}</Mono>
          {run.status === 'running' && <LinearProgress color="info" sx={{ height: `${Math.max(2, su(3))}px`, borderRadius: `${su(2)}px` }} />}
          {why && (
            <Typography data-testid="chat-run-why" sx={{ fontSize: su(12), color: run.status === 'denied' ? 'text.secondary' : 'error.main' }}>
              {why}
            </Typography>
          )}
          {outputs.length > 0 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.25 }}>
              {outputs.map((o) => (
                <Box key={o.url} data-testid="chat-run-thumb" title={`${o.name} · ${o.width} × ${o.height}`} sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, width: su(84) }}>
                  <Box
                    component="img"
                    src={mapChatFileUrl(o.url)}
                    alt={o.name}
                    sx={{ width: su(84), height: su(84), objectFit: 'contain', borderRadius: 1, border: 1, borderColor: 'editor.chromeBorder', bgcolor: 'atlas.parchment', imageRendering: o.width < 128 ? 'pixelated' : 'auto' }}
                  />
                  <Typography noWrap sx={{ fontSize: su(11), color: 'text.secondary' }}>
                    {o.name}
                  </Typography>
                </Box>
              ))}
            </Box>
          )}
          {!!run.output && (
            <Box>
              <Disclosure label={outOpen ? 'Hide the output' : 'Show the output'} open={outOpen} onToggle={() => setOutOpen((o) => !o)} testid="chat-run-output-toggle" />
              {outOpen && <CodeBlock text={run.output} testid="chat-run-output" maxHeight={su(180)} />}
            </Box>
          )}
          {saved ? (
            <Box data-testid="chat-run-saved" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, color: 'success.main' }}>
              <BookmarkAddedOutlinedIcon sx={{ fontSize: su(15) }} />
              <Typography sx={{ fontSize: su(12) }}>Saved as {saved}</Typography>
            </Box>
          ) : (
            canSaveRun(run) && (
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button size="small" startIcon={<BookmarkAddOutlinedIcon sx={{ fontSize: `${su(15)}px !important` }} />} onClick={() => setSaving(true)} data-testid="chat-run-save" sx={textBtn}>
                  Save as a generator
                </Button>
              </Box>
            )
          )}
        </Box>
      </Card>
      <SaveGeneratorDialog open={saving} run={run} session={session} onClose={() => setSaving(false)} />
    </>
  );
}

/** "Save as a generator": a name and a line about what it makes. 409 = the name is taken -> ask,
 * then send again with `replace`. */
function SaveGeneratorDialog({ open, run, session, onClose }: { open: boolean; run: ScriptRun; session: ChatSession; onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exists, setExists] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(suggestGeneratorName(run.script));
    setDescription('');
    setError(null);
    setExists(false);
  }, [open, run.script]);
  const chatId = session.live.chat?.id ?? null;
  const ok = !!name.trim() && !!chatId && !busy;
  const save = async () => {
    if (!ok || !chatId) return;
    setBusy(true);
    setError(null);
    try {
      const g = await saveMapChatGenerator({ chatId, script: run.script, name: name.trim(), description: description.trim(), ...(exists ? { replace: true } : {}) });
      session.markSaved(run.runId, g.name || name.trim());
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !exists) setExists(true);
      else if (e instanceof ApiError && e.status === 404) setError(`${run.script} is no longer in this chat's folder, so it can't be kept.`);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="chat-save-generator-dialog">
      <DialogTitle sx={{ pb: 0.5 }}>Save as a generator</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 0.5 }}>
          <Typography variant="body2" color="text.secondary">
            Keeps <Box component="span" sx={{ fontFamily: CHAT_MONO }}>{run.script}</Box> as a WorldWatcher tool. Claude can run it in any map chat without writing code - fewer tokens, the same result.
          </Typography>
          <TextField
            autoFocus
            size="small"
            label="Name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setExists(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
            slotProps={{ htmlInput: { maxLength: 80, 'data-testid': 'chat-save-generator-name' } }}
          />
          <TextField
            size="small"
            label="What it makes"
            placeholder="Rivers that follow the height map downhill"
            value={description}
            multiline
            minRows={2}
            onChange={(e) => setDescription(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 400, 'data-testid': 'chat-save-generator-description' } }}
          />
          {exists && (
            <Alert severity="warning" data-testid="chat-save-generator-exists">
              A generator called “{name.trim()}” already exists. Replace it?
            </Alert>
          )}
          {!chatId && <Alert severity="info">This chat isn't saved yet.</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={!ok} color={exists ? 'warning' : 'primary'} data-testid="chat-save-generator-confirm">
          {busy ? 'Saving…' : exists ? 'Replace it' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
