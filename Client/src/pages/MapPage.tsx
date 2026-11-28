import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import type Konva from 'konva';
import useImage from 'use-image';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Fab from '@mui/material/Fab';
import Tooltip from '@mui/material/Tooltip';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import { SectionLayout } from '../components/shell/SectionLayout';
import { Breadcrumbs } from '../components/layout/Breadcrumbs';
import { MapCanvas } from '../components/map/MapCanvas';
import { MapTokenScreenReaderList } from '../components/map/MapTokenScreenReaderList';
import { InitiativeBar } from '../components/map/InitiativeBar';
import { MapSidebar, type SidebarOpenRequest } from '../components/map/sidebar/MapSidebar';
import { usePlayItemsStore, compositeId } from '../store/usePlayItemsStore';
import { MapToolbar } from '../components/map/toolbar/MapToolbar';
import { ShortcutQuickBar } from '../components/map/ShortcutQuickBar';
import { MapContextMenu } from '../components/map/MapContextMenu';
import { MapNumberInputPopover } from '../components/map/MapNumberInputPopover';
import { MapTextInputPopover } from '../components/map/MapTextInputPopover';
import { ShortcutsSettingsDialog } from '../components/settings/ShortcutsSettingsDialog';
import { useCampaignStore, getCampaignById, getMapsForCampaign } from '../store/useCampaignStore';
import { useWorldStore, getWorldById } from '../store/useWorldStore';
import { useNavMemoryStore } from '../store/useNavMemoryStore';
import { useTokenLibraryStore } from '../store/useTokenLibraryStore';
import { useEncounterStore, getEncountersForCampaign } from '../store/useEncounterStore';
import { useCreatureStore, getCreaturesForCampaign } from '../store/useCreatureStore';
import { isPartySightSource } from '../hooks/useVisionPolygons';
import { useShortcutStore, getEffectiveCombo } from '../store/useShortcutStore';
import { useMapUiStore } from '../store/useMapUiStore';
import { apiMapShapeToAoEShape, apiMapTokenToPlacedToken, applyApiFloorMetaPatch } from '../api/adapters';
import * as mapsApi from '../api/resources/maps';
import { connectRoom, floorRoom } from '../api/ws';
import type { ApiMapFloor, ApiMapShape, ApiMapToken } from '../api/types';
import { getPrimaryFloor, type GridType, type MapData, type MapFloor } from '../types/map';
import {
  DEFAULT_TOKEN_HP,
  DEFAULT_TOKEN_OUTLINE_COLOR,
  tokenSizeFromSquares,
  type PlacedToken,
} from '../types/token';
import { DEFAULT_MARKER_WIDTH, DEFAULT_SHAPE_COLOR, type AoEShape } from '../types/shape';
import { DEFAULT_INITIATIVE_STATE, type InitiativeEntry } from '../types/initiative';
import { abilityModifier, getCreatureRelationOption, type Creature } from '../types/creature';
import type { Encounter, EncounterCreatureEntry } from '../types/encounter';
import { MASSIVE_DAMAGE_EFFECT } from '../types/effect';
import type { MapToolMode } from '../types/tool';
import type { DoorSegment, WallDetectMode, WallSegment } from '../types/fog';
import { DEFAULT_VISION_SQUARES, FOG_BRUSH_RADIUS, FOG_PERSIST_DEBOUNCE_MS, createFogState } from '../types/fog';
import type { PlaceAtViewCenter, StagePoint } from '../utils/tokenDrag';
import { snapTokenToGrid } from '../utils/gridSnap';
import { screenNudgeToLocal } from '../utils/floorTransform';
import { computeBestFitRotation, stagePointToImage, type BackgroundFit, type MapRotation } from '../utils/mapFit';
import type { FogGrid } from '../utils/fogMask';
import { cloneFogGrid, decodeFogGrid, encodeFogGrid, markCircle, markPolygon, setAllCells } from '../utils/fogMask';
import type { VisibilitySegment } from '../utils/visibility';
import { computeVisibilityPolygon, sightBlockingSegments } from '../utils/visibility';
import { SHORTCUT_ACTIONS, comboFromKeyboardEvent, formatCombo } from '../types/shortcut';
import { openPlayerViewChannel, playerViewPath, type PlayerViewMessage } from '../utils/playerViewChannel';
import { su } from '../theme/uiScale';

const ZOOM_STEP = 1.2;
const MIN_SCALE = 0.2;
const MAX_SCALE = 5;

type QuickInputPopoverState =
  | { kind: 'damage' | 'heal' | 'tempHp'; targetIds: string[] }
  | { kind: 'tag'; targetIds: string[] }
  | { kind: 'rename' | 'notes'; targetId: string; initialValue: string }
  | null;

/** The map-level settings an undo step can rewind. They live on the MAP, not a floor - every
 * floor shares one grid - which is why history entries carry them separately. */
type GridSnapshot = Pick<MapData, 'gridEnabled' | 'gridSize' | 'gridColor' | 'gridThickness' | 'gridType'>;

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
interface HistoryEntry {
  floors: MapFloor[];
  grid?: GridSnapshot;
  coalesceKey?: string;
  at: number;
}

/** A run of same-key edits closer together than this collapses into one undo step. */
const HISTORY_COALESCE_MS = 1500;

function gridSnapshotOf(map: MapData): GridSnapshot {
  return {
    gridEnabled: map.gridEnabled,
    gridSize: map.gridSize,
    gridColor: map.gridColor,
    gridThickness: map.gridThickness,
    gridType: map.gridType,
  };
}

/** Fixed, viewport-relative anchor for the hotkey-triggered quick-action popovers - there's no
 * meaningful click point to anchor to when a popover is opened from a keyboard shortcut. */
const QUICK_POPOVER_ANCHOR = () => ({ top: Math.round(window.innerHeight * 0.3), left: Math.round(window.innerWidth / 2) });

/** Finds the creature stat block linked to a placed token - directly via token.creatureId
 * (favorites drop, encounter drop) or, for older placements that predate that field, via its
 * encounter entry. Module scope because the fog-of-war memos need it before MapPage's early
 * returns, where component-local helpers are not yet in scope. */
