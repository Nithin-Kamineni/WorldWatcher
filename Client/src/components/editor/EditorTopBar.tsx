import { memo, useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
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
import { EditorTitle } from './EditorTitle';
import { EditorViewMenu } from './EditorViewMenu';
import { SnapshotsButton } from './SnapshotsButton';
import { useEditorKeymap, withKey } from './editorKeymap';
import { EditorHelpButton } from './EditorUxHost';
import { GlobeViewSwitch } from './GlobeChrome';
import { UnexploredPreviewButton } from './UnexploredControls';

// The top bar re-renders on every editor emit (a stroke's end included). These children read their
// own stores, so memo keeps them out of that render: before it, the Phase 9 chrome made the
// stroke-end commit ~21 ms - one dropped frame per light drag in battlemap.perf at 240 Hz.
const ViewMenuMemo = memo(EditorViewMenu);
const SnapshotsMemo = memo(SnapshotsButton);
const HelpMemo = memo(EditorHelpButton);
const ExportOptionsMemo = memo(ExportOptionsButton);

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
  onExport: (opts?: { options?: boolean; tab?: 'image' | 'print' }) => void;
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
  const keys = useEditorKeymap();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 5000);
    return () => window.clearInterval(t);
  }, []);
  const notice = useCallback((m: string, s?: 'info' | 'warning' | 'error' | 'success') => editor.notify(m, s), [editor]);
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
      <EditorTitle />
      <Chip size="small" label={editor.doc.mode === 'atlas' ? 'Atlas' : 'Battlemap'} />
      <EditorMapMenu />
      <ViewMenuMemo />
      <Box sx={{ flex: 1 }} />
      <GlobeViewSwitch />
      <UnexploredPreviewButton />
      <Tooltip title={h.cursor > 0 ? withKey(`Undo ${h.labels[h.cursor - 1]}`, keys.keyFor('edit.undo')) : 'Nothing to undo yet - every change you make can be undone here'}>
        <span data-tour="editor-undo">
          <IconButton size="small" aria-label="Undo" disabled={h.cursor === 0} onClick={() => void editor.undo()}>
            <UndoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={h.cursor < h.labels.length ? withKey(`Redo ${h.labels[h.cursor]}`, keys.keyFor('edit.redo')) : 'Nothing to redo - undo something first'}>
        <span>
          <IconButton size="small" aria-label="Redo" disabled={h.cursor >= h.labels.length} onClick={() => void editor.redo()}>
            <RedoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Box data-testid="save-status" data-status={status} sx={{ mx: 1 }}>
        {saveChip}
      </Box>
      <SnapshotsMemo onNotice={notice} />
      {extra}
      <Tooltip title={exportDisabled ?? withKey('Render the map at full size to a PNG', keys.keyFor('project.export'))}>
        <span>
          <Button size="small" variant="contained" startIcon={<DownloadIcon />} onClick={() => onExport()} disabled={!!exportDisabled}>
            Export
          </Button>
        </span>
      </Tooltip>
      <ExportOptionsMemo onExport={onExport} disabled={!!exportDisabled} />
      <HelpMemo />
    </Box>
  );
}
