import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import ButtonBase from '@mui/material/ButtonBase';
import MapOutlinedIcon from '@mui/icons-material/MapOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNewOutlined';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import { PaneHeader, type PaneCloseProps } from './layout/PaneHeader';
import type { PaneSlot } from './layout/playLayoutTrees';
import { useCampaignStore, getMapsForCampaign } from '../../store/useCampaignStore';
import { usePlayUiStore, getPlayState } from '../../store/usePlayUiStore';
import { usePlayLayoutStore, getLayoutSlots, getPlayLayoutState } from '../../store/usePlayLayoutStore';
import { MapPaneSession } from './map/MapPaneSession';
import { mapPaneOwner } from './map/mapPane';
import { thinScrollbarSx, FLOATING_SCROLLBAR_CLASS } from '../../theme/scrollbarSx';
import type { MapData } from '../../types/map';
import { su } from '../../theme/uiScale';
import { mapPath } from '../../routes/paths';

interface MapPaneWindowProps extends PaneCloseProps {
  slot: PaneSlot;
  worldId: string;
  campaignId: string;
  kindSwitcher?: ReactNode;
}

/** A floor image URL as its server-cached thumbnail - the originals are 2-15 MB each, and this
 * is a browse list. Anything that is not an asset file URL is used as it is. */
function thumbOf(imageSrc: string | undefined): string {
  if (!imageSrc) return '';
  return imageSrc.replace(/\/assets\/([^/]+)\/file$/, '/assets/$1/thumb?size=240');
}

function primaryImage(map: MapData): string {
  const floor = map.floors.find((f) => f.id === map.primaryFloorId) ?? map.floors[0];
  return thumbOf(floor?.imageSrc);
}

/** The Map pane kind. With no map picked it lists the campaign's maps; picking one runs it
 * LIVE and interactive in the pane (map/MapPaneSession.tsx - checklist PM1), on the same floor
 * WebSocket room as the map page and the player view. Before PM1 this embedded the read-only
 * player view in an iframe.
 *
 * One live map per Play page: the first visible Map pane owns it (mapPaneOwner) and any other
 * says so instead of starting a second session on the same floor. The picked map is remembered
 * per campaign (usePlayUiStore.mapId, which older records lack - getPlayState fills it in). */
export function MapPaneWindow({ slot, worldId, campaignId, kindSwitcher, ...closeProps }: MapPaneWindowProps) {
  const navigate = useNavigate();
  const mapsByCampaignId = useCampaignStore((s) => s.mapsByCampaignId);
  const fetchMaps = useCampaignStore((s) => s.fetchMapsForCampaign);
  const byCampaignId = usePlayUiStore((s) => s.byCampaignId);
  const setMap = usePlayUiStore((s) => s.setMap);
  const [choosing, setChoosing] = useState(false);
  const layoutByCampaignId = usePlayLayoutStore((s) => s.byCampaignId);

  useEffect(() => {
    void fetchMaps(campaignId);
  }, [campaignId, fetchMaps]);

  const maps = getMapsForCampaign(mapsByCampaignId, campaignId);
  const { mapId } = getPlayState(byCampaignId, campaignId);
  const map = mapId ? maps.find((m) => m.id === mapId) : undefined;
  const showList = !map || choosing;

  const openMapPage = (id: string) => navigate(mapPath(worldId, campaignId, id));

  const layout = getPlayLayoutState(layoutByCampaignId, campaignId);
  const hidden = { ...layout.dismissedPanes[layout.layoutId], ...layout.collapsedPanes[layout.layoutId] };
  const owner = mapPaneOwner(getLayoutSlots(layout, layout.layoutId), layout.windowAssignment[layout.layoutId] ?? {}, hidden);
  const isOwner = owner === null || owner === slot;

  if (map && !showList && isOwner) {
    return (
      <MapPaneSession
        key={map.id}
        slot={slot}
        worldId={worldId}
        campaignId={campaignId}
        map={map}
        maps={maps}
        kindSwitcher={kindSwitcher}
        onPickMap={(id) => setMap(campaignId, id)}
        onBrowseMaps={() => setChoosing(true)}
        {...closeProps}
      />
    );
  }

  return (
    <Paper
      variant="outlined"
      sx={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, borderRadius: 1.5, overflow: 'hidden' }}
    >
      <PaneHeader
        slot={slot}
        leading={kindSwitcher ?? <MapOutlinedIcon fontSize="small" color="action" />}
        title={map && !choosing ? map.name : 'Maps'}
        {...closeProps}
        actions={
          map ? (
            <>
              <Tooltip title={choosing ? 'Back to the map' : 'Show a different map'}>
                <IconButton size="small" aria-label="Show a different map" onClick={() => setChoosing((v) => !v)}>
                  <SwapHorizIcon fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title="Open the map page (tokens, fog, initiative)">
                <IconButton size="small" aria-label="Open the map page" onClick={() => openMapPage(map.id)}>
                  <OpenInNewIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </>
          ) : undefined
        }
      />

      {showList || !map ? (
        <Box className={FLOATING_SCROLLBAR_CLASS} sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', p: 1.25, ...thinScrollbarSx }}>
          {maps.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', mt: 3 }}>
              This campaign has no maps yet.
            </Typography>
          ) : (
            <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(150)}px, 1fr))`, gap: 1 }}>
              {maps.map((m) => {
                const thumb = primaryImage(m);
                return (
                  <Box
                    key={m.id}
                    sx={{
                      position: 'relative',
                      border: 1,
                      borderColor: m.id === mapId ? 'primary.main' : 'divider',
                      borderRadius: 1.5,
                      overflow: 'hidden',
                      bgcolor: 'background.default',
                    }}
                  >
                    <ButtonBase
                      onClick={() => {
                        setMap(campaignId, m.id);
                        setChoosing(false);
                      }}
                      aria-label={`Show ${m.name} here`}
                      sx={{ display: 'block', width: '100%', textAlign: 'left' }}
                    >
                      <Box
                        sx={{
                          height: su(90),
                          bgcolor: 'action.hover',
                          backgroundImage: thumb ? `url("${thumb}")` : undefined,
                          backgroundSize: 'cover',
                          backgroundPosition: 'center',
                        }}
                      />
                      <Typography variant="body2" noWrap sx={{ px: 1, py: 0.5, fontWeight: 600 }}>
                        {m.name}
                      </Typography>
                    </ButtonBase>
                    <Tooltip title="Open the map page">
                      <IconButton
                        size="small"
                        aria-label={`Open ${m.name} on the map page`}
                        onClick={() => openMapPage(m.id)}
                        sx={{ position: 'absolute', top: 4, right: 4, bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' } }}
                      >
                        <OpenInNewIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                );
              })}
            </Box>
          )}
        </Box>
      ) : (
        <Box sx={{ flexGrow: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', p: 2 }}>
          <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', maxWidth: su(360) }}>
            {map.name} is already open in another pane - a Play page runs one live map. Use that pane, or open the full map
            page here.
          </Typography>
        </Box>
      )}
    </Paper>
  );
}
