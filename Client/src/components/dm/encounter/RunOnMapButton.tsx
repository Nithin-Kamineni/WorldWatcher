import { useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useRouteIds } from '../../../routes/useRouteIds';
import Button from '@mui/material/Button';
import ButtonGroup from '@mui/material/ButtonGroup';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Snackbar from '@mui/material/Snackbar';
import Tooltip from '@mui/material/Tooltip';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import PlayCircleOutlineIcon from '@mui/icons-material/PlayCircleOutlined';
import * as mapsApi from '../../../api/resources/maps';
import type { ApiMap } from '../../../api/types';
import { useNavMemoryStore } from '../../../store/useNavMemoryStore';
import { useLiveMapPaneStore } from '../../../store/useLiveMapPaneStore';
import { orderMapsForRun, runOnMapPath, runOnMapTarget } from './runOnMap';
import { su } from '../../../theme/uiScale';

interface RunOnMapButtonProps {
  campaignId: string;
  encounterId: string;
  /** Defaults to the route's :worldId - every campaign page has one. */
  worldId?: string;
  /** 'icon' for dense rows (table actions), 'button' for a labelled split button. */
  variant?: 'icon' | 'button';
  /** Runs before navigating - e.g. saving a freshly rolled encounter. Return false to stay. */
  beforeRun?: () => Promise<boolean | void> | boolean | void;
  label?: string;
  disabled?: boolean;
}

/** "Run on map": one click opens this campaign's most recently used map with the encounter
 * queued (`?runEncounter=`; the Map page does the placing). The small arrow - or, in icon form,
 * a right-click - lists the campaign's other maps for when the last one is the wrong room. A
 * campaign with no maps says so instead of navigating nowhere.
 *
 * On the Play page with a live Map pane open (PM2), the click runs the encounter IN that pane
 * instead - same placing code (useMapSession.handleRunEncounter), and the DM never leaves Play.
 * Picking another map from the menu still navigates (runOnMapTarget). */
export function RunOnMapButton({ campaignId, encounterId, worldId: worldIdProp, variant = 'button', beforeRun, label = 'Run on map', disabled }: RunOnMapButtonProps) {
  const params = useRouteIds();
  const worldId = worldIdProp ?? params.worldId ?? '';
  const navigate = useNavigate();
  const lastVisitedMap = useNavMemoryStore((s) => s.lastVisitedMap);
  const livePane = useLiveMapPaneStore((s) => s.byCampaignId[campaignId]);
  const [loading, setLoading] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [maps, setMaps] = useState<ApiMap[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadMaps = async (): Promise<ApiMap[] | null> => {
    setLoading(true);
    try {
      const page = await mapsApi.listMaps({ campaign_id: campaignId, limit: 100 });
      // The live pane's map heads the list - it is what a plain click runs on.
      const lastId = livePane?.mapId ?? (lastVisitedMap?.campaignId === campaignId ? lastVisitedMap.mapId : null);
      const ordered = orderMapsForRun(page.items, lastId);
      setMaps(ordered);
      return ordered;
    } catch (err) {
      console.error('Failed to load maps for Run on map', err);
      setMessage('Could not load this campaign’s maps.');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const go = async (mapId?: string) => {
    setMenuAnchor(null);
    if (beforeRun) {
      setLoading(true);
      const proceed = await beforeRun();
      setLoading(false);
      if (proceed === false) return;
    }
    // Read fresh: the pane may have closed while beforeRun was saving.
    const pane = useLiveMapPaneStore.getState().byCampaignId[campaignId];
    if (pane && runOnMapTarget(pane.mapId, mapId) === 'pane') {
      setLoading(true);
      try {
        await pane.runEncounter(encounterId);
      } finally {
        setLoading(false);
      }
      return;
    }
    if (mapId) navigate(runOnMapPath(worldId, campaignId, mapId, encounterId));
  };

  const runDefault = async (event: MouseEvent) => {
    event.stopPropagation();
    if (livePane) {
      await go();
      return;
    }
    const list = await loadMaps();
    if (!list) return;
    if (list.length === 0) {
      setMessage('This campaign has no maps yet - add one on the Maps page first.');
      return;
    }
    await go(list[0].id);
  };

  const openMenu = async (event: MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const anchor = event.currentTarget;
    const list = maps ?? (await loadMaps());
    if (!list) return;
    if (list.length === 0) {
      setMessage('This campaign has no maps yet - add one on the Maps page first.');
      return;
    }
    setMenuAnchor(anchor);
  };

  const icon = loading ? <CircularProgress size={su(16)} color="inherit" /> : <PlayCircleOutlineIcon fontSize="small" />;

  return (
    <>
      {variant === 'icon' ? (
        <Tooltip title={livePane ? `${label} - runs in the Map pane (${livePane.mapName}); right-click to pick another map` : `${label} (right-click to pick the map)`}>
          <span>
            <IconButton size="small" color="primary" aria-label={label} disabled={disabled || loading} onClick={(event) => void runDefault(event)} onContextMenu={(event) => void openMenu(event)}>
              {icon}
            </IconButton>
          </span>
        </Tooltip>
      ) : (
        <ButtonGroup size="small" variant="outlined" disabled={disabled || loading} onClick={(event) => event.stopPropagation()}>
          <Tooltip title={livePane ? `Runs in the Map pane (${livePane.mapName})` : ''}>
            <Button startIcon={icon} onClick={(event) => void runDefault(event)} sx={{ whiteSpace: 'nowrap' }}>
              {label}
            </Button>
          </Tooltip>
          <Tooltip title="Pick the map">
            <Button aria-label="Pick the map" onClick={(event) => void openMenu(event)} sx={{ px: 0.25, minWidth: 0 }}>
              <ArrowDropDownIcon fontSize="small" />
            </Button>
          </Tooltip>
        </ButtonGroup>
      )}
      <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)} onClick={(event) => event.stopPropagation()}>
        {(maps ?? []).map((map, index) => (
          <MenuItem key={map.id} onClick={() => void go(map.id)} dense>
            <ListItemText primary={map.name} secondary={map.id === livePane?.mapId ? 'In the Map pane' : index === 0 ? 'Most recent' : undefined} />
          </MenuItem>
        ))}
      </Menu>
      <Snackbar open={!!message} autoHideDuration={4000} onClose={() => setMessage(null)} message={message ?? ''} />
    </>
  );
}
