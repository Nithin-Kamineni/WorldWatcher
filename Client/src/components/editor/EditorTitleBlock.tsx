/** The top bar's title block (Plan/11 §3.7, W1): where you are, and how the map is doing.
 *
 * Line 1 is the detail-map breadcrumb and the map name; line 2 is a quiet subtitle - the mode and
 * the save state. The save state used to be a Chip in the middle of the bar, which read as a
 * button and cost one of the eight slots (T1); as a subtitle it is still always on screen and
 * still carries `data-testid="save-status"` with the same `data-status`.
 *
 * Clicking the name still renames in place, as it has since ED1a - the ▾ beside it is the menu
 * (Rename, Open parent map, Copy link). Two affordances rather than one because renaming is the
 * only thing anyone does to a title, and a menu in front of it would be a click for nothing. */
import { useEffect, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import InputBase from '@mui/material/InputBase';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import LinkIcon from '@mui/icons-material/Link';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { docFloors } from '../../editor/core/document/battle';
import { renameProject } from '../../editor/io/docOps';
import { su } from '../../theme/uiScale';
import { openProject } from './detailMapActions';
import { EditorBreadcrumb } from './EditorDetailMaps';
import { useEditor, useEditorVersion } from './EditorContext';

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  return `${Math.round(s / 60)} min ago`;
}

/** Mode and save state, e.g. "Atlas map · Saved 4 s ago" or "Battlemap · Floor 2 of 3 · Saving…" */
function SaveSubtitle() {
  const editor = useEditor();
  useEditorVersion();
  // "Saved 4 s ago" has to keep counting with nothing else changing.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 5000);
    return () => window.clearInterval(t);
  }, []);

  const status = editor.status;
  const floors = editor.doc.mode === 'battlemap' ? docFloors(editor.doc) : [];
  const floorIndex = floors.findIndex((f) => f.id === editor.activeFloorId);
  const where =
    editor.doc.mode === 'atlas'
      ? 'Atlas map'
      : floors.length > 1
        ? `Battlemap · Floor ${(floorIndex < 0 ? 0 : floorIndex) + 1} of ${floors.length}`
        : 'Battlemap';

  const state =
    status === 'saving'
      ? { text: 'Saving…', colour: 'text.secondary', title: 'Sending your changes to the server.' }
      : status === 'saved'
        ? { text: editor.lastSavedAt ? `Saved ${ago(Date.now() - editor.lastSavedAt)}` : 'Saved', colour: 'text.secondary', title: 'Everything is on the server.' }
        : status === 'dirty'
          ? { text: 'Unsaved changes', colour: 'warning.main', title: 'Saving happens by itself in a moment; your work is kept on this PC until then.' }
          : status === 'conflict'
            ? { text: 'Changed in another tab', colour: 'warning.main', title: 'This map was saved somewhere else since you opened it.' }
            : { text: 'Not saved - retrying', colour: 'error.main', title: `${editor.lastError ?? 'Save failed'} - retrying; your work is kept on this PC meanwhile.` };

  return (
    <Tooltip title={state.title}>
      <Typography
        variant="caption"
        noWrap
        data-testid="save-status"
        data-status={status}
        data-tour="save-status"
        sx={{ fontSize: su(11), lineHeight: 1.1, color: 'text.secondary', display: 'block' }}
      >
        {where} ·{' '}
        <Box component="span" sx={{ color: state.colour, fontWeight: status === 'saved' || status === 'saving' ? 400 : 600 }}>
          {state.text}
        </Box>
      </Typography>
    </Tooltip>
  );
}

export function EditorTitleBlock({ worldId }: { worldId: string }) {
  const editor = useEditor();
  useEditorVersion();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const parent = editor.doc.parent;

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

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      editor.notify('Link copied', 'success');
    } catch {
      editor.notify('This browser would not let the page copy to the clipboard', 'warning');
    }
  };

  return (
    <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', maxWidth: '34vw' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, minWidth: 0 }}>
        <EditorBreadcrumb worldId={worldId} />
        {draft !== null ? (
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
            sx={{ fontWeight: 600, fontSize: su(15), width: '24vw', px: 0.75, borderRadius: 1, bgcolor: 'action.hover', boxShadow: (t) => `inset 0 0 0 2px ${t.palette.primary.main}` }}
          />
        ) : (
          <Tooltip title="Rename the map">
            <Box
              component="button"
              type="button"
              onClick={() => setDraft(editor.name)}
              onContextMenu={(e: MouseEvent<HTMLElement>) => {
                e.preventDefault();
                setAnchor(e.currentTarget);
              }}
              data-testid="editor-title-button"
              sx={{
                display: 'flex',
                alignItems: 'center',
                minWidth: 0,
                px: 0.75,
                py: 0.1,
                border: 0,
                borderRadius: 1,
                bgcolor: 'transparent',
                color: 'inherit',
                font: 'inherit',
                cursor: 'text',
                '&:hover': { bgcolor: 'action.hover' },
                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
              }}
            >
              <Typography noWrap sx={{ fontWeight: 600, fontSize: su(15), lineHeight: 1.2 }} data-testid="editor-title">
                {editor.name}
              </Typography>
            </Box>
          </Tooltip>
        )}
        {busy && <CircularProgress size={su(12)} />}
        <Tooltip title="Map name: rename, parent map, link">
          <Box
            component="button"
            type="button"
            aria-label="Map name menu"
            aria-haspopup="menu"
            data-testid="editor-title-menu"
            data-split-of="editor-title-button"
            onClick={(e: MouseEvent<HTMLElement>) => setAnchor(e.currentTarget)}
            sx={{ display: 'flex', alignItems: 'center', border: 0, p: 0, bgcolor: 'transparent', color: 'text.secondary', cursor: 'pointer', borderRadius: 1, '&:hover': { bgcolor: 'action.hover', color: 'text.primary' } }}
          >
            <ArrowDropDownIcon fontSize="small" />
          </Box>
        </Tooltip>
      </Box>
      <SaveSubtitle />
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        <MenuItem
          data-testid="title-menu-rename"
          onClick={() => {
            setAnchor(null);
            setDraft(editor.name);
          }}
        >
          <ListItemIcon>
            <DriveFileRenameOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Rename…" />
        </MenuItem>
        {parent && (
          <MenuItem
            data-testid="title-menu-parent"
            onClick={() => {
              setAnchor(null);
              void openProject(editor, navigate, worldId, parent.projectId);
            }}
          >
            <ListItemIcon>
              <OpenInNewIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Open parent map" />
          </MenuItem>
        )}
        <MenuItem
          data-testid="title-menu-link"
          onClick={() => {
            setAnchor(null);
            void copyLink();
          }}
        >
          <ListItemIcon>
            <LinkIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Copy link" secondary="This map's address, to paste in a note" />
        </MenuItem>
      </Menu>
    </Box>
  );
}
