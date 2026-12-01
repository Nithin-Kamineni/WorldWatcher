/** The map chat dock (Plan/11 §5.2-5.9, D15, D18): ONE component, mounted in one of three slots -
 * a fourth inspector tab ("In the panel", the default), its own column ("Beside the map") or the
 * left of the editor ("Full screen"). Everything it shows lives in the map's ChatSession or the
 * map's ActivityLog, outside React, so a layout switch (a remount elsewhere) loses nothing.
 *
 * This phase is the "coming soon" version: the Chat tab is a notice plus a STATIC sample
 * conversation (every bubble and card tagged Example, nothing moves, nothing touches the map) and
 * a composer that works except for sending. The Activity tab is real.
 *
 * Cost: nothing while closed (not mounted - the page reads only `chatOpen` / `chatLayout`). Open,
 * it has no frame loop and no editor subscription; the Activity tab subscribes to the log and to
 * the history's newest step, i.e. it renders once per batch. */
import { useEffect, useState, type DragEvent, type KeyboardEvent } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { keyFromEvent } from '../../../editor/core/keymap/keys';
import { CHAT_LAYOUTS, type ChatLayout } from '../../../store/useEditorUiStore';
import { su } from '../../../theme/uiScale';
import { useEditor } from '../EditorContext';
import { editorKeyBlocked, editorKeyIndex, inOpenModal, useEditorKeymap, withKey } from '../editorKeymap';
import { MenuKey, MenuSection } from '../MenuBits';
import { ActivityPanel } from './ActivityPanel';
import { SampleMessageView } from './ChatCards';
import { ChatComposer } from './ChatComposer';
import { CHAT_LAYOUT_LABELS, closeChat, leaveFullScreenChat, showChatAs, toggleChat } from './chatDockState';
import { imageFiles, type ChatSession, type DockTab } from './chatSession';
import { CHAT_SUGGESTIONS, SAMPLE_CONVERSATION } from './sampleConversation';
import { useChatSession } from './useChatSession';

const CHAT_HEADER_HEIGHT = su(44);

function ChatHeader({ layout, session }: { layout: ChatLayout; session: ChatSession }) {
  const keys = useEditorKeymap();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <Box sx={{ height: CHAT_HEADER_HEIGHT, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, pl: 1.25, pr: 0.5, borderBottom: 1, borderColor: 'editor.chromeBorder' }}>
      <AutoAwesomeIcon sx={{ fontSize: su(16), color: 'primary.main', flex: '0 0 auto' }} />
      <Typography noWrap sx={{ fontSize: su(13), fontWeight: 600, minWidth: 0 }}>
        Map chat
      </Typography>
      <Tooltip title="Map chat is coming. The Activity tab already works.">
        <Chip
          label="Preview"
          size="small"
          data-testid="chat-preview-badge"
          sx={{ height: su(18), fontSize: su(10), fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', bgcolor: (t: Theme) => alpha(t.palette.primary.main, 0.14), color: 'primary.main', '& .MuiChip-label': { px: 0.75 } }}
        />
      </Tooltip>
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
        <MenuSection label="Show chat as" first />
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
        <MenuSection label="Conversations" />
        <MenuItem disabled>
          <ListItemText primary="New chat" secondary="When the chat is connected" />
        </MenuItem>
        <MenuItem disabled>
          <ListItemText primary="Chat history" secondary="Saved per map, when the chat is connected" />
        </MenuItem>
        <MenuSection label="Keys" />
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
    </Box>
  );
}

/** W23: the coming-soon notice, then the W17 starters (they fill the composer - which is real),
 * then the sample conversation. */
function ChatPreview({ session }: { session: ChatSession }) {
  const undoKey = useEditorKeymap().keyFor('edit.undo');
  return (
    <Box data-testid="chat-preview" sx={{ flex: 1, minHeight: 0, overflow: 'auto', px: 1.25, py: 1.25, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box
        data-testid="chat-coming-soon"
        sx={{ border: 1, borderColor: (t: Theme) => alpha(t.palette.primary.main, 0.35), borderRadius: 1.5, px: 1.5, py: 1.25, bgcolor: (t: Theme) => alpha(t.palette.primary.main, t.palette.mode === 'dark' ? 0.1 : 0.06) }}
      >
        <Typography sx={{ fontSize: su(13), fontWeight: 600, mb: 0.25 }}>Map chat is coming.</Typography>
        <Typography sx={{ fontSize: su(13), color: 'text.secondary' }}>
          This is a sample conversation that shows how it will work. Nothing here changes your map. You'll describe the map, it builds it with your editor's own tools, and one undo{undoKey ? ` (${undoKey})` : ''} takes it all back.
        </Typography>
        <Typography sx={{ fontSize: su(13), color: 'text.secondary', mt: 0.5 }}>
          The{' '}
          <Box component="button" type="button" onClick={() => session.setTab('activity')} data-testid="chat-open-activity" sx={{ all: 'unset', cursor: 'pointer', color: 'primary.main', textDecoration: 'underline' }}>
            Activity
          </Box>{' '}
          tab already works.
        </Typography>
      </Box>
      <Box>
        <Typography sx={{ fontSize: su(12), color: 'text.secondary', mb: 0.5 }}>Try a starter - it fills the box below:</Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
          {CHAT_SUGGESTIONS.map((s) => (
            <Chip key={s} size="small" variant="outlined" label={s} data-testid="chat-suggestion" onClick={() => session.replaceDraft(s)} sx={{ fontSize: su(12) }} />
          ))}
        </Box>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.disabled' }}>
        <Box sx={{ flex: 1, borderTop: 1, borderColor: 'editor.chromeBorder' }} />
        <Typography sx={{ fontSize: su(11), letterSpacing: '0.06em', textTransform: 'uppercase' }}>Sample conversation</Typography>
        <Box sx={{ flex: 1, borderTop: 1, borderColor: 'editor.chromeBorder' }} />
      </Box>
      {SAMPLE_CONVERSATION.map((m, i) => (
        <SampleMessageView key={i} m={m} />
      ))}
    </Box>
  );
}

export function ChatDock({ layout }: { layout: ChatLayout }) {
  const editor = useEditor();
  const session = useChatSession(editor);
  const [dropping, setDropping] = useState(false);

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
          <ChatPreview session={session} />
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
