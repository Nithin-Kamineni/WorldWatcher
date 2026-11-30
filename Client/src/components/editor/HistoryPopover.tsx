/** Undo, Redo and the History popover (Plan/11 §3.7 item 4, W11).
 *
 * Undo and Redo stay as buttons - they are the most-used controls in the bar - and the small ▾
 * beside them opens everything else history: the named steps (click one to rewind or replay to
 * it), then snapshots, then what undo is costing. Snapshots moved here from their own top-bar
 * button because a snapshot IS history, one the DM has named.
 *
 * Rewinding to a step is N undos (or N redos); each is a real step, so the popover is a shortcut
 * for holding Ctrl+Z, never a different mechanism. */
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Popover from '@mui/material/Popover';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import PowerIcon from '@mui/icons-material/Power';
import RedoIcon from '@mui/icons-material/Redo';
import UndoIcon from '@mui/icons-material/Undo';
import { su } from '../../theme/uiScale';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { useEditor, useEditorVersion } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';
import { SnapshotsPanel } from './SnapshotsPanel';

/** The newest steps first; more than this and the popover becomes a scroll of its own. */
const STEPS_SHOWN = 30;

function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

const mb = (b: number) => `${Math.round(b / 1048576)} MB`;

export function HistoryControls({ onNotice }: { onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void }) {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [rewinding, setRewinding] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // The Map menu's "Snapshots…" and Ctrl+Alt+S open this popover, anchored to its own button.
  const request = useEditorChromeStore((s) => s.historyRequest);
  const firstRequest = useRef(request);
  useEffect(() => {
    if (request === firstRequest.current) return;
    firstRequest.current = request;
    if (buttonRef.current) setAnchor(buttonRef.current);
  }, [request]);

  const h = editor.history.snapshot();
  const canUndo = h.cursor > 0;
  const canRedo = h.cursor < h.labels.length;

  /** Rewind (or replay) until the cursor sits just after `index`. */
  const goTo = async (index: number) => {
    const target = index + 1;
    if (target === h.cursor) return;
    setRewinding(true);
    try {
      while (editor.history.snapshot().cursor > target) await editor.undo();
      while (editor.history.snapshot().cursor < target) await editor.redo();
    } finally {
      setRewinding(false);
    }
  };

  // Newest first, and never more than STEPS_SHOWN of them.
  const steps = h.labels.map((label, i) => ({ label, i, source: h.sources[i], at: h.times[i] })).reverse();
  const shown = steps.slice(0, STEPS_SHOWN);

  return (
    <>
      <Tooltip title={canUndo ? withKey(`Undo ${h.labels[h.cursor - 1]}`, keys.keyFor('edit.undo')) : 'Nothing to undo yet - every change you make can be undone here'}>
        <span data-tour="editor-undo">
          <IconButton size="small" aria-label="Undo" data-testid="editor-undo-button" disabled={!canUndo} onClick={() => void editor.undo()}>
            <UndoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={canRedo ? withKey(`Redo ${h.labels[h.cursor]}`, keys.keyFor('edit.redo')) : 'Nothing to redo - undo something first'}>
        <span>
          <IconButton size="small" aria-label="Redo" data-testid="editor-redo" disabled={!canRedo} onClick={() => void editor.redo()}>
            <RedoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={withKey('History and snapshots', keys.keyFor('history.open'))}>
        <IconButton
          ref={buttonRef}
          size="small"
          aria-label="History and snapshots"
          aria-haspopup="dialog"
          data-testid="history-button"
          data-split-of="editor-redo"
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{ ml: -0.75 }}
        >
          <ArrowDropDownIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { width: su(560), maxWidth: '94vw', maxHeight: '70vh', display: 'flex', flexDirection: 'column' }, 'data-testid': 'history-popover' } as object }}
      >
        <Box sx={{ px: 1.5, pt: 1.5, pb: 0.5 }}>
          <Typography variant="overline" component="div" sx={{ fontSize: su(11), color: 'text.secondary', letterSpacing: '0.08em' }}>
            Steps
          </Typography>
        </Box>
        <Box sx={{ overflowY: 'auto', px: 0.5, pb: 0.5 }} data-testid="history-steps">
          {!shown.length && (
            <Typography variant="body2" color="text.secondary" sx={{ px: 1, py: 1.5 }}>
              Nothing yet. Every change you make lands here with a name, and clicking it takes the map back to then.
            </Typography>
          )}
          {shown.map((s) => {
            const done = s.i < h.cursor;
            const current = s.i === h.cursor - 1;
            return (
              <Box
                key={s.i}
                component="button"
                type="button"
                data-testid="history-step"
                data-current={current ? 'true' : undefined}
                disabled={rewinding}
                onClick={() => void goTo(s.i)}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.75,
                  width: '100%',
                  textAlign: 'left',
                  border: 0,
                  borderRadius: 1,
                  px: 1,
                  py: 0.4,
                  font: 'inherit',
                  cursor: 'pointer',
                  bgcolor: current ? 'action.selected' : 'transparent',
                  color: done ? 'text.primary' : 'text.disabled',
                  '&:hover': { bgcolor: 'action.hover' },
                  '&:disabled': { cursor: 'progress' },
                }}
              >
                <Box component="span" sx={{ width: su(10), color: 'primary.main', fontSize: su(14), lineHeight: 1 }}>
                  {current ? '●' : ''}
                </Box>
                <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }} title={s.label}>
                  {s.label}
                </Typography>
                {s.source === 'chat' && <AutoAwesomeIcon sx={{ fontSize: su(14), color: 'primary.main' }} titleAccess="From the map chat" />}
                {s.source && s.source !== 'chat' && <PowerIcon sx={{ fontSize: su(14), color: 'text.disabled' }} titleAccess="Via automation" />}
                <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                  {ago(s.at)}
                </Typography>
              </Box>
            );
          })}
          {steps.length > shown.length && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 1, py: 0.5 }}>
              … {steps.length - shown.length} more
            </Typography>
          )}
        </Box>
        <Divider />
        <Box sx={{ overflowY: 'auto' }}>
          <SnapshotsPanel active={!!anchor} onClose={() => setAnchor(null)} onNotice={onNotice} />
        </Box>
        <Divider />
        <Typography variant="caption" color="text.secondary" sx={{ px: 1.5, py: 0.75 }} data-testid="history-cost">
          {h.labels.length} step{h.labels.length === 1 ? '' : 's'} · {mb(h.ramBytes)} in memory{h.spilled ? ` · ${h.spilled} on disk (${mb(h.diskBytes)})` : ''}
        </Typography>
      </Popover>
    </>
  );
}
