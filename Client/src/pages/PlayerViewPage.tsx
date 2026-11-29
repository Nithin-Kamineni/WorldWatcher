import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useRouteIds } from '../routes/useRouteIds';
import type { MapStageHandle } from '../components/map/mapCanvasTypes';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import CircularProgress from '@mui/material/CircularProgress';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import { MapCanvas } from '../components/map/MapCanvas';
import * as mapsApi from '../api/resources/maps';
import { connectRoom, floorRoom } from '../api/ws';
import { apiMapShapeToAoEShape, apiMapTokenToPlacedToken, applyApiFloorMetaPatch } from '../api/adapters';
import type { ApiMap, ApiMapFloor, ApiMapShape, ApiMapToken } from '../api/types';
import { assembleMapData } from '../store/useCampaignStore';
import { getPrimaryFloor, type GridType, type MapData, type MapFloor } from '../types/map';
import { DEFAULT_VISION_SQUARES } from '../types/fog';
import type { PlacedToken } from '../types/token';
import type { BackgroundFit } from '../utils/mapFit';
import { useVisionPolygons, isPartySightSource } from '../hooks/useVisionPolygons';
import { useCreatureStore, getCreaturesForCampaign } from '../store/useCreatureStore';
import { openPlayerViewChannel, shouldAdoptPlayerViewState, type PlayerViewMessage } from '../utils/playerViewChannel';
import { su } from '../theme/uiScale';
import { playerFloor } from '../editor/core/battle/floorVisibility';
import { normalizeFloorLighting } from '../types/lighting';

const noop = () => {};

/**
 * The player-facing view of a map (FOG5): for a second screen or the TV at the table.
 *
 * Read-only and DM-info-free by construction - no app shell, no toolbars or sidebars, no
 * walls or doors overlay, no HP numbers, no selection; fog is OPAQUE (explored areas dim,
 * current line of sight clear). It renders through the same MapCanvas the DM uses, so the
 * authored-stage fit and Stage transform are literally the same code and every token lines up
 * with the DM's screen whatever size this window is.
 *
 * Live: it subscribes to the floor's WebSocket room like any other client - token moves, HP,
 * shapes, fog, walls/doors (which shape the sight), initiative - and the server broadcasts
 * grid edits into the same rooms. It never writes anything: no store, no REST mutation, and
 * it refuses to render a floor that has no authored size rather than migrate one.
 */
