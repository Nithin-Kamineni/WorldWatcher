import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useImageSize } from './useImageSize';
import { useCampaignStore, getMapsForCampaign } from '../store/useCampaignStore';
import { useEncounterStore, getEncountersForCampaign } from '../store/useEncounterStore';
import { useCreatureStore, getCreaturesForCampaign } from '../store/useCreatureStore';
import { useMapUiStore } from '../store/useMapUiStore';
import { isPartySightSource } from './useVisionPolygons';
import { apiMapShapeToAoEShape, apiMapTokenToPlacedToken, applyApiFloorMetaPatch, assembleMapFloor } from '../api/adapters';
import { floorEchoGuard, mapEchoGuard } from '../store/sync/floorEchoGuard';
import { mergeRemoteMap, missingFloorIds } from '../store/sync/remoteMapMerge';
import * as mapsApi from '../api/resources/maps';
import * as tokensApi from '../api/resources/mapTokens';
import { connectRoom, floorRoom } from '../api/ws';
import type { ApiMap, ApiMapFloor, ApiMapShape, ApiMapToken } from '../api/types';
import { getPrimaryFloor, type MapData, type MapFloor } from '../types/map';
import { DEFAULT_TOKEN_HP, DEFAULT_TOKEN_OUTLINE_COLOR, TOKEN_SQUARE_FILL, tokenSizeFromSquares, type PlacedToken } from '../types/token';
import type { AoEShape } from '../types/shape';
import { DEFAULT_INITIATIVE_STATE, type InitiativeEntry } from '../types/initiative';
import { abilityModifier, getCreatureRelationOption, type Creature } from '../types/creature';
import type { Encounter, EncounterCreatureEntry } from '../types/encounter';
import type { MapToolMode } from '../types/tool';
import type { DoorSegment, WallSegment } from '../types/fog';
import { DEFAULT_VISION_SQUARES, FOG_PERSIST_DEBOUNCE_MS, createFogState } from '../types/fog';
import type { StagePoint } from '../utils/tokenDrag';
import { snapTokenToGrid } from '../utils/gridSnap';
import {
  damageToken,
  healToken,
  planSpreadPositions,
  remainingToPlace,
  resolveSave,
  saveBonus,
  sortInitiative,
  type QuickHpParse,
} from '../utils/combat';
import { isTargetableShape } from '../utils/aoeGeometry';
import { rollExpression } from '../utils/dice';
import { stagePointToImage, type BackgroundFit } from '../utils/mapFit';
import type { FogGrid } from '../utils/fogMask';
import { cloneFogGrid, decodeFogGrid, encodeFogGrid, markCircle, markPolygon, setAllCells } from '../utils/fogMask';
import type { VisibilitySegment } from '../utils/visibility';
import { computeVisibilityPolygon, sightBlockingSegments } from '../utils/visibility';
import { openPlayerViewChannel, type PlayerViewMessage, type PlayerViewState } from '../utils/playerViewChannel';
import type { AoeApplyRequest } from '../components/map/AoeTargetBar';

/**
 * One DM's live session on one map: the floor being looked at, the WebSocket room that keeps it
 * in step with every other client, line of sight and the explored-fog accumulator, undo/redo,
 * selection, and every combat action that both the map page and Play's Map pane offer (token
 * move, HP, conditions, initiative, Run encounter, AoE templates, the fog brush).
 *
 * Extracted from MapPage (checklist PM1) so the Map pane runs the SAME code rather than a copy.
 * MapPage keeps everything the pane never shows - walls, grid settings, token-library drops,
 * the sidebar, fullscreen - and builds those on `mutateActiveFloorWithHistory` / `pushHistory`.
 *
 * Every instance has its own view state (floor, selection, tool, undo stack); the map data
 * itself lives in useCampaignStore, keyed by campaign -> map -> floor, so two instances on the
 * same floor read one copy. Handlers are plain per-render functions, as they were in MapPage:
 * MapCanvas re-renders with the page anyway, and the keyboard handlers read them through refs.
 */

/** The map-level settings an undo step can rewind. They live on the MAP, not a floor - every
 * floor shares one grid - which is why history entries carry them separately. */
export type GridSnapshot = Pick<MapData, 'gridEnabled' | 'gridSize' | 'gridColor' | 'gridThickness' | 'gridType'>;

/**
 * One undo step: the state of every floor it touched, plus the grid if it changed that.
 *
 * Entries used to be a bare MapFloor snapshot of whichever floor was active, which could only
 * describe a single-floor edit - so a grid-size change (which rescales tokens on EVERY floor)
 * could not be undone at all (MP8), and undoing after switching floors wrote one floor's
 * snapshot over another. Undo now restores exactly the floors the entry names, by id.
 *
 * `coalesceKey` merges a burst of the same edit into one step: a colour picker or a thickness
 * slider fires a change per pointer move, and each must not become its own entry.
 */
export interface HistoryEntry {
  floors: MapFloor[];
  grid?: GridSnapshot;
  coalesceKey?: string;
  at: number;
}

/** A run of same-key edits closer together than this collapses into one undo step. */
const HISTORY_COALESCE_MS = 1500;
const HISTORY_LIMIT = 50;

export function gridSnapshotOf(map: MapData): GridSnapshot {
  return {
    gridEnabled: map.gridEnabled,
    gridSize: map.gridSize,
    gridColor: map.gridColor,
    gridThickness: map.gridThickness,
    gridType: map.gridType,
  };
}

/** Finds the creature stat block linked to a placed token - directly via token.creatureId
 * (favorites drop, encounter drop) or, for older placements that predate that field, via its
 * encounter entry. */
export function findLinkedCreature(token: PlacedToken, creatures: Creature[], encounters: Encounter[]): Creature | undefined {
  if (token.creatureId) return creatures.find((c) => c.id === token.creatureId);
  if (!token.encounterEntryId) return undefined;
  for (const enc of encounters) {
    const entry = enc.creatures.find((c) => c.id === token.encounterEntryId);
    if (entry) return entry.creatureId ? creatures.find((c) => c.id === entry.creatureId) : undefined;
  }
  return undefined;
}

/** How far a token actually sees, in stage px. An explicit per-token radius always wins -
 * including an explicit 0, which is how "this character is blinded" is expressed. Every
 * other token falls back to the map's default sight range: a token on the board can see,
 * without the DM having to grant it first. Use Blind to take it away. */
function effectiveVisionRadius(token: PlacedToken, defaultRadius: number): number {
  return token.visionRadius ?? defaultRadius;
}

export interface MapSessionOptions {
  /** Filled by MapCanvas - where Run encounter spreads its creatures. */
  viewCenterRef?: MutableRefObject<(() => StagePoint | null) | null>;
  /** A random-table encounter has to have its creatures rolled before Run encounter can place
   * them. The map page opens its sidebar on the roll flow; without this, the toast says where. */
  onEncounterNeedsRoll?: () => void;
}

