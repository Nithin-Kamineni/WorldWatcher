import { memo, useCallback, type MouseEvent, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { EDITOR_TOPBAR_HEIGHT } from '../../theme/layout';
import { useEditor } from './EditorContext';
import { EditorMapMenu } from './EditorMapMenu';
import { EditorTitleBlock } from './EditorTitleBlock';
import { EditorViewMenu } from './EditorViewMenu';
import { HistoryControls } from './HistoryPopover';
import { ChatToggleButton } from './chat/ChatToggleButton';

/** The top bar (Plan/11 §3.7, W1 / W2): eight controls, in five jobs, left to right.
 *
 *   ←  Title ▾        Map ▾  View ▾              ↶ ↷ ▾    ✦ Map chat    ● Publish ▾
 *      mode · saved
 *
 * It held fifteen before UI1 - navigation, file operations, history, view state and output all
 * competing in one row, three of them status chips that looked like buttons. What left: the mode
 * and save chips became the title's subtitle, view state went to the canvas (the view cluster),
 * Snapshots went into the History popover, Detail map and the Wonderdraft chip into the Map menu,
 * Export into the Publish split button, and `?` into the status bar.
 *
 * Cost: this re-renders on every editor emit (a stroke's end included), so each child that reads
 * editor state does it itself behind `memo` - before that the Phase 9 chrome made the stroke-end
 * commit ~21 ms, one dropped frame per light drag in battlemap.perf at 240 Hz. */
const MapMenuMemo = memo(EditorMapMenu);
const ViewMenuMemo = memo(EditorViewMenu);
const TitleMemo = memo(EditorTitleBlock);
const HistoryMemo = memo(HistoryControls);
const ChatToggleMemo = memo(ChatToggleButton);

export function EditorTopBar({
  backTo,
  backLabel,
  worldId,
  onBack,
  onNotice,
  onImportReport,
  run,
  output,
}: {
  backTo: string;
  backLabel: string;
  worldId: string;
  /** Phase 8: leaving runs this instead of the plain link (publish on the way out); it navigates. */
  onBack?: () => void;
  onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void;
  /** Wonderdraft imports only: opens the import report (Map menu › Reference). */
  onImportReport?: () => void;
  /** Run a keymap binding, so a menu item and its key are the same code path. */
  run: (binding: string) => void;
  /** The output split button: Publish ▾ on atlas maps, Send to map ▾ on battlemaps. */
  output?: ReactNode;
}) {
  const editor = useEditor();
  const notice = useCallback((m: string, s?: 'success' | 'info' | 'warning' | 'error') => onNotice(m, s), [onNotice]);

  return (
    <Box
      component="header"
      sx={{ height: EDITOR_TOPBAR_HEIGHT, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 1, px: 1, borderBottom: 1, borderColor: 'editor.chromeBorder', bgcolor: 'editor.chrome' }}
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
      <TitleMemo worldId={worldId} />
      <Box sx={{ display: 'flex', alignItems: 'center', ml: 1 }}>
        <MapMenuMemo worldId={worldId} onNotice={notice} onImportReport={onImportReport} />
        <ViewMenuMemo run={run} />
      </Box>
      <Box sx={{ flex: 1 }} />
      <HistoryMemo onNotice={notice} />
      {/* Plan/11 UI8 (§3.7 item 5, D18): the ✦ Map chat button, between history and output. */}
      <ChatToggleMemo />
      <Box sx={{ ml: 1, display: 'flex', alignItems: 'center' }} data-mode={editor.doc.mode}>
        {output}
      </Box>
    </Box>
  );
}
