import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { assetFileUrl } from '../../api/client';
import { saveUrlAs } from '../../desktop/shell';
import type { ExportProgress, ExportResult } from '../../editor/io/exporter';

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

/** Export progress with cancel (Plan/06 U8). Once done it offers "Save PNG as…": a native dialog
 * in WorldWatcher Desktop (the shell downloads the PNG itself), the browser's save picker or a
 * download otherwise (`desktop/shell.ts` saveUrlAs). */
export function ExportDialog({
  open,
  progress,
  result,
  error,
  fileName,
  onCancel,
  onClose,
}: {
  open: boolean;
  progress: ExportProgress | null;
  result: ExportResult | null;
  error: string | null;
  /** Suggested name for "Save as…", e.g. "Sword Coast.png". */
  fileName: string;
  onCancel: () => void;
  onClose: () => void;
}) {
  const running = !result && !error;
  // Keyed by the export's asset so a later export starts with a clean slate.
  const [saveState, setSave] = useState<{ assetId: string | null; busy: boolean; message: string | null; error: boolean }>({ assetId: null, busy: false, message: null, error: false });
  const save = saveState.assetId === result?.assetId ? saveState : { busy: false, message: null, error: false };
  const saveAs = async () => {
    if (!result) return;
    const assetId = result.assetId;
    setSave({ assetId, busy: true, message: null, error: false });
    try {
      const r = await saveUrlAs(assetFileUrl(assetId), { suggestedName: fileName, filters: [{ name: 'PNG image', extensions: ['png'] }] });
      setSave({ assetId, busy: false, message: r.saved ? (r.filePath ? `Saved to ${r.filePath}` : 'Saved.') : null, error: false });
    } catch (e) {
      setSave({ assetId, busy: false, message: e instanceof Error ? e.message : String(e), error: true });
    }
  };
  return (
    <Dialog open={open} maxWidth="xs" fullWidth data-testid="export-dialog">
      <DialogTitle>Export map</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          {running && (
            <>
              <Typography variant="body2">{progress?.message ?? 'Starting…'}</Typography>
              <LinearProgress variant="determinate" value={Math.round((progress?.progress ?? 0) * 100)} />
              <Typography variant="caption" color="text.secondary">
                You can keep working while it runs. Rendering happens in chunks; the PNG and the play-map tiles are made by the local server.
              </Typography>
            </>
          )}
          {result && (
            <Alert severity="success" data-testid="export-done" data-timings={JSON.stringify(result.timings)}>
              Exported {result.width}×{result.height} in {(result.ms / 1000).toFixed(1)} s ({result.pyramidLevels} play-map tile levels).{' '}
              <Link href={assetFileUrl(result.assetId)} target="_blank" rel="noopener">
                Open the PNG
              </Link>
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
          {save.message && (
            <Alert severity={save.error ? 'error' : 'info'} data-testid="export-save-result">
              {save.message}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        {result && (
          <Button variant="contained" onClick={() => void saveAs()} disabled={save.busy} data-testid="export-save-as">
            {save.busy ? 'Saving…' : 'Save PNG as…'}
          </Button>
        )}
        {running ? <Button onClick={onCancel}>Cancel</Button> : <Button onClick={onClose}>Close</Button>}
      </DialogActions>
    </Dialog>
  );
}
