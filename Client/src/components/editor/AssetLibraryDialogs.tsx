/** Plan/11 UI5 (W7, ED4a 9): the dialogs behind a Mine tile's ⋯ - Rename… · Set anchor… ·
 * Category… · Delete. The work is editor/core/assets/libraryActions.ts (the `asset.*` automation
 * commands share it); these only collect the answer and show an error in place. */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { ANCHOR_PRESETS, cleanAnchor, UPLOAD_CATEGORIES } from '../../editor/core/assets/libraryActions';
import type { EditorAssetInfo } from '../../editor/core/assets/types';
import { checkerboardSx as CHECKERBOARD_SX } from '../../theme/checkerboardSx';
import { su } from '../../theme/uiScale';

export type LibraryDialogKind = 'rename' | 'anchor' | 'category' | 'delete';

interface Props {
  kind: LibraryDialogKind | null;
  asset: EditorAssetInfo | null;
  /** Categories the catalogue already has (facets), offered beside the upload ones. */
  knownCategories?: readonly string[];
  onClose: () => void;
  onRename: (a: EditorAssetInfo, name: string) => Promise<void>;
  onAnchor: (a: EditorAssetInfo, x: number, y: number) => Promise<void>;
  onCategory: (a: EditorAssetInfo, category: string) => Promise<void>;
  onDelete: (a: EditorAssetInfo) => Promise<void>;
}


export function AssetLibraryDialogs(props: Props) {
  const { kind, asset } = props;
  // Keep the last asset while a dialog animates closed.
  const last = useRef<EditorAssetInfo | null>(asset);
  if (asset) last.current = asset;
  const a = asset ?? last.current;
  if (!a) return null;
  return (
    <>
      <RenameDialog open={kind === 'rename'} asset={a} onClose={props.onClose} onSave={props.onRename} />
      <AnchorDialog open={kind === 'anchor'} asset={a} onClose={props.onClose} onSave={props.onAnchor} />
      <CategoryDialog open={kind === 'category'} asset={a} known={props.knownCategories ?? []} onClose={props.onClose} onSave={props.onCategory} />
      <DeleteDialog open={kind === 'delete'} asset={a} onClose={props.onClose} onDelete={props.onDelete} />
    </>
  );
}

/** Run a save; keep the dialog open with the error if it throws. */
function useSave(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function RenameDialog({ open, asset, onClose, onSave }: { open: boolean; asset: EditorAssetInfo; onClose: () => void; onSave: Props['onRename'] }) {
  const [name, setName] = useState(asset.name);
  const { busy, error, setError, run } = useSave(onClose);
  useEffect(() => {
    if (!open) return;
    setName(asset.name);
    setError(null);
  }, [open, asset, setError]);
  const ok = !!name.trim() && name.trim() !== asset.name;
  const save = () => ok && !busy && void run(() => onSave(asset, name.trim()));
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="asset-rename-dialog">
      <DialogTitle>Rename stamp</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 1 }}>
          <TextField
            autoFocus
            size="small"
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
            }}
            slotProps={{ htmlInput: { maxLength: 200, 'data-testid': 'asset-rename-input' } }}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={save} disabled={!ok || busy} data-testid="asset-rename-save">
          {busy ? 'Saving…' : 'Rename'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function CategoryDialog({ open, asset, known, onClose, onSave }: { open: boolean; asset: EditorAssetInfo; known: readonly string[]; onClose: () => void; onSave: Props['onCategory'] }) {
  const [category, setCategory] = useState(asset.category ?? '');
  const { busy, error, setError, run } = useSave(onClose);
  useEffect(() => {
    if (!open) return;
    setCategory(asset.category ?? '');
    setError(null);
  }, [open, asset, setError]);
  const options = [...new Set([...UPLOAD_CATEGORIES, ...known])];
  const clean = category.trim().toLowerCase();
  const ok = !!clean && clean !== (asset.category ?? '');
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="asset-category-dialog">
      <DialogTitle>Category</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            Where “{asset.name}” files in the browser. On battlemaps the ranking falls back per category, so the right one helps it surface.
          </Typography>
          <Autocomplete
            freeSolo
            size="small"
            options={options}
            value={category}
            onInputChange={(_e, v) => setCategory(v)}
            renderInput={(params) => (
              <TextField {...params} autoFocus label="Category" slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, maxLength: 64, 'data-testid': 'asset-category-input' } }} />
            )}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void run(() => onSave(asset, clean))} disabled={!ok || busy} data-testid="asset-category-save">
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The picture's long edge in the anchor dialog. */
const PREVIEW_EDGE = 260;
/** Plan/11 §6: the 9-point grid is 120 su square. */
const GRID_EDGE = 120;

/** "Set anchor…": the stamp on a checkerboard - click anywhere on it to put the anchor there -
 * and a 9-point grid for the usual spots (bottom centre for anything that stands on the ground). */
