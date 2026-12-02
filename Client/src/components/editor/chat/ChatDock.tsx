/** The map chat dock (Plan/11 §5.2-5.9, D15, D18; UI9 live): ONE component, mounted in one of
 * three slots - a fourth inspector tab ("In the panel", the default), its own column ("Beside the
 * map") or the left of the editor ("Full screen"). Everything it shows lives in the map's
 * ChatSession or the map's ActivityLog, outside React, so a layout switch (a remount elsewhere)
 * loses nothing.
 *
 * The Chat tab talks to the backend's `/ws/map-chat/{projectId}`, which drives Claude Code on this
 * PC. Claude only proposes plans; the plan card previews / keeps them through the registry.
 *
 * Cost: nothing while closed - not mounted, and the socket is opened only while the chat is open
 * (it survives a layout switch or another inspector tab, and closes with the chat). Open, it has
 * no frame loop; it re-renders on session changes (a streamed reply, a plan step). */
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import AddCommentOutlinedIcon from '@mui/icons-material/AddCommentOutlined';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import HistoryIcon from '@mui/icons-material/History';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import ReplayIcon from '@mui/icons-material/Replay';
import TerminalIcon from '@mui/icons-material/Terminal';
import CropFreeIcon from '@mui/icons-material/CropFree';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import type { Editor } from '../../../editor/core/Editor';
import { keyFromEvent } from '../../../editor/core/keymap/keys';
import { setPressGuard } from '../../../editor/core/tools/pressGuard';
import { subscribeActiveEditor } from '../../../automation/activeEditor';
import { worldPath } from '../../../routes/paths';
import { useRouteIds } from '../../../routes/useRouteIds';
import { CHAT_LAYOUTS, useEditorUiStore, type ChatLayout } from '../../../store/useEditorUiStore';
import { su } from '../../../theme/uiScale';
import { useEditor, useEditorVersion } from '../EditorContext';
import { editorKeyBlocked, editorKeyIndex, inOpenModal, useEditorKeymap, withKey } from '../editorKeymap';
import { MenuKey, MenuSection } from '../MenuBits';
import { ActivityPanel } from './ActivityPanel';
import { AssistantBubble, PlanCard, ThinkingBubble, UserBubble } from './ChatCards';
import { PermissionCard, RunCard } from './ScriptCards';
import { ChatComposer } from './ChatComposer';
import { CHAT_LAYOUT_LABELS, closeChat, leaveFullScreenChat, showChatAs, toggleChat } from './chatDockState';
import { LOOK_EDGE, shrinkForWire } from './chatImages';
import { chatVocabulary, checkPlan, createChatRunner, lookAtMap, mapSummary, runChatQuery } from './chatRunner';
import { imageFiles, type ChatLink, type ChatSession, type DockTab } from './chatSession';
import { CHAT_SUGGESTIONS } from './chatSuggestions';
import { chatScopeFor, protectLandOn, setProtectLand } from './chatProtect';
import { areaChipText, selectionArea } from '../../../editor/core/chat/chatArea';
import { MapChatClient, mapChatUrl } from './mapChatClient';
import type { MapChatStatusState } from './mapChatProtocol';
import { useChatSession } from './useChatSession';

const CHAT_HEADER_HEIGHT = su(44);
const SETUP_URL = 'https://code.claude.com/docs/en/setup';

// ------------------------------------------------------------------ the connection

const links = new WeakMap<Editor, ChatLink>();

/** One link per editor, so a remount (layout switch) reuses the open socket. */
function linkFor(editor: Editor): ChatLink {
  let link = links.get(editor);
  if (link) return link;
  link = {
    createClient: (h) => new MapChatClient({ url: mapChatUrl(editor.projectId), ...h }),
    query: runChatQuery,
    check: checkPlan,
    runner: () => createChatRunner(editor),
    summary: (scope) => mapSummary(editor, scope),
    vocabulary: chatVocabulary,
    model: () => useEditorUiStore.getState().chatModel,
    shrink: (blob) => shrinkForWire(blob),
    look: () => lookAtMap(LOOK_EDGE),
    guard: (reason) => setPressGuard(editor, reason),
    notify: (message, severity) => editor.notify(message, severity),
    scope: () => chatScopeFor(editor),
    protectLand: () => protectLandOn(editor),
    area: () => selectionArea(editor),
  };
  links.set(editor, link);
  return link;
}

const releases = new WeakMap<ChatSession, () => void>();

