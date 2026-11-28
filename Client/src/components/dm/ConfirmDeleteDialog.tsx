import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';

interface ConfirmDeleteDialogProps {
  open: boolean;
  itemName: string;
  itemType?: string;
  description?: string;
  /** Overrides for a confirmation that is not a delete (resetting a layout, clearing a
   * window): the title, the button, and the whole body sentence. */
  title?: string;
  confirmLabel?: string;
  message?: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDeleteDialog({
  open,
  itemName,
  itemType = 'map',
  description,
  title,
  confirmLabel = 'Delete',
  message,
  onCancel,
  onConfirm,
}: ConfirmDeleteDialogProps) {
  return (
    <Dialog open={open} onClose={onCancel} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ fontWeight: 700, textTransform: title ? undefined : 'capitalize' }}>{title ?? `Delete ${itemType}?`}</DialogTitle>
      <DialogContent>
        <DialogContentText>
          {message ?? `"${itemName}" ${description ?? 'will be removed from this campaign.'} This can't be undone.`}
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel} color="inherit">
          Cancel
        </Button>
        <Button onClick={onConfirm} color="error" variant="contained">
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
