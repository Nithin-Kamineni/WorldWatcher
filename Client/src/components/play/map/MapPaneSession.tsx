import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { MapStageHandle } from "../../map/mapCanvasTypes";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Popover from "@mui/material/Popover";
import Snackbar from "@mui/material/Snackbar";
import Alert from "@mui/material/Alert";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import OpenInNewIcon from "@mui/icons-material/OpenInNewOutlined";
import GroupsIcon from "@mui/icons-material/GroupsOutlined";
import LayersIcon from "@mui/icons-material/LayersOutlined";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import SkipNextIcon from "@mui/icons-material/SkipNext";
import NearMeIcon from "@mui/icons-material/NearMeOutlined";
import CircleOutlinedIcon from "@mui/icons-material/CircleOutlined";
import ChangeHistoryIcon from "@mui/icons-material/ChangeHistory";
import CheckBoxOutlineBlankIcon from "@mui/icons-material/CheckBoxOutlineBlank";
import HorizontalRuleIcon from "@mui/icons-material/HorizontalRule";
import BrushIcon from "@mui/icons-material/Brush";
import FormatColorResetIcon from "@mui/icons-material/FormatColorResetOutlined";
import FormatListNumberedIcon from "@mui/icons-material/FormatListNumbered";
import PersonAddAlt1Icon from "@mui/icons-material/PersonAddAlt1";
import { PaneHeader, type PaneCloseProps } from "../layout/PaneHeader";
import type { PaneSlot } from "../layout/playLayoutTrees";
import { MapCanvas } from "../../map/MapCanvas";
import { TokenQuickMenu } from "../../map/TokenQuickMenu";
import { QuickHpPopover } from "../../map/QuickHpPopover";
import { AoeTargetBar } from "../../map/AoeTargetBar";
import { QuickAddCreaturePopover } from "../../map/QuickAddCreaturePopover";
import { InitiativePanel } from "../../map/sidebar/InitiativePanel";
import { MapPaneInitiativeStrip } from "./MapPaneInitiativeStrip";
import {
  estimateMapPageCanvas,
  mapPaneActionForCombo,
  mapPaneTier,
  paneAuthoredStage,
  type MapPaneAction,
  type MapPaneTier,
} from "./mapPane";
import { useMapSession } from "../../../hooks/useMapSession";
import {
  useEncounterStore,
  getEncountersForCampaign,
} from "../../../store/useEncounterStore";
import {
  useCreatureStore,
  getCreaturesForCampaign,
} from "../../../store/useCreatureStore";
import { useLiveMapPaneStore } from "../../../store/useLiveMapPaneStore";
import {
  usePlayItemsStore,
  compositeId,
} from "../../../store/usePlayItemsStore";
import {
  usePlayLayoutStore,
  getLayoutSlots,
  getPlayLayoutState,
} from "../../../store/usePlayLayoutStore";
import {
  useShortcutStore,
  getEffectiveCombo,
} from "../../../store/useShortcutStore";
import type { MapData } from "../../../types/map";
import type { PlacedToken } from "../../../types/token";
import type { Creature } from "../../../types/creature";
import type { MapToolMode } from "../../../types/tool";
import {
  DEFAULT_MARKER_WIDTH,
  DEFAULT_SHAPE_COLOR,
} from "../../../types/shape";
import { FOG_BRUSH_RADIUS } from "../../../types/fog";
import type { StagePoint } from "../../../utils/tokenDrag";
import {
  isTargetableShape,
  shapeSizeFeet,
  tokensInsideShape,
} from "../../../utils/aoeGeometry";
import { stepInOrder, tokenCycleOrder } from "../../../utils/combat";
import { comboFromKeyboardEvent, formatCombo } from "../../../types/shortcut";
import { isInsideOverlay, isTypingTarget } from "../../../utils/hotkeys";
import { playerViewPath } from "../../../utils/playerViewChannel";
import { mapPath } from "../../../routes/paths";
import { useMapLightingToggle } from "../../../hooks/useMapLightingToggle";
import { su } from "../../../theme/uiScale";
import {
  ICON_RAIL_WIDTH,
  MAP_RAIL_WIDTH,
  TOP_BAR_HEIGHT,
} from "../../../theme/layout";

const ZOOM_STEP = 1.2;
const MIN_SCALE = 0.2;
const MAX_SCALE = 5;

