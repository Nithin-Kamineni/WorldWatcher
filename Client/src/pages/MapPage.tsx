import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, Navigate } from 'react-router-dom';
import { useRouteIds } from '../routes/useRouteIds';
import type { MapStageHandle } from '../components/map/mapCanvasTypes';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Fab from '@mui/material/Fab';
import Tooltip from '@mui/material/Tooltip';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import { SectionLayout } from '../components/shell/SectionLayout';
import { Breadcrumbs } from '../components/layout/Breadcrumbs';
import { MapCanvas as MapCanvasBase } from '../components/map/MapCanvas';
import { MapTokenScreenReaderList } from '../components/map/MapTokenScreenReaderList';
import { InitiativeBar as InitiativeBarBase } from '../components/map/InitiativeBar';
import { MapSidebar as MapSidebarBase, type SidebarOpenRequest } from '../components/map/sidebar/MapSidebar';
import { usePlayItemsStore, compositeId } from '../store/usePlayItemsStore';
import { MapToolbar as MapToolbarBase } from '../components/map/toolbar/MapToolbar';
import { MapContextMenu as MapContextMenuBase } from '../components/map/MapContextMenu';
import { MapNumberInputPopover } from '../components/map/MapNumberInputPopover';
import { MapTextInputPopover } from '../components/map/MapTextInputPopover';
import { QuickHpPopover } from '../components/map/QuickHpPopover';
import { QuickAddCreaturePopover } from '../components/map/QuickAddCreaturePopover';
import { TokenQuickMenu as TokenQuickMenuBase } from '../components/map/TokenQuickMenu';
import { AoeTargetBar } from '../components/map/AoeTargetBar';
import { ShortcutsSettingsDialog as ShortcutsSettingsDialogBase } from '../components/settings/ShortcutsSettingsDialog';
import { useCampaignStore, getCampaignById } from '../store/useCampaignStore';
import { useWorldStore, getWorldById } from '../store/useWorldStore';
import { useNavMemoryStore } from '../store/useNavMemoryStore';
import { useTokenLibraryStore } from '../store/useTokenLibraryStore';
import { useEncounterStore, getEncountersForCampaign } from '../store/useEncounterStore';
import { useCreatureStore, getCreaturesForCampaign } from '../store/useCreatureStore';
import { useMapSession, findLinkedCreature, gridSnapshotOf, type GridSnapshot } from '../hooks/useMapSession';
import { useShortcutStore, getEffectiveCombo } from '../store/useShortcutStore';
import { useMapUiStore } from '../store/useMapUiStore';
import * as mapsApi from '../api/resources/maps';
import type { GridType } from '../types/map';
import { DEFAULT_TOKEN_HP, DEFAULT_TOKEN_OUTLINE_COLOR, type PlacedToken } from '../types/token';
import { DEFAULT_MARKER_WIDTH, DEFAULT_SHAPE_COLOR } from '../types/shape';
import { DEFAULT_INITIATIVE_STATE } from '../types/initiative';
import type { Creature } from '../types/creature';
import type { WallDetectMode } from '../types/fog';
import { FOG_BRUSH_RADIUS } from '../types/fog';
import type { PlaceAtViewCenter, StagePoint } from '../utils/tokenDrag';
import { moveInitiativeEntry, stepInOrder, tokenCycleOrder } from '../utils/combat';
import { isTargetableShape, shapeSizeFeet, tokensInsideShape } from '../utils/aoeGeometry';
import { screenNudgeToLocal } from '../utils/floorTransform';
import { computeBestFitRotation, type MapRotation } from '../utils/mapFit';
import { SHORTCUT_ACTIONS, comboFromKeyboardEvent, formatCombo } from '../types/shortcut';
import { playerViewPath } from '../utils/playerViewChannel';
import { su } from '../theme/uiScale';
import { usePaletteCommands } from '../hooks/usePaletteCommands';
import { useMapLightingToggle } from '../hooks/useMapLightingToggle';
import type { PaletteRegistration } from '../store/usePaletteCommandStore';
import { campaignPath, mapPath, worldPath } from '../routes/paths';
import { withStableHandlers } from '../utils/withStableHandlers';

/* Every handler here is rebuilt each render, so these children are memoised through
   withStableHandlers: a token drop re-renders only what the move actually changed instead of
   the toolbar, menus and dialogs as well (Phase P perf proof). */
