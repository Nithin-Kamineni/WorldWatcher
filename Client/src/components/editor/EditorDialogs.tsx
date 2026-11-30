import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';

/** "Recover unsaved changes?" after a crash (Plan/04 S5). */
export function RecoverDialog({
  open,
  changes,
  savedElsewhere,
  onRecover,
  onDiscard,
}: {
  open: boolean;
  changes: number;
  /** The journal was written against an older revision than the server now has. */
  savedElsewhere: boolean;
  onRecover: () => void;
  onDiscard: () => void;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  return (
    <Dialog open={open} maxWidth="xs" fullWidth data-testid="recover-dialog">
      <DialogTitle>Recover unsaved changes?</DialogTitle>
      <DialogContent>
        <Typography variant="body2">
          This map was closed before {changes} change{changes === 1 ? ' was' : 's were'} saved - the tab was closed, crashed or lost power. They were kept on this PC.
        </Typography>
        {savedElsewhere && (
          <Alert severity="warning" sx={{ mt: 2 }}>
            The map was saved again elsewhere since. Recovering applies these changes on top of that newer version.
          </Alert>
        )}
        {confirmDiscard && (
          <Alert severity="error" sx={{ mt: 2 }}>
            Discarding deletes them for good.
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="error" onClick={() => (confirmDiscard ? onDiscard() : setConfirmDiscard(true))}>
          {confirmDiscard ? 'Yes, discard them' : 'Discard'}
        </Button>
        <Button variant="contained" onClick={onRecover} autoFocus>
          Recover
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** 409 on save (Plan/06 U7). Autosave is paused until the DM picks. */
export function ConflictDialog({ open, busy, onReload, onKeepCopy }: { open: boolean; busy: boolean; onReload: () => void; onKeepCopy: () => void }) {
  return (
    <Dialog open={open} maxWidth="xs" fullWidth data-testid="conflict-dialog">
      <DialogTitle>This map changed in another tab</DialogTitle>
      <DialogContent>
        <Typography variant="body2">
          Someone (or another tab) saved this map after you opened it. Your changes are safe here. Reload to take the other version and drop yours, or keep yours as a separate copy.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button color="error" onClick={onReload} disabled={busy}>
          Reload theirs
        </Button>
        <Button variant="contained" onClick={onKeepCopy} disabled={busy}>
          Keep mine as a copy
        </Button>
      </DialogActions>
    </Dialog>
  );
}