// Stable no-ops for the MapCanvas props the pane never uses (walls, doors, token-library drops,
// the map menu). Module scope so they keep one identity: a fresh arrow per render would be a new
// prop each time.
const noopDrop = (_id: string, _point: StagePoint) => {};
const noopPoints = (_points: number[]) => {};
const noopId = (_id: string) => {};
const noopContext = (_x: number, _y: number) => {};
const NO_WALLS: never[] = [];

/** The map page's chrome around its canvas, for estimateMapPageCanvas (PM4): icon rail + map
 * rail + the canvas column's side padding; top bar + breadcrumb row + bottom padding. */
const MAP_PAGE_CHROME = {
  width: ICON_RAIL_WIDTH + MAP_RAIL_WIDTH + 48,
  height: TOP_BAR_HEIGHT + 64,
};

/** The AoE / fog tools the full tier offers, in toolbar order. */
const PANE_TOOLS: {
  tool: MapToolMode;
  label: string;
  action?: MapPaneAction;
  icon: ReactNode;
}[] = [
  {
    tool: "select",
    label: "Select and move",
    icon: <NearMeIcon fontSize="small" />,
  },
  {
    tool: "aoe-circle",
    label: "Circle template",
    action: "aoeCircle",
    icon: <CircleOutlinedIcon fontSize="small" />,
  },
  {
    tool: "aoe-cone",
    label: "Cone template",
    action: "aoeCone",
    icon: <ChangeHistoryIcon fontSize="small" />,
  },
  {
    tool: "aoe-square",
    label: "Square template",
    action: "aoeSquare",
    icon: <CheckBoxOutlineBlankIcon fontSize="small" />,
  },
  {
    tool: "aoe-line",
    label: "Line template",
    action: "aoeLine",
    icon: <HorizontalRuleIcon fontSize="small" />,
  },
  {
    tool: "fog-reveal",
    label: "Reveal fog brush",
    action: "fogRevealBrush",
    icon: <BrushIcon fontSize="small" />,
  },
];

type QuickHp = { targetIds: string[]; initialValue: string } | null;

interface MapPaneSessionProps extends PaneCloseProps {
  slot: PaneSlot;
  worldId: string;
  campaignId: string;
  map: MapData;
  maps: MapData[];
  kindSwitcher?: ReactNode;
  onPickMap: (mapId: string) => void;
  /** Back to the thumbnail grid of every map. */
  onBrowseMaps: () => void;
}

/**
 * Play's Map pane, live (checklist PM1): a real DM map in a pane, on the same floor WS room as
 * the map page and the player view, running the same code (hooks/useMapSession.ts).
 *
 * What it shows is decided by the pane's MEASURED size (mapPaneTier), not by the layout preset:
 *   every size - canvas, pan/zoom, fit, drag tokens, right-click conditions, type-a-number HP,
 *                double-click -> stat block in the Items pane, current turn highlighted, Next turn.
 *   full       - plus the initiative strip (Prev/Next, Start combat, Run encounter), AoE templates
 *                with "Apply to N", and the fog reveal/hide brush.
 * Since PM3, at every size: the map page's InitiativePanel in a popover (typed d20s, locks, End
 * and Cancel encounter), Quick Add Combatant (Alt+Q), and creatures dragged in from an Items
 * pane (Stats rows, encounter rosters) land as linked tokens. "Run on map" from Play's
 * Encounters sub-window runs here too (PM2, useLiveMapPaneStore).
 * Walls, grid settings, the token library, the random-encounter roll flow and map creation stay
 * on the full map page.
 */
