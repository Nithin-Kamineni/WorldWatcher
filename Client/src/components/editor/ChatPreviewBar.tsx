/** While a map chat plan applies or previews, the canvas gets an amber frame and a bar that says
 * so (Plan/11 §5.8): "Previewing map chat · Keep / Discard", or "Applying map chat · step 3 of 8 ·
 * Stop". Like the players preview, it is impossible to miss - a preview looks exactly like a
 * finished map. It reads the chat's tiny bus (chat/chatPreviewBus.ts), never the chat itself, so
 * the editor page does not load the chat to draw it, and it stays up if the dock closes. */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { su } from '../../theme/uiScale';
import { useChatPreviewBar } from './chat/chatPreviewBus';
import { useEditor } from './EditorContext';

const btn = { textTransform: 'none', fontSize: su(12), whiteSpace: 'nowrap', minWidth: 0 } as const;

export function ChatPreviewBar() {
  const editor = useEditor();
  const bar = useChatPreviewBar(editor.projectId);
  if (!bar) return null;
  const applying = bar.status === 'applying';
  return (
    <Box data-testid="chat-preview-frame" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 16, border: 2, borderColor: 'warning.main' }}>
      <Box
        data-testid="chat-preview-bar"
        data-status={bar.status}
        sx={{
          position: 'absolute',
          top: su(10),
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          pl: 1.5,
          pr: 0.75,
          py: 0.5,
          borderRadius: `${su(10)}px`,
          bgcolor: 'editor.glass',
          backdropFilter: (t) => t.palette.editor.glassBlur,
          border: 1,
          borderColor: 'warning.main',
          boxShadow: (t) => t.palette.editor.glassShadow,
          pointerEvents: 'auto',
          maxWidth: 'calc(100% - 32px)',
        }}
      >
        {applying ? <CircularProgress size={su(14)} thickness={5} color="warning" /> : <AutoAwesomeIcon sx={{ fontSize: su(16), color: 'warning.main' }} />}
        <Typography variant="caption" noWrap sx={{ minWidth: 0 }}>
          {applying ? `Applying map chat · step ${Math.max(1, bar.step)} of ${bar.total}` : `Previewing map chat · ${bar.title}`}
        </Typography>
        {applying ? (
          <Button size="small" onClick={bar.stop} data-testid="chat-preview-bar-stop" sx={btn}>
            Stop
          </Button>
        ) : (
          <>
            <Button size="small" onClick={bar.discard} data-testid="chat-preview-bar-discard" sx={btn}>
              Discard
            </Button>
            <Button size="small" variant="contained" color="warning" disableElevation onClick={bar.keep} data-testid="chat-preview-bar-keep" sx={btn}>
              Keep
            </Button>
          </>
        )}
      </Box>
    </Box>
  );
}
