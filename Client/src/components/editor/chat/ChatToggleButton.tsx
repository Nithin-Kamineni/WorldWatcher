/** The top bar's ✦ Map chat button (Plan/11 §3.7 item 5, D18): opens or closes the map chat in
 * its current layout - the same action as its key and View ▾ › Map chat. Until the chat is wired
 * it carries a small "soon" badge. It reads two store fields, so it re-renders only when the chat
 * opens, closes or moves. */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import { alpha, type Theme } from '@mui/material/styles';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { useEditorUiStore } from '../../../store/useEditorUiStore';
import { su } from '../../../theme/uiScale';
import { useEditorKeymap, withKey } from '../editorKeymap';
import { toggleChat } from './chatDockState';

export function ChatToggleButton() {
  const open = useEditorUiStore((s) => s.chatOpen && !s.panelsHidden);
  const keys = useEditorKeymap();
  return (
    <Tooltip title={withKey(open ? 'Close the map chat' : 'Map chat - coming soon: a preview of the chat, and a live log of automated changes', keys.keyFor('chat.toggle'))}>
      <Button
        size="small"
        onClick={toggleChat}
        data-testid="chat-toggle"
        aria-pressed={open}
        startIcon={<AutoAwesomeIcon sx={{ fontSize: `${su(16)}px !important` }} />}
        sx={{
          ml: 1,
          textTransform: 'none',
          color: open ? 'primary.main' : 'text.primary',
          bgcolor: (t: Theme) => (open ? alpha(t.palette.primary.main, 0.12) : 'transparent'),
          whiteSpace: 'nowrap',
        }}
      >
        Map chat
        <Box
          component="span"
          aria-label="coming soon"
          data-testid="chat-toggle-soon"
          sx={{
            ml: 0.75,
            px: 0.5,
            borderRadius: 0.75,
            fontSize: su(9),
            lineHeight: 1.6,
            fontWeight: 700,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
            color: 'primary.main',
            bgcolor: (t: Theme) => alpha(t.palette.primary.main, 0.14),
          }}
        >
          soon
        </Box>
      </Button>
    </Tooltip>
  );
}