const MapCanvas = withStableHandlers(MapCanvasBase);
const MapToolbar = withStableHandlers(MapToolbarBase);
const MapSidebar = withStableHandlers(MapSidebarBase);
const InitiativeBar = withStableHandlers(InitiativeBarBase);
const TokenQuickMenu = withStableHandlers(TokenQuickMenuBase);
const MapContextMenu = withStableHandlers(MapContextMenuBase);
const ShortcutsSettingsDialog = withStableHandlers(ShortcutsSettingsDialogBase);

const ZOOM_STEP = 1.2;
const MIN_SCALE = 0.2;
const MAX_SCALE = 5;

type QuickInputPopoverState =
  | { kind: 'damage' | 'heal' | 'tempHp'; targetIds: string[] }
  | { kind: 'tag'; targetIds: string[] }
  | { kind: 'rename' | 'notes'; targetId: string; initialValue: string }
  /** Select a token and type: opened by the first digit / "-" / "+" (report.md section 1). */
  | { kind: 'quickHp'; targetIds: string[]; initialValue: string }
  | null;

/** Fixed, viewport-relative anchor for the hotkey-triggered quick-action popovers - there's no
 * meaningful click point to anchor to when a popover is opened from a keyboard shortcut. */
const QUICK_POPOVER_ANCHOR = () => ({ top: Math.round(window.innerHeight * 0.3), left: Math.round(window.innerWidth / 2) });

