/** The map chat's composer (Plan/11 §5.3, W18): text, up to four pictures with a role each, the
 * scope, the Preview-first switch, "Let Claude look" and send.
 *
 * Enter sends, Shift+Enter is a new line. Pictures are shrunk to <= 1024 px when sent. The draft
 * and the attachments live in the map's ChatSession, so a layout switch (which remounts the dock
 * elsewhere) keeps them. Typing re-renders this component only. */
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CameraAltOutlinedIcon from '@mui/icons-material/CameraAltOutlined';
import CloseIcon from '@mui/icons-material/Close';
import SendIcon from '@mui/icons-material/Send';
import { su } from '../../../theme/uiScale';
import { ATTACHMENT_ROLES, CHAT_SCOPES, MAX_ATTACHMENTS, formatBytes, imageFiles, type ChatScope, type ChatSession } from './chatSession';

/** Why Send is off, or null when it can send. */
function sendBlocked(session: ChatSession, text: string): string | null {
  const live = session.live;
  if (live.connection !== 'open') return "Map chat isn't connected";
  if (live.status.state !== 'ready') return live.status.message || "Claude Code isn't ready";
  if (live.turn) return 'Wait for the reply, or Stop it';
  if (!text.trim() && !session.attachments.length) return 'Type a message or attach a picture';
  return null;
}

