/** "Save as stamp" (Phase 9): name + category for the selected objects, rendered (colours,
 * tints and shadows baked) to a trimmed PNG anchored at its bottom centre and added to the custom
 * stamp library - then it shows in the asset browser (A) and the stamp tool can place it.
 * Opened from the object right-click menu (`openSaveStampDialog`) and the `stamp.fromSelection`
 * command; the work is editor/io/outputService.ts `saveSelectionAsStamp`. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { catalogFacets, isSearchable } from '../../editor/core/assets/catalog';
import type { EditorAssetInfo } from '../../editor/core/assets/types';
import { objectSelection } from '../../editor/core/objects/objectSelection';
import { saveSelectionAsStamp } from '../../editor/io/outputService';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

let openCount = 0;
const listeners = new Set<() => void>();

export function openSaveStampDialog(): void {
  openCount++;
  for (const l of listeners) l();
}

export function SaveStampDialog() {
  const editor = useEditor();
  const opened = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => openCount,
  );
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('custom');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<EditorAssetInfo | null>(null);

  useEffect(() => {
    if (!opened) return;
    setOpen(true);
    setError(null);
    setMade(null);
    setName(`My stamp ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`);
  }, [opened]);

  // Plan/09 §5.6: the catalogue's categories from the facet counts (it is never loaded whole).
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => {
    const c = editor.assets;
    if (!open || !isSearchable(c)) return;
    let live = true;
    catalogFacets(c, { kind: 'stamp' })
      .then((f) => live && setKnown(f.categories.map((x) => x.value)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [editor, open]);
  const categories = useMemo(() => [...new Set<string>(['custom', 'trees', 'buildings', 'mountains', 'symbols', 'furniture', 'decor', ...known])].sort(), [known]);

  const n = open ? objectSelection(editor).size : 0;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await saveSelectionAsStamp(editor, { name, category });
      setMade(res.asset);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : () => setOpen(false)} maxWidth="xs" fullWidth data-testid="save-stamp-dialog">
      <DialogTitle>Save as stamp</DialogTitle>
      <DialogContent>
        {made ? (
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
            <Box component="img" src={made.thumbUrl} alt="" sx={{ width: su(72), height: su(72), objectFit: 'contain', bgcolor: 'action.hover', borderRadius: 1 }} />
            <Alert severity="success" sx={{ flex: 1 }} data-testid="save-stamp-done" data-asset-id={made.id}>
              “{made.name}” is in your stamps under <b>{made.category}</b>. Find it in the asset browser (A) and place it with the stamp tool (S).
            </Alert>
          </Stack>
        ) : (
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Typography variant="body2" color="text.secondary">
              The {n} selected object{n === 1 ? '' : 's'} become one stamp - colours and shadows baked in, trimmed, anchored at the bottom centre. It goes into your own library, shared by every map.
            </Typography>
            <TextField autoFocus size="small" label="Name" value={name} onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 200, 'data-testid': 'save-stamp-name' } }} />
            <Autocomplete
              freeSolo
              size="small"
              options={categories}
              value={category}
              onInputChange={(_e, v) => setCategory(v)}
              renderInput={(params) => <TextField {...params} label="Category" slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, 'data-testid': 'save-stamp-category' } }} />}
            />
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setOpen(false)} disabled={busy}>
          {made ? 'Close' : 'Cancel'}
        </Button>
        {!made && (
          <Button variant="contained" onClick={() => void save()} disabled={busy || !name.trim() || !n} data-testid="save-stamp-save">
            {busy ? 'Saving…' : 'Save stamp'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
