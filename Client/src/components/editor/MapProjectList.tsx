import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardActionArea from '@mui/material/CardActionArea';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import DeleteIcon from '@mui/icons-material/Delete';
import MapIcon from '@mui/icons-material/Map';
import TerrainIcon from '@mui/icons-material/Terrain';
import { assetThumbUrl } from '../../api/client';
import { editorPath } from '../../routes/paths';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import type { MapProjectMode, MapProjectSummary } from '../../types/mapProject';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { su } from '../../theme/uiScale';
import { ProjectCardMenu } from './ProjectOpsDialogs';

/** Map editor projects as cards (Atlas page, Maps page). Opening one goes to the editor;
 * deleting asks first. Thumbnails come from the last export (GET /assets/{id}/thumb). */
export function MapProjectList({
  worldId,
  campaignId,
  mode,
  worldLevelOnly = false,
  emptyText,
}: {
  worldId: string;
  /** Only this campaign's projects; omit for every project in the world. */
  campaignId?: string;
  mode?: MapProjectMode;
  /** Only projects outside any campaign (world-level, Q5). */
  worldLevelOnly?: boolean;
  emptyText: string;
}) {
  const loadForWorld = useMapProjectStore((s) => s.loadForWorld);
  const all = useMapProjectStore((s) => s.projects);
  const remove = useMapProjectStore((s) => s.remove);
  const [confirm, setConfirm] = useState<MapProjectSummary | null>(null);
  useEffect(() => {
    void loadForWorld(worldId, true);
  }, [worldId, loadForWorld]);
  const projects = all
    .filter((p) => p.worldId === worldId && (!campaignId || p.campaignId === campaignId) && (!worldLevelOnly || !p.campaignId) && (!mode || p.mode === mode))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  if (!projects.length)
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 2 }} data-testid="map-projects-empty">
        {emptyText}
      </Typography>
    );
  return (
    <>
      <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(220)}px, 1fr))`, gap: 2 }} data-testid="map-projects">
        {projects.map((p) => (
          <Card key={p.id} variant="outlined" sx={{ position: 'relative' }}>
            <CardActionArea component={RouterLink} to={editorPath(p.worldId, p.id)} data-testid={`map-project-${p.id}`}>
              <Box
                sx={{
                  aspectRatio: `${Math.max(1, p.width)} / ${Math.max(1, p.height)}`,
                  maxHeight: su(160),
                  width: '100%',
                  bgcolor: p.mode === 'atlas' ? '#9ec2cc' : '#b8ab92',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundImage: p.renderedAssetId ? `url(${assetThumbUrl(p.renderedAssetId, 480)})` : undefined,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                }}
              >
                {!p.renderedAssetId && (p.mode === 'atlas' ? <MapIcon sx={{ fontSize: su(40), opacity: 0.5 }} /> : <TerrainIcon sx={{ fontSize: su(40), opacity: 0.5 }} />)}
              </Box>
              <Box sx={{ p: 1.25 }}>
                <Typography variant="subtitle2" noWrap>
                  {p.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {p.mode === 'atlas' ? 'Atlas' : 'Battlemap'} · {p.width}×{p.height} · edited {formatRelativeTime(Date.parse(p.updatedAt))}
                </Typography>
              </Box>
            </CardActionArea>
            <ProjectCardMenu project={p} />
            <Tooltip title="Delete map">
              <IconButton size="small" aria-label={`Delete ${p.name}`} onClick={() => setConfirm(p)} sx={{ position: 'absolute', top: 4, right: 4, bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' } }}>
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Card>
        ))}
      </Box>
      <Dialog open={!!confirm} onClose={() => setConfirm(null)}>
        <DialogTitle>Delete “{confirm?.name}”?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">The map and everything painted on it are deleted. Exported PNGs stay in your assets.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              const p = confirm;
              setConfirm(null);
              if (p) void remove(p.id);
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