export function ChatComposer({ session }: { session: ChatSession }) {
  const [text, setText] = useState(session.draft);
  // A suggestion chip replaced the draft from outside: take it.
  const epoch = useRef(session.draftEpoch);
  useEffect(() => {
    if (epoch.current === session.draftEpoch) return;
    epoch.current = session.draftEpoch;
    setText(session.draft);
  }, [session.draftEpoch, session.draft]);
  const fileRef = useRef<HTMLInputElement>(null);
  const full = session.attachments.length >= MAX_ATTACHMENTS;

  const onPaste = (e: ClipboardEvent) => {
    const files = imageFiles(e.clipboardData?.files);
    if (!files.length) return;
    e.preventDefault();
    session.addFiles(files);
  };
  const blocked = sendBlocked(session, text);
  const send = () => {
    if (blocked) return;
    session.setDraftQuietly(text);
    void session.send();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // Enter sends, Shift+Enter is a new line (§5.3). When it can't send, Enter does nothing rather
    // than adding a line the DM did not ask for.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <Box data-testid="chat-composer" sx={{ borderTop: 1, borderColor: 'editor.chromeBorder', px: 1, pt: 0.75, pb: 0.75, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      {session.attachments.length > 0 && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {session.attachments.map((a) => (
            <Box key={a.id} data-testid="chat-attachment" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box
                component="img"
                src={a.url}
                alt={a.name}
                sx={{ width: su(56), height: su(56), objectFit: 'cover', borderRadius: 1, border: 1, borderColor: 'editor.chromeBorder', flex: '0 0 auto', bgcolor: 'action.hover' }}
              />
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography noWrap sx={{ fontSize: su(12) }}>
                  {a.name}
                  <Box component="span" sx={{ ml: 0.75, color: 'text.secondary', fontSize: su(11) }}>
                    {formatBytes(a.size)}
                  </Box>
                </Typography>
                {a.role === 'view' ? (
                  <Typography sx={{ fontSize: su(11), color: 'text.secondary', mt: 0.25 }}>A picture of the map as it is now</Typography>
                ) : (
                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mt: 0.25 }}>
                  {ATTACHMENT_ROLES.map((r) => (
                    <Tooltip key={r.id} title={r.hint}>
                      <Chip
                        size="small"
                        label={r.label}
                        data-testid={`chat-role-${r.id}`}
                        aria-pressed={a.role === r.id}
                        color={a.role === r.id ? 'primary' : 'default'}
                        variant={a.role === r.id ? 'filled' : 'outlined'}
                        onClick={() => session.setRole(a.id, r.id)}
                        sx={{ height: su(22), fontSize: su(11) }}
                      />
                    </Tooltip>
                  ))}
                </Box>
                )}
              </Box>
              <Tooltip title="Remove">
                <IconButton size="small" aria-label={`Remove ${a.name}`} data-testid="chat-attachment-remove" onClick={() => session.removeAttachment(a.id)}>
                  <CloseIcon sx={{ fontSize: su(16) }} />
                </IconButton>
              </Tooltip>
            </Box>
          ))}
        </Box>
      )}
      {session.attachError && (
        <Typography data-testid="chat-attach-error" sx={{ fontSize: su(12), color: 'warning.main' }}>
          {session.attachError}
        </Typography>
      )}
      <InputBase
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          session.setDraftQuietly(e.target.value);
        }}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        multiline
        minRows={1}
        maxRows={8}
        placeholder="Describe the map, or what to change…"
        inputProps={{ 'data-testid': 'chat-input', 'aria-label': 'Message the map chat' }}
        sx={{
          px: 1.25,
          py: 0.75,
          minHeight: su(44),
          fontSize: su(13),
          borderRadius: 1.5,
          border: 1,
          borderColor: 'editor.chromeBorder',
          bgcolor: 'background.paper',
          '&.Mui-focused': { borderColor: 'primary.main' },
        }}
      />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          hidden
          data-testid="chat-attach-input"
          onChange={(e) => {
            session.addFiles(imageFiles(e.target.files));
            e.target.value = '';
          }}
        />
        <Tooltip title={full ? `Up to ${MAX_ATTACHMENTS} pictures per message` : 'Attach a sketch, a reference or a mood picture (or paste / drop one)'}>
          <span>
            <IconButton size="small" aria-label="Attach pictures" data-testid="chat-attach" disabled={full} onClick={() => fileRef.current?.click()}>
              <AttachFileIcon sx={{ fontSize: su(18) }} />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={session.looking ? 'Taking a picture of the map…' : 'Let Claude look: attach one small (512 px) picture of the map. Nothing of the map is sent as a picture unless you press this.'}>
          <span>
            <IconButton size="small" aria-label="Let Claude look" data-testid="chat-look" disabled={full || session.looking} onClick={() => void session.look()}>
              <CameraAltOutlinedIcon sx={{ fontSize: su(18) }} />
            </IconButton>
          </span>
        </Tooltip>
        <Select
          size="small"
          variant="standard"
          disableUnderline
          value={session.scope}
          onChange={(e) => session.setScope(e.target.value as ChatScope)}
          renderValue={(v) => `Scope: ${CHAT_SCOPES.find((s) => s.id === v)?.label ?? v}`}
          inputProps={{ 'aria-label': 'Scope', 'data-testid': 'chat-scope' }}
          sx={{ fontSize: su(12), minWidth: 0, '& .MuiSelect-select': { py: 0.25 } }}
        >
          {CHAT_SCOPES.map((s) => (
            <MenuItem key={s.id} value={s.id} data-testid={`chat-scope-${s.id}`}>
              {s.label}
            </MenuItem>
          ))}
        </Select>
        <Box sx={{ flex: 1 }} />
        <Tooltip title="Show the plan before anything changes on the map">
          <FormControlLabel
            control={<Switch size="small" checked={session.previewFirst} onChange={(_, v) => session.setPreviewFirst(v)} slotProps={{ input: { 'aria-label': 'Preview first' } }} data-testid="chat-preview-first" />}
            label="Preview first"
            slotProps={{ typography: { sx: { fontSize: su(12), whiteSpace: 'nowrap' } } }}
            sx={{ mr: 0.5, ml: 0 }}
          />
        </Tooltip>
        <Tooltip title={blocked ?? 'Send (Enter)'}>
          <span data-testid="chat-send-wrap">
            <IconButton size="small" color="primary" aria-label="Send" data-testid="chat-send" disabled={!!blocked} onClick={send}>
              <SendIcon sx={{ fontSize: su(18) }} />
            </IconButton>
          </span>
        </Tooltip>
      </Box>
    </Box>
  );
}
