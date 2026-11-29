import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CheckIcon from '@mui/icons-material/Check';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import LayersIcon from '@mui/icons-material/Layers';
import { addFloor, listFloors, moveFloor, removeFloor, renameFloor, stepFloor } from '../../editor/core/battle/floors';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

/** Phase 7: the battlemap's floor switcher, at the top of the layers panel. The panel lists the
 * shown floor's layers and the scene draws only them. Alt+PageUp / Alt+PageDown step floors. */
export function EditorFloorSwitcher() {
  const editor = useEditor();
  useEditorVersion();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'add' | 'rename' | 'delete'; floorId?: string; name: string }>(null);
  const floors = listFloors(editor);
  const active = floors.find((f) => f.active) ?? floors[0];
  const fail = (e: unknown) => editor.notify(e instanceof Error ? e.message : String(e), 'warning');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || (e.key !== 'PageUp' && e.key !== 'PageDown')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stepFloor(editor, e.key === 'PageUp' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editor]);

  const submit = () => {
    if (!dialog) return;
    const d = dialog;
    setDialog(null);
    if (d.kind === 'add') void addFloor(editor, d.name).catch(fail);
    else if (d.kind === 'rename' && d.floorId) void renameFloor(editor, d.floorId, d.name).catch(fail);
    else if (d.kind === 'delete' && d.floorId) void removeFloor(editor, d.floorId).catch(fail);
  };

  return (
    <Box data-testid="floor-switcher" data-active-floor={active.id} data-floor-count={floors.length} sx={{ display: 'flex', alignItems: 'center', gap: 0.25, px: 1, pt: 1 }}>
      <Tooltip title="Previous floor (Alt+PageDown)">
        <span>
          <IconButton size="small" aria-label="Previous floor" disabled={floors.length < 2} onClick={() => stepFloor(editor, -1)}>
            <ChevronLeftIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Button
        size="small"
        color="inherit"
        data-testid="floor-menu-button"
        onClick={(e) => setMenu(e.currentTarget)}
        startIcon={<LayersIcon fontSize="small" />}
        endIcon={<ArrowDropDownIcon />}
        sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start', textTransform: 'none', fontWeight: 600 }}
      >
        <Typography noWrap variant="body2" sx={{ fontWeight: 600, flex: 1, textAlign: 'left' }}>
          {active.name}
        </Typography>
        {floors.length > 1 && (
          <Typography variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
            {active.index + 1}/{floors.length}
          </Typography>
        )}
      </Button>
      <Tooltip title="Next floor (Alt+PageUp)">
        <span>
          <IconButton size="small" aria-label="Next floor" disabled={floors.length < 2} onClick={() => stepFloor(editor, 1)}>
            <ChevronRightIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)} slotProps={{ paper: { sx: { minWidth: su(260) } } }}>
        {floors.map((f) => (
          <MenuItem
            key={f.id}
            data-testid={`floor-item-${f.id}`}
            selected={f.active}
            onClick={() => {
              setMenu(null);
              editor.setActiveFloor(f.id);
            }}
          >
            <ListItemIcon>{f.active ? <CheckIcon fontSize="small" /> : null}</ListItemIcon>
            <ListItemText primary={f.name} secondary={`${f.layerCount} layer${f.layerCount === 1 ? '' : 's'}`} />
            <Box sx={{ display: 'flex', ml: 1 }} onClick={(e) => e.stopPropagation()}>
              <IconButton size="small" aria-label={`Move ${f.name} up`} disabled={f.index === floors.length - 1} onClick={() => void moveFloor(editor, f.id, f.index + 1).catch(fail)}>
                <KeyboardArrowUpIcon fontSize="small" />
              </IconButton>
              <IconButton size="small" aria-label={`Move ${f.name} down`} disabled={f.index === 0} onClick={() => void moveFloor(editor, f.id, f.index - 1).catch(fail)}>
                <KeyboardArrowDownIcon fontSize="small" />
              </IconButton>
            </Box>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem
          data-testid="floor-add"
          onClick={() => {
            setMenu(null);
            setDialog({ kind: 'add', name: `Floor ${floors.length + 1}` });
          }}
        >
          <ListItemIcon>
            <AddIcon fontSize="small" />
          </ListItemIcon>
          Add floor
        </MenuItem>
        <MenuItem
          data-testid="floor-rename"
          onClick={() => {
            setMenu(null);
            setDialog({ kind: 'rename', floorId: active.id, name: active.name });
          }}
        >
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          Rename "{active.name}"
        </MenuItem>
        <MenuItem
          data-testid="floor-delete"
          disabled={floors.length < 2}
          onClick={() => {
            setMenu(null);
            setDialog({ kind: 'delete', floorId: active.id, name: active.name });
          }}
        >
          <ListItemIcon>
            <DeleteIcon fontSize="small" />
          </ListItemIcon>
          Delete "{active.name}"…
        </MenuItem>
      </Menu>
      <Dialog open={!!dialog} onClose={() => setDialog(null)} maxWidth="xs" fullWidth>
        {dialog?.kind === 'delete' ? (
          <>
            <DialogTitle>Delete "{dialog.name}"?</DialogTitle>
            <DialogContent>
              <DialogContentText>
                Its layers and everything on them go with it (Ctrl+Z brings it back). A campaign map it was sent to keeps its copy of the floor.
              </DialogContentText>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setDialog(null)}>Cancel</Button>
              <Button color="error" variant="contained" onClick={submit} data-testid="floor-delete-confirm">
                Delete floor
              </Button>
            </DialogActions>
          </>
        ) : (
          dialog && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <DialogTitle>{dialog.kind === 'add' ? 'Add a floor' : 'Rename floor'}</DialogTitle>
              <DialogContent>
                <TextField
                  autoFocus
                  fullWidth
                  size="small"
                  label="Name"
                  value={dialog.name}
                  onChange={(e) => setDialog({ ...dialog, name: e.target.value })}
                  slotProps={{ htmlInput: { maxLength: 80, 'data-testid': 'floor-name-input' } }}
                  helperText={dialog.kind === 'add' ? 'It starts with its own Walls and Lights layers. Each floor becomes one floor of the campaign map.' : undefined}
                  sx={{ mt: 1 }}
                />
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setDialog(null)}>Cancel</Button>
                <Button type="submit" variant="contained" disabled={!dialog.name.trim()} data-testid="floor-name-save">
                  {dialog.kind === 'add' ? 'Add floor' : 'Rename'}
                </Button>
              </DialogActions>
            </form>
          )
        )}
      </Dialog>
    </Box>
  );
}