export function MapPaneSession({
  slot,
  worldId,
  campaignId,
  map: pickedMap,
  maps,
  kindSwitcher,
  onPickMap,
  onBrowseMaps,
  ...closeProps
}: MapPaneSessionProps) {
  const navigate = useNavigate();
  const stageRef = useRef<MapStageHandle>(null);
  const viewCenterRef = useRef<(() => StagePoint | null) | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** Strip + canvas together - what the tier is measured on, so showing the strip (which takes
   * height from the canvas) cannot flip the tier back. */
  const areaRef = useRef<HTMLDivElement>(null);
  const hoveredRef = useRef(false);
  const [bodySize, setBodySize] = useState({ width: 0, height: 0 });
  const [fitResetEpoch, setFitResetEpoch] = useState(0);
  // Phase 7: the DM's map-page "Lighting" toggle (same stored preference; no switch in the pane).
  const [lightingEnabled] = useMapLightingToggle();
  const [mapMenu, setMapMenu] = useState<HTMLElement | null>(null);
  const [floorMenu, setFloorMenu] = useState<HTMLElement | null>(null);
  const [tokenMenu, setTokenMenu] = useState<{
    tokenId: string;
    top: number;
    left: number;
  } | null>(null);
  const [quickHp, setQuickHp] = useState<QuickHp>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [initiativeAnchor, setInitiativeAnchor] = useState<HTMLElement | null>(null);

  const session = useMapSession(campaignId, pickedMap.id, { viewCenterRef });
  const {
    map: liveMap,
    activeFloor,
    mapTokens,
    selectedTokenIds,
    activeTool,
    setActiveTool,
    selectedShapeId,
    setSelectedShapeId,
  } = session;
  const map = liveMap ?? pickedMap;
  const encountersByCampaignId = useEncounterStore(
    (s) => s.encountersByCampaignId,
  );
  const creaturesByCampaignId = useCreatureStore((s) => s.creaturesByCampaignId);
  const shortcutOverrides = useShortcutStore((s) => s.overrides);
  const comboOf = (id: string) => getEffectiveCombo(shortcutOverrides, id);

  // PM2: while this pane is mounted, "Run on map" anywhere on the Play page (the Encounters
  // sub-window) runs here instead of navigating to the full map. Through a ref so the registered
  // entry stays one object for the pane's life on this map, yet always calls this render's
  // session (which knows the current floor).
  const runEncounterRef = useRef(session.handleRunEncounter);
  runEncounterRef.current = session.handleRunEncounter;
  const mapName = map.name;
  useEffect(() => {
    const entry = {
      mapId: pickedMap.id,
      mapName,
      runEncounter: (encounterId: string) => runEncounterRef.current(encounterId),
    };
    useLiveMapPaneStore.getState().register(campaignId, entry);
    return () => useLiveMapPaneStore.getState().unregister(campaignId, entry);
  }, [campaignId, pickedMap.id, mapName]);

  // PM4: a floor with no authoredStage gets one pinned from here too - but never the pane's own
  // canvas size (a quarter pane would pin a letterbox). paneAuthoredStage picks a sibling floor's
  // stage or the map page's canvas at this window size; see it for the reasoning. MapCanvas is
  // handed the same size immediately, so the pane never fits against itself even for a frame.
  const paneStage = activeFloor
    ? paneAuthoredStage(
        activeFloor,
        map.floors.filter((f) => f.id !== activeFloor.id),
        estimateMapPageCanvas(
          { width: window.innerWidth, height: window.innerHeight },
          MAP_PAGE_CHROME,
        ),
      )
    : null;
  const pinAuthoredStage = session.handleAuthoredStageResolved;
  const paneStageW = paneStage?.width;
  const paneStageH = paneStage?.height;
  useEffect(() => {
    if (paneStageW && paneStageH)
      pinAuthoredStage({ width: paneStageW, height: paneStageH });
  }, [paneStageW, paneStageH, pinAuthoredStage]);

  // The tier follows the pane's real size - a split, a drag of the divider, a window resize.
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect)
        setBodySize({
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const tier: MapPaneTier = mapPaneTier(bodySize);
  const full = tier === "full";

  // Shrinking to compact drops the tools that tier does not show, so nothing stays armed
  // invisibly (a brush stroke the DM cannot see the button for).
  useEffect(() => {
    if (tier === "compact") {
      setActiveTool("select");
      setSelectedShapeId(null);
    }
  }, [tier, setActiveTool, setSelectedShapeId]);

  const initiative = activeFloor?.initiative;
  const combatActive = initiative?.status === "active";
  const encounters = getEncountersForCampaign(
    encountersByCampaignId,
    campaignId,
  );

  /** Opens a creature in the Play Items pane's Stats sub-window - the first Items pane, else one
   * made from an empty or non-session slot. Never this pane (the map must not turn itself into an
   * Items window) and never the session note the whole screen is anchored to; with neither on
   * offer it says so instead. */
  const openCreatureInItems = (creature: Creature) => {
    const layout = usePlayLayoutStore.getState();
    const state = getPlayLayoutState(layout.byCampaignId, campaignId);
    const assignment = state.windowAssignment[state.layoutId] ?? {};
    const hidden = state.dismissedPanes[state.layoutId] ?? {};
    const candidates = getLayoutSlots(state, state.layoutId).filter((s) => s !== slot && !hidden[s] && assignment[s] !== 'session');
    if (candidates.length === 0) {
      setNotice(`Open an Items pane (split this one) to see ${creature.name}'s stat block beside the map.`);
      return;
    }
    const target = layout.ensurePaneOfKind(campaignId, state.layoutId, candidates, 'items');
    usePlayItemsStore.getState().focusItemInTab(campaignId, target, 'stats', compositeId('creature', creature.id));
  };

  const handleTokenStatsRequest = async (token: PlacedToken) => {
    const creature = await session.resolveTokenCreature(token);
    if (creature) openCreatureInItems(creature);
    else setNotice(`${token.name} has no stat block.`);
  };

  const zoomBy = (factor: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const oldScale = stage.scaleX();
    const newScale = Math.min(
      MAX_SCALE,
      Math.max(MIN_SCALE, oldScale * factor),
    );
    const center = { x: stage.width() / 2, y: stage.height() / 2 };
    const pointTo = {
      x: (center.x - stage.x()) / oldScale,
      y: (center.y - stage.y()) / oldScale,
    };
    stage.scale({ x: newScale, y: newScale });
    stage.position({
      x: center.x - pointTo.x * newScale,
      y: center.y - pointTo.y * newScale,
    });
    stage.batchDraw();
  };

  const openPlayerView = () => {
    window.open(
      playerViewPath(worldId, campaignId, map.id, activeFloor?.id),
      `worldwatcher-player-${map.id}`,
      "popup,width=1280,height=800",
    );
  };

  /** The middle of the pane in viewport px - the anchor for the keyboard-opened HP box. */
  const paneCentre = () => {
    const rect = bodyRef.current?.getBoundingClientRect();
    return rect
      ? {
          top: Math.round(rect.top + rect.height * 0.3),
          left: Math.round(rect.left + rect.width / 2),
        }
      : { top: 200, left: 400 };
  };

  /** Opens the HP box. The pane body gives focus up first: MUI's focus trap restores focus to
   * whatever held it before opening, and StrictMode's effect replay in dev does that restore
   * straight after the input autofocuses - which left the typed digits going nowhere. */
  const openQuickHp = (targetIds: string[], initialValue: string) => {
    if (bodyRef.current && bodyRef.current.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    setQuickHp({ targetIds, initialValue });
  };

  const selectRelative = (direction: 1 | -1) => {
    const order = tokenCycleOrder(
      activeFloor?.placedTokens ?? [],
      initiative?.entries ?? [],
    );
    const next = stepInOrder(
      order,
      selectedTokenIds[0],
      direction,
      session.currentTurnTokenId,
    );
    if (next) session.setSelectedTokenIds([next]);
  };

  const runAction = (action: MapPaneAction) => {
    switch (action) {
      case "quickAddCombatant":
        setQuickAddOpen(true);
        break;
      case "nextTurn":
        if (combatActive) session.handleNextTurn();
        break;
      case "previousTurn":
        if (combatActive) session.handlePreviousTurn();
        break;
      case "startEncounter":
        if (!combatActive) session.handleStartEncounter();
        break;
      case "selectNext":
        selectRelative(1);
        break;
      case "selectPrevious":
        selectRelative(-1);
        break;
      case "launchPlayerView":
        openPlayerView();
        break;
      case "aoeCircle":
        session.toggleTool("aoe-circle");
        break;
      case "aoeCone":
        session.toggleTool("aoe-cone");
        break;
      case "aoeSquare":
        session.toggleTool("aoe-square");
        break;
      case "aoeLine":
        session.toggleTool("aoe-line");
        break;
      case "fogRevealBrush":
        if (!session.fogEnabled) session.handleToggleFog();
        session.toggleTool("fog-reveal");
        break;
    }
  };

  // Map hotkeys, scoped to this pane: they fire only while the pointer is over it or focus is in
  // it, never while typing or inside a dialog, and every key the pane takes is preventDefault'ed
  // so Play's own listeners (D -> dice menu, which honours that claim) cannot also act on it.
  // Enter and Ctrl+. are never taken here - they stay Play's (chat composer, quick note).
  const keyRef = useRef<{ handle: (e: KeyboardEvent) => boolean }>({
    handle: () => false,
  });
  keyRef.current.handle = (e: KeyboardEvent) => {
    if (tokenMenu || quickHp || quickAddOpen || initiativeAnchor) return false;
    const ctrlOrCmd = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") {
      if (
        activeTool === "select" &&
        !selectedShapeId &&
        selectedTokenIds.length === 0
      )
        return false;
      setActiveTool("select");
      setSelectedShapeId(null);
      session.handleClearSelection();
      return true;
    }
    if (ctrlOrCmd && !e.altKey && e.key.toLowerCase() === "z") {
      session.handleUndo();
      return true;
    }
    if (ctrlOrCmd && !e.altKey && e.key.toLowerCase() === "y") {
      session.handleRedo();
      return true;
    }
    const action = mapPaneActionForCombo(
      comboFromKeyboardEvent(e),
      tier,
      comboOf,
    );
    if (action) {
      runAction(action);
      return true;
    }
    // Select a token and type: the first digit / "-" / "+" opens the HP box with it already in.
    if (!ctrlOrCmd && !e.altKey && /^[0-9+-]$/.test(e.key)) {
      const ids = session.getActionTargetIds();
      if (ids.length === 0) return false;
      openQuickHp(ids, e.key);
      return true;
    }
    return false;
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const body = bodyRef.current;
      const focused = !!body && body.contains(document.activeElement);
      if (!hoveredRef.current && !focused) return;
      if (isTypingTarget(e.target) || isInsideOverlay(e.target)) return;
      if (keyRef.current.handle(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const selectedShape = selectedShapeId
    ? (activeFloor?.shapes.find((s) => s.id === selectedShapeId) ?? null)
    : null;
  const shapeTargets =
    selectedShape && isTargetableShape(selectedShape)
      ? tokensInsideShape(selectedShape, activeFloor?.placedTokens ?? [])
      : [];
  const floors = map.floors;

  const header = (
    <PaneHeader
      slot={slot}
      leading={kindSwitcher}
      {...closeProps}
      center={
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 0.5,
            minWidth: 0,
            flex: 1,
          }}
        >
          <Button
            size="small"
            color="inherit"
            endIcon={<ArrowDropDownIcon fontSize="small" />}
            onClick={(e) => setMapMenu(e.currentTarget)}
            aria-label="Pick a map"
            sx={{
              minWidth: 0,
              textTransform: "none",
              fontWeight: 600,
              "& .MuiButton-endIcon": { ml: 0.25 },
            }}
          >
            <Box
              component="span"
              sx={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {map.name}
            </Box>
          </Button>
          {floors.length > 1 && activeFloor && (
            <Button
              size="small"
              color="inherit"
              startIcon={<LayersIcon fontSize="small" />}
              endIcon={<ArrowDropDownIcon fontSize="small" />}
              onClick={(e) => setFloorMenu(e.currentTarget)}
              aria-label="Switch floor"
              sx={{
                minWidth: 0,
                textTransform: "none",
                flexShrink: 1,
                "& .MuiButton-endIcon": { ml: 0.25 },
              }}
            >
              <Box
                component="span"
                sx={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {activeFloor.name}
              </Box>
            </Button>
          )}
        </Box>
      }
      actions={
        <>
          {!full && (
            <Tooltip title="Initiative - type rolls, End or Cancel encounter">
              <IconButton
                size="small"
                aria-label="Open initiative"
                onClick={(e) => setInitiativeAnchor(e.currentTarget)}
              >
                <FormatListNumberedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip
            title={`Quick add a creature at the centre (${formatCombo(comboOf("quickAddCombatant"))}) - or drag one in from an Items pane`}
          >
            <IconButton
              size="small"
              aria-label="Quick add a creature"
              onClick={() => setQuickAddOpen(true)}
            >
              <PersonAddAlt1Icon fontSize="small" />
            </IconButton>
          </Tooltip>
          {!full && combatActive && (
            <Tooltip title={`Next turn (${formatCombo(comboOf("nextTurn"))})`}>
              <IconButton
                size="small"
                aria-label="Next turn"
                onClick={session.handleNextTurn}
              >
                <SkipNextIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip
            title={`Player view (${formatCombo(comboOf("launchPlayerView"))})`}
          >
            <IconButton
              size="small"
              aria-label="Open the player view"
              onClick={openPlayerView}
            >
              <GroupsIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Open the full map page (walls, grid, token library, everything)">
            <IconButton
              size="small"
              aria-label="Open the full map"
              onClick={() => navigate(mapPath(worldId, campaignId, map.id))}
            >
              <OpenInNewIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </>
      }
    />
  );

  return (
    <Paper
      variant="outlined"
      sx={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        borderRadius: 1.5,
        overflow: "hidden",
      }}
    >
      {header}

      <Box
        ref={areaRef}
        sx={{
          flexGrow: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {full && initiative && (
          <MapPaneInitiativeStrip
            initiative={initiative}
            tokens={mapTokens}
            encounters={encounters}
            onPrevious={session.handlePreviousTurn}
            onNext={session.handleNextTurn}
            onStart={session.handleStartEncounter}
            onRunEncounter={(id) => void session.handleRunEncounter(id)}
            onShowToken={(t) => void handleTokenStatsRequest(t)}
            onOpenInitiative={setInitiativeAnchor}
            nextLabel={formatCombo(comboOf("nextTurn"))}
            previousLabel={formatCombo(comboOf("previousTurn"))}
          />
        )}

        <Box
          ref={bodyRef}
          tabIndex={-1}
          data-testid="map-pane-body"
          data-tier={tier}
          onPointerEnter={() => {
            hoveredRef.current = true;
          }}
          onPointerLeave={() => {
            hoveredRef.current = false;
          }}
          // Clicking the map takes focus out of the chat composer, so the keys typed next are map
          // keys - the same as clicking any other surface.
          onPointerDown={(e) => {
            if (e.target instanceof HTMLCanvasElement)
              bodyRef.current?.focus({ preventScroll: true });
          }}
          sx={{
            position: "relative",
            flexGrow: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            outline: "none",
            bgcolor: "background.default",
          }}
        >
          {activeFloor && (
            <MapCanvas
              stageRef={stageRef}
              viewCenterRef={viewCenterRef}
              backgroundImageSrc={activeFloor.imageSrc}
              tokens={mapTokens}
              onTokenMove={session.handleTokenMove}
              onTokenContextMenu={(token, clientX, clientY) =>
                setTokenMenu({ tokenId: token.id, top: clientY, left: clientX })
              }
              onTokenStatsRequest={(t) => void handleTokenStatsRequest(t)}
              onTokenSelect={session.handleTokenSelect}
              selectedTokenIds={selectedTokenIds}
              onClearSelection={session.handleClearSelection}
              gridEnabled={map.gridEnabled}
              gridSize={map.gridSize}
              gridColor={map.gridColor}
              gridThickness={map.gridThickness}
              gridType={map.gridType}
              shapes={activeFloor.shapes}
              activeTool={activeTool}
              shapeColor={DEFAULT_SHAPE_COLOR}
              markerWidth={DEFAULT_MARKER_WIDTH}
              onShapeComplete={session.handleShapeComplete}
              onEraseShape={session.handleEraseShape}
              selectedShapeId={full ? selectedShapeId : null}
              onSelectShape={full ? setSelectedShapeId : undefined}
              onShapeChange={full ? session.handleShapeChange : undefined}
              snapShapes={map.gridEnabled}
              onDropToken={noopDrop}
              onDropFavoriteCreature={(creatureId, point) =>
                void session.placeCreatureById(creatureId, point)
              }
              flippedHorizontal={activeFloor.flippedHorizontal}
              flippedVertical={activeFloor.flippedVertical}
              rotation={activeFloor.rotation}
              fitResetEpoch={fitResetEpoch}
              fog={activeFloor.fog}
              walls={activeFloor.walls ?? NO_WALLS}
              doors={activeFloor.doors ?? NO_WALLS}
              visionPolygons={session.displayedVisionPolygons}
              showWalls={false}
              playerPreview={false}
              lighting={activeFloor.lighting}
              lightingEnabled={lightingEnabled}
              fogBrushRadius={FOG_BRUSH_RADIUS}
              onFogPaint={session.handleFogPaint}
              onWallComplete={noopPoints}
              onEraseWall={noopId}
              onDoorComplete={noopPoints}
              onToggleDoor={noopId}
              onEraseDoor={noopId}
              onFitChange={session.handleFitChange}
              authoredStage={activeFloor.authoredStage ?? paneStage ?? undefined}
              onAuthoredStageResolved={session.handleAuthoredStageResolved}
              onCanvasContextMenu={noopContext}
            />
          )}

          {/* View controls - every tier. */}
          <Box
            sx={{
              position: "absolute",
              right: su(8),
              bottom: su(8),
              display: "flex",
              flexDirection: "column",
              bgcolor: "background.paper",
              borderRadius: 1,
              boxShadow: 2,
            }}
          >
            <Tooltip title="Zoom in" placement="left">
              <IconButton
                size="small"
                aria-label="Zoom in"
                onClick={() => zoomBy(ZOOM_STEP)}
              >
                <ZoomInIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Zoom out" placement="left">
              <IconButton
                size="small"
                aria-label="Zoom out"
                onClick={() => zoomBy(1 / ZOOM_STEP)}
              >
                <ZoomOutIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Fit the map to this pane" placement="left">
              <IconButton
                size="small"
                aria-label="Fit the map to this pane"
                onClick={() => setFitResetEpoch((n) => n + 1)}
              >
                <FitScreenIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>

          {/* Templates and the fog brush - full tier only. */}
          {full && (
            <Box
              sx={{
                position: "absolute",
                left: su(8),
                bottom: su(8),
                bgcolor: "background.paper",
                borderRadius: 1,
                boxShadow: 2,
              }}
            >
              <ToggleButtonGroup
                orientation="vertical"
                size="small"
                exclusive
                value={activeTool}
                onChange={(_e, value: MapToolMode | null) => {
                  if (!value) return;
                  if (value === "fog-reveal" && !session.fogEnabled)
                    session.handleToggleFog();
                  setActiveTool(value);
                }}
                aria-label="Map tool"
              >
                {PANE_TOOLS.map((t) => (
                  <ToggleButton
                    key={t.tool}
                    value={t.tool}
                    aria-label={t.label}
                    sx={{ p: 0.5 }}
                  >
                    <Tooltip
                      title={
                        t.action
                          ? `${t.label} (${formatCombo(comboOf(t.action))})`
                          : t.label
                      }
                      placement="right"
                    >
                      <Box component="span" sx={{ display: "flex" }}>
                        {t.icon}
                      </Box>
                    </Tooltip>
                  </ToggleButton>
                ))}
                {session.fogEnabled && (
                  <ToggleButton
                    value="fog-hide"
                    aria-label="Hide fog brush"
                    sx={{ p: 0.5 }}
                  >
                    <Tooltip title="Hide fog brush" placement="right">
                      <Box component="span" sx={{ display: "flex" }}>
                        <FormatColorResetIcon fontSize="small" />
                      </Box>
                    </Tooltip>
                  </ToggleButton>
                )}
              </ToggleButtonGroup>
            </Box>
          )}

          {full &&
            selectedShape &&
            activeTool === "select" &&
            isTargetableShape(selectedShape) && (
              <Box
                sx={{
                  position: "absolute",
                  bottom: su(12),
                  left: su(56),
                  right: su(56),
                  display: "flex",
                  justifyContent: "center",
                  pointerEvents: "none",
                }}
              >
                <AoeTargetBar
                  sizeLabel={shapeSizeFeet(selectedShape, map.gridSize)}
                  targets={shapeTargets.map((t) => ({
                    id: t.id,
                    name: t.name,
                  }))}
                  onApply={(req) => void session.handleApplyAoe(req)}
                  onDelete={() => session.handleEraseShape(selectedShape.id)}
                  onDeselect={() => setSelectedShapeId(null)}
                />
              </Box>
            )}
        </Box>
      </Box>

      <Menu
        anchorEl={mapMenu}
        open={!!mapMenu}
        onClose={() => setMapMenu(null)}
        slotProps={{ paper: { sx: { maxHeight: su(480) } } }}
      >
        {maps.map((m) => (
          <MenuItem
            key={m.id}
            selected={m.id === map.id}
            onClick={() => {
              setMapMenu(null);
              if (m.id !== map.id) onPickMap(m.id);
            }}
          >
            <ListItemText
              primary={m.name}
              secondary={
                m.floors.length > 1 ? `${m.floors.length} floors` : undefined
              }
            />
          </MenuItem>
        ))}
        <Divider />
        <MenuItem
          onClick={() => {
            setMapMenu(null);
            onBrowseMaps();
          }}
        >
          <ListItemText primary="Browse maps…" />
        </MenuItem>
      </Menu>

      <Menu
        anchorEl={floorMenu}
        open={!!floorMenu}
        onClose={() => setFloorMenu(null)}
      >
        {floors.map((f) => (
          <MenuItem
            key={f.id}
            selected={f.id === activeFloor?.id}
            onClick={() => {
              setFloorMenu(null);
              session.switchFloor(f.id);
            }}
          >
            {f.name}
          </MenuItem>
        ))}
      </Menu>

      <TokenQuickMenu
        token={
          tokenMenu
            ? (mapTokens.find((t) => t.id === tokenMenu.tokenId) ?? null)
            : null
        }
        anchorPosition={
          tokenMenu ? { top: tokenMenu.top, left: tokenMenu.left } : null
        }
        onClose={() => setTokenMenu(null)}
        onToggleEffect={session.handleToggleTokenEffect}
        onToggleConcentrating={session.handleToggleConcentrating}
        onDamage={(tokenId) => {
          setTokenMenu(null);
          setQuickHp({ targetIds: [tokenId], initialValue: "-" });
        }}
        onOpenStats={(t) => void handleTokenStatsRequest(t)}
        onEditInSidebar={() => navigate(mapPath(worldId, campaignId, map.id))}
      />

      {quickHp && (
        <QuickHpPopover
          anchorPosition={paneCentre()}
          targetLabel={
            quickHp.targetIds.length === 1
              ? (activeFloor?.placedTokens.find(
                  (t) => t.id === quickHp.targetIds[0],
                )?.name ?? "Token")
              : `${quickHp.targetIds.length} combatants`
          }
          initialValue={quickHp.initialValue}
          onSubmit={(result) =>
            session.handleQuickHpSubmit(quickHp.targetIds, result)
          }
          onClose={() => setQuickHp(null)}
        />
      )}

      {quickAddOpen && (
        <QuickAddCreaturePopover
          campaignId={campaignId}
          anchorPosition={paneCentre()}
          campaignCreatures={getCreaturesForCampaign(
            creaturesByCampaignId,
            campaignId,
          )}
          onPick={session.placeCreatureAtViewCentre}
          onClose={() => setQuickAddOpen(false)}
        />
      )}

      {/* The map page's own initiative panel (PM3) - typed d20s, locks, Roll / Cancel roll, End
          and Cancel encounter - rather than a second, thinner copy of it. */}
      <Popover
        open={!!initiativeAnchor && !!activeFloor}
        anchorEl={initiativeAnchor}
        onClose={() => setInitiativeAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          paper: {
            sx: {
              width: su(380),
              height: `min(70vh, ${su(640)}px)`,
              display: "flex",
              flexDirection: "column",
            },
          },
        }}
      >
        {activeFloor && (
          <InitiativePanel
            placedTokens={mapTokens}
            initiative={activeFloor.initiative}
            onRollInitiative={session.handleRollInitiative}
            onCancelRoll={session.handleCancelRoll}
            onUpdateBaseRoll={session.handleUpdateBaseRoll}
            onToggleEntryLock={session.handleToggleEntryLock}
            onStartEncounter={session.handleStartEncounter}
            onNextTurn={session.handleNextTurn}
            onPreviousTurn={session.handlePreviousTurn}
            onEndEncounter={session.handleEndEncounter}
            onCancelEncounter={
              activeFloor.encounterSnapshot ? session.handleCancelEncounter : null
            }
            onUpdateToken={session.handleUpdateFloorToken}
            selectedTokenIds={selectedTokenIds}
            onTokenSelect={session.handleTokenSelect}
            onTokenStatsRequest={(t) => void handleTokenStatsRequest(t)}
            onEditToken={() => navigate(mapPath(worldId, campaignId, map.id))}
            shortcutOverrides={shortcutOverrides}
          />
        )}
      </Popover>

      <Snackbar
        open={!!session.combatToast}
        autoHideDuration={9000}
        onClose={() => session.setCombatToast(null)}
      >
        <Alert
          severity="info"
          onClose={() => session.setCombatToast(null)}
          sx={{ width: "100%" }}
        >
          {session.combatToast}
        </Alert>
      </Snackbar>
      <Snackbar
        open={!!notice}
        autoHideDuration={4000}
        onClose={() => setNotice(null)}
      >
        <Alert
          severity="warning"
          onClose={() => setNotice(null)}
          sx={{ width: "100%" }}
        >
          {notice}
        </Alert>
      </Snackbar>
    </Paper>
  );
}