export function AnchorDialog({ open, asset, onClose, onSave }: { open: boolean; asset: EditorAssetInfo; onClose: () => void; onSave: Props['onAnchor'] }) {
  const [x, setX] = useState(asset.anchorX);
  const [y, setY] = useState(asset.anchorY);
  const { busy, error, setError, run } = useSave(onClose);
  useEffect(() => {
    if (!open) return;
    setX(asset.anchorX);
    setY(asset.anchorY);
    setError(null);
  }, [open, asset, setError]);

  const w = Math.max(1, asset.width);
  const h = Math.max(1, asset.height);
  const scale = su(PREVIEW_EDGE) / Math.max(w, h);
  const boxW = Math.max(su(24), Math.round(w * scale));
  const boxH = Math.max(su(24), Math.round(h * scale));
  const url = asset.image.kind === 'single' ? asset.image.url : `${asset.thumbUrl}?size=192`;
  const place = (e: ReactMouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setX(cleanAnchor((e.clientX - r.left) / r.width));
    setY(cleanAnchor((e.clientY - r.top) / r.height));
  };
  const changed = x !== asset.anchorX || y !== asset.anchorY;
  const grid = su(GRID_EDGE);
  const dot = su(14);

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="sm" data-testid="asset-anchor-dialog">
      <DialogTitle>Set anchor</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, maxWidth: su(460) }}>
          The point of “{asset.name}” that sits where you click on the map. Click the picture to put it anywhere, or pick a spot on the grid.
        </Typography>
        <Stack direction="row" spacing={3} sx={{ alignItems: 'center' }}>
          <Box
            sx={{
              width: su(PREVIEW_EDGE + 24),
              height: su(PREVIEW_EDGE + 24),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 1,
              border: 1,
              borderColor: 'divider',
              ...CHECKERBOARD_SX,
            }}
          >
            <Box
              data-testid="anchor-image"
              onClick={place}
              sx={{ position: 'relative', width: boxW, height: boxH, cursor: 'crosshair', outline: '1px dashed', outlineColor: 'divider' }}
            >
              <Box
                component="img"
                src={url}
                alt={asset.name}
                draggable={false}
                sx={{ width: '100%', height: '100%', display: 'block', objectFit: 'fill', pointerEvents: 'none', imageRendering: scale > 2 ? 'pixelated' : 'auto' }}
              />
              {/* The marker: a ring with a dark and a light edge, readable on any art. */}
              <Box
                data-testid="anchor-marker"
                sx={{
                  position: 'absolute',
                  left: `${x * 100}%`,
                  top: `${y * 100}%`,
                  width: su(16),
                  height: su(16),
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  border: 2,
                  borderColor: 'primary.main',
                  boxShadow: '0 0 0 2px rgba(255,255,255,0.9), 0 1px 4px rgba(0,0,0,0.5)',
                  pointerEvents: 'none',
                  '&::after': { content: '""', position: 'absolute', left: '50%', top: '50%', width: su(4), height: su(4), transform: 'translate(-50%, -50%)', borderRadius: '50%', bgcolor: 'primary.main' },
                }}
              />
            </Box>
          </Box>
          <Stack spacing={1} sx={{ alignItems: 'center' }}>
            <Box sx={{ position: 'relative', width: grid, height: grid, m: `${dot / 2}px` }} role="radiogroup" aria-label="Anchor presets" data-testid="anchor-grid">
              <Box sx={{ position: 'absolute', inset: 0, border: 1, borderColor: 'divider', borderRadius: 0.5, bgcolor: 'action.hover' }} />
              {ANCHOR_PRESETS.map((p, i) => {
                const on = Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6;
                return (
                  <Tooltip key={i} title={p.label} placement="top">
                    <ButtonBase
                      role="radio"
                      aria-checked={on}
                      aria-label={p.label}
                      data-testid={`anchor-preset-${i}`}
                      onClick={() => {
                        setX(p.x);
                        setY(p.y);
                      }}
                      sx={{
                        position: 'absolute',
                        left: p.x * grid - dot / 2,
                        top: p.y * grid - dot / 2,
                        width: dot,
                        height: dot,
                        borderRadius: '50%',
                        border: 2,
                        borderColor: on ? 'primary.main' : 'text.secondary',
                        bgcolor: on ? 'primary.main' : 'background.paper',
                        transition: 'background-color 120ms, border-color 120ms',
                        '&:hover': { borderColor: 'primary.main' },
                        '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
                      }}
                    />
                  </Tooltip>
                );
              })}
            </Box>
            <Typography variant="caption" color="text.secondary" data-testid="anchor-readout" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              x {x.toFixed(2)} · y {y.toFixed(2)}
            </Typography>
          </Stack>
        </Stack>
        {error && (
          <Alert severity="error" sx={{ mt: 1.5 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void run(() => onSave(asset, x, y))} disabled={!changed || busy} data-testid="asset-anchor-save">
          {busy ? 'Saving…' : 'Set anchor'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function DeleteDialog({ open, asset, onClose, onDelete }: { open: boolean; asset: EditorAssetInfo; onClose: () => void; onDelete: Props['onDelete'] }) {
  const { busy, error, setError, run } = useSave(onClose);
  useEffect(() => {
    if (open) setError(null);
  }, [open, setError]);
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="asset-delete-dialog">
      <DialogTitle>Delete “{asset.name}”?</DialogTitle>
      <DialogContent>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
          <Box sx={{ width: su(64), height: su(64), flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 1, ...CHECKERBOARD_SX }}>
            <Box component="img" src={`${asset.thumbUrl}?size=96`} alt="" sx={{ maxWidth: '90%', maxHeight: '90%', objectFit: 'contain' }} />
          </Box>
          <Typography variant="body2" color="text.secondary">
            It leaves your uploads for every map. A map that already places it keeps drawing it: then only the browser entry goes and the picture is kept for that map.
          </Typography>
        </Stack>
        {error && (
          <Alert severity="error" sx={{ mt: 1.5 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" color="error" onClick={() => void run(() => onDelete(asset))} disabled={busy} data-testid="asset-delete-confirm">
          {busy ? 'Deleting…' : 'Delete'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
