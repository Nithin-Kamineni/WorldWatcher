/** The Atlas page's map cards (Plan/11 UI7, W27): one card per top-level map with its ⋮ menu -
 * Open in the Atlas · Edit · Set as world's hero map │ Rename… · Duplicate… · Save as template… │
 * Delete… - a "changed since publish" dot, and the "New map" tile last, so creation sits where the
 * maps are.
 *
 * Page-side, never imported by the viewer chunk. Duplicate / template go through the same
 * functions as the project lists (editor/io/docOps via ProjectOpsDialogs' NameDialog); rename is
 * the same If-Match PATCH the editor's rename sends. */
import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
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
import Paper from '@mui/material/Paper';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import EditIcon from '@mui/icons-material/Edit';
import LayersIcon from '@mui/icons-material/Layers';
import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import MapIcon from '@mui/icons-material/Map';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import { assetThumbUrl } from '../../api/client';
import { apiMapProjectToSummary } from '../../api/adapters';
import { getAtlasChildren } from '../../api/resources/atlas';
import { patchMapProject } from '../../api/resources/mapProjects';
import { duplicateProjectById, saveProjectIdAsTemplate } from '../../editor/io/docOps';
import { NameDialog } from '../editor/ProjectOpsDialogs';
import { atlasPath, editorPath } from '../../routes/paths';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import type { AtlasProjectCard } from '../../types/atlas';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { su } from '../../theme/uiScale';
import { DISPLAY_FONT } from '../../theme/editorTokens';

type Op = 'rename' | 'duplicate' | 'template' | 'delete';