function findLinkedCreature(token: PlacedToken, creatures: Creature[], encounters: Encounter[]): Creature | undefined {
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

export function MapPage() {
  const { worldId, campaignId, mapId } = useParams<{ worldId: string; campaignId: string; mapId: string }>();
  const campaigns = useCampaignStore((state) => state.campaigns);
  const campaignsLoaded = useCampaignStore((state) => state.campaignsLoaded);
  const fetchCampaigns = useCampaignStore((state) => state.fetchCampaigns);
  const mapsByCampaignId = useCampaignStore((state) => state.mapsByCampaignId);
  const mapsLoadedByCampaignId = useCampaignStore((state) => state.mapsLoadedByCampaignId);
  const fetchMapsForCampaign = useCampaignStore((state) => state.fetchMapsForCampaign);
  const updateFloorInMap = useCampaignStore((state) => state.updateFloorInMap);
  const updateMapInCampaign = useCampaignStore((state) => state.updateMapInCampaign);
  const applyRemoteFloorPatch = useCampaignStore((state) => state.applyRemoteFloorPatch);
  const tokenLibrary = useTokenLibraryStore((state) => state.tokens);
  const fetchTokenLibrary = useTokenLibraryStore((state) => state.fetchTokenLibrary);

  const encountersByCampaignId = useEncounterStore((state) => state.encountersByCampaignId);
  const fetchEncountersForCampaign = useEncounterStore((state) => state.fetchEncountersForCampaign);
  const creaturesByCampaignId = useCreatureStore((state) => state.creaturesByCampaignId);
  const fetchCreaturesForCampaign = useCreatureStore((state) => state.fetchCreaturesForCampaign);
  const creatureBrowse = useCreatureStore((state) => state.creatureBrowse);
  const creaturePickerBrowse = useCreatureStore((state) => state.creaturePickerBrowse);

  const [activeFloorId, setActiveFloorId] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [activeTool, setActiveTool] = useState<MapToolMode>('select');
  const [shapeColor, setShapeColor] = useState(DEFAULT_SHAPE_COLOR);
  const [markerWidth, setMarkerWidth] = useState(DEFAULT_MARKER_WIDTH);
  const [fitResetEpoch, setFitResetEpoch] = useState(0);
  const [noStatsWarning, setNoStatsWarning] = useState(false);
  /** Bumped to pull the sidebar open on a section - see MapSidebar's SidebarOpenRequest. */
  const [sidebarOpenRequest, setSidebarOpenRequest] = useState<SidebarOpenRequest | null>(null);
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const [selectedTokenIds, setSelectedTokenIds] = useState<string[]>([]);
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [quickInputPopover, setQuickInputPopover] = useState<QuickInputPopoverState>(null);
  /** Where the background image lands in stage space, reported up by MapCanvas. Walls and
   * the fog mask are stored in image-pixel space, so every conversion runs through this. */
  const [fit, setFit] = useState<BackgroundFit | null>(null);
  const [fogBrushRadius, setFogBrushRadius] = useState(FOG_BRUSH_RADIUS);
  const [visionSquares, setVisionSquares] = useState(DEFAULT_VISION_SQUARES);
  const [playerPreview, setPlayerPreview] = useState(false);
  const [showWalls, setShowWalls] = useState(false);
  const [detectingWalls, setDetectingWalls] = useState(false);
  const [fogToast, setFogToast] = useState<string | null>(null);
  /** Grid size when the current grid-slider drag began - see handleGridSizeCommit. */
  const gridDragBase = useRef<number | null>(null);
  /** The whole grid as it stood when that drag began - the undo step's restore point. */
  const gridDragStartSnapshot = useRef<GridSnapshot | null>(null);
  /** Where the map's own right-click menu is open, in viewport px - see MapContextMenu. */
  const [mapMenuAt, setMapMenuAt] = useState<{ top: number; left: number } | null>(null);

  const shortcutOverrides = useShortcutStore((state) => state.overrides);
  const turnPerspectiveFog = useMapUiStore((state) => state.turnPerspectiveFog);
  const setTurnPerspectiveFog = useMapUiStore((state) => state.setTurnPerspectiveFog);
  const toggleSidebar = useMapUiStore((state) => state.toggleSidebar);
  const snapTokensToGrid = useMapUiStore((state) => state.snapTokensToGrid);
  const setSnapTokensToGrid = useMapUiStore((state) => state.setSnapTokensToGrid);

  const stageRef = useRef<Konva.Stage>(null);
  const viewCenterRef = useRef<(() => StagePoint | null) | null>(null);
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
  const keyHandlersRef = useRef<{
    undo: () => void;
    redo: () => void;
    blocked: boolean;
    shortcuts: Record<string, () => void>;
    fullscreenCombo: string;
    toggleFullscreen: () => void;
    /** Moves the selected tokens by whole cells in screen direction; false when nothing moved. */
    nudge: (cellsX: number, cellsY: number) => boolean;
  }>({ undo: () => {}, redo: () => {}, blocked: false, shortcuts: {}, fullscreenCombo: 'f11', toggleFullscreen: () => {}, nudge: () => false });

  const campaign = getCampaignById(campaigns, campaignId);
  const maps = getMapsForCampaign(mapsByCampaignId, campaignId);
  const map = maps.find((m) => m.id === mapId);
  const mapsLoaded = campaignId ? !!mapsLoadedByCampaignId[campaignId] : false;
  const worlds = useWorldStore((state) => state.worlds);
  const setLastVisitedMap = useNavMemoryStore((state) => state.setLastVisitedMap);
  const setLastLocation = useNavMemoryStore((state) => state.setLastLocation);

  useEffect(() => {
    if (!campaign || !map) return;
    setLastVisitedMap({
      worldId: campaign.worldId,
      campaignId: campaign.id,
      mapId: map.id,
      mapName: map.name,
      campaignName: campaign.name,
      visitedAt: Date.now(),
    });
    setLastLocation({
      worldId: campaign.worldId,
      worldName: getWorldById(worlds, campaign.worldId)?.name ?? campaign.name,
      campaignId: campaign.id,
      campaignName: campaign.name,
      path: `/w/${campaign.worldId}/c/${campaign.id}/maps/${map.id}`,
      sectionLabel: 'Maps',
      visitedAt: Date.now(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign?.id, map?.id]);
  const activeFloor = map
    ? (map.floors.find((f) => f.id === activeFloorId) ?? getPrimaryFloor(map) ?? map.floors[0])
    : undefined;
  // Shares use-image's internal cache with MapBackgroundLayer's own useImage(src) call for
  // the same URL, so this doesn't trigger a second fetch - just gives Reset View access to
  // the image's natural (unscaled) dimensions to compute the best-fit rotation.
  const [backgroundImage] = useImage(activeFloor?.imageSrc ?? '');

  // Fullscreen is the BROWSER's fullscreen (the Fullscreen API), not just dropping the app
  // shell: the tabs, address bar and OS taskbar go too, so the map is the only thing on the
  // monitor the table is looking at. `isFullscreen` follows `fullscreenchange` rather than
  // being flipped by the button, because the browser can leave fullscreen on its own - Esc,
  // or the "exit full screen" hover prompt - and the shell has to come back when it does.
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    // In the in-page fallback below, there is no browser fullscreen to exit.
    if (isFullscreen) {
      setIsFullscreen(false);
      return;
    }
    // Called from a click or a keydown, so the user-activation requirement is met. If the
    // browser still refuses (an iframe without allowfullscreen, a policy), fall back to the
    // in-page mode, which at least hides the app chrome.
    document.documentElement.requestFullscreen().catch(() => setIsFullscreen(true));
  }, [isFullscreen]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      // Navigating away from the map must not strand the rest of the app in fullscreen.
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Fullscreen on a function key (F11 by default) runs before every block below (MP10).
      // Otherwise an open dialog or a focused text field let the keypress fall through to the
      // browser's own F11, which hides the browser chrome but not the app shell and never
      // fires fullscreenchange - so the map was left half-fullscreen with the shell showing.
      // Only function keys get this bypass: a fullscreen combo rebound to a letter must still
      // type that letter into a text field. A handler that already claimed the key (the
      // shortcut-recording field in Settings calls preventDefault) keeps it.
      const fullscreenCombo = comboFromKeyboardEvent(e);
      if (
        !e.defaultPrevented &&
        /(^|\+)f\d{1,2}$/.test(fullscreenCombo) &&
        fullscreenCombo === keyHandlersRef.current.fullscreenCombo
      ) {
        e.preventDefault();
        keyHandlersRef.current.toggleFullscreen();
        return;
      }

      // While a dialog/popover with its own text field is open (rename/tag/notes/bulk-apply
      // popovers, the shortcuts settings dialog), none of MapPage's own keyboard handling
      // should fire in the background - not just the new hotkeys, but also Escape/undo/redo,
      // which would otherwise silently reset the active tool or rewrite map history behind
      // an open dialog. MUI's focus trap doesn't reliably move document.activeElement into
      // the dialog's input, so this flag - not just an activeElement check - is what covers it.
      if (keyHandlersRef.current.blocked) return;

      if (e.key === 'Escape') {
        setActiveTool('select');
        return;
      }
      // Nothing below may fire while typing in a text field - not the combat hotkeys, and
      // not undo/redo either: Ctrl+Z in a token's name field (the sidebar's Tokens panel) is
      // the field's own undo, not a rewind of the map.
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const ctrlOrCmd = e.ctrlKey || e.metaKey;
      if (ctrlOrCmd && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        keyHandlersRef.current.undo();
        return;
      }
      if (ctrlOrCmd && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        keyHandlersRef.current.redo();
        return;
      }
      // Combat shortcuts (t/l/g/y/r/h/e/j/k/n/d and friends).
      const combo = comboFromKeyboardEvent(e);
      const handler = keyHandlersRef.current.shortcuts[combo];
      if (handler) {
        e.preventDefault();
        handler();
        return;
      }
      // Arrow keys move the selected tokens one cell (checklist U6b: the map had no keyboard
      // way to move a token). Not while focus is in a widget that owns its arrow keys -
      // a menu, list, slider, tab strip or radio group in the sidebar.
      const ARROWS: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      const arrow = ARROWS[e.key];
      if (
        arrow &&
        !ctrlOrCmd &&
        !e.altKey &&
        !target?.closest('[role=menu],[role=listbox],[role=slider],[role=tablist],[role=radiogroup],[role=tree],[role=grid],[role=combobox]') &&
        keyHandlersRef.current.nudge(arrow[0], arrow[1])
      ) {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    fetchCampaigns();
    fetchTokenLibrary();
  }, [fetchCampaigns, fetchTokenLibrary]);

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
    const mapId = map.id;
    const unsubscribe = connectRoom(floorRoom(floorId), (message) => {
      switch (message.type) {
        case 'token:created':
        case 'token:updated': {
          const token = apiMapTokenToPlacedToken(message.data as ApiMapToken);
          applyRemoteFloorPatch(campaignId, mapId, floorId, (floor) => ({
            ...floor,
            placedTokens: floor.placedTokens.some((t) => t.id === token.id)
              ? floor.placedTokens.map((t) => (t.id === token.id ? token : t))
              : [...floor.placedTokens, token],
          }));
          break;
        }
        case 'token:deleted': {
          const { id } = message.data as { id: string };
          applyRemoteFloorPatch(campaignId, mapId, floorId, (floor) => ({
            ...floor,
            placedTokens: floor.placedTokens.filter((t) => t.id !== id),
          }));
          break;
        }
        case 'shape:created': {
          const shape = apiMapShapeToAoEShape(message.data as ApiMapShape);
          applyRemoteFloorPatch(campaignId, mapId, floorId, (floor) =>
            floor.shapes.some((s) => s.id === shape.id) ? floor : { ...floor, shapes: [...floor.shapes, shape] },
          );
          break;
        }
        case 'shape:deleted': {
          const { id } = message.data as { id: string };
          applyRemoteFloorPatch(campaignId, mapId, floorId, (floor) => ({
            ...floor,
            shapes: floor.shapes.filter((s) => s.id !== id),
          }));
          break;
        }
        case 'floor:updated': {
          const data = message.data as ApiMapFloor;
          applyRemoteFloorPatch(campaignId, mapId, floorId, (floor) => applyApiFloorMetaPatch(floor, data));
          break;
        }
        default:
          break;
      }
    });
    return unsubscribe;
  }, [campaignId, map?.id, activeFloor?.id, applyRemoteFloorPatch]);

  // ---------------------------------------------------------------------
  // Fog of war. These have to sit above MapPage's early returns, which is why
  // they read straight off the store rather than through the mutate* helpers
  // defined further down.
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
      updateFloorInMap(campaignId, map.id, activeFloor.id, (floor) =>
        floor.authoredStage ? floor : { ...floor, authoredStage: size },
      );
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
   * Never runs mid-drag either: Konva moves the token node itself while dragging and only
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
    if (accum.timer !== null) window.clearTimeout(accum.timer);
    accum.timer = window.setTimeout(() => {
      accum.timer = null;
      updateFloorInMap(campaignId, map.id, activeFloorId2, (floor) => ({
        ...floor,
        fog: { ...floor.fog, explored },
      }));
    }, FOG_PERSIST_DEBOUNCE_MS);
  }, [partyVisionPolygons, activeFogState, fit, campaignId, map?.id, activeFloorId2, updateFloorInMap]);

  // Drop the pending write when the page goes away, so a queued reveal cannot land on a
  // floor the DM has already navigated off.
  useEffect(() => () => {
    if (fogAccum.current.timer !== null) window.clearTimeout(fogAccum.current.timer);
  }, []);

  // Player view (FOG5): tell any player window open on this map which floor the DM is on and
  // what sight range is set - neither is persisted, so the WS room cannot carry them. Answers a
  // newly opened window's hello, and re-announces whenever either changes.
  const playerViewChannel = useRef<BroadcastChannel | null>(null);
  const playerViewState = useRef<PlayerViewMessage | null>(null);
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
    return () => {
      channel.close();
      playerViewChannel.current = null;
    };
  }, []);
  useEffect(() => {
    if (!map?.id || !activeFloor?.id) return;
    const state: PlayerViewMessage = { type: 'state', mapId: map.id, floorId: activeFloor.id, visionSquares };
    playerViewState.current = state;
    playerViewChannel.current?.postMessage(state);
  }, [map?.id, activeFloor?.id, visionSquares]);

  if (!worldId || !campaignId) {
    return <Navigate to="/dashboard" replace />;
  }

  if (!campaignsLoaded || !mapsLoaded) {
    return (
      <SectionLayout worldId={worldId} campaignId={campaignId}>
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
          <CircularProgress />
        </Box>
      </SectionLayout>
    );
  }

  if (!campaign || !map) {
    return <Navigate to={campaign ? `/w/${campaign.worldId}/c/${campaign.id}/maps` : '/dashboard'} replace />;
  }

  const mutateActiveFloor = (updater: (floor: typeof activeFloor) => typeof activeFloor) => {
    if (!activeFloor) return;
    updateFloorInMap(campaignId, map.id, activeFloor.id, updater as never);
  };

  const HISTORY_LIMIT = 50;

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
  const mutateActiveFloorWithHistory = (updater: (floor: typeof activeFloor) => typeof activeFloor, coalesceKey?: string) => {
    if (!activeFloor) return;
    pushHistory({ floors: [activeFloor], coalesceKey });
    updateFloorInMap(campaignId, map.id, activeFloor.id, updater as never);
  };

  /** Puts back what `entry` recorded and returns the entry that would put back what was there
   * instead - the opposite stack's step. Reads the map fresh from the store rather than this
   * render's `map`: updateMapInCampaign replaces the whole map object, so writing the grid from
   * a stale copy would also revert floors. Grid first, then floors, for the same reason. */
  const applyHistoryEntry = (entry: HistoryEntry): HistoryEntry => {
    const fresh = useCampaignStore.getState().mapsByCampaignId[campaignId]?.find((m) => m.id === map.id) ?? map;
    const inverse: HistoryEntry = { floors: [], at: Date.now() };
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
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) => (t.id === tokenId ? { ...t, ...placeOnGrid(x, y, t.size) } : t)),
    }));
  };

  /** Rolls a fresh initiative entry (d20 + DEX mod when linked to a creature) for one token. */
  const rollEntryForToken = (
    token: PlacedToken,
    creatures: Creature[],
    encounters: Encounter[],
    locked: boolean,
  ): InitiativeEntry => {
    const creature = findLinkedCreature(token, creatures, encounters);
    const modifier = creature ? abilityModifier(creature.abilities.dex) : 0;
    const baseRoll = Math.ceil(Math.random() * 20);
    return { id: crypto.randomUUID(), tokenId: token.id, baseRoll, modifier, roll: baseRoll + modifier, locked };
  };

  /**
   * Adds a newly-placed token to the floor. If an encounter is already active, also rolls
   * initiative for it immediately (left unlocked, since the DM may want to adjust it).
   */
  const addTokenAndMaybeRollInitiative = (floor: MapFloor, dropped: PlacedToken): MapFloor => {
    const placed = { ...dropped, ...placeOnGrid(dropped.x, dropped.y, dropped.size) };
    const nextTokens = [...floor.placedTokens, placed];
    if (floor.initiative.status !== 'active' && floor.initiative.status !== 'rolling') {
      return { ...floor, placedTokens: nextTokens };
    }
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    // While still rolling (pre Start Encounter), leave the entry unlocked like the rest -
    // Start Encounter locks everything at once. Mid-encounter additions also start unlocked.
    const newEntry = rollEntryForToken(placed, creatures, encounters, false);
    return {
      ...floor,
      placedTokens: nextTokens,
      initiative: { ...floor.initiative, entries: [...floor.initiative.entries, newEntry] },
    };
  };

  const handleDropToken = (tokenDefId: string, point: StagePoint) => {
    const tokenDef = tokenLibrary.find((t) => t.id === tokenDefId);
    if (!tokenDef) return;
    const placed: PlacedToken = {
      id: crypto.randomUUID(),
      tokenId: tokenDef.id,
      name: tokenDef.name,
      imageSrc: tokenDef.imageSrc,
      x: point.x,
      y: point.y,
      size: resolvePlacementSize(tokenDef.currentSize),
      outlineColor: DEFAULT_TOKEN_OUTLINE_COLOR,
      effects: [],
      hp: { current: DEFAULT_TOKEN_HP, max: DEFAULT_TOKEN_HP },
    };
    mutateActiveFloorWithHistory((floor) => addTokenAndMaybeRollInitiative(floor!, placed));
  };

  const handleDropEncounterCreature = (entryId: string, point: StagePoint) => {
    const encounterId = activeFloor?.lockedEncounterId;
    if (!encounterId) return;
    const encounter = getEncountersForCampaign(encountersByCampaignId, campaignId).find((e) => e.id === encounterId);
    // Random-table encounters place from the roll flow's resolved roster (per-instance, not
    // saved back to the encounter's reusable tables); fixed encounters use their own roster.
    const roster = encounter?.resolutionType === 'random_table' ? (activeFloor?.resolvedEncounterRoster ?? []) : encounter?.creatures;
    const entry = roster?.find((c) => c.id === entryId);
    if (!entry) return;
    const placedCount = (activeFloor?.placedTokens ?? []).filter((t) => t.encounterEntryId === entryId).length;
    if (placedCount >= entry.quantity) return;
    const linkedCreature = entry.creatureId
      ? getCreaturesForCampaign(creaturesByCampaignId, campaignId).find((c) => c.id === entry.creatureId)
      : undefined;
    const relativeSize = linkedCreature?.currentSize ?? entry.size ?? entry.defaultSize ?? 1;
    const maxHp = linkedCreature?.hp ?? DEFAULT_TOKEN_HP;
    const placed: PlacedToken = {
      id: crypto.randomUUID(),
      tokenId: entry.creatureId ?? entry.id,
      name: entry.name,
      imageSrc: entry.imageSrc,
      x: point.x,
      y: point.y,
      size: resolvePlacementSize(relativeSize),
      outlineColor: DEFAULT_TOKEN_OUTLINE_COLOR,
      effects: [],
      encounterEntryId: entry.id,
      creatureId: linkedCreature?.id,
      hp: { current: maxHp, max: maxHp },
    };
    mutateActiveFloorWithHistory((floor) => addTokenAndMaybeRollInitiative(floor!, placed));
  };

  /** Drags a monster/NPC straight from the toolbar's Favorites tab or the map sidebar's Tokens
   * panel onto the map - same shape as handleDropEncounterCreature, minus the encounter roster
   * bookkeeping. The sidebar's Tokens panel now lists the full own-or-global creature catalog
   * (not just this campaign's own creatures), so a dropped creature may only be resolvable via
   * the paginated `creatureBrowse` results it was rendered from, not `creaturesByCampaignId`. */
  /** Tap-to-place: the same placement as a drop, at the centre of what is on screen. */
  const handlePlaceAtViewCenter: PlaceAtViewCenter = (kind, id) => {
    const point = viewCenterRef.current?.();
    if (!point) return;
    if (kind === 'token') handleDropToken(id, point);
    else if (kind === 'creature') handleDropFavoriteCreature(id, point);
    else handleDropEncounterCreature(id, point);
  };

  const handleDropFavoriteCreature = (creatureId: string, point: StagePoint) => {
    const creature =
      getCreaturesForCampaign(creaturesByCampaignId, campaignId).find((c) => c.id === creatureId) ??
      creatureBrowse?.items.find((c) => c.id === creatureId);
    if (!creature) return;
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
    mutateActiveFloorWithHistory((floor) => addTokenAndMaybeRollInitiative(floor!, placed));
  };

  // Locking an encounter, and its rolled roster, are undoable: unlocking throws away a
  // random-table roll the DM may have liked. See pushHistory for the whole boundary.
  const handleLockEncounter = (encounterId: string | null) => {
    // Clear any previously-rolled roster whenever the locked encounter changes (including
    // unlocking) - a fresh lock always starts a fresh roll for a random-table encounter.
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, lockedEncounterId: encounterId, resolvedEncounterRoster: null }));
  };

  const handleSetResolvedEncounterRoster = (roster: EncounterCreatureEntry[] | null) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, resolvedEncounterRoster: roster }));
  };

  const handleRollInitiative = () => {
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    const entries: InitiativeEntry[] = (activeFloor?.placedTokens ?? []).map((token) =>
      rollEntryForToken(token, creatures, encounters, false),
    );
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      initiative: { status: 'rolling', entries, currentEntryId: null, round: 1 },
      // Rolling from idle is where an encounter begins, so that is the state Cancel Encounter
      // returns to. A re-roll mid-fight keeps the snapshot it already has.
      encounterSnapshot:
        floor!.initiative.status === 'idle' || !floor!.encounterSnapshot
          ? { tokens: floor!.placedTokens }
          : floor!.encounterSnapshot,
    }));
  };

  const handleCancelRoll = () => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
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
      const snapshot = floor!.encounterSnapshot;
      if (!snapshot) return floor!;
      return {
        ...floor!,
        placedTokens: snapshot.tokens,
        initiative: { ...DEFAULT_INITIATIVE_STATE, entries: [] },
        encounterSnapshot: null,
      };
    });
    setSelectedTokenIds((prev) => prev.filter((id) => snapshotTokens.some((t) => t.id === id)));
  };

  const handleUpdateBaseRoll = (entryId: string, baseRoll: number) => {
    // Each keystroke lands here; the per-row coalesceKey folds typing "17" into one step.
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      initiative: {
        ...floor!.initiative,
        entries: floor!.initiative.entries.map((e) =>
          e.id === entryId && !(floor!.initiative.status === 'active' && e.locked)
            ? { ...e, baseRoll, roll: baseRoll + e.modifier }
            : e,
        ),
      },
    }), `initiative:${entryId}`);
  };

  const handleToggleEntryLock = (entryId: string) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      initiative: {
        ...floor!.initiative,
        entries: floor!.initiative.entries.map((e) => (e.id === entryId ? { ...e, locked: !e.locked } : e)),
      },
    }));
  };

  const handleStartEncounter = () => {
    mutateActiveFloorWithHistory((floor) => {
      const sorted = [...floor!.initiative.entries].sort((a, b) => (b.roll ?? 0) - (a.roll ?? 0));
      return {
        ...floor!,
        initiative: {
          ...floor!.initiative,
          status: 'active',
          currentEntryId: sorted[0]?.id ?? null,
          round: 1,
          // locking every entry is the whole point of Start Encounter - from here on the DM
          // must explicitly unlock a row before editing its initiative
          entries: floor!.initiative.entries.map((e) => ({ ...e, locked: true })),
        },
      };
    });
  };

  const handleNextTurn = () => {
    mutateActiveFloorWithHistory((floor) => {
      const sorted = [...floor!.initiative.entries].sort((a, b) => (b.roll ?? 0) - (a.roll ?? 0));
      if (sorted.length === 0) return floor!;
      const currentIndex = sorted.findIndex((e) => e.id === floor!.initiative.currentEntryId);
      const nextIndex = (currentIndex + 1) % sorted.length;
      const wrapped = nextIndex === 0;
      return {
        ...floor!,
        initiative: {
          ...floor!.initiative,
          currentEntryId: sorted[nextIndex]?.id ?? null,
          round: wrapped ? floor!.initiative.round + 1 : floor!.initiative.round,
        },
      };
    });
  };

  const handleEndEncounter = () => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      initiative: { ...DEFAULT_INITIATIVE_STATE, entries: [] },
      encounterSnapshot: null,
    }));
  };

  const handlePreviousTurn = () => {
    mutateActiveFloorWithHistory((floor) => {
      const sorted = [...floor!.initiative.entries].sort((a, b) => (b.roll ?? 0) - (a.roll ?? 0));
      if (sorted.length === 0) return floor!;
      const currentIndex = sorted.findIndex((e) => e.id === floor!.initiative.currentEntryId);
      const wrapped = currentIndex <= 0;
      const prevIndex = wrapped ? sorted.length - 1 : currentIndex - 1;
      return {
        ...floor!,
        initiative: {
          ...floor!.initiative,
          currentEntryId: sorted[prevIndex]?.id ?? null,
          round: wrapped ? Math.max(1, floor!.initiative.round - 1) : floor!.initiative.round,
        },
      };
    });
  };

  /** Wipes every placed token off the floor and resets initiative to idle - Improved
   * Initiative's "Clear Encounter". */
  const handleClearEncounter = () => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      placedTokens: [],
      initiative: { ...DEFAULT_INITIATIVE_STATE, entries: [] },
      encounterSnapshot: null,
    }));
    setSelectedTokenIds([]);
  };

  /** Removes only the downed (hp.current <= 0) tokens and their initiative entries - Improved
   * Initiative's "Clean Encounter". */
  const handleCleanEncounter = () => {
    const deadIds = (activeFloor?.placedTokens ?? []).filter((t) => !!t.hp && t.hp.current <= 0).map((t) => t.id);
    handleDeleteFloorTokens(deadIds);
  };

  /** Restores every token linked to a "Player" creature to full HP - Improved Initiative's
   * "Restore all Player Character HP". */
  const handleRestoreAllPcHp = () => {
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) => {
        if (!t.hp) return t;
        const creature = findLinkedCreature(t, creatures, encounters);
        if (creature?.relation !== 'player') return t;
        return { ...t, hp: { current: t.hp.max, max: t.hp.max } };
      }),
    }));
  };

  const handleUpdateFloorToken = (
    tokenId: string,
    changes: Partial<
      Pick<
        PlacedToken,
        | 'name'
        | 'size'
        | 'outlineColor'
        | 'effects'
        | 'hp'
        | 'tempHp'
        | 'concentrating'
        | 'reactionSpent'
        | 'deathSaves'
        | 'notes'
        | 'resources'
      >
    >,
  ) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) => (t.id === tokenId ? { ...t, ...changes } : t)),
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
      ...floor!,
      placedTokens: floor!.placedTokens.filter((t) => !tokenIds.includes(t.id)),
      initiative: {
        ...floor!.initiative,
        entries: floor!.initiative.entries.filter((e) => !tokenIds.includes(e.tokenId)),
      },
    }));
    setSelectedTokenIds((prev) => prev.filter((id) => !tokenIds.includes(id)));
  };

  const handleDeleteFloorToken = (tokenId: string) => handleDeleteFloorTokens([tokenId]);

  /** Right-click a token: open the sidebar's Tokens panel on "On map", at that token's row.
   * (This used to open a popover at the cursor; the panel stays open while the DM works the
   * map, which a popover could not.) */
  const openTokenInSidebar = (tokenId: string) => {
    setSidebarOpenRequest({ section: 'tokens', nonce: Date.now(), tokenTab: 'floor', focusTokenId: tokenId });
  };

  const handleTokenContextMenu = (token: PlacedToken) => openTokenInSidebar(token.id);

  const handleShapeComplete = (shape: AoEShape) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, shapes: [...floor!.shapes, shape] }));
  };

  const handleEraseShape = (shapeId: string) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, shapes: floor!.shapes.filter((s) => s.id !== shapeId) }));
  };

  // --- fog of war ------------------------------------------------------

  /** Turning fog on for the first time sizes its grid to the background image. Turning it
   * off and on again keeps whatever was already explored. If the image has not finished
   * loading the grid comes out zero-sized, which the repair effect above then fixes. */
  const handleToggleFog = () => {
    resetFogAccumulator();
    const imageW = fit?.imageWidth ?? backgroundImage?.width ?? 0;
    const imageH = fit?.imageHeight ?? backgroundImage?.height ?? 0;
    mutateActiveFloor((floor) => {
      const base = floor!.fog.cols > 0 ? floor!.fog : createFogState(imageW, imageH);
      return { ...floor!, fog: { ...base, enabled: !floor!.fog.enabled } };
    });
  };

  /** Drops any line-of-sight reveal queued by the debounced effect. Every handler that
   * writes the explored mask by another route has to call this first: otherwise a reveal
   * computed a moment ago lands afterwards and re-reveals what the DM just hid. */
  const resetFogAccumulator = () => {
    if (fogAccum.current.timer !== null) window.clearTimeout(fogAccum.current.timer);
    fogAccum.current = { floorId: null, grid: null, timer: null };
  };

  /** Applies one completed brush stroke. MapCanvas batches the whole drag into a single
   * call - see its handleMouseUp - so this is one history step and one PATCH per stroke. */
  const handleFogPaint = (points: StagePoint[], radius: number, reveal: boolean) => {
    if (!fit) return;
    resetFogAccumulator();
    mutateActiveFloorWithHistory((floor) => {
      const grid = decodeFogGrid(floor!.fog);
      if (!grid) return floor!;
      const next = cloneFogGrid(grid);
      let changed = false;
      for (const point of points) {
        if (markCircle(next, fit.imageWidth, fit.imageHeight, point.x, point.y, radius, reveal ? 1 : 0)) {
          changed = true;
        }
      }
      if (!changed) return floor!;
      return { ...floor!, fog: { ...floor!.fog, explored: encodeFogGrid(next) } };
    });
  };

  const handleSetAllFog = (explored: boolean) => {
    resetFogAccumulator();
    mutateActiveFloorWithHistory((floor) => {
      const grid = decodeFogGrid(floor!.fog);
      if (!grid) return floor!;
      return {
        ...floor!,
        fog: { ...floor!.fog, explored: encodeFogGrid(setAllCells(grid, explored ? 1 : 0)) },
      };
    });
  };

  const handleSetSelectedVision = (radius: number | undefined) => {
    if (selectedTokenIds.length === 0) return;
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) =>
        selectedTokenIds.includes(t.id) ? { ...t, visionRadius: radius } : t,
      ),
    }));
  };

  const handleWallComplete = (points: number[]) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      walls: [...floor!.walls, { id: crypto.randomUUID(), points }],
    }));
  };

  const handleEraseWall = (wallId: string) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      walls: floor!.walls.filter((w) => w.id !== wallId),
    }));
  };

  const handleClearWalls = () => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, walls: [], doors: [] }));
  };

  // --- doors (FOG6) - wall segments that open. Same image space as walls, own column. ---

  const handleDoorComplete = (points: number[]) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      doors: [...floor!.doors, { id: crypto.randomUUID(), points: points.slice(0, 4), open: false }],
    }));
  };

  /** Opening/closing a door is undoable like any other floor edit: it changes what the party
   * can see, and the explored mask may grow from it. */
  const handleToggleDoor = (doorId: string) => {
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      doors: floor!.doors.map((d) => (d.id === doorId ? { ...d, open: !d.open } : d)),
    }));
  };

  const handleEraseDoor = (doorId: string) => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, doors: floor!.doors.filter((d) => d.id !== doorId) }));
  };

  /** Asks the backend to trace sight-blocking geometry out of the background image. The
   * result is a FIRST DRAFT - it is appended to the existing walls rather than replacing
   * them, and it is expected to need cleanup with the Draw/Erase tools. */
  const handleDetectWalls = async (mode: WallDetectMode, sensitivity: number) => {
    if (!activeFloor) return;
    setDetectingWalls(true);
    try {
      const result = await mapsApi.detectMapFloorWalls(activeFloor.id, { mode, sensitivity });
      const detected = result.polylines
        .filter((points) => points.length >= 4)
        .map((points) => ({ id: crypto.randomUUID(), points }));
      if (detected.length === 0) {
        setFogToast('No walls found - try raising the sensitivity, or the other map style.');
        return;
      }
      mutateActiveFloorWithHistory((floor) => ({ ...floor!, walls: [...floor!.walls, ...detected] }));
      setShowWalls(true);
      setFogToast(`Traced ${detected.length} walls - check them over and fix what it got wrong.`);
    } catch (err) {
      setFogToast(err instanceof Error ? `Wall detection failed: ${err.message}` : 'Wall detection failed.');
    } finally {
      setDetectingWalls(false);
    }
  };

  /** Grid edits are undoable (F1.4). The map's grid is shared by every floor, so the entry
   * carries a grid snapshot and no floors - except for size, below. */
  /** Opens the read-only player view (FOG5) in its own window, named per map so a second
   * click focuses the existing window instead of stacking another one. */
  const handleOpenPlayerView = () => {
    window.open(
      playerViewPath(campaign.worldId, campaignId, map.id, activeFloor?.id),
      `worldwatcher-player-${map.id}`,
      'popup,width=1280,height=800',
    );
  };

  const handleToggleGrid = () => {
    pushHistory({ floors: [], grid: gridSnapshotOf(map) });
    updateMapInCampaign(campaignId, { ...map, gridEnabled: !map.gridEnabled });
  };

  const handleGridSizeChange = (size: number) => {
    if (gridDragBase.current === null) {
      gridDragBase.current = map.gridSize;
      gridDragStartSnapshot.current = gridSnapshotOf(map);
    }
    updateMapInCampaign(campaignId, { ...map, gridSize: size });
  };

  /** Tokens are sized in squares, so when the square changes they have to follow it - otherwise
   * shrinking the grid leaves every placed token covering several squares. Applied once when the
   * slider is released rather than per tick: each floor write PATCHes every changed token. The
   * ratio is taken against the size the drag STARTED from, so the intermediate ticks (which only
   * moved the grid) don't compound. Every floor shares the map's grid, so every floor follows. */
  const handleGridSizeCommit = (size: number) => {
    const base = gridDragBase.current ?? map.gridSize;
    const startGrid = gridDragStartSnapshot.current ?? { ...gridSnapshotOf(map), gridSize: base };
    gridDragBase.current = null;
    gridDragStartSnapshot.current = null;
    if (!(base > 0) || !(size > 0) || base === size) return;
    // ONE undo step for the whole drag (MP8): the grid as it was before the drag began, plus
    // every floor whose tokens the rescale below is about to touch. History used to be per
    // floor, so this cross-floor change could not be an entry at all; restoring all of the
    // floors (not just the active one) is what keeps an off-screen floor's tokens from being
    // left at the new scale under the old grid.
    pushHistory({ floors: map.floors.filter((f) => f.placedTokens.length > 0), grid: startGrid });
    const ratio = size / base;
    for (const floor of map.floors) {
      if (floor.placedTokens.length === 0) continue;
      updateFloorInMap(campaignId, map.id, floor.id, (f) => ({
        ...f,
        placedTokens: f.placedTokens.map((t) => ({ ...t, size: t.size * ratio })),
      }));
    }
  };

  // The colour picker and the thickness slider fire per pointer move; coalescing keeps each
  // drag to a single undo step.
  const handleGridColorChange = (color: string) => {
    if (color === map.gridColor) return;
    pushHistory({ floors: [], grid: gridSnapshotOf(map), coalesceKey: 'grid-color' });
    updateMapInCampaign(campaignId, { ...map, gridColor: color });
  };

  const handleGridThicknessChange = (thickness: number) => {
    if (thickness === map.gridThickness) return;
    pushHistory({ floors: [], grid: gridSnapshotOf(map), coalesceKey: 'grid-thickness' });
    updateMapInCampaign(campaignId, { ...map, gridThickness: thickness });
  };

  const handleGridTypeChange = (type: GridType) => {
    if (type === map.gridType) return;
    pushHistory({ floors: [], grid: gridSnapshotOf(map) });
    updateMapInCampaign(campaignId, { ...map, gridType: type });
  };

  const handleFlipHorizontal = () => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, flippedHorizontal: !floor!.flippedHorizontal }));
  };

  const handleFlipVertical = () => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, flippedVertical: !floor!.flippedVertical }));
  };

  const handleRotate = () => {
    mutateActiveFloorWithHistory((floor) => ({ ...floor!, rotation: ((floor!.rotation ?? 0) + 90) % 360 }));
  };

  /** Same linkage as findLinkedCreature, but also falls back through the paginated/global
   * caches (creatureBrowse, creaturePickerBrowse) and, as a last resort, an on-demand fetch -
   * a token dropped from the global/compendium catalog carries a valid creatureId that may
   * only be resolvable there, not in creaturesByCampaignId (see handleDropFavoriteCreature). */
  /** Lands a creature in the sidebar's Reference panel, Stats sub-window, and pulls the panel
   * open (checklist E13). Preferred over the modal stat block because the map stays live
   * underneath - the DM can read the stat block and keep moving tokens in the same breath.
   * The modal is still there for the compendium-side callers. */
  const showCreatureInReference = (creature: Creature) => {
    const items = usePlayItemsStore.getState();
    items.openTab(campaignId, 'map', 'stats');
    items.focusItemInTab(campaignId, 'map', 'stats', compositeId('creature', creature.id));
    setSidebarOpenRequest({ section: 'reference', nonce: Date.now() });
  };

  const handleTokenStatsRequest = async (token: PlacedToken) => {
    const creatures = getCreaturesForCampaign(creaturesByCampaignId, campaignId);
    const encounters = getEncountersForCampaign(encountersByCampaignId, campaignId);
    const cached =
      findLinkedCreature(token, creatures, encounters) ??
      (token.creatureId
        ? (creatureBrowse?.items.find((c) => c.id === token.creatureId) ??
          creaturePickerBrowse?.items.find((c) => c.id === token.creatureId) ??
          useCreatureStore.getState().creaturesById[token.creatureId])
        : undefined);
    if (cached) {
      showCreatureInReference(cached);
      return;
    }
    if (token.creatureId) {
      const fetched = await useCreatureStore.getState().fetchCreatureById(token.creatureId);
      if (fetched) {
        showCreatureInReference(fetched);
        return;
      }
    }
    setNoStatsWarning(true);
  };

  // -----------------------------------------------------------------------
  // Multi-select + combatant hotkey actions
  // -----------------------------------------------------------------------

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
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) => {
        if (!targetIds.includes(t.id)) return t;
        if (kind === 'tempHp') return { ...t, tempHp: amount };
        const hp = t.hp ?? { current: 0, max: 0 };
        if (kind === 'heal') return { ...t, hp: { current: Math.min(hp.max, hp.current + amount), max: hp.max } };
        const temp = t.tempHp ?? 0;
        const remaining = Math.max(0, amount - temp);
        // Floored at 0: 5e hit points never go negative - damage past 0 is a death save, or
        // instant death if what is left over reaches the creature's max HP. Unfloored, a 6 HP
        // token hit for 12 sat at "-6/6" (WK6).
        const current = Math.max(0, hp.current - remaining);
        // The floor would throw away the overflow that decides instant death, so flag it here,
        // where the damage amount is still known (WK6b). At 0 HP already, the whole hit is the
        // overflow - which is also the rule (any damage at 0 >= max HP is instant death).
        const overflow = remaining - hp.current;
        const massive = hp.max > 0 && overflow >= hp.max && !t.effects.includes(MASSIVE_DAMAGE_EFFECT);
        return {
          ...t,
          tempHp: Math.max(0, temp - amount),
          hp: { current, max: hp.max },
          ...(massive ? { effects: [...t.effects, MASSIVE_DAMAGE_EFFECT] } : {}),
        };
      }),
    }));
  };

  const handleAddTag = (targetIds: string[], tag: string) => {
    const trimmed = tag.trim();
    if (!trimmed || targetIds.length === 0) return;
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) =>
        targetIds.includes(t.id) && !t.effects.includes(trimmed) ? { ...t, effects: [...t.effects, trimmed] } : t,
      ),
    }));
  };

  const handleToggleSpentReaction = (targetIds: string[]) => {
    if (targetIds.length === 0) return;
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      placedTokens: floor!.placedTokens.map((t) =>
        targetIds.includes(t.id) ? { ...t, reactionSpent: !t.reactionSpent } : t,
      ),
    }));
  };

  /** Keyboard move (arrow keys): every selected token shifts one grid cell - or 10px with no
   * grid - in SCREEN direction, so "up" is up on a rotated or flipped floor too. Repeated
   * presses coalesce into one undo step, like a drag. */
  const handleNudgeSelected = (cellsX: number, cellsY: number): boolean => {
    if (!activeFloor || selectedTokenIds.length === 0) return false;
    const step = map.gridEnabled && map.gridSize > 0 ? map.gridSize : 10;
    const d = screenNudgeToLocal(cellsX, cellsY, step, activeFloor);
    mutateActiveFloorWithHistory(
      (floor) => ({
        ...floor!,
        placedTokens: floor!.placedTokens.map((t) =>
          selectedTokenIds.includes(t.id) ? { ...t, ...placeOnGrid(t.x + d.x, t.y + d.y, t.size) } : t,
        ),
      }),
      'keyboard-nudge',
    );
    return true;
  };

  const handleSelectRelative = (direction: 1 | -1) => {
    const tokens = activeFloor?.placedTokens ?? [];
    if (tokens.length === 0) return;
    const currentId = selectedTokenIds[0];
    const currentIndex = currentId ? tokens.findIndex((t) => t.id === currentId) : -1;
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + direction + tokens.length) % tokens.length;
    setSelectedTokenIds([tokens[nextIndex].id]);
  };

  const handleDuplicateCombatants = (targetIds: string[]) => {
    if (targetIds.length === 0) return;
    const newIds: string[] = [];
    mutateActiveFloorWithHistory((floor) => {
      let next = floor!;
      for (const id of targetIds) {
        const original = next.placedTokens.find((t) => t.id === id);
        if (!original) continue;
        const clone: PlacedToken = { ...original, id: crypto.randomUUID(), x: original.x + 24, y: original.y + 24 };
        newIds.push(clone.id);
        next = addTokenAndMaybeRollInitiative(next, clone);
      }
      return next;
    });
    if (newIds.length > 0) setSelectedTokenIds(newIds);
  };

  // Hotkey entry points for the small quick-input popovers (damage/heal/tempHp/tag/rename/notes)
  const handleApplyDamageHotkey = () => {
    const ids = getActionTargetIds();
    if (ids.length > 0) setQuickInputPopover({ kind: 'damage', targetIds: ids });
  };
  const handleApplyHealingHotkey = () => {
    const ids = getActionTargetIds();
    if (ids.length > 0) setQuickInputPopover({ kind: 'heal', targetIds: ids });
  };
  const handleApplyTempHpHotkey = () => {
    const ids = getActionTargetIds();
    if (ids.length > 0) setQuickInputPopover({ kind: 'tempHp', targetIds: ids });
  };
  const handleAddTagHotkey = () => {
    const ids = getActionTargetIds();
    if (ids.length > 0) setQuickInputPopover({ kind: 'tag', targetIds: ids });
  };
  const handleRenameHotkey = () => {
    if (selectedTokenIds.length !== 1) return;
    const token = activeFloor?.placedTokens.find((t) => t.id === selectedTokenIds[0]);
    if (token) setQuickInputPopover({ kind: 'rename', targetId: token.id, initialValue: token.name });
  };
  const handleNotesHotkey = () => {
    if (selectedTokenIds.length !== 1) return;
    const token = activeFloor?.placedTokens.find((t) => t.id === selectedTokenIds[0]);
    if (token) setQuickInputPopover({ kind: 'notes', targetId: token.id, initialValue: token.notes ?? '' });
  };
  const handleQuickEditHotkey = () => {
    const ids = getActionTargetIds();
    if (ids.length !== 1) return;
    openTokenInSidebar(ids[0]);
  };

  const zoomBy = (factor: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const oldScale = stage.scaleX();
    const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, oldScale * factor));
    const center = { x: stage.width() / 2, y: stage.height() / 2 };
    const pointTo = { x: (center.x - stage.x()) / oldScale, y: (center.y - stage.y()) / oldScale };
    stage.scale({ x: newScale, y: newScale });
    stage.position({ x: center.x - pointTo.x * newScale, y: center.y - pointTo.y * newScale });
    stage.batchDraw();
  };

  const handleResetView = () => {
    const stage = stageRef.current;
    if (!stage || !activeFloor || !backgroundImage) return;
    // Read the live, fullscreen-aware viewport size directly off the Stage (its width/height
    // props already come from useResponsiveStageSize's ResizeObserver, so this reflects an F11
    // toggle or the browser chrome hiding without any extra plumbing).
    const viewportW = stage.width();
    const viewportH = stage.height();
    const { rotation } = computeBestFitRotation(viewportW, viewportH, backgroundImage.width, backgroundImage.height);

    if (rotation !== ((activeFloor.rotation ?? 0) as MapRotation)) {
      mutateActiveFloorWithHistory((floor) => ({ ...floor!, rotation }));
    }
    // Re-frame the authored canvas in the current viewport. MapCanvas owns that transform
    // now (the background fit is a pure function of the authored size, so there is nothing
    // to "recompute" any more); bumping the epoch just asks it to reapply, which also undoes
    // whatever the DM had panned/zoomed to.
    setFitResetEpoch((e) => e + 1);
  };

  /** Placed tokens enriched with render-only fields the map/initiative bar need but that are
   * never persisted: which token is acting right now (golden highlight) and, for tokens linked
   * to a favorited "Player" creature, a relation tint - both derived here from state that's
   * already in scope rather than threaded as separate props through Konva/the initiative bar. */
  const mapTokens: PlacedToken[] = (activeFloor?.placedTokens ?? []).map((token) => {
    const creature = findLinkedCreature(
      token,
      getCreaturesForCampaign(creaturesByCampaignId, campaignId),
      getEncountersForCampaign(encountersByCampaignId, campaignId),
    );
    const currentEntry = activeFloor?.initiative.entries.find((e) => e.id === activeFloor.initiative.currentEntryId);
    return {
      ...token,
      relationTint: creature ? getCreatureRelationOption(creature.relation).tint : undefined,
      isCurrentTurn: activeFloor?.initiative.status === 'active' && currentEntry?.tokenId === token.id,
      ac: creature?.ac,
    };
  });

  const actionTargetIds = getActionTargetIds();

  const actionHandlers: Record<string, () => void> = {
    startEncounter: handleStartEncounter,
    rerollInitiative: handleRollInitiative,
    endEncounter: handleEndEncounter,
    clearEncounter: handleClearEncounter,
    cleanEncounter: handleCleanEncounter,
    restoreAllPcHp: handleRestoreAllPcHp,
    toggleFullScreen: toggleFullscreen,
    launchPlayerView: handleOpenPlayerView,
    rollDice: () => setSidebarOpenRequest({ section: 'dice', nonce: Date.now() }),
    nextTurn: handleNextTurn,
    previousTurn: handlePreviousTurn,
    saveEncounter: () => setSavedToast(true),
    openSettings: () => setShortcutsDialogOpen(true),
    applyDamage: handleApplyDamageHotkey,
    applyHealing: handleApplyHealingHotkey,
    applyTempHp: handleApplyTempHpHotkey,
    addTag: handleAddTagHotkey,
    updatePersistentNotes: handleNotesHotkey,
    removeFromEncounter: () => handleDeleteFloorTokens(getActionTargetIds()),
    rename: handleRenameHotkey,
    toggleSpentReaction: () => handleToggleSpentReaction(getActionTargetIds()),
    quickEditCombatant: handleQuickEditHotkey,
    selectNext: () => handleSelectRelative(1),
    selectPrevious: () => handleSelectRelative(-1),
    duplicateCombatant: () => handleDuplicateCombatants(getActionTargetIds()),
    toggleSidebar,
  };

  /** Why an encounter command would do nothing right now, or null if it would do something.
   * Drives the toolbar's disabled state and gates the hotkey the same way, so a button that is
   * greyed out cannot be fired from the keyboard behind the DM's back either. */
  const initiativeStatus = activeFloor?.initiative.status ?? 'idle';
  const floorTokenCount = activeFloor?.placedTokens.length ?? 0;
  const hasDownedTokens = (activeFloor?.placedTokens ?? []).some((t) => !!t.hp && t.hp.current <= 0);
  const encounterActionUnavailable = (actionId: string): string | null => {
    switch (actionId) {
      case 'startEncounter':
        if (initiativeStatus === 'active') return 'the encounter is already running';
        return initiativeStatus === 'rolling' ? null : 'roll initiative first';
      case 'endEncounter':
        return initiativeStatus === 'idle' ? 'no encounter is running' : null;
      case 'nextTurn':
      case 'previousTurn':
        return initiativeStatus === 'active' ? null : 'only during combat';
      case 'cleanEncounter':
        return hasDownedTokens ? null : 'no tokens are at 0 HP';
      case 'clearEncounter':
      case 'rerollInitiative':
        return floorTokenCount > 0 ? null : 'no tokens on this floor';
      case 'saveEncounter':
        return 'the map already saves every change automatically';
      default:
        return null;
    }
  };

  const dispatchShortcutAction = (actionId: string) => {
    if (encounterActionUnavailable(actionId)) return;
    actionHandlers[actionId]?.();
  };

  const shortcutComboMap: Record<string, () => void> = {};
  for (const action of SHORTCUT_ACTIONS) {
    if (!action.wired) continue;
    const handler = actionHandlers[action.id];
    if (!handler || encounterActionUnavailable(action.id)) continue;
    shortcutComboMap[getEffectiveCombo(shortcutOverrides, action.id)] = handler;
  }

  keyHandlersRef.current = {
    undo: handleUndo,
    redo: handleRedo,
    blocked: shortcutsDialogOpen || !!quickInputPopover,
    shortcuts: shortcutComboMap,
    fullscreenCombo: getEffectiveCombo(shortcutOverrides, 'toggleFullScreen'),
    toggleFullscreen,
    nudge: handleNudgeSelected,
  };

  /* No page title above the canvas: the breadcrumb trail already ends in the map's name, and
     an h4 repeating it cost ~56px of the one thing this page never has enough of - canvas. */
  const mapWorkspace = (
    <>
      {!isFullscreen && (
        <Box sx={{ px: { xs: 2, sm: 3 }, pt: 2, pb: 1 }}>
          <Breadcrumbs
            items={[
              { label: getWorldById(worlds, campaign.worldId)?.name ?? '…', to: `/w/${campaign.worldId}/home` },
              { label: campaign.name, to: `/w/${campaign.worldId}/c/${campaign.id}/home` },
              { label: 'Maps', to: `/w/${campaign.worldId}/c/${campaign.id}/maps` },
              { label: map.name },
            ]}
          />
        </Box>
      )}

      <Stack direction="row" sx={{ flexGrow: 1, minHeight: 0 }}>
        <Stack sx={{ flexGrow: 1, minWidth: 0, position: 'relative', px: { xs: 2, sm: 3 }, pb: 2 }}>
          {activeFloor && (
            <MapCanvas
              stageRef={stageRef}
              backgroundImageSrc={activeFloor.imageSrc}
              tokens={mapTokens}
              onTokenMove={handleTokenMove}
              onTokenContextMenu={handleTokenContextMenu}
              onTokenStatsRequest={handleTokenStatsRequest}
              onTokenSelect={handleTokenSelect}
              selectedTokenIds={selectedTokenIds}
              onClearSelection={handleClearSelection}
              gridEnabled={map.gridEnabled}
              gridSize={map.gridSize}
              gridColor={map.gridColor}
              gridThickness={map.gridThickness}
              gridType={map.gridType}
              shapes={activeFloor.shapes}
              activeTool={activeTool}
              shapeColor={shapeColor}
              markerWidth={markerWidth}
              onShapeComplete={handleShapeComplete}
              onEraseShape={handleEraseShape}
              onDropToken={handleDropToken}
              viewCenterRef={viewCenterRef}
              onDropEncounterCreature={handleDropEncounterCreature}
              onDropFavoriteCreature={handleDropFavoriteCreature}
              flippedHorizontal={activeFloor.flippedHorizontal}
              flippedVertical={activeFloor.flippedVertical}
              rotation={activeFloor.rotation}
              fitResetEpoch={fitResetEpoch}
              fog={activeFloor.fog}
              walls={activeFloor.walls}
              doors={activeFloor.doors}
              visionPolygons={displayedVisionPolygons}
              showWalls={showWalls || activeTool === 'wall-draw' || activeTool === 'wall-erase' || activeTool === 'door-draw'}
              playerPreview={playerPreview}
              fogBrushRadius={fogBrushRadius}
              onFogPaint={handleFogPaint}
              onWallComplete={handleWallComplete}
              onEraseWall={handleEraseWall}
              onDoorComplete={handleDoorComplete}
              onToggleDoor={handleToggleDoor}
              onEraseDoor={handleEraseDoor}
              onFitChange={handleFitChange}
              authoredStage={activeFloor.authoredStage}
              onAuthoredStageResolved={handleAuthoredStageResolved}
              onCanvasContextMenu={(clientX, clientY) => setMapMenuAt({ top: clientY, left: clientX })}
            />
          )}
          {activeFloor && <MapTokenScreenReaderList tokens={mapTokens} floorName={activeFloor.name} selectedIds={selectedTokenIds} />}
          {activeFloor && (
            <Box
              sx={{
                position: 'absolute',
                top: su(16),
                left: 0,
                right: 0,
                display: 'flex',
                justifyContent: 'center',
                pointerEvents: 'none',
              }}
            >
              <InitiativeBar
                placedTokens={mapTokens}
                initiative={activeFloor.initiative}
                onAdvanceTurn={handleNextTurn}
                onTokenStatsRequest={handleTokenStatsRequest}
              />
            </Box>
          )}
          <Box
            sx={{
              position: 'absolute',
              bottom: su(16),
              left: 0,
              right: 0,
              display: 'flex',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            <MapToolbar
              onZoomIn={() => zoomBy(ZOOM_STEP)}
              onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
              onResetView={handleResetView}
              activeTool={activeTool}
              onSelectTool={setActiveTool}
              shapeColor={shapeColor}
              onShapeColorChange={setShapeColor}
              markerWidth={markerWidth}
              onMarkerWidthChange={setMarkerWidth}
              onOpenMapMenu={(anchor) => {
                const rect = anchor.getBoundingClientRect();
                setMapMenuAt({ top: rect.top, left: rect.left + rect.width / 2 });
              }}
              extraActions={
                activeFloor && (
                  <ShortcutQuickBar
                    embedded
                    overrides={shortcutOverrides}
                    hasTarget={actionTargetIds.length > 0}
                    onAction={dispatchShortcutAction}
                    unavailableReason={encounterActionUnavailable}
                  />
                )
              }
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              fogEnabled={fogEnabled}
              onToggleFog={handleToggleFog}
              playerPreview={playerPreview}
              onTogglePlayerPreview={() => setPlayerPreview((p) => !p)}
              turnPerspectiveFog={turnPerspectiveFog}
              onToggleTurnPerspectiveFog={() => setTurnPerspectiveFog(!turnPerspectiveFog)}
              fogBrushRadius={fogBrushRadius}
              onFogBrushRadiusChange={setFogBrushRadius}
              onRevealAll={() => handleSetAllFog(true)}
              onHideAll={() => handleSetAllFog(false)}
              visionSquares={visionSquares}
              onVisionSquaresChange={setVisionSquares}
              selectedTokenCount={selectedTokenIds.length}
              onGrantSight={() => handleSetSelectedVision(defaultVisionRadius)}
              onRemoveSight={() => handleSetSelectedVision(0)}
              showWalls={showWalls}
              onToggleShowWalls={() => setShowWalls((s) => !s)}
              wallCount={activeFloor?.walls.length ?? 0}
              doorCount={activeFloor?.doors.length ?? 0}
              onClearWalls={handleClearWalls}
              onDetectWalls={handleDetectWalls}
              detectingWalls={detectingWalls}
              onOpenPlayerView={handleOpenPlayerView}
            />
          </Box>
        </Stack>

        <MapSidebar
          worldId={campaign.worldId}
          campaignId={campaignId}
          floors={map.floors}
          activeFloorId={activeFloor?.id ?? ''}
          onSelectFloor={setActiveFloorId}
          placedTokens={mapTokens}
          initiative={activeFloor?.initiative ?? DEFAULT_INITIATIVE_STATE}
          onRollInitiative={handleRollInitiative}
          onCancelRoll={handleCancelRoll}
          onUpdateBaseRoll={handleUpdateBaseRoll}
          onToggleEntryLock={handleToggleEntryLock}
          onStartEncounter={handleStartEncounter}
          onNextTurn={handleNextTurn}
          onEndEncounter={handleEndEncounter}
          onCancelEncounter={activeFloor?.encounterSnapshot ? handleCancelEncounter : null}
          onUpdateToken={handleUpdateFloorToken}
          onDeleteToken={handleDeleteFloorToken}
          lockedEncounterId={activeFloor?.lockedEncounterId}
          onLockEncounter={handleLockEncounter}
          resolvedEncounterRoster={activeFloor?.resolvedEncounterRoster ?? null}
          onSetResolvedEncounterRoster={handleSetResolvedEncounterRoster}
          gridSize={map.gridSize}
          selectedTokenIds={selectedTokenIds}
          onTokenSelect={handleTokenSelect}
          onTokenStatsRequest={handleTokenStatsRequest}
          shortcutOverrides={shortcutOverrides}
          openRequest={sidebarOpenRequest}
          onPlaceAtViewCenter={handlePlaceAtViewCenter}
        />
      </Stack>

      <Tooltip
        title={`${isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'} (${formatCombo(getEffectiveCombo(shortcutOverrides, 'toggleFullScreen'))})`}
      >
        <Fab
          size="medium"
          onClick={toggleFullscreen}
          sx={{ position: 'fixed', bottom: su(16), right: su(16), zIndex: (theme) => theme.zIndex.fab }}
        >
          {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
        </Fab>
      </Tooltip>

      <Snackbar open={noStatsWarning} autoHideDuration={3000} onClose={() => setNoStatsWarning(false)}>
        <Alert severity="warning" onClose={() => setNoStatsWarning(false)} sx={{ width: '100%' }}>
          No stats available for this token.
        </Alert>
      </Snackbar>

      <Snackbar open={savedToast} autoHideDuration={2000} onClose={() => setSavedToast(false)}>
        <Alert severity="success" onClose={() => setSavedToast(false)} sx={{ width: '100%' }}>
          Encounter saved.
        </Alert>
      </Snackbar>

      <Snackbar open={!!fogToast} autoHideDuration={6000} onClose={() => setFogToast(null)}>
        <Alert severity="info" onClose={() => setFogToast(null)} sx={{ width: '100%' }}>
          {fogToast}
        </Alert>
      </Snackbar>

      {quickInputPopover?.kind === 'damage' && (
        <MapNumberInputPopover
          open
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          title="Apply Damage"
          targetCount={quickInputPopover.targetIds.length}
          onSubmit={(amount) => applyBulkHp(quickInputPopover.targetIds, 'damage', amount)}
          onClose={() => setQuickInputPopover(null)}
        />
      )}
      {quickInputPopover?.kind === 'heal' && (
        <MapNumberInputPopover
          open
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          title="Apply Healing"
          targetCount={quickInputPopover.targetIds.length}
          onSubmit={(amount) => applyBulkHp(quickInputPopover.targetIds, 'heal', amount)}
          onClose={() => setQuickInputPopover(null)}
        />
      )}
      {quickInputPopover?.kind === 'tempHp' && (
        <MapNumberInputPopover
          open
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          title="Apply Temporary HP"
          targetCount={quickInputPopover.targetIds.length}
          onSubmit={(amount) => applyBulkHp(quickInputPopover.targetIds, 'tempHp', amount)}
          onClose={() => setQuickInputPopover(null)}
        />
      )}
      {quickInputPopover?.kind === 'tag' && (
        <MapTextInputPopover
          open
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          title={`Add Tag${quickInputPopover.targetIds.length > 1 ? ` (${quickInputPopover.targetIds.length} combatants)` : ''}`}
          initialValue=""
          onSubmit={(value) => handleAddTag(quickInputPopover.targetIds, value)}
          onClose={() => setQuickInputPopover(null)}
        />
      )}
      {quickInputPopover?.kind === 'rename' && (
        <MapTextInputPopover
          open
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          title="Rename"
          initialValue={quickInputPopover.initialValue}
          onSubmit={(value) => handleUpdateFloorToken(quickInputPopover.targetId, { name: value })}
          onClose={() => setQuickInputPopover(null)}
        />
      )}
      {quickInputPopover?.kind === 'notes' && (
        <MapTextInputPopover
          open
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          title="Update Persistent Notes"
          initialValue={quickInputPopover.initialValue}
          multiline
          onSubmit={(value) => handleUpdateFloorToken(quickInputPopover.targetId, { notes: value })}
          onClose={() => setQuickInputPopover(null)}
        />
      )}

      <MapContextMenu
        anchorPosition={mapMenuAt}
        onClose={() => setMapMenuAt(null)}
        gridEnabled={map.gridEnabled}
        gridSize={map.gridSize}
        gridColor={map.gridColor}
        gridThickness={map.gridThickness}
        gridType={map.gridType}
        onToggleGrid={handleToggleGrid}
        snapTokens={snapTokensToGrid}
        onToggleSnapTokens={() => setSnapTokensToGrid(!snapTokensToGrid)}
        onGridSizeChange={handleGridSizeChange}
        onGridSizeCommit={handleGridSizeCommit}
        onGridColorChange={handleGridColorChange}
        onGridThicknessChange={handleGridThicknessChange}
        onGridTypeChange={handleGridTypeChange}
        flippedHorizontal={!!activeFloor?.flippedHorizontal}
        flippedVertical={!!activeFloor?.flippedVertical}
        onFlipHorizontal={handleFlipHorizontal}
        onFlipVertical={handleFlipVertical}
        onRotate={handleRotate}
        onResetView={handleResetView}
      />

      <ShortcutsSettingsDialog open={shortcutsDialogOpen} onClose={() => setShortcutsDialogOpen(false)} />
    </>
  );

  /* Fullscreen drops the shell entirely rather than hiding a header inside it - the point of
     the mode is that nothing but the canvas is on screen. Everywhere else the map renders in
     the same shell as the rest of the app (TopBar + icon rail), which is what it was missing:
     it was still on the retired AppShell, so opening a map replaced the whole navigation with
     a bare "WorldWatcher" bar from an older version of the UI. */
  return isFullscreen ? (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>{mapWorkspace}</Box>
  ) : (
    <SectionLayout worldId={worldId} campaignId={campaignId} disableContentPadding>
      {mapWorkspace}
    </SectionLayout>
  );
}
