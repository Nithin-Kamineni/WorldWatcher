import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloudDoneIcon from '@mui/icons-material/CloudDone';
import CloudOffIcon from '@mui/icons-material/CloudOff';
import CloudSyncIcon from '@mui/icons-material/CloudSync';
import DownloadIcon from '@mui/icons-material/Download';
import RedoIcon from '@mui/icons-material/Redo';
import UndoIcon from '@mui/icons-material/Undo';
import { EDITOR_TOPBAR_HEIGHT } from '../../theme/layout';
import { useEditor, useEditorVersion } from './EditorContext';
import { EditorMapMenu, ExportOptionsButton } from './EditorMapMenu';

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  return `${Math.round(s / 60)} min ago`;
}

/** Top bar (Plan/06 §1): back, title, mode, undo/redo, save state, export. */
export function EditorTopBar({
  backTo,
  backLabel,
  onExport,
  exportDisabled,
  onBack,
  extra,
  lead,
}: {
  backTo: string;
  backLabel: string;
  onExport: (opts?: { grid?: boolean }) => void;
  exportDisabled?: string;
  /** Phase 8: leaving runs this instead of the plain link (publish on the way out); it navigates. */
  onBack?: () => void;
  /** Phase 8: the Publish controls, before Export. */
  extra?: ReactNode;
  /** Phase 8: the detail-map breadcrumb (world -> region -> city), before the title. */
  lead?: ReactNode;
}) {
  const editor = useEditor();
  useEditorVersion();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 5000);
    return () => window.clearInterval(t);
  }, []);
  const h = editor.history.snapshot();
  const status = editor.status;
  const saveChip =
    status === 'saving' ? (
      <Chip size="small" icon={<CloudSyncIcon />} label="Saving…" />
    ) : status === 'saved' ? (
      <Chip size="small" icon={<CloudDoneIcon />} label={editor.lastSavedAt ? `Saved ${ago(Date.now() - editor.lastSavedAt)}` : 'Saved'} variant="outlined" />
    ) : status === 'dirty' ? (
      <Chip size="small" label="Unsaved changes" variant="outlined" />
    ) : status === 'conflict' ? (
      <Chip size="small" color="warning" icon={<CloudOffIcon />} label="Changed in another tab" />
    ) : (
      <Tooltip title={`${editor.lastError ?? 'Save failed'} - retrying; your work is kept on this PC meanwhile.`}>
        <Chip size="small" color="error" icon={<CloudOffIcon />} label="Not saved - retrying" />
      </Tooltip>
    );

  return (
    <Box
      component="header"
      sx={{ height: EDITOR_TOPBAR_HEIGHT, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, px: 1, borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}
    >
      <Tooltip title={backLabel}>
        <IconButton
          component={RouterLink}
          to={backTo}
          aria-label={backLabel}
          size="small"
          data-testid="editor-back"
          onClick={(e: MouseEvent) => {
            if (!onBack || e.ctrlKey || e.metaKey || e.button !== 0) return;
            e.preventDefault();
            onBack();
          }}
        >
          <ArrowBackIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {lead}
      <Typography variant="subtitle1" noWrap sx={{ fontWeight: 600, maxWidth: '30vw' }} data-testid="editor-title">
        {editor.name}
      </Typography>
      <Chip size="small" label={editor.doc.mode === 'atlas' ? 'Atlas' : 'Battlemap'} />
      <EditorMapMenu />
      <Box sx={{ flex: 1 }} />
      <Tooltip title={h.cursor > 0 ? `Undo ${h.labels[h.cursor - 1]} (Ctrl+Z)` : 'Nothing to undo'}>
        <span>
          <IconButton size="small" aria-label="Undo" disabled={h.cursor === 0} onClick={() => void editor.undo()}>
            <UndoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={h.cursor < h.labels.length ? `Redo ${h.labels[h.cursor]} (Ctrl+Shift+Z)` : 'Nothing to redo'}>
        <span>
          <IconButton size="small" aria-label="Redo" disabled={h.cursor >= h.labels.length} onClick={() => void editor.redo()}>
            <RedoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Box data-testid="save-status" data-status={status} sx={{ mx: 1 }}>
        {saveChip}
      </Box>
      {extra}
      <Tooltip title={exportDisabled ?? 'Render the map at full size to a PNG (Ctrl+E)'}>
        <span>
          <Button size="small" variant="contained" startIcon={<DownloadIcon />} onClick={() => onExport()} disabled={!!exportDisabled}>
            Export
          </Button>
        </span>
      </Tooltip>
      <ExportOptionsButton onExport={onExport} disabled={!!exportDisabled} />
    </Box>
  );
}