export function MapPage() {
  const { worldId, campaignId, mapId } = useRouteIds();
  const campaigns = useCampaignStore((state) => state.campaigns);
  const campaignsLoaded = useCampaignStore((state) => state.campaignsLoaded);
  const fetchCampaigns = useCampaignStore((state) => state.fetchCampaigns);
  const mapsLoadedByCampaignId = useCampaignStore((state) => state.mapsLoadedByCampaignId);
  const updateFloorInMap = useCampaignStore((state) => state.updateFloorInMap);
  const updateMapInCampaign = useCampaignStore((state) => state.updateMapInCampaign);
  const tokenLibrary = useTokenLibraryStore((state) => state.tokens);
  const fetchTokenLibrary = useTokenLibraryStore((state) => state.fetchTokenLibrary);

  const encountersByCampaignId = useEncounterStore((state) => state.encountersByCampaignId);
  const creaturesByCampaignId = useCreatureStore((state) => state.creaturesByCampaignId);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [shapeColor, setShapeColor] = useState(DEFAULT_SHAPE_COLOR);
  const [markerWidth, setMarkerWidth] = useState(DEFAULT_MARKER_WIDTH);
  const [fitResetEpoch, setFitResetEpoch] = useState(0);
  const [noStatsWarning, setNoStatsWarning] = useState(false);
  /** Bumped to pull the sidebar open on a section - see MapSidebar's SidebarOpenRequest. */
  const [sidebarOpenRequest, setSidebarOpenRequest] = useState<SidebarOpenRequest | null>(null);
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [quickInputPopover, setQuickInputPopover] = useState<QuickInputPopoverState>(null);
  const [fogBrushRadius, setFogBrushRadius] = useState(FOG_BRUSH_RADIUS);
  const [playerPreview, setPlayerPreview] = useState(false);
  const [showWalls, setShowWalls] = useState(false);
  const [lightingEnabled, toggleLighting] = useMapLightingToggle();
  const [detectingWalls, setDetectingWalls] = useState(false);
  const [fogToast, setFogToast] = useState<string | null>(null);
  /** Grid size when the current grid-slider drag began - see handleGridSizeCommit. */
  const gridDragBase = useRef<number | null>(null);
  /** The whole grid as it stood when that drag began - the undo step's restore point. */
  const gridDragStartSnapshot = useRef<GridSnapshot | null>(null);
  /** Where the map's own right-click menu is open, in viewport px - see MapContextMenu. */
  const [mapMenuAt, setMapMenuAt] = useState<{ top: number; left: number } | null>(null);
  /** Right-click on a token: the condition chip menu, at the cursor. */
  const [tokenMenu, setTokenMenu] = useState<{ tokenId: string; top: number; left: number } | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  /** Re-rolling mid-fight throws away the round and turn - asks first (report.md bug list). */
  const [confirmReroll, setConfirmReroll] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  /** `?runEncounter=<id>` (Play's Encounters sub-window, the Encounters page): which value has
   * already been run, so a re-render or StrictMode's double effect never places it twice. */
  const handledRunEncounter = useRef<string | null>(null);
  const runEncounterRef = useRef<((encounterId: string) => Promise<void>) | null>(null);
  /** Latest addCreatureAtViewCentre, for a palette registration made above the early returns. */
  const addCreatureAtViewCentreRef = useRef<((creatureId: string) => Promise<void>) | null>(null);
  /** Ctrl+K: every creature hit gets an "Add <name> to map" row (drops at the view centre,
   * rolls initiative mid-combat) - Ctrl+K, type, Enter. */
  const paletteRegistration = useMemo<PaletteRegistration>(
    () => ({
      entityActions: {
        creature: (c) => ({
          id: `map-add-${c.id}`,
          label: `Add ${c.name} to map`,
          sublabel: 'Drop at the view centre',
          keywords: ['add', 'token', 'place'],
          onSelect: () => {
            void addCreatureAtViewCentreRef.current?.(c.id);
          },
        }),
      },
    }),
    [],
  );
  usePaletteCommands('map', paletteRegistration);

  const shortcutOverrides = useShortcutStore((state) => state.overrides);
  const turnPerspectiveFog = useMapUiStore((state) => state.turnPerspectiveFog);
  const setTurnPerspectiveFog = useMapUiStore((state) => state.setTurnPerspectiveFog);
  const toggleSidebar = useMapUiStore((state) => state.toggleSidebar);
  const snapTokensToGrid = useMapUiStore((state) => state.snapTokensToGrid);
  const setSnapTokensToGrid = useMapUiStore((state) => state.setSnapTokensToGrid);

  const stageRef = useRef<MapStageHandle>(null);
  const viewCenterRef = useRef<(() => StagePoint | null) | null>(null);
  const keyHandlersRef = useRef<{
    undo: () => void;
    redo: () => void;
    blocked: boolean;
    shortcuts: Record<string, () => void>;
    fullscreenCombo: string;
    toggleFullscreen: () => void;
    /** Moves the selected tokens by whole cells in screen direction; false when nothing moved. */
    nudge: (cellsX: number, cellsY: number) => boolean;
    /** Opens the damage/heal box with this first character; false when there is no target. */
    quickHp: (initial: string) => boolean;
    /** Escape: back to the Select tool. Through the ref because setActiveTool now comes from useMapSession. */
    escape: () => void;
  }>({ escape: () => {}, undo: () => {}, redo: () => {}, blocked: false, shortcuts: {}, fullscreenCombo: 'f11', toggleFullscreen: () => {}, nudge: () => false, quickHp: () => false });

  /** Everything the Map pane shares with this page: the floor, its WS room, fog and line of
  * sight, undo/redo, selection and the combat actions (hooks/useMapSession.ts, PM1). */
  const session = useMapSession(campaignId, mapId, {
    viewCenterRef,
    onEncounterNeedsRoll: () => setSidebarOpenRequest({ section: 'tokens', tokenTab: 'encounters', nonce: Date.now() }),
  });
  const {
    map,
    activeFloor,
    backgroundImage,
    setActiveFloorId,
    fit,
    handleFitChange,
    handleAuthoredStageResolved,
    fogEnabled,
    visionSquares,
    setVisionSquares,
    defaultVisionRadius,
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
    canUndo,
    canRedo,
    pushHistory,
    mutateActiveFloorWithHistory,
    handleUndo,
    handleRedo,
    resolvePlacementSize,
    placeOnGrid,
    addTokenAndMaybeRollInitiative,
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
    handleLockEncounter,
    handleRollInitiative,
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
    placeCreatureAtViewCentre,
    placeCreatureById,
    handleShapeComplete,
    handleShapeChange,
    handleEraseShape,
    handleApplyAoe,
    handleToggleFog,
    handleFogPaint,
    handleSetAllFog,
  } = session;

  const campaign = getCampaignById(campaigns, campaignId);
  const mapsLoaded = campaignId ? !!mapsLoadedByCampaignId[campaignId] : false;
  // The route resolved to a campaign the loaded list doesn't have (made in another tab or by
  // automation after the list loaded): reload the list once before calling it "not found".
  const [campaignRefetchedFor, setCampaignRefetchedFor] = useState<string | null>(null);
  const needsCampaignRefetch = campaignsLoaded && !!campaignId && !campaign && campaignRefetchedFor !== campaignId;
  useEffect(() => {
    if (!needsCampaignRefetch || !campaignId) return;
    setCampaignRefetchedFor(campaignId);
    void useCampaignStore.getState().refetchCampaigns();
  }, [needsCampaignRefetch, campaignId]);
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
      path: mapPath(campaign.worldId, campaign.id, map.id),
      sectionLabel: 'Maps',
      visitedAt: Date.now(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign?.id, map?.id]);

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
        keyHandlersRef.current.escape();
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
      // A digit, "-" or "+" with a token selected (or someone's turn) opens the damage box with
      // that character already in it - "-7 Enter" is the whole action.
      if (!ctrlOrCmd && !e.altKey && /^[0-9+-]$/.test(e.key) && keyHandlersRef.current.quickHp(e.key)) {
        e.preventDefault();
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


  // `?runEncounter=<id>`: run that encounter as soon as the floor can place tokens - i.e. once
  // the background fit exists, which is also when MapCanvas has a view centre to place around.
  // The param is then dropped with replace, so Back and a reload do not run it again.
  const runEncounterParam = searchParams.get('runEncounter');
  const floorReady = !!fit && !!activeFloor;
  useEffect(() => {
    if (!runEncounterParam || !floorReady || handledRunEncounter.current === runEncounterParam) return;
    const run = runEncounterRef.current;
    if (!run) return;
    handledRunEncounter.current = runEncounterParam;
    void run(runEncounterParam);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('runEncounter');
        return next;
      },
      { replace: true },
    );
  }, [runEncounterParam, floorReady, setSearchParams]);

  if (!worldId || !campaignId) {
    return <Navigate to="/dashboard" replace />;
  }

  if (!campaignsLoaded || !mapsLoaded || needsCampaignRefetch) {
    return (
      <SectionLayout worldId={worldId} campaignId={campaignId}>
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
          <CircularProgress />
        </Box>
      </SectionLayout>
    );
  }

  if (!campaign || !map) {
    return <Navigate to={campaign ? campaignPath(campaign.worldId, campaign.id, '/maps') : '/dashboard'} replace />;
  }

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

  // A compendium creature dragged from the Reference panel's Items window is in neither list
  // above - placeCreatureById falls back to the by-id cache / fetch for it.
  const handleDropFavoriteCreature = (creatureId: string, point: StagePoint) => {
    void placeCreatureById(creatureId, point);
  };

  // Placing a creature (drop / Quick Add / palette), and the initiative panel's Cancel, typed
  // d20 and lock actions, live in useMapSession since PM3 - Play's Map pane offers them too.
  const handleQuickAddCreature = placeCreatureAtViewCentre;
  addCreatureAtViewCentreRef.current = (creatureId: string) => placeCreatureById(creatureId);

  runEncounterRef.current = handleRunEncounter;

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

  const handleDeleteFloorToken = (tokenId: string) => handleDeleteFloorTokens([tokenId]);

  /** Right-click a token: open the sidebar's Tokens panel on "On map", at that token's row.
   * (This used to open a popover at the cursor; the panel stays open while the DM works the
   * map, which a popover could not.) */
  const openTokenInSidebar = (tokenId: string) => {
    setSidebarOpenRequest({ section: 'tokens', nonce: Date.now(), tokenTab: 'floor', focusTokenId: tokenId });
  };

  /** Right-click a token: the condition chip menu at the cursor (report.md: "add a condition,
   * 3-4 -> 2"). Its "Edit..." still lands on the token's sidebar row, as right-click used to. */
  const handleTokenContextMenu = (token: PlacedToken, clientX: number, clientY: number) =>
    setTokenMenu({ tokenId: token.id, top: clientY, left: clientX });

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
    const creature = await session.resolveTokenCreature(token);
    if (creature) showCreatureInReference(creature);
    else setNoStatsWarning(true);
  };

  // -----------------------------------------------------------------------
  // Multi-select + combatant hotkey actions
  // -----------------------------------------------------------------------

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

  /** J/K: step through the tokens in INITIATIVE order (tokens without an entry follow, in
   * placement order). With nothing selected it starts on whoever's turn it is. */
  const handleSelectRelative = (direction: 1 | -1) => {
    const order = tokenCycleOrder(activeFloor?.placedTokens ?? [], activeFloor?.initiative.entries ?? []);
    const next = stepInOrder(order, selectedTokenIds[0], direction, currentTurnTokenId);
    if (next) setSelectedTokenIds([next]);
  };

  /** Move Up / Move Down: swap the target with its neighbour in the turn order. */
  const handleMoveInitiative = (direction: 'up' | 'down') => {
    const ids = getActionTargetIds();
    const entry = activeFloor?.initiative.entries.find((e) => ids.includes(e.tokenId));
    if (!entry) return;
    mutateActiveFloorWithHistory((floor) => ({
      ...floor!,
      initiative: { ...floor!.initiative, entries: moveInitiativeEntry(floor!.initiative.entries, entry.id, direction) },
    }));
  };

  /** Select-and-type: the first digit / "-" / "+" opens the box with that character in it. */
  const handleQuickHpKey = (initial: string): boolean => {
    const ids = getActionTargetIds();
    if (ids.length === 0) return false;
    setQuickInputPopover({ kind: 'quickHp', targetIds: ids, initialValue: initial });
    return true;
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

  const actionTargetIds = getActionTargetIds();
  const selectedShape = selectedShapeId ? (activeFloor?.shapes.find((s) => s.id === selectedShapeId) ?? null) : null;
  /** The tokens the picked-up template covers, for its "Apply to N inside" bar. */
  const shapeTargets =
    selectedShape && isTargetableShape(selectedShape) ? tokensInsideShape(selectedShape, activeFloor?.placedTokens ?? []) : [];

  const actionHandlers: Record<string, () => void> = {
    startEncounter: handleStartEncounter,
    // Mid-fight a re-roll loses the round and turn, so it asks first.
    rerollInitiative: () => (initiativeStatus === 'active' ? setConfirmReroll(true) : handleRollInitiative()),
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
    // With a template picked up and no token selected, Delete removes the template.
    removeFromEncounter: () =>
      selectedShape && selectedTokenIds.length === 0 ? handleEraseShape(selectedShape.id) : handleDeleteFloorTokens(getActionTargetIds()),
    rename: handleRenameHotkey,
    toggleSpentReaction: () => handleToggleSpentReaction(getActionTargetIds()),
    quickEditCombatant: handleQuickEditHotkey,
    selectNext: () => handleSelectRelative(1),
    selectPrevious: () => handleSelectRelative(-1),
    duplicateCombatant: () => handleDuplicateCombatants(getActionTargetIds()),
    toggleSidebar,
    quickAddCombatant: () => setQuickAddOpen(true),
    moveUp: () => handleMoveInitiative('up'),
    moveDown: () => handleMoveInitiative('down'),
    aoeCircle: () => toggleTool('aoe-circle'),
    aoeCone: () => toggleTool('aoe-cone'),
    aoeSquare: () => toggleTool('aoe-square'),
    aoeLine: () => toggleTool('aoe-line'),
    fogRevealBrush: () => {
      if (!fogEnabled) handleToggleFog();
      toggleTool('fog-reveal');
    },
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
        return initiativeStatus === 'rolling' || floorTokenCount > 0 ? null : 'no tokens on this floor';
      case 'moveUp':
      case 'moveDown':
        return initiativeStatus === 'idle' ? 'roll initiative first' : null;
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
    blocked: shortcutsDialogOpen || !!quickInputPopover || quickAddOpen || confirmReroll || !!tokenMenu,
    shortcuts: shortcutComboMap,
    fullscreenCombo: getEffectiveCombo(shortcutOverrides, 'toggleFullScreen'),
    toggleFullscreen,
    nudge: handleNudgeSelected,
    quickHp: handleQuickHpKey,
    escape: () => setActiveTool('select'),
  };

  /* No page title above the canvas: the breadcrumb trail already ends in the map's name, and
     an h4 repeating it cost ~56px of the one thing this page never has enough of - canvas. */
  const mapWorkspace = (
    <>
      {!isFullscreen && (
        <Box sx={{ px: { xs: 2, sm: 3 }, pt: 2, pb: 1 }}>
          <Breadcrumbs
            items={[
              { label: getWorldById(worlds, campaign.worldId)?.name ?? '…', to: worldPath(campaign.worldId, '/home') },
              { label: campaign.name, to: campaignPath(campaign.worldId, campaign.id, '/home') },
              { label: 'Maps', to: campaignPath(campaign.worldId, campaign.id, '/maps') },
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
              selectedShapeId={selectedShapeId}
              onSelectShape={setSelectedShapeId}
              onShapeChange={handleShapeChange}
              snapShapes={map.gridEnabled}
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
              lighting={activeFloor.lighting}
              lightingEnabled={lightingEnabled}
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
          {selectedShape && activeTool === 'select' && isTargetableShape(selectedShape) && (
            <Box
              sx={{
                position: 'absolute',
                bottom: su(84),
                left: 0,
                right: 0,
                display: 'flex',
                justifyContent: 'center',
                pointerEvents: 'none',
              }}
            >
              <AoeTargetBar
                sizeLabel={shapeSizeFeet(selectedShape, map.gridSize)}
                targets={shapeTargets.map((t) => ({ id: t.id, name: t.name }))}
                onApply={(req) => void handleApplyAoe(req)}
                onDelete={() => handleEraseShape(selectedShape.id)}
                onDeselect={() => setSelectedShapeId(null)}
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
              quickBarOverrides={shortcutOverrides}
              quickBarHasTarget={actionTargetIds.length > 0}
              onQuickBarAction={activeFloor ? dispatchShortcutAction : undefined}
              quickBarUnavailableReason={encounterActionUnavailable}
              canUndo={canUndo}
              canRedo={canRedo}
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
              lightCount={activeFloor?.lighting?.lights.length ?? 0}
              hasAmbient={(activeFloor?.lighting?.ambient ?? 0) > 0}
              lightingEnabled={lightingEnabled}
              onToggleLighting={toggleLighting}
              wallCount={activeFloor?.walls.length ?? 0}
              doorCount={activeFloor?.doors.length ?? 0}
              onClearWalls={handleClearWalls}
              onDetectWalls={handleDetectWalls}
              detectingWalls={detectingWalls}
              onOpenPlayerView={handleOpenPlayerView}
              fogBrushComboLabel={formatCombo(getEffectiveCombo(shortcutOverrides, 'fogRevealBrush'))}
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
          onPreviousTurn={handlePreviousTurn}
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
          onRunEncounter={(id) => void handleRunEncounter(id)}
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

      <Snackbar open={!!combatToast} autoHideDuration={9000} onClose={() => setCombatToast(null)}>
        <Alert severity="info" onClose={() => setCombatToast(null)} sx={{ width: '100%' }}>
          {combatToast}
        </Alert>
      </Snackbar>

      {quickInputPopover?.kind === 'quickHp' && (
        <QuickHpPopover
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          targetLabel={
            quickInputPopover.targetIds.length === 1
              ? (activeFloor?.placedTokens.find((t) => t.id === quickInputPopover.targetIds[0])?.name ?? 'Token')
              : `${quickInputPopover.targetIds.length} combatants`
          }
          initialValue={quickInputPopover.initialValue}
          onSubmit={(result) => handleQuickHpSubmit(quickInputPopover.targetIds, result)}
          onClose={() => setQuickInputPopover(null)}
        />
      )}

      {quickAddOpen && (
        <QuickAddCreaturePopover
          campaignId={campaignId}
          anchorPosition={QUICK_POPOVER_ANCHOR()}
          campaignCreatures={getCreaturesForCampaign(creaturesByCampaignId, campaignId)}
          onPick={handleQuickAddCreature}
          onClose={() => setQuickAddOpen(false)}
        />
      )}

      <TokenQuickMenu
        token={tokenMenu ? (mapTokens.find((t) => t.id === tokenMenu.tokenId) ?? null) : null}
        anchorPosition={tokenMenu ? { top: tokenMenu.top, left: tokenMenu.left } : null}
        onClose={() => setTokenMenu(null)}
        onToggleEffect={handleToggleTokenEffect}
        onToggleConcentrating={handleToggleConcentrating}
        onDamage={(tokenId) => setQuickInputPopover({ kind: 'quickHp', targetIds: [tokenId], initialValue: '-' })}
        onOpenStats={handleTokenStatsRequest}
        onEditInSidebar={openTokenInSidebar}
      />

      <Dialog open={confirmReroll} onClose={() => setConfirmReroll(false)}>
        <DialogTitle>Re-roll initiative mid-fight?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Everyone gets a new roll and the fight goes back to rolling - the current round (
            {activeFloor?.initiative.round ?? 1}) and whose turn it is are lost. Ctrl+Z undoes it.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmReroll(false)}>Keep the order</Button>
          <Button
            variant="contained"
            color="warning"
            autoFocus
            onClick={() => {
              setConfirmReroll(false);
              handleRollInitiative();
            }}
          >
            Re-roll
          </Button>
        </DialogActions>
      </Dialog>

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
