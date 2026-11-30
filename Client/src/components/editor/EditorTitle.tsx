import { useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import InputBase from '@mui/material/InputBase';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import EditIcon from '@mui/icons-material/Edit';
import { renameProject } from '../../editor/io/docOps';
import { useEditor } from './EditorContext';

/** The editor's title, renamable in place (Phase 9, ED1a): click (or Enter on it), type, Enter
 * saves, Esc cancels, clicking away saves. The URL slug follows the new name. */
export function EditorTitle() {
  const editor = useEditor();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const commit = async () => {
    const name = draft?.trim();
    setDraft(null);
    if (!name || name === editor.name) return;
    setBusy(true);
    try {
      await renameProject(editor, name);
    } catch (e) {
      editor.notify(`Could not rename: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (draft !== null)
    return (
      <InputBase
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') void commit();
          else if (e.key === 'Escape') setDraft(null);
        }}
        inputProps={{ 'aria-label': 'Map name', maxLength: 200, 'data-testid': 'editor-title-input' }}
        sx={{ fontWeight: 600, fontSize: '1rem', width: '28vw', px: 1, borderRadius: 1, bgcolor: 'action.hover', boxShadow: (t) => `inset 0 0 0 2px ${t.palette.primary.main}` }}
      />
    );
  return (
    <Tooltip title="Rename the map">
      <Box
        component="button"
        type="button"
        onClick={() => setDraft(editor.name)}
        data-testid="editor-title-button"
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          maxWidth: '30vw',
          px: 1,
          py: 0.25,
          border: 0,
          borderRadius: 1,
          bgcolor: 'transparent',
          color: 'inherit',
          font: 'inherit',
          cursor: 'text',
          '&:hover': { bgcolor: 'action.hover' },
          '&:hover .title-edit': { opacity: 0.7 },
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
        }}
      >
        <Typography variant="subtitle1" noWrap sx={{ fontWeight: 600 }} data-testid="editor-title">
          {editor.name}
        </Typography>
        {busy ? <CircularProgress size={12} /> : <EditIcon className="title-edit" sx={{ fontSize: 14, opacity: 0, transition: 'opacity 120ms' }} />}
      </Box>
    </Tooltip>
  );
}
