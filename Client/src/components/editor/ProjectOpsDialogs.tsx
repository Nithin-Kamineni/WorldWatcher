import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { duplicateProjectById, saveProjectIdAsTemplate } from '../../editor/io/docOps';

/** Phase 9: one small "name it" dialog for Duplicate and Save as template (the editor's Map menu
 * and the project lists share it). `run` does the work; errors stay in the dialog. */
export function NameDialog({
  open,
  title,
  text,
  initialName,
  withDescription = false,
  confirm,
  onClose,
  run,
  testId,
}: {
  open: boolean;
  title: string;
  text?: string;
  initialName: string;
  withDescription?: boolean;
  confirm: string;
  onClose: () => void;
  run: (name: string, description: string) => Promise<void>;
  testId?: string;
}) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await run(name.trim(), description.trim());
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid={testId}>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {text && <DialogContentText>{text}</DialogContentText>}
          <TextField
            size="small"
            label="Name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
              e.stopPropagation();
            }}
            slotProps={{ htmlInput: { 'data-testid': 'name-dialog-name', maxLength: 200 } }}
          />
          {withDescription && (
            <TextField size="small" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} onKeyDown={(e) => e.stopPropagation()} multiline minRows={2} slotProps={{ htmlInput: { maxLength: 1000 } }} />
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void submit()} disabled={busy || !name.trim()} data-testid="name-dialog-confirm" startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}>
          {confirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The project cards' "…" menu (MapProjectList, Phase 9): duplicate, save as template. */
export function ProjectCardMenu({ project, onDone }: { project: { id: string; name: string }; onDone?: (message: string) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [naming, setNaming] = useState<'duplicate' | 'template' | null>(null);
  return (
    <>
      <Tooltip title="More">
        <IconButton
          size="small"
          aria-label={`More actions for ${project.name}`}
          data-testid={`map-project-menu-${project.id}`}
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{ position: 'absolute', top: 4, right: 40, bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' } }}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        <MenuItem
          data-testid="map-project-duplicate"
          onClick={() => {
            setAnchor(null);
            setNaming('duplicate');
          }}
        >
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Duplicate…" />
        </MenuItem>
        <MenuItem
          data-testid="map-project-save-template"
          onClick={() => {
            setAnchor(null);
            setNaming('template');
          }}
        >
          <ListItemIcon>
            <LibraryAddIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Save as template…" />
        </MenuItem>
      </Menu>
      {naming === 'duplicate' && (
        <NameDialog
          open
          testId="duplicate-dialog"
          title="Duplicate map"
          text="A full copy - layers, tiles, everything as last saved - in the same world."
          initialName={`${project.name} (copy)`}
          confirm="Duplicate"
          onClose={() => setNaming(null)}
          run={async (name) => {
            const copy = await duplicateProjectById(project.id, name);
            onDone?.(`Copied to “${copy.name}”`);
          }}
        />
      )}
      {naming === 'template' && (
        <NameDialog
          open
          testId="template-dialog"
          title="Save as template"
          text="Any world can start a new map from it (New map › From template)."
          initialName={project.name}
          withDescription
          confirm="Save template"
          onClose={() => setNaming(null)}
          run={async (name, description) => {
            const t = await saveProjectIdAsTemplate(project.id, name, description || undefined);
            onDone?.(`Template “${t.name}” saved`);
          }}
        />
      )}
    </>
  );
}