export function AtlasMapCards({
  worldId,
  maps,
  explicitHeroId,
  shownId,
  onMakeHero,
  onNew,
  onChanged,
  notify,
}: {
  worldId: string;
  maps: AtlasProjectCard[];
  explicitHeroId: string | null;
  /** The map in the hero viewer right now. */
  shownId: string | null;
  onMakeHero: (id: string) => void;
  onNew: () => void;
  /** A card action changed the world's maps: refetch the overview. */
  onChanged: () => void;
  notify: (message: string) => void;
}) {
  const [op, setOp] = useState<{ kind: Op; map: AtlasProjectCard } | null>(null);
  return (
    <>
      <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(300)}px, 1fr))`, gap: 2 }} data-testid="atlas-cards">
        {maps.map((m) => (
          <AtlasCard key={m.id} map={m} worldId={worldId} isHero={explicitHeroId === m.id} isShown={shownId === m.id} onMakeHero={() => onMakeHero(m.id)} onOp={(kind) => setOp({ kind, map: m })} />
        ))}
        <NewMapTile onClick={onNew} />
      </Box>

      {op?.kind === 'rename' && (
        <NameDialog
          open
          testId="atlas-rename-dialog"
          title="Rename map"
          initialName={op.map.name}
          confirm="Rename"
          onClose={() => setOp(null)}
          run={async (name) => {
            await renameProjectById(op.map.id, worldId, name);
            onChanged();
            notify(`Renamed to “${name}”`);
          }}
        />
      )}
      {op?.kind === 'duplicate' && (
        <NameDialog
          open
          testId="duplicate-dialog"
          title="Duplicate map"
          text="A full copy - layers, tiles, everything as last saved - in the same world. Detail maps are not copied."
          initialName={`${op.map.name} (copy)`}
          confirm="Duplicate"
          onClose={() => setOp(null)}
          run={async (name) => {
            const copy = await duplicateProjectById(op.map.id, name);
            onChanged();
            notify(`Copied to “${copy.name}”`);
          }}
        />
      )}
      {op?.kind === 'template' && (
        <NameDialog
          open
          testId="template-dialog"
          title="Save as template"
          text="Any world can start a new map from it (New map › From template)."
          initialName={op.map.name}
          withDescription
          confirm="Save template"
          onClose={() => setOp(null)}
          run={async (name, description) => {
            const t = await saveProjectIdAsTemplate(op.map.id, name, description || undefined);
            notify(`Template “${t.name}” saved`);
          }}
        />
      )}
      {op?.kind === 'delete' && (
        <DeleteMapDialog
          map={op.map}
          onClose={() => setOp(null)}
          onDeleted={(n) => {
            onChanged();
            notify(n > 1 ? `Deleted “${op.map.name}” and ${n - 1} detail map${n === 2 ? '' : 's'}` : `Deleted “${op.map.name}”`);
          }}
        />
      )}
    </>
  );
}

/** The editor's rename, for a map that is not open: PATCH name with If-Match (one retry on a stale
 * revision - a rename never conflicts with content). */
async function renameProjectById(id: string, worldId: string, name: string): Promise<void> {
  const store = useMapProjectStore.getState();
  let row = store.projects.find((p) => p.id === id);
  if (!row) {
    await store.loadForWorld(worldId, true);
    row = useMapProjectStore.getState().projects.find((p) => p.id === id);
  }
  if (!row) throw new Error('This map no longer exists.');
  let res;
  try {
    res = await patchMapProject(id, row.revision, { name });
  } catch (e) {
    const cur = (e as { currentRevision?: number | null }).currentRevision;
    if (typeof cur !== 'number') throw e;
    res = await patchMapProject(id, cur, { name });
  }
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(res));
}

/** Every detail map under `id`, deepest last (breadth-first). */
async function descendants(id: string): Promise<AtlasProjectCard[]> {
  const out: AtlasProjectCard[] = [];
  let frontier = [id];
  for (let depth = 0; frontier.length && depth < 32; depth++) {
    const next: string[] = [];
    for (const kids of await Promise.all(frontier.map((f) => getAtlasChildren(f)))) {
      out.push(...kids);
      next.push(...kids.map((k) => k.id));
    }
    frontier = next;
  }
  return out;
}

function DeleteMapDialog({ map, onClose, onDeleted }: { map: AtlasProjectCard; onClose: () => void; onDeleted: (count: number) => void }) {
  const remove = useMapProjectStore((s) => s.remove);
  const [kids, setKids] = useState<AtlasProjectCard[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    descendants(map.id)
      .then((k) => !cancelled && setKids(k))
      .catch(() => !cancelled && setKids([]));
    return () => {
      cancelled = true;
    };
  }, [map.id]);
  const run = async () => {
    if (!kids) return;
    setBusy(true);
    setError(null);
    try {
      // Deepest first: the server only unlinks a deleted map's children (parent SET NULL), and a
      // detail map without its parent would surface as a new top-level map.
      for (const k of kids.slice().reverse()) await remove(k.id);
      await remove(map.id);
      onDeleted(kids.length + 1);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="atlas-delete-dialog">
      <DialogTitle>Delete “{map.name}”?</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ fontSize: su(14) }}>The map, its layers and its published render go. This cannot be undone.</DialogContentText>
        {!kids && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 2, color: 'text.secondary' }}>
            <CircularProgress size={su(16)} />
            <Typography sx={{ fontSize: su(13) }}>Looking for detail maps…</Typography>
          </Box>
        )}
        {kids && kids.length > 0 && (
          <Alert severity="warning" sx={{ mt: 2 }} data-testid="atlas-delete-children">
            {kids.length === 1 ? 'Its detail map goes too:' : `Its ${kids.length} detail maps go too:`}
            <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
              {kids.slice(0, 12).map((k) => (
                <li key={k.id}>{k.name}</li>
              ))}
              {kids.length > 12 && <li>…and {kids.length - 12} more</li>}
            </Box>
          </Alert>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button color="error" variant="contained" onClick={() => void run()} disabled={busy || !kids} data-testid="atlas-delete-confirm" startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <DeleteOutlineIcon />}>
          {kids && kids.length ? `Delete ${kids.length + 1} maps` : 'Delete'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function AtlasCard({ map, worldId, isHero, isShown, onMakeHero, onOp }: { map: AtlasProjectCard; worldId: string; isHero: boolean; isShown: boolean; onMakeHero: () => void; onOp: (op: Op) => void }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const img = map.renderedAssetId ?? map.thumbnailAssetId;
  const stale = map.publishedRevision != null && !!map.editedSincePublish;
  const pick = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };
  return (
    <Paper
      variant="outlined"
      data-testid={`atlas-card-${map.id}`}
      sx={(t) => ({
        position: 'relative',
        overflow: 'hidden',
        borderRadius: `${su(12)}px`,
        transition: 'transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease',
        ...(isShown && { borderColor: alpha(t.palette.primary.main, 0.55) }),
        '&:hover': { transform: 'translateY(-2px)', boxShadow: `0 ${su(10)}px ${su(24)}px ${alpha('#000', t.palette.mode === 'dark' ? 0.5 : 0.15)}`, borderColor: alpha(t.palette.primary.main, 0.5) },
        '&:hover .atlas-card-img': { transform: 'scale(1.04)' },
        '&:hover .atlas-card-menu, & .atlas-card-menu[aria-expanded="true"], &:focus-within .atlas-card-menu': { opacity: 1 },
      })}
    >
      <ButtonBase component={RouterLink} to={atlasPath(worldId, map.id)} sx={{ display: 'block', width: '100%', textAlign: 'left' }} aria-label={`Open ${map.name}`}>
        <Box sx={(t) => ({ position: 'relative', aspectRatio: '16 / 10', overflow: 'hidden', bgcolor: t.palette.atlas.parchment })}>
          {img ? (
            <Box className="atlas-card-img" component="img" src={assetThumbUrl(img, 480)} alt="" loading="lazy" sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', transition: 'transform 400ms ease' }} />
          ) : (
            <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5, color: 'text.secondary' }}>
              <MapIcon sx={{ fontSize: su(40), opacity: 0.45 }} />
              <Typography sx={{ fontSize: su(11.5) }}>Not published yet</Typography>
            </Box>
          )}
          <Box sx={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(0,0,0,0) 50%, rgba(0,0,0,0.55) 100%)', pointerEvents: 'none' }} />
          <Box sx={{ position: 'absolute', left: su(12), right: su(12), bottom: su(10), color: '#fff' }}>
            <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(18), fontWeight: 700, textShadow: '0 1px 3px rgba(0,0,0,0.6)' }} noWrap data-testid="atlas-card-name">
              {map.name}
            </Typography>
          </Box>
          <Box sx={{ position: 'absolute', top: su(8), left: su(8), display: 'flex', gap: 0.5 }}>
            {isHero && <Chip size="small" icon={<StarIcon />} label="Hero" color="warning" sx={{ height: su(22), fontSize: su(11) }} />}
            {isShown && !isHero && <Chip size="small" label="Shown above" sx={(t) => ({ height: su(22), fontSize: su(11), bgcolor: alpha(t.palette.background.paper, 0.9) })} />}
          </Box>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 1.5, pr: `${su(44)}px`, py: 1 }}>
          {stale && (
            <Tooltip title="Changed since the last publish: the Atlas shows the older picture until the editor publishes">
              <Box data-testid="atlas-card-stale" aria-label="Changed since publish" sx={(t) => ({ width: su(8), height: su(8), borderRadius: '50%', flexShrink: 0, bgcolor: t.palette.warning.main, boxShadow: `0 0 0 ${su(3)}px ${alpha(t.palette.warning.main, 0.22)}` })} />
            </Tooltip>
          )}
          <Typography sx={{ fontSize: su(12), color: 'text.secondary', flex: 1 }} noWrap>
            Edited {formatRelativeTime(Date.parse(map.updatedAt))} · {map.width}×{map.height}
          </Typography>
          {map.childCount > 0 && (
            <Tooltip title={`${map.childCount} detail map${map.childCount === 1 ? '' : 's'}`}>
              <Chip size="small" variant="outlined" icon={<LayersIcon />} label={map.childCount} data-testid="atlas-card-children" sx={{ height: su(22), fontSize: su(11) }} />
            </Tooltip>
          )}
        </Box>
      </ButtonBase>
      <IconButton
        className="atlas-card-menu"
        size="small"
        aria-label={`More for ${map.name}`}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => setMenu(e.currentTarget)}
        data-testid={`atlas-card-menu-${map.id}`}
        sx={{ position: 'absolute', right: su(6), bottom: su(5), width: su(30), height: su(30), opacity: { xs: 1, md: 0.7 }, transition: 'opacity 120ms ease' }}
      >
        <MoreVertIcon sx={{ fontSize: su(18) }} />
      </IconButton>
      <Menu
        anchorEl={menu}
        open={!!menu}
        onClose={() => setMenu(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        slotProps={{ paper: { sx: { minWidth: su(240), borderRadius: `${su(10)}px` } }, list: { dense: true } }}
      >
        <MenuItem component={RouterLink} to={atlasPath(worldId, map.id)} onClick={() => setMenu(null)} data-testid="atlas-card-open">
          <ListItemIcon>
            <OpenInFullIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Open in the Atlas" />
        </MenuItem>
        <MenuItem component={RouterLink} to={editorPath(worldId, map.id)} onClick={() => setMenu(null)} data-testid="atlas-card-edit">
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Edit" />
        </MenuItem>
        <MenuItem onClick={pick(onMakeHero)} disabled={isHero} data-testid="atlas-card-make-hero">
          <ListItemIcon>{isHero ? <StarIcon fontSize="small" sx={{ color: 'warning.main' }} /> : <StarBorderIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary={isHero ? "The world's hero map" : "Set as world's hero map"} />
        </MenuItem>
        <Divider />
        <MenuItem onClick={pick(() => onOp('rename'))} data-testid="atlas-card-rename">
          <ListItemIcon>
            <DriveFileRenameOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Rename…" />
        </MenuItem>
        <MenuItem onClick={pick(() => onOp('duplicate'))} data-testid="atlas-card-duplicate">
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Duplicate…" />
        </MenuItem>
        <MenuItem onClick={pick(() => onOp('template'))} data-testid="atlas-card-template">
          <ListItemIcon>
            <LibraryAddIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Save as template…" />
        </MenuItem>
        <Divider />
        <MenuItem onClick={pick(() => onOp('delete'))} data-testid="atlas-card-delete" sx={{ color: 'error.main' }}>
          <ListItemIcon>
            <DeleteOutlineIcon fontSize="small" color="error" />
          </ListItemIcon>
          <ListItemText primary="Delete…" />
        </MenuItem>
      </Menu>
    </Paper>
  );
}

function NewMapTile({ onClick }: { onClick: () => void }) {
  return (
    <ButtonBase
      onClick={onClick}
      data-testid="atlas-new-map"
      aria-label="New map"
      sx={(t) => ({
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 0.75,
        minHeight: su(200),
        borderRadius: `${su(12)}px`,
        border: `2px dashed ${alpha(t.palette.text.primary, 0.18)}`,
        color: 'text.secondary',
        bgcolor: alpha(t.palette.atlas.parchment, t.palette.mode === 'dark' ? 0.35 : 0.45),
        transition: 'border-color 160ms ease, color 160ms ease, background-color 160ms ease',
        '&:hover, &.Mui-focusVisible': { borderColor: t.palette.primary.main, color: t.palette.primary.main, bgcolor: alpha(t.palette.primary.main, 0.06) },
      })}
    >
      <Box sx={(t) => ({ width: su(48), height: su(48), borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: alpha(t.palette.primary.main, 0.1) })}>
        <AddIcon sx={{ fontSize: su(28) }} />
      </Box>
      <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(18), fontWeight: 700, color: 'inherit' }}>New map</Typography>
      <Typography sx={{ fontSize: su(12), color: 'text.secondary', textAlign: 'center', px: 2 }}>A world, a region or a city</Typography>
    </ButtonBase>
  );
}