export function PlayerViewPage() {
  const { mapId, campaignId } = useRouteIds();
  const creaturesByCampaignId = useCreatureStore((s) => s.creaturesByCampaignId);
  const fetchCreaturesForCampaign = useCreatureStore((s) => s.fetchCreaturesForCampaign);
  useEffect(() => {
    if (campaignId) void fetchCreaturesForCampaign(campaignId);
  }, [campaignId, fetchCreaturesForCampaign]);
  // The party's creatures: only their tokens (and any the DM granted sight) light up this screen.
  const partyCreatureIds = useMemo(
    () => new Set(getCreaturesForCampaign(creaturesByCampaignId, campaignId).filter((c) => c.relation === 'player').map((c) => c.id)),
    [creaturesByCampaignId, campaignId],
  );
  const isSource = useCallback((t: PlacedToken) => isPartySightSource(t, partyCreatureIds), [partyCreatureIds]);
  const [searchParams] = useSearchParams();
  const [map, setMap] = useState<MapData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [floorId, setFloorId] = useState<string | null>(searchParams.get('floor'));
  const [visionSquares, setVisionSquares] = useState(DEFAULT_VISION_SQUARES);
  const [fit, setFit] = useState<BackgroundFit | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const stageRef = useRef<MapStageHandle>(null);
  const hideTimer = useRef<number | null>(null);

  const loadMap = useCallback(async () => {
    if (!mapId) return;
    try {
      const apiMap = await mapsApi.getMap(mapId);
      setMap(await assembleMapData(apiMap));
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [mapId]);

  useEffect(() => {
    void loadMap();
  }, [loadMap]);

  useEffect(() => {
    document.title = map ? `${map.name} - Player view` : 'Player view';
  }, [map]);

  // Follow the DM's floor and sight range when opened from the DM's own browser.
  useEffect(() => {
    const channel = openPlayerViewChannel();
    if (!channel || !mapId) return;
    // With several DM surfaces open (map page + Play's Map pane), follow the most recent claim
    // rather than whichever message arrived last (PM5, shouldAdoptPlayerViewState).
    let adopted: { claimedAt?: number } | null = null;
    channel.onmessage = (event: MessageEvent<PlayerViewMessage>) => {
      const msg = event.data;
      if (!msg || msg.type !== 'state' || msg.mapId !== mapId) return;
      if (!shouldAdoptPlayerViewState(adopted, msg)) return;
      adopted = msg;
      setFloorId(msg.floorId);
      setVisionSquares(msg.visionSquares);
    };
    channel.postMessage({ type: 'hello', mapId } satisfies PlayerViewMessage);
    return () => channel.close();
  }, [mapId]);

  const floor: MapFloor | undefined = map
    ? (map.floors.find((f) => f.id === floorId) ?? getPrimaryFloor(map))
    : undefined;

  // A floor id we have never heard of means the DM added a floor after this window loaded.
  useEffect(() => {
    if (map && floorId && !map.floors.some((f) => f.id === floorId)) void loadMap();
  }, [map, floorId, loadMap]);

  const patchFloor = useCallback((id: string, updater: (f: MapFloor) => MapFloor) => {
    setMap((prev) => (prev ? { ...prev, floors: prev.floors.map((f) => (f.id === id ? updater(f) : f)) } : prev));
  }, []);

  // Same message handling as MapPage's floor room, applied to local state only.
  const activeFloorId = floor?.id;
  useEffect(() => {
    if (!activeFloorId) return;
    const id = activeFloorId;
    return connectRoom(floorRoom(id), (message) => {
      switch (message.type) {
        case 'token:created':
        case 'token:updated': {
          const token = apiMapTokenToPlacedToken(message.data as ApiMapToken);
          patchFloor(id, (f) => ({
            ...f,
            placedTokens: f.placedTokens.some((t) => t.id === token.id)
              ? f.placedTokens.map((t) => (t.id === token.id ? token : t))
              : [...f.placedTokens, token],
          }));
          break;
        }
        case 'token:deleted': {
          const { id: tokenId } = message.data as { id: string };
          patchFloor(id, (f) => ({ ...f, placedTokens: f.placedTokens.filter((t) => t.id !== tokenId) }));
          break;
        }
        case 'shape:created': {
          const shape = apiMapShapeToAoEShape(message.data as ApiMapShape);
          patchFloor(id, (f) => (f.shapes.some((s) => s.id === shape.id) ? f : { ...f, shapes: [...f.shapes, shape] }));
          break;
        }
        case 'shape:deleted': {
          const { id: shapeId } = message.data as { id: string };
          patchFloor(id, (f) => ({ ...f, shapes: f.shapes.filter((s) => s.id !== shapeId) }));
          break;
        }
        case 'floor:updated':
          patchFloor(id, (f) => applyApiFloorMetaPatch(f, message.data as ApiMapFloor));
          break;
        case 'map:updated': {
          // Grid edits - the server fans PATCH /maps/{id} out to each of the map's floor rooms.
          const m = message.data as ApiMap;
          setMap((prev) =>
            prev
              ? {
                  ...prev,
                  name: m.name,
                  gridEnabled: m.grid_enabled,
                  gridSize: m.grid_size,
                  gridColor: m.grid_color,
                  gridThickness: m.grid_thickness,
                  gridType: m.grid_type as GridType,
                }
              : prev,
          );
          break;
        }
        default:
          break;
      }
    });
  }, [activeFloorId, patchFloor]);

  const handleFitChange = useCallback((next: BackgroundFit | null) => setFit(next), []);

  const fogEnabled = !!floor?.fog.enabled;
  const visionPolygons = useVisionPolygons(
    floor?.placedTokens,
    floor?.walls,
    floor?.doors,
    fit,
    fogEnabled,
    visionSquares * (map?.gridSize ?? 0),
    isSource,
  );

  // Phase 7: THE floor player filter for what the lights see - GM-only lights never reach this
  // screen, a closed secret door is just a wall. (The server's player endpoints apply the same
  // rule, services/floor_visibility.py; this is the client half for the DM's own second screen.)
  const floorWalls = floor?.walls;
  const floorDoors = floor?.doors;
  const floorLighting = floor?.lighting;
  const playerLit = useMemo(() => {
    const pf = playerFloor({ walls: floorWalls, doors: floorDoors, lighting: floorLighting });
    return { walls: pf.walls, doors: pf.doors, lighting: normalizeFloorLighting(pf.lighting) };
  }, [floorWalls, floorDoors, floorLighting]);

  /** Whose turn it is is table knowledge, so the gold ring stays; everything else a token
   * could carry for the DM (HP numbers, selection) is stripped by MapCanvas's readOnly. */
  const tokens: PlacedToken[] = useMemo(() => {
    if (!floor) return [];
    const current =
      floor.initiative.status === 'active'
        ? floor.initiative.entries.find((e) => e.id === floor.initiative.currentEntryId)?.tokenId
        : undefined;
    return floor.placedTokens.map((t) => (t.id === current ? { ...t, isCurrentTurn: true } : t));
  }, [floor]);

  // Fullscreen, like the DM's map: the browser's own (Fullscreen API), tracked by event.
  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // The one control on screen fades out when the mouse rests, so the TV shows only the map.
  const pokeChrome = () => {
    setChromeVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setChromeVisible(false), 2500);
  };
  useEffect(() => {
    pokeChrome();
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, []);

  const message = loadError
    ? 'Could not load this map.'
    : !map
      ? null
      : !floor
        ? 'This map has no floors yet.'
        : !floor.authoredStage
          ? 'Open this floor on the DM screen once first - it has not been laid out yet.'
          : null;

  return (
    <Box
      onMouseMove={pokeChrome}
      onDoubleClick={toggleFullscreen}
      sx={{ position: 'fixed', inset: 0, bgcolor: '#000', display: 'flex', flexDirection: 'column', cursor: chromeVisible ? 'default' : 'none' }}
    >
      {!map && !loadError && (
        <Box sx={{ m: 'auto' }}>
          <CircularProgress />
        </Box>
      )}
      {message && (
        <Typography sx={{ m: 'auto', color: 'grey.400', px: 2, textAlign: 'center' }}>{message}</Typography>
      )}
      {map && floor && floor.authoredStage && (
        <MapCanvas
          key={floor.id}
          readOnly
          stageRef={stageRef}
          backgroundImageSrc={floor.imageSrc}
          tokens={tokens}
          onTokenMove={noop}
          onTokenContextMenu={noop}
          onTokenStatsRequest={noop}
          onTokenSelect={noop}
          selectedTokenIds={[]}
          onClearSelection={noop}
          gridEnabled={map.gridEnabled}
          gridSize={map.gridSize}
          gridColor={map.gridColor}
          gridThickness={map.gridThickness}
          gridType={map.gridType}
          shapes={floor.shapes}
          activeTool="select"
          shapeColor="#000"
          markerWidth={1}
          onShapeComplete={noop}
          onEraseShape={noop}
          onDropToken={noop}
          flippedHorizontal={floor.flippedHorizontal}
          flippedVertical={floor.flippedVertical}
          rotation={floor.rotation}
          fog={floor.fog}
          walls={playerLit.walls}
          doors={playerLit.doors}
          lighting={playerLit.lighting}
          visionPolygons={visionPolygons}
          showWalls={false}
          playerPreview
          fogBrushRadius={0}
          onFogPaint={noop}
          onWallComplete={noop}
          onEraseWall={noop}
          onDoorComplete={noop}
          onToggleDoor={noop}
          onEraseDoor={noop}
          onFitChange={handleFitChange}
          authoredStage={floor.authoredStage}
          onAuthoredStageResolved={noop}
          onCanvasContextMenu={noop}
        />
      )}
      <Tooltip title={isFullscreen ? 'Exit fullscreen (F11)' : 'Fullscreen (F11, or double-click)'}>
        <IconButton
          onClick={toggleFullscreen}
          sx={{
            position: 'fixed',
            top: su(12),
            right: su(12),
            color: 'grey.300',
            bgcolor: 'rgba(0,0,0,0.5)',
            opacity: chromeVisible ? 1 : 0,
            transition: 'opacity 0.4s',
            '&:hover': { bgcolor: 'rgba(0,0,0,0.7)' },
          }}
        >
          {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
        </IconButton>
      </Tooltip>
    </Box>
  );
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().catch(() => {});
}