/** Keep the socket while the dock is open and this editor is the one on screen. The dock
 * unmounts on a layout switch or behind another inspector tab - neither closes the chat - so the
 * socket closes only when the chat does, or the editor goes away. */
function useChatConnection(editor: Editor, session: ChatSession): void {
  useEffect(() => {
    releases.get(session)?.();
    releases.delete(session);
    session.connect(linkFor(editor));
    return () => {
      if (!useEditorUiStore.getState().chatOpen) {
        session.disconnect();
        return;
      }
      let offStore: () => void = () => undefined;
      let offEditor: () => void = () => undefined;
      const release = () => {
        offStore();
        offEditor();
        releases.delete(session);
      };
      offStore = useEditorUiStore.subscribe((s) => {
        if (s.chatOpen) return;
        release();
        session.disconnect();
      });
      offEditor = subscribeActiveEditor((active) => {
        if (active?.editor === editor) return;
        release();
        session.disconnect();
      });
      releases.set(session, release);
    };
  }, [editor, session]);
}

// ------------------------------------------------------------------ header

function ChatHeader({ layout, session }: { layout: ChatLayout; session: ChatSession }) {
  const keys = useEditorKeymap();
  const editor = useEditor();
  const protectLand = protectLandOn(editor, useEditorUiStore((s) => s.chatProtectLand));
  const navigate = useNavigate();
  const { worldId } = useRouteIds();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [historyAnchor, setHistoryAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const connected = session.live.connection === 'open';
  const chats = session.live.chats;
  const options = session.live.options;
  return (
    <Box sx={{ height: CHAT_HEADER_HEIGHT, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, pl: 1.25, pr: 0.5, borderBottom: 1, borderColor: 'editor.chromeBorder' }}>
      <AutoAwesomeIcon sx={{ fontSize: su(16), color: 'primary.main', flex: '0 0 auto' }} />
      <Typography noWrap sx={{ fontSize: su(13), fontWeight: 600, minWidth: 0 }}>
        Map chat
      </Typography>
      <Box sx={{ flex: 1 }} />
      <Tabs
        value={session.tab}
        onChange={(_, v: DockTab) => session.setTab(v)}
        sx={{ minHeight: su(30), '& .MuiTab-root': { minHeight: su(30), minWidth: 0, px: 1, py: 0, textTransform: 'none', fontSize: su(12) }, '& .MuiTabs-indicator': { height: `${Math.max(2, su(2))}px` } }}
      >
        <Tab value="chat" label="Chat" data-testid="chat-tab-chat" />
        <Tab value="activity" label="Activity" data-testid="chat-tab-activity" />
      </Tabs>
      <Tooltip title="Chat options">
        <IconButton size="small" aria-label="Chat options" aria-haspopup="menu" data-testid="chat-menu" onClick={(e) => setAnchor(e.currentTarget)}>
          <MoreHorizIcon sx={{ fontSize: su(18) }} />
        </IconButton>
      </Tooltip>
      <Tooltip title={withKey('Close the map chat', keys.keyFor('chat.toggle'))}>
        <IconButton size="small" aria-label="Close the map chat" data-testid="chat-close" onClick={closeChat}>
          <CloseIcon sx={{ fontSize: su(18) }} />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close} slotProps={{ paper: { sx: { minWidth: 260 } } }}>
        <MenuSection label="Conversations" first />
        <MenuItem
          data-testid="chat-new"
          disabled={!connected}
          onClick={() => {
            close();
            session.setTab('chat');
            session.newChat();
          }}
        >
          <ListItemIcon>
            <AddCommentOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="New chat" secondary="Saved per map; the old one stays in history" />
        </MenuItem>
        <MenuItem
          data-testid="chat-history"
          disabled={!connected}
          onClick={(e) => {
            setHistoryAnchor(anchor ?? e.currentTarget);
            close();
            session.listChats();
          }}
        >
          <ListItemIcon>
            <HistoryIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Chat history" secondary="This map's conversations" />
        </MenuItem>
        <MenuSection label="Safety" />
        <MenuItem
          data-testid="chat-protect-land-toggle"
          role="menuitemcheckbox"
          aria-checked={protectLand}
          onClick={() => {
            close();
            setProtectLand(editor, !protectLand);
          }}
          sx={{ alignItems: 'flex-start' }}
        >
          <ListItemIcon sx={{ mt: 0.25 }}>
            <Switch size="small" checked={protectLand} tabIndex={-1} sx={{ ml: -1 }} slotProps={{ input: { 'aria-hidden': true } }} />
          </ListItemIcon>
          <ListItemText
            primary="Protect land"
            secondary="The chat can't change the coastline or elevation of this map"
            slotProps={{ secondary: { sx: { whiteSpace: 'normal', maxWidth: 260 } } }}
          />
        </MenuItem>
        <MenuSection label="Advanced" />
        <MenuItem
          data-testid="chat-generators-toggle"
          role="menuitemcheckbox"
          aria-checked={options.generators}
          disabled={!connected || !session.live.chat}
          onClick={() => {
            close();
            session.setTab('chat');
            session.setOptions(options.generators ? { generators: false, allowPython: false } : { generators: true });
          }}
          sx={{ alignItems: 'flex-start' }}
        >
          <ListItemIcon sx={{ mt: 0.25 }}>
            <Switch size="small" checked={options.generators} tabIndex={-1} sx={{ ml: -1 }} slotProps={{ input: { 'aria-hidden': true } }} />
          </ListItemIcon>
          <ListItemText
            primary="Advanced: let Claude write generators"
            secondary="Uses more of your Claude plan · every run is asked first · scratch folder only"
            slotProps={{ secondary: { sx: { whiteSpace: 'normal', maxWidth: 260 } } }}
          />
        </MenuItem>
        {options.generators && options.allowPython && (
          <MenuItem
            data-testid="chat-generators-ask-again"
            onClick={() => {
              close();
              session.setOptions({ allowPython: false });
            }}
          >
            <ListItemIcon>
              <ReplayIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Ask before each run again" secondary="Python is allowed in this chat right now" />
          </MenuItem>
        )}
        <MenuSection label="Show chat as" />
        {CHAT_LAYOUTS.map((l) => (
          <MenuItem
            key={l}
            data-testid={`chat-layout-${l}`}
            selected={l === layout}
            onClick={() => {
              close();
              showChatAs(l);
            }}
          >
            <ListItemIcon>{l === layout ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
            <ListItemText primary={CHAT_LAYOUT_LABELS[l].label} secondary={CHAT_LAYOUT_LABELS[l].hint} />
          </MenuItem>
        ))}
        <MenuSection label="More" />
        <MenuItem
          data-testid="chat-settings"
          disabled={!worldId}
          onClick={() => {
            close();
            if (worldId) navigate(worldPath(worldId, '/settings?section=map-chat'));
          }}
        >
          <ListItemIcon>
            <SettingsOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Settings › Map chat" secondary="Model, status, what is sent" />
        </MenuItem>
        <MenuItem
          onClick={() => {
            close();
            toggleChat();
          }}
        >
          <ListItemText primary="Open / close the chat" />
          <MenuKey k={keys.keyFor('chat.toggle')} />
        </MenuItem>
      </Menu>
      <Menu anchorEl={historyAnchor} open={!!historyAnchor} onClose={() => setHistoryAnchor(null)} slotProps={{ paper: { sx: { minWidth: 280, maxHeight: 420 } } }}>
        <MenuSection label="Chat history" first />
        {!chats && <MenuItem disabled>Loading…</MenuItem>}
        {chats && !chats.length && <MenuItem disabled>No saved chats on this map yet</MenuItem>}
        {chats?.map((c) => (
          <MenuItem
            key={c.id}
            data-testid="chat-history-row"
            selected={c.id === session.live.chat?.id}
            onClick={() => {
              setHistoryAnchor(null);
              session.setTab('chat');
              session.openChat(c.id);
            }}
          >
            <ListItemText
              primary={c.title || 'Untitled chat'}
              secondary={`${new Date(c.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · ${c.messages} message${c.messages === 1 ? '' : 's'} · ${c.appliedPlans} applied`}
              slotProps={{ primary: { noWrap: true } }}
            />
            <Tooltip title="Delete this chat">
              <IconButton
                size="small"
                edge="end"
                aria-label={`Delete ${c.title}`}
                data-testid="chat-history-delete"
                onClick={(e) => {
                  e.stopPropagation();
                  if (window.confirm(`Delete the chat "${c.title || 'Untitled chat'}"? The map is not changed.`)) session.deleteChat(c.id);
                }}
              >
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}

// ------------------------------------------------------------------ W23: status / setup

const STATUS_TEXT: Partial<Record<MapChatStatusState, string>> = {
  checking: 'Checking Claude Code on this PC…',
  not_installed: 'Map chat uses Claude Code on this PC. Install it, run `claude` once and sign in, then press Retry.',
  not_signed_in: "Claude Code isn't signed in. Run `claude` and log in with your Claude account.",
  usage_limit: 'Your Claude usage limit is reached.',
  stopped: 'Claude Code stopped unexpectedly. Your map is fine.',
  offline: "Claude Code can't reach Claude. Your map is fine; try again when you're online.",
  disabled: 'Map chat is turned off on this server.',
};

function resetText(at: number | null | undefined): string {
  if (!at) return '';
  const d = new Date(at * 1000);
  const sameDay = d.toDateString() === new Date().toDateString();
  return ` It resets at ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}${sameDay ? '' : `, ${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`}.`;
}

/** The notice slot (W23): why the chat can't talk to Claude right now, with Retry. */
function ChatNotice({ session }: { session: ChatSession }) {
  const { connection, status } = session.live;
  let state: string;
  let text: string;
  let tone: 'info' | 'warning' | 'error' = 'warning';
  let retry = true;
  let setup = false;
  if (connection !== 'open') {
    state = connection === 'closed' ? 'backend' : 'connecting';
    text = connection === 'closed' ? "Can't reach WorldWatcher's backend. Your map is fine - retrying…" : 'Connecting…';
    tone = 'info';
    retry = connection === 'closed';
  } else if (status.state === 'ready') return null;
  else {
    state = status.state;
    text = (status.message || STATUS_TEXT[status.state] || 'Map chat is not available.') + (status.state === 'usage_limit' ? resetText(status.resetsAt) : '');
    if (status.state === 'checking') {
      tone = 'info';
      retry = false;
    }
    setup = status.state === 'not_installed' || status.state === 'not_signed_in';
    if (status.state === 'stopped') tone = 'error';
  }
  return (
    <Box
      data-testid="chat-status"
      data-state={state}
      role="status"
      sx={{ mx: 1.25, mt: 1, flex: '0 0 auto', border: 1, borderColor: (t: Theme) => alpha(t.palette[tone].main, 0.4), borderRadius: 1.5, px: 1.25, py: 1, bgcolor: (t: Theme) => alpha(t.palette[tone].main, t.palette.mode === 'dark' ? 0.1 : 0.06) }}
    >
      <Typography sx={{ fontSize: su(13) }}>
        {text.split('`').map((part, i) =>
          i % 2 ? (
            <Box key={i} component="code" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '0.92em', px: 0.25, borderRadius: 0.5, bgcolor: 'action.hover' }}>
              {part}
            </Box>
          ) : (
            part
          ),
        )}
      </Typography>
      {(retry || setup) && (
        <Box sx={{ display: 'flex', gap: 0.75, mt: 0.75, justifyContent: 'flex-end' }}>
          {setup && (
            <Button size="small" href={SETUP_URL} target="_blank" rel="noreferrer" sx={{ textTransform: 'none', fontSize: su(12) }}>
              How to set it up
            </Button>
          )}
          {retry && (
            <Button size="small" variant="outlined" onClick={() => session.retry()} data-testid="chat-retry" sx={{ textTransform: 'none', fontSize: su(12) }}>
              {status.state === 'usage_limit' ? 'Check again' : 'Retry'}
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}

// ------------------------------------------------------------------ the conversation

/** W17: nothing said yet. */
function EmptyChat({ session }: { session: ChatSession }) {
  const undoKey = useEditorKeymap().keyFor('edit.undo');
  return (
    <Box data-testid="chat-empty" sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, px: 0.5, pt: 2 }}>
      <AutoAwesomeIcon sx={{ fontSize: su(26), color: 'primary.main' }} />
      <Box>
        <Typography sx={{ fontSize: su(15), fontWeight: 600, fontFamily: (t: Theme) => t.palette.atlas.displayFont }}>Describe the map you want.</Typography>
        <Typography sx={{ fontSize: su(13), color: 'text.secondary', mt: 0.25 }}>
          I build it with your editor's tools, so everything stays editable and one {undoKey || 'undo'} undoes it. You see the plan first.
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }}>
        {CHAT_SUGGESTIONS.map((s) => (
          <Chip key={s} size="small" variant="outlined" label={s} data-testid="chat-suggestion" onClick={() => session.replaceDraft(s)} sx={{ fontSize: su(12) }} />
        ))}
      </Box>
      <Typography sx={{ fontSize: su(12), color: 'text.secondary' }}>Tip: paste or drop a sketch to set the coastline.</Typography>
    </Box>
  );
}

function Conversation({ session }: { session: ChatSession }) {
  const { chat, turn, turnError } = session.live;
  const messages = chat?.messages ?? [];
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // Follow the bottom while the DM is there (a streamed reply, a new card); leave them be when
  // they scrolled up to read.
  useEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });
  return (
    <Box
      ref={ref}
      data-testid="chat-conversation"
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
      sx={{ flex: 1, minHeight: 0, overflow: 'auto', px: 1.25, py: 1.25, display: 'flex', flexDirection: 'column', gap: 1.25 }}
    >
      {chat && messages.length > 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.disabled' }}>
          <Divider sx={{ flex: 1 }} />
          <Typography data-testid="chat-title" noWrap sx={{ fontSize: su(11), letterSpacing: '0.06em', textTransform: 'uppercase', maxWidth: '70%' }}>
            {chat.title || 'Untitled chat'}
          </Typography>
          <Divider sx={{ flex: 1 }} />
        </Box>
      )}
      {!messages.length && !turn && <EmptyChat session={session} />}
      {messages.map((m, i) =>
        m.role === 'user' ? (
          <UserBubble key={i} message={m} thumbs={session.thumbs} />
        ) : (
          <Box key={i} sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            {m.runs?.map((r) => <RunCard key={r.runId} run={r} session={session} />)}
            {m.text && <AssistantBubble text={m.text} />}
            {m.plan && <PlanCard plan={m.plan} outcome={m.outcome} session={session} />}
          </Box>
        ),
      )}
      {turn?.runs?.map((r) => <RunCard key={r.runId} run={r} session={session} />)}
      {session.live.permission && <PermissionCard key={session.live.permission.requestId} permission={session.live.permission} session={session} />}
      {turn && <ThinkingBubble line={session.live.permission && !session.live.permission.answer ? 'Waiting for you to allow or deny the script…' : turn.plan ? `Checking the plan “${turn.plan.title}”…` : turn.thinking} text={turn.text} onStop={() => session.stop()} />}
      {turnError && (
        <Typography data-testid="chat-turn-error" sx={{ fontSize: su(12), color: 'warning.main', px: 0.5 }}>
          {turnError}
        </Typography>
      )}
    </Box>
  );
}

const contextChipSx = { fontSize: su(11), height: su(22), color: 'text.secondary', borderColor: 'editor.chromeBorder', maxWidth: '100%' } as const;

/** Plan 12 S1: the calm line above the composer - what this message is bound by. "Land protected"
 * (a click offers Off), "Area: <selection> ✕" (what a send will keep changes inside), and UI10's
 * generators chip. Nothing shows when none applies. */
function ContextLine({ session }: { session: ChatSession }) {
  const editor = useEditor();
  useEditorVersion(); // a selection change (the area) or the first land (the default) emits
  const protectLand = protectLandOn(editor, useEditorUiStore((s) => s.chatProtectLand));
  const area = session.currentArea();
  const generators = session.live.options.generators;
  if (!protectLand && !area && !generators) return null;
  return (
    <Box data-testid="chat-context-line" sx={{ flex: '0 0 auto', px: 1.25, pt: 0.5, display: 'flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }}>
      {protectLand && <ProtectLandChip editor={editor} />}
      {area && (
        <Tooltip disableInteractive title={`Changes are kept inside ${area.label} (x ${area.x}, y ${area.y}, ${area.width}×${area.height} px). ✕ sends to the whole map.`}>
          <Chip
            size="small"
            variant="outlined"
            icon={<CropFreeIcon sx={{ fontSize: `${su(14)}px !important` }} />}
            label={areaChipText(area)}
            data-testid="chat-area-chip"
            onDelete={() => session.dismissArea(area)}
            deleteIcon={<CloseIcon aria-label="Send to the whole map" data-testid="chat-area-clear" sx={{ fontSize: `${su(14)}px !important` }} />}
            sx={contextChipSx}
          />
        </Tooltip>
      )}
      {generators && <GeneratorsChip session={session} />}
    </Box>
  );
}

function ProtectLandChip({ editor }: { editor: Editor }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Tooltip disableInteractive title="Protect land is on: the chat can't change the coastline or elevation of this map. Click to turn it off.">
        <Chip
          size="small"
          variant="outlined"
          icon={<LockOutlinedIcon sx={{ fontSize: `${su(13)}px !important` }} />}
          label="Land protected"
          data-testid="chat-protect-land-chip"
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={contextChipSx}
        />
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)} slotProps={{ paper: { sx: { minWidth: 220 } } }}>
        <MenuItem
          data-testid="chat-protect-land-off"
          onClick={() => {
            setAnchor(null);
            setProtectLand(editor, false);
          }}
        >
          <ListItemText primary="Turn Protect land off" secondary="The chat may then plan land and elevation changes" />
        </MenuItem>
      </Menu>
    </>
  );
}

/** UI10: a calm chip while Claude may write generators; a click offers Off. */
function GeneratorsChip({ session }: { session: ChatSession }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { allowPython } = session.live.options;
  return (
    <>
      <Tooltip disableInteractive title="Claude may write and run Python scripts in this chat's scratch folder. Click to turn it off.">
        <Chip
          size="small"
          variant="outlined"
          icon={<TerminalIcon sx={{ fontSize: `${su(14)}px !important` }} />}
          label={allowPython ? 'Generators on · python allowed' : 'Generators on · every run asked'}
          data-testid="chat-generators-on"
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={contextChipSx}
        />
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)} slotProps={{ paper: { sx: { minWidth: 220 } } }}>
        <MenuItem
          data-testid="chat-generators-off"
          onClick={() => {
            setAnchor(null);
            session.setOptions({ generators: false, allowPython: false });
          }}
        >
          <ListItemText primary="Turn generators off" secondary="Claude goes back to the editor's own tools" />
        </MenuItem>
        {allowPython && (
          <MenuItem
            onClick={() => {
              setAnchor(null);
              session.setOptions({ allowPython: false });
            }}
          >
            <ListItemText primary="Ask before each run again" />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

// ------------------------------------------------------------------ the dock

export function ChatDock({ layout }: { layout: ChatLayout }) {
  const editor = useEditor();
  const session = useChatSession(editor);
  const [dropping, setDropping] = useState(false);
  useChatConnection(editor, session);

  // Full screen: Esc returns to the previous layout - unless something else used it (the active
  // tool's Esc, a menu, a dialog). The page's key handler runs on the same window event, so the
  // check waits for the event to finish.
  useEffect(() => {
    if (layout !== 'full') return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target as HTMLElement | null;
      if (editorKeyBlocked(t, e.key) || inOpenModal(t)) return;
      window.setTimeout(() => {
        if (!e.defaultPrevented) leaveFullScreenChat();
      }, 0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [layout]);

  // Ctrl+J while typing in the composer: the page's handler leaves text fields alone, so the
  // dock answers its own toggle key there.
  const onKeyDown = (e: KeyboardEvent) => {
    if (!editorKeyBlocked(e.target as HTMLElement, e.key)) return;
    const key = keyFromEvent(e.nativeEvent);
    if (key && editorKeyIndex(editor).get(key) === 'chat.toggle') {
      e.preventDefault();
      toggleChat();
    }
  };

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  return (
    <Box
      data-testid="chat-dock"
      data-layout={layout}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (!hasFiles(e) || session.tab !== 'chat') return;
        e.preventDefault();
        if (!dropping) setDropping(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropping(false);
      }}
      onDrop={(e) => {
        setDropping(false);
        if (session.tab !== 'chat') return;
        const files = imageFiles(e.dataTransfer.files);
        if (!files.length) return;
        e.preventDefault();
        session.addFiles(files);
      }}
      sx={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', bgcolor: 'editor.chrome' }}
    >
      <ChatHeader layout={layout} session={session} />
      {session.tab === 'chat' ? (
        <>
          <ChatNotice session={session} />
          <Conversation session={session} />
          <ContextLine session={session} />
          <ChatComposer session={session} />
        </>
      ) : (
        <ActivityPanel editor={editor} session={session} />
      )}
      {dropping && (
        <Box
          sx={{
            position: 'absolute',
            inset: su(6),
            pointerEvents: 'none',
            display: 'grid',
            placeItems: 'center',
            borderRadius: 2,
            border: 2,
            borderStyle: 'dashed',
            borderColor: 'primary.main',
            bgcolor: (t: Theme) => alpha(t.palette.primary.main, 0.08),
          }}
        >
          <Typography sx={{ fontSize: su(14), fontWeight: 600, color: 'primary.main' }}>Drop to attach to the chat</Typography>
        </Box>
      )}
    </Box>
  );
}