export function useMapSession(campaignId: string | undefined, mapId: string | undefined, options: MapSessionOptions = {}) {
  const { viewCenterRef } = options;
  const mapsByCampaignId = useCampaignStore((state) => state.mapsByCampaignId);
  const fetchMapsForCampaign = useCampaignStore((state) => state.fetchMapsForCampaign);
  const updateFloorInMap = useCampaignStore((state) => state.updateFloorInMap);
  const updateMapInCampaign = useCampaignStore((state) => state.updateMapInCampaign);
  const applyRemoteFloorPatch = useCampaignStore((state) => state.applyRemoteFloorPatch);
  const applyRemoteMapPatch = useCampaignStore((state) => state.applyRemoteMapPatch);
  const encountersByCampaignId = useEncounterStore((state) => state.encountersByCampaignId);
  const fetchEncountersForCampaign = useEncounterStore((state) => state.fetchEncountersForCampaign);
  const creaturesByCampaignId = useCreatureStore((state) => state.creaturesByCampaignId);
  const fetchCreaturesForCampaign = useCreatureStore((state) => state.fetchCreaturesForCampaign);
  const creatureBrowse = useCreatureStore((state) => state.creatureBrowse);
  const creaturePickerBrowse = useCreatureStore((state) => state.creaturePickerBrowse);
  const turnPerspectiveFog = useMapUiStore((state) => state.turnPerspectiveFog);
  const snapTokensToGrid = useMapUiStore((state) => state.snapTokensToGrid);

  const [activeFloorId, setActiveFloorId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<MapToolMode>('select');
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const [selectedTokenIds, setSelectedTokenIds] = useState<string[]>([]);
  /** The template picked up with the Select tool - drives the "Apply to N inside" bar. */
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  /** Where the background image lands in stage space, reported up by MapCanvas. Walls and
   * the fog mask are stored in image-pixel space, so every conversion runs through this. */
  const [fit, setFit] = useState<BackgroundFit | null>(null);
  const [visionSquares, setVisionSquares] = useState(DEFAULT_VISION_SQUARES);
  /** One-line combat results: AoE saves, rolled damage, Run on map. */
  const [combatToast, setCombatToast] = useState<string | null>(null);

  /** Accumulated line-of-sight reveals awaiting a debounced store write - see the effect
   * that fills it, and FOG_PERSIST_DEBOUNCE_MS for why it is debounced at all. */
  const fogAccum = useRef<{ floorId: string | null; grid: FogGrid | null; timer: number | null }>({
    floorId: null,
    grid: null,
    timer: null,
  });
  /** Per-token visibility polygons, so moving one token does not re-sweep the others.
   * Invalidated wholesale when the wall set changes - see the visionPolygons memo. */
  const visionCache = useRef<{
    walls: WallSegment[] | undefined;
    doors: DoorSegment[] | undefined;
    segments: VisibilitySegment[];
    byToken: Map<string, { key: string; polygon: number[] }>;
  }>({ walls: undefined, doors: undefined, segments: [], byToken: new Map() });

  const maps = getMapsForCampaign(mapsByCampaignId, campaignId);
  const map = maps.find((m) => m.id === mapId);
  const activeFloor = map ? (map.floors.find((f) => f.id === activeFloorId) ?? getPrimaryFloor(map) ?? map.floors[0]) : undefined;
  // The image's natural (unscaled) size, for Reset View and fog sizing before the canvas has
  // reported a fit.
  const backgroundImage = useImageSize(activeFloor?.imageSrc);

  useEffect(() => {
    if (!campaignId) return;
    fetchMapsForCampaign(campaignId);
    fetchCreaturesForCampaign(campaignId);
    fetchEncountersForCampaign(campaignId);
  }, [campaignId, fetchMapsForCampaign, fetchCreaturesForCampaign, fetchEncountersForCampaign]);

  // Live sync: other clients' (or other tabs') REST edits to this floor's
  // tokens/shapes broadcast into its WS room - merge them into local state
  // without re-triggering our own persistence (applyRemoteFloorPatch skips
  // the sync step that updateFloorInMap does).
  useEffect(() => {
    if (!campaignId || !map?.id || !activeFloor?.id) return;
    const floorId = activeFloor.id;
    const roomMapId = map.id;
    /** ED7a (4): a map-level change made elsewhere - the editor's Send to campaign map (a new
     * floor, a new grid size / image / authoredStage), another device's grid edit. Refetch the
     * floor list and merge it in: unchanged floors keep their identity, tokens and shapes are
     * never touched, and only floors new to this session load their tokens. Latest call wins. */
    let refreshSeq = 0;
    let disposed = false;
    const refreshMap = async (apiMap: ApiMap) => {
      const seq = ++refreshSeq;
      try {
        const apiFloors = await mapsApi.listMapFloors(roomMapId);
        if (disposed || seq !== refreshSeq) return;
        const local = getMapsForCampaign(useCampaignStore.getState().mapsByCampaignId, campaignId).find((m) => m.id === roomMapId);
        if (!local) return;
        const newFloors = new Map<string, MapFloor>();
        for (const id of missingFloorIds(local, apiFloors)) {
          const apiFloor = apiFloors.find((f) => f.id === id);
          if (!apiFloor) continue;
          const [tokens, shapes] = await Promise.all([tokensApi.listMapTokens(id), tokensApi.listMapShapes(id)]);
          newFloors.set(id, assembleMapFloor(apiFloor, tokens, shapes));
        }
        if (disposed || seq !== refreshSeq) return;
        applyRemoteMapPatch(campaignId, roomMapId, (current) =>
          mergeRemoteMap(current, apiMap, apiFloors, newFloors, (id) => floorEchoGuard.localGroups(id)),
        );
      } catch (err) {
        console.error('Failed to refresh map after map:updated', err);
      }
    };
    const unsubscribe = connectRoom(floorRoom(floorId), (message) => {
      switch (message.type) {
        case 'token:created':
        case 'token:updated': {
          const token = apiMapTokenToPlacedToken(message.data as ApiMapToken);
          applyRemoteFloorPatch(campaignId, roomMapId, floorId, (floor) => ({
            ...floor,
            placedTokens: floor.placedTokens.some((t) => t.id === token.id)
              ? floor.placedTokens.map((t) => (t.id === token.id ? token : t))
              : [...floor.placedTokens, token],
          }));
          break;
        }
        case 'token:deleted': {
          const { id } = message.data as { id: string };
          applyRemoteFloorPatch(campaignId, roomMapId, floorId, (floor) => ({
            ...floor,
            placedTokens: floor.placedTokens.filter((t) => t.id !== id),
          }));
          break;
        }
        case 'shape:created': {
          const shape = apiMapShapeToAoEShape(message.data as ApiMapShape);
          applyRemoteFloorPatch(campaignId, roomMapId, floorId, (floor) =>
            floor.shapes.some((s) => s.id === shape.id) ? floor : { ...floor, shapes: [...floor.shapes, shape] },
          );
          break;
        }
        case 'shape:updated': {
          const shape = apiMapShapeToAoEShape(message.data as ApiMapShape);
          // Keep the old object when nothing changed - the echo of our own PATCH must not give
          // every shape a new identity.
          applyRemoteFloorPatch(campaignId, roomMapId, floorId, (floor) => ({
            ...floor,
            shapes: floor.shapes.map((s) =>
              s.id === shape.id &&
              (s.x !== shape.x ||
                s.y !== shape.y ||
                s.radius !== shape.radius ||
                s.rotation !== shape.rotation ||
                s.width !== shape.width ||
                s.height !== shape.height ||
                JSON.stringify(s.points ?? null) !== JSON.stringify(shape.points ?? null))
                ? shape
                : s,
            ),
          }));
          break;
        }
        case 'shape:deleted': {
          const { id } = message.data as { id: string };
          applyRemoteFloorPatch(campaignId, roomMapId, floorId, (floor) => ({
            ...floor,
            shapes: floor.shapes.filter((s) => s.id !== id),
          }));
          break;
        }
        case 'floor:updated': {
          const data = message.data as ApiMapFloor;
          // MP22: groups this client is writing keep their local value (the echo may be stale).
          const keepLocal = floorEchoGuard.localGroups(floorId);
          applyRemoteFloorPatch(campaignId, roomMapId, floorId, (floor) => applyApiFloorMetaPatch(floor, data, keepLocal));
          break;
        }
        case 'map:updated': {
          const apiMap = message.data as ApiMap;
          // The echo of this client's own map PATCH: local state is already ahead of it.
          if (apiMap?.id !== roomMapId || mapEchoGuard.localGroups(roomMapId).size > 0) break;
          void refreshMap(apiMap);
          break;
        }
        default:
          break;
      }
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [campaignId, map?.id, activeFloor?.id, applyRemoteFloorPatch, applyRemoteMapPatch]);

  // ---------------------------------------------------------------------
  // Fog of war.
  // ---------------------------------------------------------------------

  // MapCanvas calls this from an effect, so it must be referentially stable or
  // the two components ping-pong renders forever.
  const handleFitChange = useCallback((next: BackgroundFit | null) => setFit(next), []);

  /** One-time migration for a floor placed before token coordinates were made
   * viewport-independent: adopt the canvas it is being opened at, which pins every existing
   * token exactly where it renders right now and stops it ever drifting again. Deliberately
   * not a history step, and it only ever fires for a floor with no authoredStage. */
  const handleAuthoredStageResolved = useCallback(
    (size: { width: number; height: number }) => {
      if (!campaignId || !map?.id || !activeFloor?.id || activeFloor.authoredStage) return;
      updateFloorInMap(campaignId, map.id, activeFloor.id, (floor) => (floor.authoredStage ? floor : { ...floor, authoredStage: size }));
    },
    [campaignId, map?.id, activeFloor?.id, activeFloor?.authoredStage, updateFloorInMap],
  );

  const floorTokens = activeFloor?.placedTokens;
  const floorWalls = activeFloor?.walls;
  const floorDoors = activeFloor?.doors;
  const fogEnabled = !!activeFloor?.fog.enabled;
  const defaultVisionRadius = visionSquares * (map?.gridSize ?? 0);

  /** One line-of-sight polygon per seeing token, in image space.
   *
   * Memoised PER TOKEN, not just per render. Every token on the board is a sight source
   * now, so moving one of eight tokens would otherwise re-sweep all eight - and the sweep
   * is the single most expensive thing this feature does. A token whose position, radius,
   * walls and fit are all unchanged reuses its previous polygon, including its array
   * identity, so downstream memos see it as unchanged too.
   *
   * Never runs mid-drag either: the canvas moves the token sprite itself while dragging and only
   * commits to the store on drop, so this runs once per move rather than once per frame. */
  const visionPolygons = useMemo(() => {
    if (!fit || !fogEnabled || !floorTokens) return [];

    const cache = visionCache.current;
    // Closed doors block sight exactly like walls; open ones are simply left out. Keyed on both
    // references, which applyApiFloorMetaPatch keeps stable across WS echoes.
    if (cache.walls !== floorWalls || cache.doors !== floorDoors) {
      cache.walls = floorWalls;
      cache.doors = floorDoors;
      cache.segments = sightBlockingSegments(floorWalls ?? [], floorDoors ?? []);
      cache.byToken.clear();
    }

    const live = new Set<string>();
    const polygons: number[][] = [];
    for (const token of floorTokens) {
      const radiusStage = effectiveVisionRadius(token, defaultVisionRadius);
      if (!(radiusStage > 0)) continue;
      live.add(token.id);

      const key = `${token.x}:${token.y}:${radiusStage}:${fit.scale}:${fit.x}:${fit.y}`;
      const cached = cache.byToken.get(token.id);
      if (cached && cached.key === key) {
        if (cached.polygon.length >= 6) polygons.push(cached.polygon);
        continue;
      }

      const origin = stagePointToImage(token.x, token.y, fit);
      const polygon = computeVisibilityPolygon(origin.x, origin.y, radiusStage / fit.scale, cache.segments);
      cache.byToken.set(token.id, { key, polygon });
      if (polygon.length >= 6) polygons.push(polygon);
    }

    for (const id of cache.byToken.keys()) {
      if (!live.has(id)) cache.byToken.delete(id);
    }
    return polygons;
  }, [fit, fogEnabled, floorTokens, floorWalls, floorDoors, defaultVisionRadius]);

  /** Whose eyes the live line-of-sight tier shows. During an active encounter (with the
   * option on) it is the current combatant's alone, so on each turn the DM sees exactly what
   * that creature can see - and a Blind one sees nothing. Outside combat, everyone's.
   *
   * Only the DISPLAY narrows. The explored mask accumulates from the party's sight
   * (`partyVisionPolygons`), so the party's map memory is not rewritten by whose turn it
   * happens to be. Reads the per-token cache the memo above just filled, so this
   * costs a lookup, not a sweep. */
  const currentTurnTokenId =
    activeFloor?.initiative.status === 'active'
      ? activeFloor.initiative.entries.find((e) => e.id === activeFloor.initiative.currentEntryId)?.tokenId
      : undefined;
  /** The party's share of that sight - tokens linked to a 'player' creature, or granted sight
   * explicitly (isPartySightSource). The explored mask accumulates from THIS, not from every
   * token: the player view (FOG5) draws that mask, and a monster's sight must not become the
   * party's map memory. Cache lookups only. */
  const partyCreatureIds = useMemo(
    () => new Set(getCreaturesForCampaign(creaturesByCampaignId, campaignId).filter((c) => c.relation === 'player').map((c) => c.id)),
    [creaturesByCampaignId, campaignId],
  );
  const partyVisionPolygons = useMemo(() => {
    const out: number[][] = [];
    for (const token of floorTokens ?? []) {
      if (!isPartySightSource(token, partyCreatureIds)) continue;
      const polygon = visionCache.current.byToken.get(token.id)?.polygon;
      if (polygon && polygon.length >= 6) out.push(polygon);
    }
    return out;
    // visionPolygons is the cache's change signal: it changes whenever an entry does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visionPolygons, floorTokens, partyCreatureIds]);

  const displayedVisionPolygons = useMemo(() => {
    if (!turnPerspectiveFog || !currentTurnTokenId) return visionPolygons;
    const polygon = visionCache.current.byToken.get(currentTurnTokenId)?.polygon;
    return polygon && polygon.length >= 6 ? [polygon] : [];
  }, [turnPerspectiveFog, currentTurnTokenId, visionPolygons]);

  // Repairs a fog record whose grid was never sized - fog switched on before the background
  // image finished loading, or a floor whose image was swapped for one of a different shape.
  // Without this the mask silently stays zero-sized and every reveal is a no-op.
  const activeFloorFogCols = activeFloor?.fog.cols ?? 0;
  const activeFloorFogEnabled = activeFloor?.fog.enabled ?? false;
  useEffect(() => {
    if (!campaignId || !map?.id || !activeFloor?.id || !fit) return;
    if (!activeFloorFogEnabled || activeFloorFogCols > 0) return;
    const sized = createFogState(fit.imageWidth, fit.imageHeight, true);
    if (!(sized.cols > 0)) return;
    updateFloorInMap(campaignId, map.id, activeFloor.id, (floor) => ({ ...floor, fog: sized }));
  }, [campaignId, map?.id, activeFloor?.id, fit, activeFloorFogEnabled, activeFloorFogCols, updateFloorInMap]);

  // "Once revealed, it stays revealed": union what is visible right now into the persisted
  // explored mask. Deliberately NOT a history step - a party crossing a room would otherwise
  // bury every undoable edit under a hundred fog frames.
  //
  // The union accumulates into a ref and the STORE write is debounced, because each store
  // write re-renders the whole map page. Reveals are therefore never lost between moves even
  // though only the last one in a burst reaches the store. `fogAccum` is reset by every
  // handler that writes the mask by other means (brush, Reveal/Hide all) so it can never
  // resurrect cells the DM just hid - see resetFogAccumulator.
  const activeFogState = activeFloor?.fog;
  const activeFloorId2 = activeFloor?.id;
  useEffect(() => {
    if (!campaignId || !map?.id || !activeFloorId2 || !activeFogState?.enabled || !fit) return;
    if (partyVisionPolygons.length === 0) return;

    const accum = fogAccum.current;
    if (accum.floorId !== activeFloorId2 || !accum.grid || accum.grid.cols !== activeFogState.cols) {
      const seeded = decodeFogGrid(activeFogState);
      if (!seeded) return;
      accum.grid = seeded;
      accum.floorId = activeFloorId2;
    }

    let changed = false;
    for (const polygon of partyVisionPolygons) {
      if (markPolygon(accum.grid, fit.imageWidth, fit.imageHeight, polygon, 1)) changed = true;
    }
    if (!changed) return;

    const explored = encodeFogGrid(accum.grid);
    const targetMapId = map.id;
    if (accum.timer !== null) window.clearTimeout(accum.timer);
    accum.timer = window.setTimeout(() => {
      accum.timer = null;
      updateFloorInMap(campaignId, targetMapId, activeFloorId2, (floor) => ({
        ...floor,
        fog: { ...floor.fog, explored },
      }));
    }, FOG_PERSIST_DEBOUNCE_MS);
  }, [partyVisionPolygons, activeFogState, fit, campaignId, map?.id, activeFloorId2, updateFloorInMap]);

  // Drop the pending write when the view goes away, so a queued reveal cannot land on a
  // floor the DM has already navigated off.
  useEffect(
    () => () => {
      if (fogAccum.current.timer !== null) window.clearTimeout(fogAccum.current.timer);
    },
    [],
  );

  // Player view (FOG5): tell any player window open on this map which floor the DM is on and
  // what sight range is set - neither is persisted, so the WS room cannot carry them. Answers a
  // newly opened window's hello, and re-announces whenever either changes.
  //
  // Every announcement carries a claim time (PM5). The map page and Play's Map pane can both be
  // open, in two tabs, on different floors; the player view follows the most recent claim
  // (shouldAdoptPlayerViewState), and a surface claims when it opens, when the DM changes its
  // floor or sight range, and when its tab is brought to the front - "the screen you are using
  // drives the table". Without that, both answered a hello and arrival order picked the floor.
  const playerViewChannel = useRef<BroadcastChannel | null>(null);
  const playerViewState = useRef<PlayerViewState | null>(null);
  useEffect(() => {
    const channel = openPlayerViewChannel();
    playerViewChannel.current = channel;
    if (!channel) return;
    channel.onmessage = (event: MessageEvent<PlayerViewMessage>) => {
      const msg = event.data;
      if (msg?.type === 'hello' && playerViewState.current && msg.mapId === playerViewState.current.mapId) {
        channel.postMessage(playerViewState.current);
      }
    };
    // Bringing this tab to the front re-claims the player view with what this surface shows.
    const reclaim = () => {
      if (document.visibilityState !== 'visible' || !playerViewState.current) return;
      playerViewState.current = { ...playerViewState.current, claimedAt: Date.now() };
      channel.postMessage(playerViewState.current);
    };
    window.addEventListener('focus', reclaim);
    document.addEventListener('visibilitychange', reclaim);
    return () => {
      window.removeEventListener('focus', reclaim);
      document.removeEventListener('visibilitychange', reclaim);
      channel.close();
      playerViewChannel.current = null;
    };
  }, []);
  useEffect(() => {
    if (!map?.id || !activeFloor?.id) return;
    const state: PlayerViewState = { type: 'state', mapId: map.id, floorId: activeFloor.id, visionSquares, claimedAt: Date.now() };
    playerViewState.current = state;
    playerViewChannel.current?.postMessage(state);
  }, [map?.id, activeFloor?.id, visionSquares]);

  // A floor switch drops the selection and any picked-up template: they name ids on the old floor.
  const switchFloor = (floorId: string) => {
    setActiveFloorId(floorId);
    setSelectedTokenIds([]);
    setSelectedShapeId(null);
  };

  // ---------------------------------------------------------------------
  // History and the two floor-write choke points.
  // ---------------------------------------------------------------------

  const mutateActiveFloor = (updater: (floor: MapFloor) => MapFloor) => {
    if (!campaignId || !map || !activeFloor) return;
    updateFloorInMap(campaignId, map.id, activeFloor.id, updater);
  };

  /**
   * Records an undo step. What is (and is not) recorded is the boundary of F1.4:
   *
   *   IN  - every floor edit (tokens, shapes, walls, doors, fog brushes, flip/rotate);
   *         grid on/off, size, colour, thickness and type (size also restores the token
   *         rescale it caused on every floor - MP8); rolling / re-rolling initiative, Start,
   *         End and Cancel Encounter, Cancel Roll, locking or unlocking an encounter and its
   *         rolled roster; and since F1.4b Next/Previous Turn (one step each - a mis-click
   *         past a combatant is exactly what Ctrl+Z is reached for), typing an initiative
   *         number (one step per row per burst of typing, via its coalesceKey) and a row's
   *         lock toggle.
   *   OUT - line-of-sight fog reveals. They are not an action the DM took: they happen on
   *         their own as tokens move, dozens per walk, and the token move that caused them is
   *         already the undo step. Recording them would flood the stack (see the fog effect);
   *         undoing a move does not un-explore what was seen, by design - "once revealed, it
   *         stays revealed". A fog BRUSH stroke, which is a DM action, is undoable.
   *
   * A burst of edits sharing a `coalesceKey` within HISTORY_COALESCE_MS becomes one step, which
   * is what keeps a colour-picker drag from pushing fifty entries.
   */
  const pushHistory = (entry: Omit<HistoryEntry, 'at'>) => {
    const at = Date.now();
    setUndoStack((stack) => {
      const last = stack[stack.length - 1];
      if (entry.coalesceKey && last?.coalesceKey === entry.coalesceKey && at - last.at < HISTORY_COALESCE_MS) {
        // Keep the OLDER snapshot (the state before the burst began), refresh the timestamp
        // so a continuous drag keeps merging.
        return [...stack.slice(0, -1), { ...last, at }];
      }
      return [...stack.slice(-HISTORY_LIMIT + 1), { ...entry, at }];
    });
    setRedoStack([]);
  };

  /** Same as mutateActiveFloor, but records an undo step first (used only for edits the DM would plausibly want to undo). */
  const mutateActiveFloorWithHistory = (updater: (floor: MapFloor) => MapFloor, coalesceKey?: string) => {
    if (!campaignId || !map || !activeFloor) return;
    pushHistory({ floors: [activeFloor], coalesceKey });
    updateFloorInMap(campaignId, map.id, activeFloor.id, updater);
  };

  /** Puts back what `entry` recorded and returns the entry that would put back what was there
   * instead - the opposite stack's step. Reads the map fresh from the store rather than this
   * render's `map`: updateMapInCampaign replaces the whole map object, so writing the grid from
   * a stale copy would also revert floors. Grid first, then floors, for the same reason. */
  const applyHistoryEntry = (entry: HistoryEntry): HistoryEntry => {
    const inverse: HistoryEntry = { floors: [], at: Date.now() };
    if (!campaignId || !map) return inverse;
    const fresh = useCampaignStore.getState().mapsByCampaignId[campaignId]?.find((m) => m.id === map.id) ?? map;
    if (entry.grid) {
      inverse.grid = gridSnapshotOf(fresh);
      updateMapInCampaign(campaignId, { ...fresh, ...entry.grid });
    }
    for (const snapshot of entry.floors) {
      const current = fresh.floors.find((f) => f.id === snapshot.id);
      if (!current) continue; // the floor was deleted since - nothing to restore onto
      inverse.floors.push(current);
      updateFloorInMap(campaignId, map.id, snapshot.id, () => snapshot);
    }
    return inverse;
  };

  /** Drops any line-of-sight reveal queued by the debounced effect. Every handler that
   * writes the explored mask by another route has to call this first: otherwise a reveal
   * computed a moment ago lands afterwards and re-reveals what the DM just hid. */
  const resetFogAccumulator = () => {
    if (fogAccum.current.timer !== null) window.clearTimeout(fogAccum.current.timer);
    fogAccum.current = { floorId: null, grid: null, timer: null };
  };

  const handleUndo = () => {
    // An undo restores an older fog mask; a queued reveal landing after it would undo the undo.
    resetFogAccumulator();
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    const inverse = applyHistoryEntry(previous);
    setRedoStack((stack) => [...stack.slice(-HISTORY_LIMIT + 1), inverse]);
  };

  const handleRedo = () => {
    // An undo restores an older fog mask; a queued reveal landing after it would undo the undo.
    resetFogAccumulator();
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((stack) => stack.slice(0, -1));
    const inverse = applyHistoryEntry(next);
    setUndoStack((stack) => [...stack.slice(-HISTORY_LIMIT + 1), inverse]);
  };

  // ---------------------------------------------------------------------
  // Tokens and placement.
  // ---------------------------------------------------------------------

  // A token's size is grid-relative (1 = one square, the 5e Medium footprint), so it is
  // multiplied by THIS map's square. It used to multiply a fixed 20px and clamp to 10-50px,
  // which on the usual 70-80px grid made a Medium creature under a third of a square and no
  // token able to fill even one.
  const resolvePlacementSize = (relativeSize: number): number => tokenSizeFromSquares(relativeSize, map?.gridSize);

  /** Where a token dropped at (x, y) actually lands: onto the grid when the DM turned on
   * "Snap tokens to grid" and the grid is showing, otherwise exactly where it was let go. */
  const placeOnGrid = (x: number, y: number, size: number) =>
    snapTokensToGrid && map?.gridEnabled ? snapTokenToGrid(x, y, size, map.gridSize, map.gridType) : { x, y };

  const handleTokenMove = (tokenId: string, x: number, y: number) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.map((t) => (t.id === tokenId ? { ...t, ...placeOnGrid(x, y, t.size) } : t)),
    }));
  };

  /** Rolls a fresh initiative entry (d20 + DEX mod when linked to a creature) for one token. */
  const rollEntryForToken = (
    token: PlacedToken,
    creatures: Creature[],
    encounters: Encounter[],
    locked: boolean,
    known?: Creature,
  ): InitiativeEntry => {
    // A compendium creature is not in this campaign's list - fall back to the by-id cache that
    // Run on map and the stat-block lookup fill, so its DEX still counts.
    const creature =
      known ??
      findLinkedCreature(token, creatures, encounters) ??
      (token.creatureId ? useCreatureStore.getState().creaturesById[token.creatureId] : undefined);
    const modifier = creature ? abilityModifier(creature.abilities.dex) : 0;
    const baseRoll = Math.ceil(Math.random() * 20);
    return { id: crypto.randomUUID(), tokenId: token.id, baseRoll, modifier, roll: baseRoll + modifier, locked };
  };

  /**
   * Adds a newly-placed token to the floor. If an encounter is already active, also rolls
   * initiative for it immediately (left unlocked, since the DM may want to adjust it).
   */
  const addTokenAndMaybeRollInitiative = (floor: MapFloor, dropped: PlacedToken, known?: Creature): MapFloor => {
    const placed = { ...dropped, ...placeOnGrid(dropped.x, dropped.y, dropped.size) };
    const nextTokens = [...floor.placedTokens, placed];
    if (floor.initiative.status !== 'active' && floor.initiative.status !== 'rolling') {
      return { ...floor, placedTokens: nextTokens };
    }
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    // While still rolling (pre Start Encounter), leave the entry unlocked like the rest -
    // Start Encounter locks everything at once. Mid-encounter additions also start unlocked.
    const newEntry = rollEntryForToken(placed, creatures, encounters, false, known);
    return {
      ...floor,
      placedTokens: nextTokens,
      initiative: { ...floor.initiative, entries: [...floor.initiative.entries, newEntry] },
    };
  };

  const handleUpdateFloorToken = (
    tokenId: string,
    changes: Partial<
      Pick<
        PlacedToken,
        'name' | 'size' | 'outlineColor' | 'effects' | 'hp' | 'tempHp' | 'concentrating' | 'reactionSpent' | 'deathSaves' | 'notes' | 'resources'
      >
    >,
  ) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.map((t) => (t.id === tokenId ? { ...t, ...changes } : t)),
    }));
  };

  /** Deletes one or more placed tokens AND prunes their matching InitiativeEntry rows - the
   * single-token delete path (right-click > delete) previously left orphaned entries behind,
   * silently tolerated by InitiativeBar/InitiativePanel's own tokenById filtering but never
   * actually cleaned up; "Remove from Encounter" hotkey makes that gap visible, so it's fixed
   * here for both callers. */
  const handleDeleteFloorTokens = (tokenIds: string[]) => {
    if (tokenIds.length === 0) return;
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.filter((t) => !tokenIds.includes(t.id)),
      initiative: {
        ...floor.initiative,
        entries: floor.initiative.entries.filter((e) => !tokenIds.includes(e.tokenId)),
      },
    }));
    setSelectedTokenIds((prev) => prev.filter((id) => !tokenIds.includes(id)));
  };

  /** One tick in the token menu - one undo step. Matches case-insensitively, so a condition
   * typed by hand earlier is recognised rather than added twice. */
  const handleToggleTokenEffect = (tokenId: string, name: string) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.map((t) => {
        if (t.id !== tokenId) return t;
        const has = t.effects.some((e) => e.toLowerCase() === name.toLowerCase());
        return { ...t, effects: has ? t.effects.filter((e) => e.toLowerCase() !== name.toLowerCase()) : [...t.effects, name] };
      }),
    }));
  };

  const handleToggleConcentrating = (tokenId: string) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.map((t) => (t.id === tokenId ? { ...t, concentrating: !t.concentrating } : t)),
    }));
  };

  const handleTokenSelect = (token: PlacedToken, additive: boolean) => {
    setSelectedTokenIds((prev) => {
      if (additive) return prev.includes(token.id) ? prev.filter((id) => id !== token.id) : [...prev, token.id];
      return [token.id];
    });
  };

  const handleClearSelection = () => setSelectedTokenIds([]);

  /** Combatant-hotkey target resolution: the current selection, falling back to whoever's
   * turn it currently is (Improved Initiative's own default when nothing is selected). */
  const getActionTargetIds = (): string[] => {
    if (selectedTokenIds.length > 0) return selectedTokenIds;
    const currentEntry = activeFloor?.initiative.entries.find((e) => e.id === activeFloor.initiative.currentEntryId);
    return currentEntry ? [currentEntry.tokenId] : [];
  };

  /** Applies one numeric amount to every target at once, in a single history step so undo is
   * atomic across the whole bulk edit. Damage depletes tempHp before hp.current, per 5e rules. */
  const applyBulkHp = (targetIds: string[], kind: 'damage' | 'heal' | 'tempHp', amount: number) => {
    if (targetIds.length === 0 || !(amount > 0)) return;
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.map((t) => {
        if (!targetIds.includes(t.id)) return t;
        if (kind === 'tempHp') return { ...t, tempHp: amount };
        // HP floors at 0 and massive damage is flagged (WK6/WK6b) - see utils/combat damageToken.
        return kind === 'heal' ? healToken(t, amount) : damageToken(t, amount);
      }),
    }));
  };

  const handleQuickHpSubmit = (targetIds: string[], result: QuickHpParse) => {
    applyBulkHp(targetIds, result.kind, result.amount);
    if (result.rolled) setCombatToast(`${result.kind === 'heal' ? 'Healed' : 'Damage'} ${result.amount} (${result.rolls.join('+')})`);
  };

  /** The stat block linked to a token, from whichever cache holds it, else one by-id fetch.
   * Undefined when the token has no stat block at all. */
  const resolveTokenCreature = async (token: PlacedToken): Promise<Creature | undefined> => {
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    const cached =
      findLinkedCreature(token, creatures, encounters) ??
      (token.creatureId
        ? (creatureBrowse?.items.find((c) => c.id === token.creatureId) ??
          creaturePickerBrowse?.items.find((c) => c.id === token.creatureId) ??
          useCreatureStore.getState().creaturesById[token.creatureId])
        : undefined);
    if (cached) return cached;
    if (token.creatureId) return (await useCreatureStore.getState().fetchCreatureById(token.creatureId)) ?? undefined;
    return undefined;
  };

  // ---------------------------------------------------------------------
  // Initiative.
  // ---------------------------------------------------------------------

  // Locking an encounter, and its rolled roster, are undoable: unlocking throws away a
  // random-table roll the DM may have liked. See pushHistory for the whole boundary.
  const handleLockEncounter = (encounterId: string | null) => {
    // Clear any previously-rolled roster whenever the locked encounter changes (including
    // unlocking) - a fresh lock always starts a fresh roll for a random-table encounter.
    mutateActiveFloorWithHistory((floor) => ({ ...floor, lockedEncounterId: encounterId, resolvedEncounterRoster: null }));
  };

  const handleRollInitiative = () => {
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    const entries: InitiativeEntry[] = (activeFloor?.placedTokens ?? []).map((token) => rollEntryForToken(token, creatures, encounters, false));
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      initiative: { status: 'rolling', entries, currentEntryId: null, round: 1 },
      // Rolling from idle is where an encounter begins, so that is the state Cancel Encounter
      // returns to. A re-roll mid-fight keeps the snapshot it already has.
      encounterSnapshot:
        floor.initiative.status === 'idle' || !floor.encounterSnapshot ? { tokens: floor.placedTokens } : floor.encounterSnapshot,
    }));
  };

  /**
   * Turn 1 of a fight on `floor`: keeps every roll already made (a PC's typed d20), rolls for
   * any token that has none, drops entries whose token has gone, locks them all and puts the
   * highest roll on turn. From idle it records the encounter snapshot Cancel Encounter returns
   * to - `snapshotTokens`, the floor as it stood before this fight began.
   */
  const startCombatOn = (floor: MapFloor, snapshotTokens: PlacedToken[]): MapFloor => {
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    const onBoard = new Set(floor.placedTokens.map((t) => t.id));
    const kept = floor.initiative.entries.filter((e) => onBoard.has(e.tokenId));
    const hasEntry = new Set(kept.map((e) => e.tokenId));
    const entries = [
      ...kept,
      ...floor.placedTokens.filter((t) => !hasEntry.has(t.id)).map((t) => rollEntryForToken(t, creatures, encounters, false)),
    ];
    const sorted = sortInitiative(entries);
    return {
      ...floor,
      initiative: {
        status: 'active',
        // locking every entry is the whole point of starting - from here on the DM must
        // explicitly unlock a row (click its number) before editing its initiative
        entries: entries.map((e) => ({ ...e, locked: true })),
        currentEntryId: sorted[0]?.id ?? null,
        round: 1,
      },
      encounterSnapshot:
        floor.initiative.status === 'idle' || !floor.encounterSnapshot ? { tokens: snapshotTokens } : floor.encounterSnapshot,
    };
  };

  /** Start Combat (report.md: "start combat with tokens on the map, 3 -> 1"): from idle it rolls
   * and starts in one step; after a Roll it starts with the rolls as they stand. One undo step. */
  const handleStartEncounter = () => {
    if (activeFloor?.initiative.status === 'active') return;
    mutateActiveFloorWithHistory((floor) => startCombatOn(floor, floor.placedTokens));
  };

  /**
   * Run on map (report.md: "start a prepared encounter, ~12 -> 2"). Places every creature of the
   * encounter still to place - spread over the grid squares nearest the centre of the view,
   * each token linked to its creature by FK like a drag from the Encounters tab - then rolls
   * initiative and starts turn 1, all as ONE undo step. Mid-fight it adds the newcomers to the
   * order instead. A random-table encounter must have its creatures rolled first, so that case
   * locks it and opens the roll flow.
   */
  const handleRunEncounter = async (encounterId: string) => {
    if (!campaignId || !map || !activeFloor) return;
    const floorId = activeFloor.id;
    const runMap = map;
    const encounter = await useEncounterStore.getState().fetchEncounterById(campaignId, encounterId);
    if (!encounter) {
      setCombatToast('That encounter could not be found.');
      return;
    }
    const liveFloor = () =>
      useCampaignStore.getState().mapsByCampaignId[campaignId]?.find((m) => m.id === runMap.id)?.floors.find((f) => f.id === floorId);
    let roster: EncounterCreatureEntry[];
    if (encounter.resolutionType === 'random_table') {
      const f = liveFloor();
      if (f?.lockedEncounterId !== encounterId || !f.resolvedEncounterRoster) {
        if (f?.lockedEncounterId !== encounterId) handleLockEncounter(encounterId);
        if (options.onEncounterNeedsRoll) {
          options.onEncounterNeedsRoll();
          setCombatToast(`${encounter.name} rolls its creatures first - roll them, then "Place all and start combat".`);
        } else {
          setCombatToast(`${encounter.name} rolls its creatures first - open the full map and roll them under Tokens > Encounters.`);
        }
        return;
      }
      roster = f.resolvedEncounterRoster;
    } else {
      roster = encounter.creatures;
    }

    // Resolve every linked stat block first (HP, size, DEX for initiative). Compendium creatures
    // are not in this campaign's list, so they come from the by-id fetch, which is cached.
    const campaignCreatures = getCreaturesForCampaign(useCreatureStore.getState().creaturesByCampaignId, campaignId);
    const resolved = new Map<string, Creature>();
    await Promise.all(
      Array.from(new Set(roster.map((e) => e.creatureId).filter((id): id is string => !!id))).map(async (id) => {
        const creature = campaignCreatures.find((c) => c.id === id) ?? (await useCreatureStore.getState().fetchCreatureById(id));
        if (creature) resolved.set(id, creature);
      }),
    );

    const before = liveFloor();
    if (!before) return;
    const center =
      viewCenterRef?.current?.() ??
      (before.authoredStage ? { x: before.authoredStage.width / 2, y: before.authoredStage.height / 2 } : { x: 0, y: 0 });
    const placing = remainingToPlace(roster, before.placedTokens).reduce((sum, e) => sum + e.count, 0);

    mutateActiveFloorWithHistory((f) => {
      const pending = remainingToPlace(roster, f.placedTokens).flatMap(({ id, count }) => {
        const entry = roster.find((e) => e.id === id)!;
        return Array.from({ length: count }, () => entry);
      });
      const sizes = pending.map((entry) => {
        const creature = entry.creatureId ? resolved.get(entry.creatureId) : undefined;
        return resolvePlacementSize(creature?.currentSize ?? entry.size ?? entry.defaultSize ?? 1);
      });
      const gridOn = runMap.gridEnabled && runMap.gridSize > 0;
      const biggest = Math.max(0, ...sizes);
      const step = gridOn
        ? runMap.gridSize * Math.max(1, Math.round(biggest / (runMap.gridSize * TOKEN_SQUARE_FILL)))
        : Math.max(biggest * 1.25, 40);
      const positions = planSpreadPositions(pending.length, center, step, f.placedTokens.map((t) => ({ x: t.x, y: t.y })), gridOn);
      const added: PlacedToken[] = pending.map((entry, i) => {
        const creature = entry.creatureId ? resolved.get(entry.creatureId) : undefined;
        const maxHp = creature?.hp || DEFAULT_TOKEN_HP;
        const p = positions[i] ?? center;
        const at = gridOn ? snapTokenToGrid(p.x, p.y, sizes[i], runMap.gridSize, runMap.gridType) : p;
        return {
          id: crypto.randomUUID(),
          tokenId: entry.creatureId ?? entry.id,
          name: entry.name || creature?.name || 'Creature',
          imageSrc: entry.imageSrc || creature?.tokenImage || '',
          x: at.x,
          y: at.y,
          size: sizes[i],
          outlineColor: DEFAULT_TOKEN_OUTLINE_COLOR,
          effects: [],
          encounterEntryId: entry.id,
          creatureId: entry.creatureId ?? undefined,
          hp: { current: maxHp, max: maxHp },
        };
      });
      const withTokens: MapFloor = {
        ...f,
        lockedEncounterId: encounterId,
        resolvedEncounterRoster: f.lockedEncounterId === encounterId ? f.resolvedEncounterRoster : null,
        placedTokens: [...f.placedTokens, ...added],
      };
      if (f.initiative.status === 'active') {
        const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
        const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
        const newEntries = added.map((t) =>
          rollEntryForToken(t, creatures, encounters, false, t.creatureId ? resolved.get(t.creatureId) : undefined),
        );
        return { ...withTokens, initiative: { ...f.initiative, entries: [...f.initiative.entries, ...newEntries] } };
      }
      return startCombatOn(withTokens, f.placedTokens);
    });
    setSelectedTokenIds([]);
    setCombatToast(
      before.initiative.status === 'active'
        ? `${encounter.name}: ${placing} joined the fight.`
        : `${encounter.name}: ${placing} placed, initiative rolled - round 1.`,
    );
  };

  const handleNextTurn = () => {
    mutateActiveFloorWithHistory((floor) => {
      const sorted = sortInitiative(floor.initiative.entries);
      if (sorted.length === 0) return floor;
      const currentIndex = sorted.findIndex((e) => e.id === floor.initiative.currentEntryId);
      const nextIndex = (currentIndex + 1) % sorted.length;
      const wrapped = nextIndex === 0;
      return {
        ...floor,
        initiative: {
          ...floor.initiative,
          currentEntryId: sorted[nextIndex]?.id ?? null,
          round: wrapped ? floor.initiative.round + 1 : floor.initiative.round,
        },
      };
    });
  };

  const handlePreviousTurn = () => {
    mutateActiveFloorWithHistory((floor) => {
      const sorted = sortInitiative(floor.initiative.entries);
      if (sorted.length === 0) return floor;
      const currentIndex = sorted.findIndex((e) => e.id === floor.initiative.currentEntryId);
      const wrapped = currentIndex <= 0;
      const prevIndex = wrapped ? sorted.length - 1 : currentIndex - 1;
      return {
        ...floor,
        initiative: {
          ...floor.initiative,
          currentEntryId: sorted[prevIndex]?.id ?? null,
          round: wrapped ? Math.max(1, floor.initiative.round - 1) : floor.initiative.round,
        },
      };
    });
  };

  const handleEndEncounter = () => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      initiative: { ...DEFAULT_INITIATIVE_STATE, entries: [] },
      encounterSnapshot: null,
    }));
  };

  // The rest of the initiative panel's actions. They lived in MapPage until PM3 put the same
  // InitiativePanel in Play's Map pane; both surfaces now call these.

  const handleCancelRoll = () => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      initiative: { ...DEFAULT_INITIATIVE_STATE, entries: [] },
      encounterSnapshot: null,
    }));
  };

  /** Cancel Encounter (F1.6): the "it never happened" exit, distinct from End Encounter, which
   * keeps every result (damage, conditions, the dead) and only stops the turn order. This puts
   * the floor's tokens back exactly as they stood when initiative was rolled - HP, temp HP,
   * conditions, positions, and any token added or removed since - and drops initiative to idle.
   * Undoable, like End. Unavailable when there is no snapshot (an encounter rolled before this
   * existed), which the panel explains rather than silently doing an End. */
  const handleCancelEncounter = () => {
    const snapshotTokens = activeFloor?.encounterSnapshot?.tokens;
    if (!snapshotTokens) return;
    mutateActiveFloorWithHistory((floor) => {
      const snapshot = floor.encounterSnapshot;
      if (!snapshot) return floor;
      return {
        ...floor,
        placedTokens: snapshot.tokens,
        initiative: { ...DEFAULT_INITIATIVE_STATE, entries: [] },
        encounterSnapshot: null,
      };
    });
    setSelectedTokenIds((prev) => prev.filter((id) => snapshotTokens.some((t) => t.id === id)));
  };

  /** A typed d20. Each keystroke lands here; the per-row coalesceKey folds typing "17" into one
   * undo step. A locked row mid-fight is left alone - unlock it first. */
  const handleUpdateBaseRoll = (entryId: string, baseRoll: number) => {
    mutateActiveFloorWithHistory(
      (floor) => ({
        ...floor,
        initiative: {
          ...floor.initiative,
          entries: floor.initiative.entries.map((e) =>
            e.id === entryId && !(floor.initiative.status === 'active' && e.locked) ? { ...e, baseRoll, roll: baseRoll + e.modifier } : e,
          ),
        },
      }),
      `initiative:${entryId}`,
    );
  };

  const handleToggleEntryLock = (entryId: string) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      initiative: {
        ...floor.initiative,
        entries: floor.initiative.entries.map((e) => (e.id === entryId ? { ...e, locked: !e.locked } : e)),
      },
    }));
  };

  const handleSetResolvedEncounterRoster = (roster: EncounterCreatureEntry[] | null) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor, resolvedEncounterRoster: roster }));
  };

  /** Puts a creature on the floor as a token linked to it by FK - the drop, Quick Add and
   * command-palette path on both surfaces. Rolls it into the order when a fight is on. */
  const placeCreature = (creature: Creature, point: StagePoint) => {
    const maxHp = creature.hp || DEFAULT_TOKEN_HP;
    const placed: PlacedToken = {
      id: crypto.randomUUID(),
      tokenId: creature.id,
      name: creature.name,
      imageSrc: creature.tokenImage,
      x: point.x,
      y: point.y,
      size: resolvePlacementSize(creature.currentSize),
      outlineColor: DEFAULT_TOKEN_OUTLINE_COLOR,
      effects: [],
      creatureId: creature.id,
      hp: { current: maxHp, max: maxHp },
    };
    mutateActiveFloorWithHistory((floor) => addTokenAndMaybeRollInitiative(floor, placed, creature));
  };

  /** Quick Add Combatant: the picked creature lands in the middle of the view. */
  const placeCreatureAtViewCentre = (creature: Creature) => {
    const point = viewCenterRef?.current?.();
    if (!point) return;
    placeCreature(creature, point);
  };

  /** The same placement by creature id - a drag from a creature row (Items' Stats or an
   * encounter roster, the map sidebar's Tokens panel) or the palette. Resolves the stat block
   * from this campaign's list, the browse caches or one by-id fetch; no point = view centre. */
  const placeCreatureById = async (creatureId: string, point?: StagePoint) => {
    const creature =
      getCreaturesForCampaign(creaturesByCampaignId, campaignId).find((c) => c.id === creatureId) ??
      creatureBrowse?.items.find((c) => c.id === creatureId) ??
      creaturePickerBrowse?.items.find((c) => c.id === creatureId) ??
      useCreatureStore.getState().creaturesById[creatureId] ??
      (await useCreatureStore.getState().fetchCreatureById(creatureId));
    if (!creature) return;
    if (point) placeCreature(creature, point);
    else placeCreatureAtViewCentre(creature);
  };

  // ---------------------------------------------------------------------
  // AoE templates.
  // ---------------------------------------------------------------------

  const handleShapeComplete = (shape: AoEShape) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor, shapes: [...floor.shapes, shape] }));
    // A spell template is usually one per cast: hand back the pointer with the new template
    // picked up, so its "Apply to N inside" bar is right there and it can be dragged into place.
    if (isTargetableShape(shape)) {
      setSelectedShapeId(shape.id);
      setActiveTool('select');
    }
  };

  /** A template moved or resized with the Select tool - one undo step per drag. */
  const handleShapeChange = (shape: AoEShape) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      shapes: floor.shapes.map((s) => (s.id === shape.id ? shape : s)),
    }));
  };

  const handleEraseShape = (shapeId: string) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor, shapes: floor.shapes.filter((s) => s.id !== shapeId) }));
    setSelectedShapeId((current) => (current === shapeId ? null : current));
  };

  /** The stat block an AoE save is rolled from. The by-id fetch is preferred because it is the
   * detail record - the one that carries the proficient saves; it is cached after the first. */
  const resolveCreatureForSave = async (token: PlacedToken): Promise<Creature | undefined> => {
    if (token.creatureId) {
      const cached = useCreatureStore.getState().creaturesById[token.creatureId];
      if (cached) return cached;
      const fetched = await useCreatureStore.getState().fetchCreatureById(token.creatureId);
      if (fetched) return fetched;
    }
    return findLinkedCreature(
      token,
      getCreaturesForCampaign(creaturesByCampaignId, campaignId),
      getEncountersForCampaign(encountersByCampaignId, campaignId),
    );
  };

  /**
   * "Apply to N inside" (report.md: "Fireball on 4 goblins, ~10 -> 3"): ONE damage roll for the
   * spell, then each target rolls its own save - d20 + its save bonus from the stat block, vs
   * the DC - and takes full or half (or none). Every token's HP changes in one undo step.
   */
  const handleApplyAoe = async (req: AoeApplyRequest) => {
    const targets = (activeFloor?.placedTokens ?? []).filter((t) => req.targetIds.includes(t.id));
    if (targets.length === 0) return;
    const damageRoll = rollExpression(req.expression);
    if (!(damageRoll.total > 0)) {
      setCombatToast(`Could not read "${req.expression}" as damage.`);
      return;
    }
    const outcomes = await Promise.all(
      targets.map(async (t) => {
        if (req.ability === 'none') return { token: t, damage: damageRoll.total, note: '' };
        const creature = await resolveCreatureForSave(t);
        const bonus = creature ? saveBonus(creature.abilities, creature.saves, req.ability) : 0;
        const save = resolveSave(bonus, req.dc, damageRoll.total, req.onSuccess);
        return { token: t, damage: save.damage, note: `${save.success ? 'saved' : 'failed'} ${save.total}` };
      }),
    );
    const damageById = new Map(outcomes.map((o) => [o.token.id, o.damage]));
    mutateActiveFloorWithHistory((floor) => ({
      ...floor,
      placedTokens: floor.placedTokens.map((t) => (damageById.has(t.id) ? damageToken(t, damageById.get(t.id)!) : t)),
    }));
    const rolled = damageRoll.rolls.length > 0 ? ` (${damageRoll.rolls.join('+')})` : '';
    const save = req.ability === 'none' ? '' : ` - ${req.ability.toUpperCase()} DC ${req.dc}`;
    setCombatToast(
      `${req.expression} = ${damageRoll.total}${rolled}${save}: ` +
        outcomes.map((o) => `${o.token.name} ${o.damage}${o.note ? ` (${o.note})` : ''}`).join(', '),
    );
  };

  /** Arms a template tool from its hotkey, or puts the pointer back if it was already armed. */
  const toggleTool = (tool: MapToolMode) => setActiveTool((current) => (current === tool ? 'select' : tool));

  // ---------------------------------------------------------------------
  // Fog brush.
  // ---------------------------------------------------------------------

  /** Turning fog on for the first time sizes its grid to the background image. Turning it
   * off and on again keeps whatever was already explored. If the image has not finished
   * loading the grid comes out zero-sized, which the repair effect above then fixes. */
  const handleToggleFog = () => {
    resetFogAccumulator();
    const imageW = fit?.imageWidth ?? backgroundImage?.width ?? 0;
    const imageH = fit?.imageHeight ?? backgroundImage?.height ?? 0;
    mutateActiveFloor((floor) => {
      const base = floor.fog.cols > 0 ? floor.fog : createFogState(imageW, imageH);
      return { ...floor, fog: { ...base, enabled: !floor.fog.enabled } };
    });
  };

  /** Applies one completed brush stroke. MapCanvas batches the whole drag into a single
   * call - see its handleMouseUp - so this is one history step and one PATCH per stroke. */
  const handleFogPaint = (points: StagePoint[], radius: number, reveal: boolean) => {
    if (!fit) return;
    resetFogAccumulator();
    mutateActiveFloorWithHistory((floor) => {
      const grid = decodeFogGrid(floor.fog);
      if (!grid) return floor;
      const next = cloneFogGrid(grid);
      let changed = false;
      for (const point of points) {
        if (markCircle(next, fit.imageWidth, fit.imageHeight, point.x, point.y, radius, reveal ? 1 : 0)) {
          changed = true;
        }
      }
      if (!changed) return floor;
      return { ...floor, fog: { ...floor.fog, explored: encodeFogGrid(next) } };
    });
  };

  const handleSetAllFog = (explored: boolean) => {
    resetFogAccumulator();
    mutateActiveFloorWithHistory((floor) => {
      const grid = decodeFogGrid(floor.fog);
      if (!grid) return floor;
      return {
        ...floor,
        fog: { ...floor.fog, explored: encodeFogGrid(setAllCells(grid, explored ? 1 : 0)) },
      };
    });
  };

  /** Placed tokens enriched with render-only fields the map/initiative bar need but that are
   * never persisted: which token is acting right now (golden highlight) and, for tokens linked
   * to a favorited "Player" creature, a relation tint - both derived here from state that's
   * already in scope rather than threaded as separate props through the canvas/the initiative bar. */
  const campaignCreatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
  const campaignEncounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
  const placedTokens = activeFloor?.placedTokens;
  const initiative = activeFloor?.initiative;
  // Memoised, and each enriched token keeps its identity while its inputs do: a drop changes
  // one token, so the other nineteen are neither re-derived nor handed down as new objects.
  const enrichedCache = useRef(new Map<string, { source: PlacedToken; out: PlacedToken }>());
  const mapTokens: PlacedToken[] = useMemo(() => {
    const currentEntry = initiative?.entries.find((e) => e.id === initiative.currentEntryId);
    const prev = enrichedCache.current;
    const next = new Map<string, { source: PlacedToken; out: PlacedToken }>();
    const list = (placedTokens ?? []).map((token) => {
      const creature = findLinkedCreature(token, campaignCreatures, campaignEncounters);
      const relationTint = creature ? getCreatureRelationOption(creature.relation).tint : undefined;
      const isCurrentTurn = initiative?.status === 'active' && currentEntry?.tokenId === token.id;
      const ac = creature?.ac;
      const old = prev.get(token.id);
      const out =
        old && old.source === token && old.out.relationTint === relationTint && old.out.isCurrentTurn === isCurrentTurn && old.out.ac === ac
          ? old.out
          : { ...token, relationTint, isCurrentTurn, ac };
      next.set(token.id, { source: token, out });
      return out;
    });
    enrichedCache.current = next;
    return list;
  }, [placedTokens, initiative, campaignCreatures, campaignEncounters]);

  return {
    map,
    maps,
    activeFloor,
    backgroundImage,
    switchFloor,
    /** Raw setter - MapPage's sidebar floor list keeps its old semantics (no selection reset). */
    setActiveFloorId,
    fit,
    handleFitChange,
    handleAuthoredStageResolved,
    fogEnabled,
    visionSquares,
    setVisionSquares,
    defaultVisionRadius,
    visionPolygons,
    displayedVisionPolygons,
    currentTurnTokenId,
    mapTokens,
    activeTool,
    setActiveTool,
    toggleTool,
    selectedTokenIds,
    setSelectedTokenIds,
    selectedShapeId,
    setSelectedShapeId,
    combatToast,
    setCombatToast,
    // history
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    pushHistory,
    mutateActiveFloor,
    mutateActiveFloorWithHistory,
    resetFogAccumulator,
    handleUndo,
    handleRedo,
    // tokens
    resolvePlacementSize,
    placeOnGrid,
    addTokenAndMaybeRollInitiative,
    rollEntryForToken,
    handleTokenMove,
    handleUpdateFloorToken,
    handleDeleteFloorTokens,
    handleToggleTokenEffect,
    handleToggleConcentrating,
    handleTokenSelect,
    handleClearSelection,
    getActionTargetIds,
    applyBulkHp,
    handleQuickHpSubmit,
    resolveTokenCreature,
    // initiative
    handleLockEncounter,
    handleRollInitiative,
    startCombatOn,
    handleStartEncounter,
    handleRunEncounter,
    handleNextTurn,
    handlePreviousTurn,
    handleEndEncounter,
    handleCancelRoll,
    handleCancelEncounter,
    handleUpdateBaseRoll,
    handleToggleEntryLock,
    handleSetResolvedEncounterRoster,
    placeCreature,
    placeCreatureAtViewCentre,
    placeCreatureById,
    // templates
    handleShapeComplete,
    handleShapeChange,
    handleEraseShape,
    handleApplyAoe,
    // fog
    handleToggleFog,
    handleFogPaint,
    handleSetAllFog,
  };
}

export type MapSession = ReturnType<typeof useMapSession>;
