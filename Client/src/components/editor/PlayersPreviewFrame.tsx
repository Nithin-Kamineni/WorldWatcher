/** While "Preview as players" is on, the canvas gets an amber frame and says so (Plan/11 W9).
 *
 * The preview hides GM-only layers, GM-only pins and everything under the unexplored blackout -
 * which looks exactly like a map that has lost content. The one thing that must never happen is
 * forgetting it is on, so it is impossible to miss and one click to leave. The view cluster's eye
 * turns amber at the same time; this is the part you cannot look past. */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { findUnexploredLayer } from '../../editor/core/document/unexplored';
import { setUnexploredPreview, unexploredUi } from '../../editor/core/unexplored/unexploredActions';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

export function PlayersPreviewFrame() {
  const editor = useEditor();
  useEditorVersion();
  if (editor.doc.mode !== 'atlas' || !findUnexploredLayer(editor.doc)) return null;
  if (!unexploredUi(editor).preview) return null;
  return (
    <Box data-testid="players-preview-frame" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 15, border: 2, borderColor: 'warning.main' }}>
      <Box
        sx={{
          position: 'absolute',
          top: su(10),
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.5,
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
        <VisibilityIcon sx={{ fontSize: su(16), color: 'warning.main' }} />
        <Typography variant="caption" noWrap>
          Previewing as players · GM-only layers and pins hidden · unexplored blacked out
        </Typography>
        <Button size="small" onClick={() => setUnexploredPreview(editor, false)} data-testid="players-preview-back" sx={{ textTransform: 'none', fontSize: su(12), whiteSpace: 'nowrap' }}>
          Back to GM
        </Button>
      </Box>
    </Box>
  );
}
