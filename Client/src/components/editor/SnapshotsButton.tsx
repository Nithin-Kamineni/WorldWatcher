import { useCallback, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import HistoryIcon from '@mui/icons-material/History';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import RestoreIcon from '@mui/icons-material/Restore';
import type { SnapshotRow } from '../../editor/core/automation/docopsCommands';
import { defaultSnapshotName } from '../../editor/core/automation/docopsCommands';
import { createSnapshot, deleteSnapshot, listSnapshots, onSnapshotsChanged, renameSnapshot, restoreSnapshot } from '../../editor/io/docOps';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

function when(iso: string): string {
  const d = new Date(iso);
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** Top-bar "Snapshots" (Phase 9, ED1a): take a named snapshot, rename, delete, restore. Every
 * action saves first; a restore keeps what it replaces as an automatic snapshot and reloads the
 * map. Automatic snapshots (before a restore / resize / re-pull, 10 kept) carry an "auto" badge. */
export function SnapshotsButton({ onNotice }: { onNotice: (message: string, severity?: 'info' | 'warning' | 'error' | 'success') => void }) {
  const editor = useEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [rows, setRows] = useState<SnapshotRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [confirm, setConfirm] = useState<SnapshotRow | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listSnapshots(editor));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [editor]);

  useEffect(() => {
    if (!anchor) return;
    void load();
    return onSnapshotsChanged((id) => id === editor.projectId && void load());
  }, [anchor, load, editor]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const take = () =>
    run('create', async () => {
      const s = await createSnapshot(editor, name.trim() || defaultSnapshotName());
      setName('');
      onNotice(`Snapshot “${s.name}” kept`, 'success');
    });

  const doRestore = (s: SnapshotRow) => {
    setConfirm(null);
    setAnchor(null);
    void run('restore', async () => {
      const fresh = await restoreSnapshot(editor, s.id);
      fresh.notify(`Restored “${s.name}”. The map as it was is kept as an automatic snapshot.`, 'success');
    }).then(() => undefined);
  };

  const manual = rows?.filter((r) => !r.auto) ?? [];
  const auto = rows?.filter((r) => r.auto) ?? [];

  const row = (s: SnapshotRow) => (
    <Box key={s.id} data-testid="snapshot-row" data-name={s.name} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 1, py: 0.5, borderRadius: 1, '&:hover': { bgcolor: 'action.hover' }, '&:hover .snap-actions': { opacity: 1 } }}>
      {editing?.id === s.id ? (
        <TextField
          size="small"
          autoFocus
          fullWidth
          value={editing.name}
          onChange={(e) => setEditing({ id: s.id, name: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && editing.name.trim()) {
              void run(s.id, async () => {
                await renameSnapshot(editor, s.id, editing.name.trim());
                setEditing(null);
              });
            } else if (e.key === 'Escape') setEditing(null);
            e.stopPropagation();
          }}
          slotProps={{ htmlInput: { 'aria-label': 'Snapshot name', 'data-testid': 'snapshot-rename-input' } }}
        />
      ) : (
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
            <Typography variant="body2" noWrap sx={{ fontWeight: 500 }} title={s.name}>
              {s.name}
            </Typography>
            {s.auto && <Chip size="small" label="auto" variant="outlined" sx={{ height: su(30), fontSize: '0.7rem' }} />}
          </Stack>
          <Typography variant="caption" color="text.secondary">
            {when(s.createdAt)}
          </Typography>
        </Box>
      )}
      {confirmDelete === s.id ? (
        <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
          <Typography variant="caption" color="error">
            Delete?
          </Typography>
          <IconButton size="small" color="error" aria-label="Confirm delete" data-testid="snapshot-delete-confirm" onClick={() => void run(s.id, async () => { await deleteSnapshot(editor, s.id); setConfirmDelete(null); })}>
            <CheckIcon fontSize="small" />
          </IconButton>
          <IconButton size="small" aria-label="Keep it" onClick={() => setConfirmDelete(null)}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Stack>
      ) : (
        editing?.id !== s.id && (
          <Stack direction="row" className="snap-actions" sx={{ opacity: { xs: 1, md: 0.55 }, transition: 'opacity 120ms' }}>
            <Tooltip title="Restore the map to this snapshot">
              <span>
                <IconButton size="small" aria-label={`Restore ${s.name}`} data-testid="snapshot-restore" disabled={!!busy} onClick={() => setConfirm(s)}>
                  <RestoreIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Rename">
              <IconButton size="small" aria-label={`Rename ${s.name}`} data-testid="snapshot-rename" onClick={() => setEditing({ id: s.id, name: s.name })}>
                <EditIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Delete">
              <IconButton size="small" aria-label={`Delete ${s.name}`} data-testid="snapshot-delete" onClick={() => setConfirmDelete(s.id)}>
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        )
      )}
      {busy === s.id && <CircularProgress size={14} />}
    </Box>
  );

  return (
    <>
      <Tooltip title="Snapshots: keep a named copy of the map, or go back to one">
        <Button size="small" startIcon={busy === 'restore' ? <CircularProgress size={14} /> : <HistoryIcon fontSize="small" />} onClick={(e) => setAnchor(e.currentTarget)} data-testid="snapshots-button" disabled={busy === 'restore'}>
          {busy === 'restore' ? 'Restoring…' : 'Snapshots'}
        </Button>
      </Tooltip>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { width: su(560), maxWidth: '92vw' }, 'data-testid': 'snapshots-popover' } as object }}
      >
        <Box sx={{ p: 1.5 }}>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Snapshots
          </Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <TextField
              size="small"
              fullWidth
              placeholder={defaultSnapshotName()}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void take();
                e.stopPropagation();
              }}
              slotProps={{ htmlInput: { 'aria-label': 'New snapshot name', 'data-testid': 'snapshot-name' } }}
            />
            <Button variant="contained" size="small" startIcon={busy === 'create' ? <CircularProgress size={14} color="inherit" /> : <PhotoCameraIcon fontSize="small" />} disabled={!!busy} onClick={() => void take()} data-testid="snapshot-create" sx={{ whiteSpace: 'nowrap', flex: '0 0 auto' }}>
              Take snapshot
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {editor.dirty ? 'Your unsaved changes are saved first.' : 'A copy of the map as saved now.'}
          </Typography>
          {error && (
            <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError(null)}>
              {error}
            </Alert>
          )}
        </Box>
        <Divider />
        <Box sx={{ maxHeight: '50vh', overflowY: 'auto', py: 0.5 }} data-testid="snapshot-list">
          {rows === null ? (
            <Box sx={{ p: 2, textAlign: 'center' }}>
              <CircularProgress size={20} />
            </Box>
          ) : rows.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2, textAlign: 'center' }}>
              No snapshots yet. Take one before a big change - restoring it brings the whole map back.
            </Typography>
          ) : (
            <>
              {manual.map(row)}
              {auto.length > 0 && (
                <Typography variant="overline" color="text.secondary" sx={{ display: 'block', px: 1, pt: manual.length ? 1 : 0 }}>
                  Automatic · the 10 newest are kept
                </Typography>
              )}
              {auto.map(row)}
            </>
          )}
        </Box>
      </Popover>
      <Dialog open={!!confirm} onClose={() => setConfirm(null)} maxWidth="xs" fullWidth data-testid="snapshot-restore-dialog">
        <DialogTitle>Restore “{confirm?.name}”?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            The whole map goes back to how it was then. What you have now is saved first and kept as an automatic snapshot, so you can come back to it. The undo history starts fresh.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="contained" startIcon={<RestoreIcon />} onClick={() => confirm && doRestore(confirm)} data-testid="snapshot-restore-confirm">
            Restore
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
