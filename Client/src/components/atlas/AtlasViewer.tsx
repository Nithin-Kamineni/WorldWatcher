/** The light, read-only Atlas viewer (ED8, Plan/03 §9): one atlas map's published render streamed
 * from its 512² WebP pyramid (the play map's own BackgroundLayer), with pins, pin-group toggles,
 * place search, territory hover/click and detail-map outlines.
 *
 * LIGHT ON PURPOSE - this module is its own lazy chunk and must never pull in the editor: it
 * imports only the pure `editor/core/atlas/*`, `document/pins.ts`, `document/vector.ts` (types)
 * and `vector/polygon.ts` (maths), plus PixiHost / BackgroundLayer, which the play map shares.
 *
 * Plan/10 GLB8: a globe map (`projection: 'equirect'`) gets a Flat | Globe switch; the globe is
 * `render/AtlasGlobe.ts` (the shared globe shader + globeMath only - still no editor bundle). Drag
 * rotates with inertia, the wheel zooms, a double-click centres, Home / 0 resets.
 *
 * Smooth: the camera lives in a ref and goes straight to the Pixi scene (render on demand);
 * React re-renders only when the hovered thing, the data or a toggle changes - never per pan
 * frame. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import HomeIcon from '@mui/icons-material/Home';
import MapIcon from '@mui/icons-material/Map';
import PublicIcon from '@mui/icons-material/Public';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import PublishIcon from '@mui/icons-material/Publish';
import GridOnIcon from '@mui/icons-material/GridOn';
import WbSunnyIcon from '@mui/icons-material/WbSunny';
import WavesIcon from '@mui/icons-material/Waves';
import { getAtlasChildren, getAtlasView, getUnexploredSummary, searchAtlasPlaces } from '../../api/resources/atlas';
import { atlasPath } from '../../routes/paths';
import type { AtlasPlaceHit } from '../../types/atlas';
import { AtlasPlaceSearch } from './AtlasPlaceSearch';
import { AtlasZoomLadder, type LadderRung } from './AtlasZoomLadder';
import { LivingAtlasLayer } from './render/LivingAtlasLayer';
import type { SceneOverlay, SceneStackLayer } from './render/AtlasScene';
import {
  cameraToTopView,
  centreCamera,
  clampToTop,
  evaluateStack,
  flyDurationMs,
  flyPath,
  frameNode,
  ladderRungs,
  maxScale,
  pathUp,
  pickRoot,
  placementOf,
  PREFETCH_AT,
  relative,
  RELEASE_AT,
  rerootView,
  toTop,
  topViewToCamera,
  zoomCameraAt,
  IDENTITY_AFFINE,
  type FlyEnd,
  type SeamCamera,
  type SeamNode,
  type StackEntry,
} from './seamless';
import { prefetchAtlasView } from './atlasPrefetch';
import { PixiHost } from '../../engine/PixiHost';
import type { BackgroundSource } from '../../map/render/background';
import { selectAtlasMapPrefs, useAtlasViewerStore } from '../../store/useAtlasViewerStore';
import type { AtlasProjectCard, AtlasView, UnexploredSummary } from '../../types/atlas';
import { su } from '../../theme/uiScale';
import { DISPLAY_FONT, deskBackground } from '../../theme/editorTokens';
import { collectLinks, pinTitle, territoryColour, type LinkResolver, type ResolvedEntity } from '../../editor/core/atlas/links';
import { isPinPlayerVisible } from '../../editor/core/atlas/visibility';
import { PIN_MARKER_SCREEN_PX, pinGlyph, pinGroupStyle, pinShownAtTier, type PinItem, type PinLink } from '../../editor/core/document/pins';
import { chaikin, pointInPolygon, smoothRounds } from '../../editor/core/vector/polygon';
import { globeZoomForFlat, imageToLonLat, tangentCamera } from '../../editor/core/globe/globeMath';
import { AtlasScene, type AtlasSceneData, type SceneHover, type ScenePin, type SceneTerritory } from './render/AtlasScene';
import type { AtlasTravelOverlay } from './render/TravelLayer';
import { AtlasLegend, type LegendGroup } from './AtlasLegend';
import { PinPreviewCard } from './PinPreviewCard';
import { entityHref, prepareOpen } from './openEntity';
import { loadBackground, takeAtlasView, takeBackground } from './atlasPrefetch';
import { AtlasStatusBanner } from './AtlasStatusBanner';
import { useAtlasLive } from './useAtlasLive';
import { boundsOfPoints, detailOutlines, distToOutline, fitView, hiddenBannerText, type DetailOutline } from './viewerMath';

declare global {
  interface Window {
    /** Dev/e2e handle on the Atlas viewer (perf harness, flows). */
    __wwAtlas?: {
      scene: AtlasScene;
      host: PixiHost;
      hoverAt: (x: number, y: number) => HoverTarget | null;
      view: () => AtlasView | null;
      /** Which side the shown read is for: 'gm' / 'player', or null while none (Plan/10 GLB-S3:
       * a preview toggle refetches in place, so tests wait for the side to flip). */
      viewSide: () => 'gm' | 'player' | null;
      /** Plan 12 S9: the seamless stack - the camera's root map, the maps known, the ladder. */
      seamless: () => { rootId: string; focusId: string; nodes: string[]; ladder: LadderRung[]; camera: SeamCamera };
      /** Plan 12 S9: fly to a search hit (what picking it in the search does). */
      flyToPlace: (hit: AtlasPlaceHit) => Promise<boolean>;
      /** Plan 12 S9: fly to frame a known map of the stack (what a ladder rung does). */
      flyToMap: (id: string) => boolean;
    };
  }
}

export interface AtlasViewerProps {
  worldId: string;
  projectId: string;
  /** Preview as players: the player render + THE player filter (server-side). */
  player?: boolean;
  /** ONE resolver per page (`createLinkResolver`), created with the same `player` flag. */
  resolver: LinkResolver;
  /** Navigate somewhere in the app (an entity's page, another atlas map). */
  onNavigate: (href: string) => void;
  /** Extra buttons in the viewer's top-right toolbar (Set as hero, Edit, the player toggle). */
  toolbar?: ReactNode;
  /** Shown in the "not published" state (e.g. an "Open in editor" button). */
  editHref?: string;
  /** Fires when the light read lands (the page shows the name, the parent...). */
  onLoaded?: (view: AtlasView) => void;
  /** Rounded frame (the hero on the Atlas page) or flush (a full-height map page). */
  framed?: boolean;
  /** Plan/10 GLB8: show a globe map on the globe (`?view=globe`). Ignored on a flat map. */
  globe?: boolean;
  /** The Flat | Globe switch was used (the page keeps it in the URL). */
  onGlobeChange?: (on: boolean) => void;
  /** UI7 (W25): the page's header, overlaid top-left as glass; the map key sits under it. */
  header?: ReactNode;
  /** UI7 (W26, D14): Present - every bit of chrome hidden except zoom and the map key. */
  presenting?: boolean;
  /** Plan 12 S9: a place to fly to once the map is up (`?at=x,y` - a search hit on another map). */
  initialAt?: { x: number; y: number } | null;
  /** Plan 12 S10: the party token, trail and route, drawn while `travel.projectId` is the root. */
  travel?: AtlasTravelOverlay | null;
  /** Plan 12 S10: a click (not a drag) on the map, in the root map's px. Return true when it was
   * used (placing the party, a route point), so pins / outlines don't also react. */
  onMapClick?: (pt: AtlasMapPoint) => boolean;
  /** Plan 12 S10: a double-click on the map (finishes a route); true = used. */
  onMapDoubleClick?: (pt: AtlasMapPoint) => boolean;
  /** Plan 12 S10: the cursor over the map while a page mode owns clicks ('crosshair'). */
  mapCursor?: string | null;
  /** Plan 12 S10: the map the camera is rooted in changed (seamless zoom into a detail map). */
  onRootChange?: (projectId: string) => void;
}

/** A point on the map the viewer shows: px of `projectId` (the camera's root map; on the globe,
 * the page's map) and how many of those px one screen px is (a click tolerance). */
export interface AtlasMapPoint {
  x: number;
  y: number;
  projectId: string;
  pxPerScreenPx: number;
}

export type HoverTarget =
  | { kind: 'pin'; id: string }
  | { kind: 'territory'; id: string }
  | { kind: 'outline'; id: string };

const DRAG_SLOP = 4;
/** WebGL2 only - the globe (render/AtlasGlobe.ts) ships just the GLSL program. */
const ATLAS_RENDERER = 'webgl' as const;
const WHEEL_STEP = 1.0018; // per wheel delta px: ~1.2x per notch, smooth on trackpads
/** Plan 12 S9: the globe hands over to the flat map when a zoom in would pass this share of the
 * globe's deepest zoom (where it cannot go further anyway), and the flat map hands back when it is
 * zoomed out below that picture's scale / HANDBACK (hysteresis, so a resting zoom never flips). */
const HANDOVER_AT = 0.9;
const HANDBACK = 1.6;
const NO_CARDS: AtlasProjectCard[] = [];

export default function AtlasViewer({ worldId, projectId, player = false, resolver, onNavigate, toolbar, editHref, onLoaded, framed = true, globe: globeProp, onGlobeChange, header, presenting = false, initialAt = null, travel = null, onMapClick, onMapDoubleClick, mapCursor = null, onRootChange }: AtlasViewerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<AtlasScene | null>(null);
  /** Plan 12 S9: the camera, in the px of the ROOT map (`rootIdRef`) - see seamless.ts. */
  const viewRef = useRef<SeamCamera>({ scale: 1, aspect: 1, x: 0, y: 0 });
  const rootIdRef = useRef(projectId);
  const viewportRef = useRef({ width: 1, height: 1 });
  const userMovedRef = useRef(false);
  const animRef = useRef(0);
  /** Where a running camera animation is heading (TOP px): repeated +/- presses compound from it. */
  const animTargetRef = useRef<FlyEnd | null>(null);

  /** The page's map: its render is the plate, the globe and the stack's top. */
  const [homeView, setView] = useState<AtlasView | null>(null);
  /** Which side (`player`) the shown `view` was read for. Right after a preview toggle the old
   * read stays up (camera and picture keep their place) but draws no pins / territories. */
  const [viewPlayer, setViewPlayer] = useState(player);
  /** Plan 12 S9: the map the camera is rooted in - its pins, territories and outlines show. */
  const [focusId, setFocusId] = useState(projectId);
  const [focusView, setFocusView] = useState<AtlasView | null>(null);
  /** Detail maps per map (the tree), loaded as maps come into play. */
  const [childCards, setChildCards] = useState<Record<string, AtlasProjectCard[]>>({});
  const view = focusId !== projectId && focusView?.id === focusId ? focusView : homeView;
  const children = childCards[view?.id ?? projectId] ?? NO_CARDS;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [background, setBackground] = useState<BackgroundSource | null>(null);
  const [bgState, setBgState] = useState<'none' | 'loading' | 'ready' | 'unpublished'>('loading');
  const [resolverVersion, setResolverVersion] = useState(resolver.version);
  const [hover, setHover] = useState<HoverTarget | null>(null);
  const [cardPos, setCardPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const prefs = useAtlasViewerStore(selectAtlasMapPrefs(projectId));
  const toggleGroup = useAtlasViewerStore((s) => s.toggleGroup);
  const setShowTerritories = useAtlasViewerStore((s) => s.setShowTerritories);
  const legendOpen = useAtlasViewerStore((s) => s.legendOpen);
  const setLegendOpen = useAtlasViewerStore((s) => s.setLegendOpen);

  // ---- data: the light read + children; reset the camera for a new map. Plan/10 GLB-S3: toggling
  // "Preview as players" refetches IN PLACE (the page no longer remounts the viewer for it), so
  // the flat camera, the globe camera and the Flat | Globe mode all stay where they were; the old
  // picture stays up until the other render has loaded.
  const loadedProjectRef = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const sameMap = loadedProjectRef.current === projectId;
    loadedProjectRef.current = projectId;
    if (!sameMap) {
      setView(null);
      userMovedRef.current = false;
    }
    // Plan 12 S9: the tree is per side (players never see a blacked-out detail map), so a preview
    // toggle starts it again from the top.
    resetTree();
    setLoadError(null);
    setHover(null);
    setCardPos(null);
    sceneRef.current?.setHover({ pinId: null, territoryId: null, outlineId: null });
    takeAtlasView(projectId, player)
      .then((v) => {
        if (cancelled) return;
        setView(v);
        setViewPlayer(player);
        onLoaded?.(v);
      })
      .catch((e: unknown) => !cancelled && setLoadError(e instanceof Error ? e.message : 'Could not load this map'));
    return () => {
      cancelled = true;
    };
    // onLoaded is a callback prop; a new identity must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, player]);

  // Phase 8 live updates (useAtlasLive): an editor save or a publish refetches the light view IN
  // PLACE - camera, hover and the picture stay; a publish swaps the pyramid once the new one has
  // loaded (the background effect below keys on the asset id, not the view).
  const liveKey = useRef('');
  liveKey.current = `${projectId}:${player}`;
  useAtlasLive(projectId, () => {
    const key = liveKey.current;
    getAtlasView(projectId, { player })
      .then((v) => {
        if (liveKey.current !== key) return;
        setView(v);
        setViewPlayer(player);
        onLoaded?.(v);
      })
      .catch(() => undefined);
  });

  const viewStale = !!homeView && viewPlayer !== player;
  // undefined = keep whatever is up (the other side's read is on its way).
  const assetId = homeView && !viewStale ? (player ? homeView.playerAssetId : homeView.renderedAssetId) : undefined;
  const hasView = !!homeView;
  useEffect(() => {
    if (!hasView || assetId === undefined) return;
    if (!assetId) {
      setBackground(null);
      setBgState('unpublished');
      return;
    }
    let cancelled = false;
    // A swap after a publish keeps the old picture up (no spinner) until the new one is in.
    setBgState((s) => (s === 'ready' ? s : 'loading'));
    takeBackground(assetId)
      .then((src) => {
        if (cancelled) return;
        setBackground(src);
        setBgState(src ? 'ready' : 'unpublished');
      })
      .catch(() => !cancelled && setBgState('unpublished'));
    return () => {
      cancelled = true;
    };
  }, [hasView, assetId]);

  // ---- Plan/10 GLB2: the Unexplored mask (player view only): outlines and names under the
  // blackout are masked out by the scene. The blackout itself is in the player render.
  const maskUrl = player && !viewStale ? (view?.unexploredMaskUrl ?? null) : null;
  const [unexploredMask, setUnexploredMask] = useState<ImageBitmap | null>(null);
  useEffect(() => {
    if (!maskUrl) {
      setUnexploredMask(null);
      return;
    }
    let cancelled = false;
    fetch(maskUrl)
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) : null))
      .then((bmp) => !cancelled && setUnexploredMask(bmp))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [maskUrl]);

  // ---- Plan/10 GLB-S3: what the blackout hides from players, counted by THE player filter on the
  // server (GM summary) - the legend's hint and the player preview's banner. Refetched per
  // revision (a save or a reveal changes it); never derived from the pins this client holds.
  const hasBlackout = (homeView?.unexplored?.fraction ?? 0) > 0;
  const viewRevision = homeView?.revision ?? -1;
  const [summary, setSummary] = useState<UnexploredSummary | null>(null);
  useEffect(() => {
    if (!hasBlackout) {
      setSummary(null);
      return;
    }
    let cancelled = false;
    getUnexploredSummary(projectId)
      .then((s) => !cancelled && setSummary(s))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, hasBlackout, viewRevision]);
  const hiddenText = player && summary ? hiddenBannerText(summary.hidden) : null;

  // ---- links: one shared resolver, renderers key on its version
  useEffect(() => resolver.subscribe(() => setResolverVersion(resolver.version)), [resolver]);
  useEffect(() => {
    if (!view) return;
    const links: PinLink[] = collectLinks({ pins: view.pins, regions: view.regions });
    for (const c of children) links.push({ type: 'project', id: c.id });
    resolver.request(links);
  }, [view, children, resolver]);

  // ---- derived: groups, pins, territories, outlines
  const layerById = useMemo(() => new Map((view?.layers ?? []).map((l) => [l.id, l])), [view]);
  const groups: LegendGroup[] = useMemo(() => {
    if (!view) return [];
    const counts = new Map<string, number>();
    for (const p of view.pins) counts.set(p.layer, (counts.get(p.layer) ?? 0) + 1);
    // A group switched off in the editor (layer.visible false) is off here too.
    return view.layers
      .filter((l) => l.kind === 'pins' && l.visible !== false)
      .map((l) => {
        const st = pinGroupStyle(l);
        return { id: l.id, name: l.name, colour: st.colour, glyph: st.glyph, gmOnly: !!l.gmOnly, count: counts.get(l.id) ?? 0, hidden: prefs.hiddenGroups.includes(l.id) };
      });
  }, [view, prefs.hiddenGroups]);

  const visiblePins: PinItem[] = useMemo(() => {
    if (!view) return [];
    const hidden = new Set(prefs.hiddenGroups);
    // The server already filtered a player read; the client filter is belt and braces.
    // Plan 12 S6: a group's `showFromTier` thins finer landmarks here too.
    return view.pins.filter((p) => !hidden.has(p.layer) && layerById.get(p.layer)?.visible !== false && pinShownAtTier(p, layerById.get(p.layer)) && (!player || isPinPlayerVisible(p, layerById.get(p.layer))));
  }, [view, prefs.hiddenGroups, player, layerById]);

  const resolved = useCallback((l: PinLink | undefined): ResolvedEntity | undefined => (l ? resolver.get(l) : undefined), [resolver]);

  const scenePins: ScenePin[] = useMemo(
    () =>
      visiblePins.map((p) => {
        const layer = layerById.get(p.layer);
        const t = pinTitle(p, resolved(p.link));
        return { id: p.id, x: p.x, y: p.y, colour: pinGroupStyle(layer).colour, glyph: pinGlyph(p, layer), state: t.state, label: t.state === 'loading' ? '' : t.text };
      }),
    // resolverVersion: live names landed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visiblePins, layerById, resolverVersion],
  );

  const regionOutlines = useMemo(
    () =>
      (view?.regions ?? [])
        .slice()
        .sort((a, b) => (b.sort ?? 0) - (a.sort ?? 0) || (a.id < b.id ? -1 : 1))
        .map((r) => ({ region: r, outline: chaikin(r.points, smoothRounds(r.smoothing), true) })),
    [view],
  );

  const territories: SceneTerritory[] = useMemo(
    () =>
      prefs.showTerritories
        ? regionOutlines.map(({ region, outline }) => ({
            id: region.id,
            outline,
            colour: territoryColour(region, region.factionId ? resolver.get({ type: 'faction', id: region.factionId }) : undefined),
          }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [regionOutlines, prefs.showTerritories, resolverVersion],
  );

  const outlines: DetailOutline[] = useMemo(
    () =>
      detailOutlines(
        children.map((c) => ({ id: c.id, name: c.name, rect: c.parentRect ?? null })),
        regionOutlines.map(({ region, outline }) => ({ detailProjectId: region.detailProjectId, outline, name: region.name })),
        (id) => resolver.get({ type: 'project', id })?.name ?? undefined,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [children, regionOutlines, resolverVersion],
  );

  /** The page's map's canvas (the stack's top, the globe, the fit). */
  const world = useMemo(() => (homeView ? { width: homeView.canvas.width || homeView.width, height: homeView.canvas.height || homeView.height } : null), [homeView]);
  /** The root map's canvas (its pins' px). */
  const rootWorld = useMemo(() => (view ? { width: view.canvas.width || view.width, height: view.canvas.height || view.height } : null), [view]);
  const sceneData: AtlasSceneData | null = useMemo(
    () =>
      world && rootWorld && view
        ? {
            world: rootWorld,
            homeWorld: world,
            rootId: view.id,
            background: bgState === 'ready' ? background : null,
            renderScale: background ? world.width / background.width : 1,
            pins: bgState === 'ready' && !viewStale ? scenePins : [],
            territories: bgState === 'ready' && !viewStale ? territories : [],
            outlines: bgState === 'ready' && !viewStale ? outlines : [],
            unexplored: unexploredMask,
          }
        : null,
    [world, rootWorld, view, background, bgState, scenePins, territories, outlines, unexploredMask, viewStale],
  );

  // ---- Plan/10 GLB8: flat or globe (only a 2:1 globe map has the switch)
  const isGlobeMap = homeView?.projection === 'equirect';
  const isGlobeMapRef = useRef(false);
  isGlobeMapRef.current = isGlobeMap;
  const [globeLocal, setGlobeLocal] = useState(false);
  const globeOn = isGlobeMap && (globeProp ?? globeLocal);
  const globeOnRef = useRef(false);
  globeOnRef.current = globeOn;
  /** The globe camera was moved by the user (switching back to flat then keeps the spot). */
  const globeMovedRef = useRef(false);
  /** `auto` = the zoom hand-over did it (a click on the switch forgets the hand-over). */
  const setGlobe = useCallback(
    (on: boolean, auto = false) => {
      if (!auto) handedOverRef.current = false;
      setGlobeLocal(on);
      onGlobeChange?.(on);
    },
    // handedOverRef is a ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onGlobeChange],
  );
  const globeCam = () => sceneRef.current?.globe.camera ?? null;
  // Plan/10 GLB-S3: day / night shading and the 15° graticule (persisted, viewer-wide).
  const globeLighting = useAtlasViewerStore((s) => s.globeLighting);
  const globeGraticule = useAtlasViewerStore((s) => s.globeGraticule);
  const setGlobeOptions = useAtlasViewerStore((s) => s.setGlobeOptions);
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.globe.lighting = globeLighting;
    scene.globe.graticule = globeGraticule;
    scene.invalidate();
  }, [globeLighting, globeGraticule]);
  const kick = () => sceneRef.current?.invalidate();

  // ---- Plan 12 S9: the seamless stack. The tree of maps lives in refs (the camera path never
  // touches React); React hears only when the root map, a map's children or the ladder change.
  const nodesRef = useRef(new Map<string, SeamNode>());
  /** Each map's render: the pyramid metadata once loaded ('loading' while in flight). */
  const sourcesRef = useRef(new Map<string, BackgroundSource | null | 'loading'>());
  const assetsRef = useRef(new Map<string, string | null>());
  const childrenAskedRef = useRef(new Map<string, Promise<void>>());
  const lastStackRef = useRef<StackEntry[]>([]);
  const ladderKeyRef = useRef('');
  const [ladder, setLadder] = useState<{ rungs: LadderRung[]; fade: number }>({ rungs: [], fade: 0 });
  const treeGenRef = useRef(0);
  const playerRef = useRef(player);
  playerRef.current = player;
  const homeWorldRef = useRef<{ width: number; height: number } | null>(null);

  function resetTree() {
    treeGenRef.current++;
    nodesRef.current = new Map();
    sourcesRef.current = new Map();
    assetsRef.current = new Map();
    childrenAskedRef.current = new Map();
    lastStackRef.current = [];
    setChildCards({});
    setFocusView(null);
    if (rootIdRef.current !== projectId && nodesRef.current.size === 0) {
      rootIdRef.current = projectId;
      setFocusId(projectId);
      userMovedRef.current = false;
    }
  }

  const evaluateRef = useRef<() => void>(() => {});
  const pixiHostRef = useRef<PixiHost | null>(null);
  const hostGenSetter = useRef<(f: (g: number) => number) => void>(() => {});

  /** A map's detail maps join the tree (once per map and side). */
  const ensureChildren = useCallback((id: string): Promise<void> => {
    const asked = childrenAskedRef.current.get(id);
    if (asked) return asked;
    const gen = treeGenRef.current;
    // Players: detail maps entirely under the blackout are dropped server-side (GLB8).
    const p = getAtlasChildren(id, { player: playerRef.current })
      .then((cards) => {
        if (gen !== treeGenRef.current) return;
        const nodes = nodesRef.current;
        for (const c of cards) {
          const world = { width: c.width, height: c.height };
          const toParent = placementOf(world, c.parentRect, c.parentFrame);
          const asset = playerRef.current ? c.playerAssetId : c.renderedAssetId;
          assetsRef.current.set(c.id, asset ?? null);
          // A detail map without a crop can only be opened, not zoomed into.
          if (!toParent || nodes.has(c.id)) continue;
          nodes.set(c.id, { id: c.id, name: c.name, parentId: id, world, toParent, render: null });
        }
        setChildCards((m) => ({ ...m, [id]: cards }));
        evaluateRef.current();
      })
      .catch(() => {
        childrenAskedRef.current.delete(id);
      });
    childrenAskedRef.current.set(id, p);
    return p;
  }, []);

  /** Start loading a map's render metadata (coarsest tile follows in the scene). */
  const ensureSource = (id: string) => {
    if (sourcesRef.current.has(id)) return;
    const asset = assetsRef.current.get(id);
    if (!asset) return;
    sourcesRef.current.set(id, 'loading');
    const gen = treeGenRef.current;
    loadBackground(asset)
      .then((src) => {
        if (gen !== treeGenRef.current) return;
        sourcesRef.current.set(id, src);
        const n = nodesRef.current.get(id);
        if (n && src) n.render = { width: src.width, height: src.height };
        evaluateRef.current();
      })
      .catch(() => gen === treeGenRef.current && sourcesRef.current.set(id, null));
  };

  /** The camera moved (or the tree grew): place every map, crossfade, prefetch, re-root, ladder. */
  const evaluate = () => {
    const scene = sceneRef.current;
    const nodes = nodesRef.current;
    const vp = viewportRef.current;
    if (!scene || !nodes.has(projectId)) {
      scene?.setView({ ...viewRef.current, rootId: rootIdRef.current });
      return;
    }
    let root = nodes.has(rootIdRef.current) ? rootIdRef.current : projectId;
    let cam = viewRef.current;
    let stack = evaluateStack(nodes, root, cam, vp);
    const next = pickRoot(nodes, stack, root, vp, (id) => scene.layerReady(id));
    if (next !== root) {
      cam = rerootView(cam, relative(nodes, next, root));
      root = next;
      stack = evaluateStack(nodes, root, cam, vp);
      // An animation in flight is in TOP px, so it carries on across the re-root untouched.
    }
    rootIdRef.current = root;
    viewRef.current = cam;
    lastStackRef.current = stack;
    const chain = new Set(pathUp(nodes, root));
    const layers: SceneStackLayer[] = [];
    for (const e of stack) {
      const n = nodes.get(e.id)!;
      const held = sourcesRef.current.get(e.id);
      // Prefetch from a quarter of the fade-in density; let go below an eighth (hysteresis), so
      // only the levels on screen hold tiles.
      const wanted = chain.has(e.id) || (e.onScreen && (e.parentDensity >= PREFETCH_AT || (held !== undefined && e.parentDensity >= RELEASE_AT)));
      if (!wanted) continue;
      if (e.onScreen && (chain.has(e.id) || e.alpha > 0)) void ensureChildren(e.id);
      if (e.alpha > 0 && e.id !== projectId) prefetchAtlasView(e.id, playerRef.current);
      if (e.id !== projectId) ensureSource(e.id);
      const src = e.id === projectId ? (homeSourceRef.current ?? null) : held && held !== 'loading' ? held : null;
      if (!src) continue;
      layers.push({ id: e.id, depth: e.depth, source: src, world: n.world, renderScale: n.world.width / src.width, placement: e.placement, alpha: e.alpha });
    }
    scene.setView({ ...cam, rootId: root });
    scene.setStack(layers);
    if (root !== focusRef.current) {
      focusRef.current = root;
      setFocusId(root);
    }
    const l = ladderRungs(nodes, stack, root, vp);
    const key = `${l.rungs.map((r) => `${r.id}:${r.state}`).join('|')}#${Math.round(l.fade * 10)}`;
    if (key !== ladderKeyRef.current) {
      ladderKeyRef.current = key;
      setLadder({ rungs: l.rungs, fade: Math.round(l.fade * 10) / 10 });
    }
  };
  evaluateRef.current = evaluate;
  const focusRef = useRef(focusId);
  const homeSourceRef = useRef<BackgroundSource | null>(null);

  // ---- camera
  /** Zoom limits in ROOT px: out to half the page map's fit (only while rooted in it - zooming
   * out of a detail map re-roots instead), in to 4 screen px per px of the deepest map on screen. */
  const limits = useCallback(() => {
    const nodes = nodesRef.current;
    const root = rootIdRef.current;
    const top = homeWorldRef.current ?? { width: 1, height: 1 };
    const min = root === projectId ? fitView(top, viewportRef.current).scale * 0.5 : 0;
    const max = nodes.has(root) ? maxScale(nodes, lastStackRef.current, root) : 4;
    return { min, max: Math.max(max, min * 4) };
  }, [projectId]);

  const applyView = useCallback(
    (v: SeamCamera) => {
      const nodes = nodesRef.current;
      viewRef.current = nodes.has(projectId) ? clampToTop(nodes, projectId, rootIdRef.current, v, viewportRef.current) : v;
      evaluateRef.current();
    },
    [projectId],
  );

  /** The camera as a TOP-px view, and back (animations run in top px: re-rooting mid-flight
   * changes nothing for them). */
  const topView = useCallback((): FlyEnd => {
    const nodes = nodesRef.current;
    if (!nodes.has(projectId) || !nodes.has(rootIdRef.current)) {
      const v = viewRef.current;
      const vp = viewportRef.current;
      return { cx: (vp.width / 2 - v.x) / (v.scale * v.aspect), cy: (vp.height / 2 - v.y) / v.scale, scale: v.scale };
    }
    return cameraToTopView(nodes, projectId, rootIdRef.current, viewRef.current, viewportRef.current);
  }, [projectId]);
  const applyTopView = useCallback(
    (t: FlyEnd) => {
      const nodes = nodesRef.current;
      const vp = viewportRef.current;
      if (!nodes.has(projectId) || !nodes.has(rootIdRef.current)) applyView(centreCamera({ x: t.cx, y: t.cy }, t.scale, 1, vp));
      else applyView(topViewToCamera(nodes, projectId, rootIdRef.current, t, vp));
    },
    [projectId, applyView],
  );

  /** Animate to a top-px view: `fly` = van Wijk's zoom-out-and-in path (search, ladder), else an
   * even log-scale ease (buttons, keys). */
  const animateTo = useCallback(
    (target: FlyEnd, ms = 380, fly = false): Promise<void> => {
      cancelAnimationFrame(animRef.current);
      const from = topView();
      animTargetRef.current = target;
      const path = fly ? flyPath(from, target, viewportRef.current.width) : null;
      const dur = path ? flyDurationMs(path.S) : ms;
      const t0 = performance.now();
      return new Promise((resolve) => {
        const step = () => {
          const t = Math.min(1, (performance.now() - t0) / dur);
          const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
          if (path) applyTopView(path.at(e));
          else {
            const scale = Math.exp(Math.log(from.scale) + (Math.log(target.scale) - Math.log(from.scale)) * e);
            // Keep the centre's screen motion even while the scale changes.
            applyTopView({ scale, cx: from.cx + (target.cx - from.cx) * e, cy: from.cy + (target.cy - from.cy) * e });
          }
          if (t < 1) animRef.current = requestAnimationFrame(step);
          else {
            animTargetRef.current = null;
            resolve();
          }
        };
        animRef.current = requestAnimationFrame(step);
      });
    },
    [topView, applyTopView],
  );

  const fit = useCallback(
    (animate: boolean) => {
      const w = homeWorldRef.current;
      if (!w) return;
      const vp = viewportRef.current;
      const f = fitView(w, vp);
      sceneRef.current?.setViewport(vp.width, vp.height, f.scale);
      const target = { cx: w.width / 2, cy: w.height / 2, scale: f.scale };
      if (animate) void animateTo(target);
      else {
        // Straight back to the page's map.
        rootIdRef.current = projectId;
        applyView({ scale: f.scale, aspect: 1, x: f.x, y: f.y });
      }
    },
    [projectId, animateTo, applyView],
  );

  /** Plan 12 S9: hand a deep globe zoom over to the flat map, and back. */
  const handedOverRef = useRef(false);
  /** The flat scale (screen px per map px) that shows what the globe shows at the hand-over zoom. */
  const handoverFlatScale = () => {
    const w = homeWorldRef.current;
    const cam = sceneRef.current?.globe.camera;
    return w && cam ? (cam.baseRadius() * cam.maxZoom() * HANDOVER_AT * Math.PI) / w.height : 0;
  };
  const maybeHandOverToFlat = (gc: { zoom: number; maxZoom: () => number }, nextZoom: number) => {
    const w = homeWorldRef.current;
    const cam = sceneRef.current?.globe.camera;
    if (!w || !cam || nextZoom <= gc.zoom) return;
    if (nextZoom >= gc.maxZoom() * HANDOVER_AT) {
      handedOverRef.current = true;
      setGlobe(false, true);
    }
  };
  const maybeHandBackToGlobe = (nextScale: number) => {
    if (!handedOverRef.current || !isGlobeMapRef.current || rootIdRef.current !== projectId) return false;
    if (nextScale >= handoverFlatScale() / HANDBACK) return false;
    handedOverRef.current = false;
    setGlobe(true, true);
    return true;
  };

  /** Zoom by `factor` about a screen point, within the limits. */
  const zoomCamera = (factor: number, at: { x: number; y: number }) => {
    const cam = viewRef.current;
    const lim = limitsRef.current();
    const scale = Math.max(lim.min, Math.min(lim.max, cam.scale * factor));
    if (factor < 1 && maybeHandBackToGlobe(scale)) return;
    applyView(zoomCameraAt(cam, scale / cam.scale, at));
  };

  const zoomBy = useCallback(
    (factor: number) => {
      const gc = globeOnRef.current ? sceneRef.current?.globe.camera : null;
      if (gc) {
        globeMovedRef.current = true;
        maybeHandOverToFlat(gc, gc.zoom * factor);
        gc.easeTo(gc.lon, gc.lat, gc.zoom * factor);
        sceneRef.current?.invalidate();
        return;
      }
      userMovedRef.current = true;
      const t = animTargetRef.current ?? topView();
      const lim = limitsRef.current();
      // The limits are in root px; the target's in top px - compare the ratio.
      const cur = viewRef.current.scale;
      const k = Math.max(lim.min / cur, Math.min(lim.max / cur, (t.scale / topView().scale) * factor)) / (t.scale / topView().scale);
      const next = t.scale * k;
      if (factor < 1 && maybeHandBackToGlobe(cur * (next / topView().scale))) return;
      void animateTo({ ...t, scale: next }, 220);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [animateTo, topView],
  );

  // ---- Plan 12 S9: the page's map is the top of the stack once its render is known.
  useEffect(() => {
    homeWorldRef.current = world;
    homeSourceRef.current = bgState === 'ready' ? background : null;
    if (!homeView || !world) return;
    const nodes = nodesRef.current;
    nodes.set(projectId, {
      id: projectId,
      name: homeView.name,
      parentId: null,
      world,
      toParent: IDENTITY_AFFINE,
      render: bgState === 'ready' && background ? { width: background.width, height: background.height } : null,
    });
    void ensureChildren(projectId);
    evaluateRef.current();
  }, [homeView, world, background, bgState, projectId, ensureChildren]);

  // The root map's light read (pins, territories, outlines), fetched as the camera enters it
  // (prefetched while it faded in, so usually instant).
  useEffect(() => {
    focusRef.current = focusId;
    if (focusId === projectId) return;
    let cancelled = false;
    takeAtlasView(focusId, player)
      .then((v) => !cancelled && setFocusView(v))
      .catch(() => undefined);
    void ensureChildren(focusId);
    return () => {
      cancelled = true;
    };
  }, [focusId, projectId, player, ensureChildren]);

  // ---- Pixi host lifecycle
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const markerSize = Math.max(26, su(PIN_MARKER_SCREEN_PX));
    const scene = new AtlasScene(markerSize, Math.max(11, su(14)));
    sceneRef.current = scene;
    // The globe options effect above ran before the scene existed: seed them here.
    const opts = useAtlasViewerStore.getState();
    scene.globe.lighting = opts.globeLighting;
    scene.globe.graticule = opts.globeGraticule;
    const host = new PixiHost(el, {
      // WebGL2 for this light, sprite-only view: it is up in a fraction of WebGPU's start-up
      // (measured ~600 ms for a WebGPU device here, the bulk of the first frame), and a viewer
      // gains nothing from WebGPU.
      preference: ATLAS_RENDERER,
      appOptions: { autoStart: false, backgroundAlpha: 0, antialias: true },
      build: (app) => {
        scene.build(app);
        // The living atlas (and anything else holding GPU objects) rebuilds on a fresh app.
        hostGenSetter.current((g) => g + 1);
        scene.setViewport(viewportRef.current.width, viewportRef.current.height, scene.fitScale);
        scene.setView({ ...viewRef.current, rootId: rootIdRef.current });
        evaluateRef.current();
        app.canvas.setAttribute('data-testid', 'atlas-viewer-canvas');
      },
      teardown: () => scene.teardown(),
    });
    pixiHostRef.current = host;
    window.__wwAtlas = {
      scene,
      host,
      hoverAt: (x, y) => hitTestRef.current(x, y),
      view: () => viewDataRef.current,
      viewSide: () => viewSideRef.current,
      seamless: () => ({ rootId: rootIdRef.current, focusId: focusRef.current, nodes: [...nodesRef.current.keys()], ladder: ladderRef.current, camera: { ...viewRef.current } }),
      flyToPlace: (hit) => flyToPlaceRef.current(hit),
      flyToMap: (id) => flyToMapRef.current(id),
    };
    void host.start();
    return () => {
      cancelAnimationFrame(animRef.current);
      host.destroy();
      scene.dispose();
      sceneRef.current = null;
      if (window.__wwAtlas?.scene === scene) delete window.__wwAtlas;
    };
  }, []);

  const viewDataRef = useRef<AtlasView | null>(null);
  viewDataRef.current = view;
  const viewSideRef = useRef<'gm' | 'player' | null>(null);
  viewSideRef.current = view && !viewStale ? (player ? 'player' : 'gm') : null;

  useEffect(() => {
    if (sceneData) sceneRef.current?.setData(sceneData);
  }, [sceneData]);

  // Plan 12 S10: the party on the atlas (the scene keeps it across a context-loss rebuild).
  useEffect(() => {
    sceneRef.current?.setTravel(travel);
  }, [travel]);
  useEffect(() => {
    onRootChange?.(focusId);
  }, [focusId, onRootChange]);
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const onMapDoubleClickRef = useRef(onMapDoubleClick);
  onMapDoubleClickRef.current = onMapDoubleClick;
  /** Screen px (relative to the canvas) -> a point on the root map (flat) or the page's map (globe). */
  const mapPointAt = (sx: number, sy: number): AtlasMapPoint | null => {
    if (bgState !== 'ready') return null;
    const globe = globeOnRef.current ? sceneRef.current?.globe : null;
    if (globe) {
      const w = globe.screenToWorld(sx, sy);
      return w ? { x: w.x, y: w.y, projectId, pxPerScreenPx: 1 / Math.max(1e-9, globe.localScale()) } : null;
    }
    const v = viewRef.current;
    const vsx = v.scale * v.aspect;
    return { x: (sx - v.x) / vsx, y: (sy - v.y) / v.scale, projectId: rootIdRef.current, pxPerScreenPx: 1 / Math.max(1e-9, v.scale) };
  };
  const mapPointAtRef = useRef(mapPointAt);
  mapPointAtRef.current = mapPointAt;

  // Flat <-> globe: the camera follows across (the globe centres on the flat view's centre, flat
  // opens on the globe's centre at the same scale), unless it was never moved.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !world) return;
    const next = globeOn ? 'globe' : 'flat';
    if (scene.mode === next) return;
    const cam = scene.globe.camera;
    const vp = viewportRef.current;
    cam.setViewport(vp.width, vp.height);
    cancelAnimationFrame(animRef.current);
    animTargetRef.current = null;
    if (next === 'globe') {
      // The globe is the page's map: whatever detail map the camera was in, go by the top's px.
      const t = topView();
      rootIdRef.current = projectId;
      viewRef.current = centreCamera({ x: t.cx, y: t.cy }, t.scale, 1, vp);
      evaluateRef.current();
      if (userMovedRef.current) {
        const ll = imageToLonLat(t.cx, t.cy, world.width, world.height);
        cam.lookAt(ll.lon, ll.lat, globeZoomForFlat(cam, t.scale, world.height));
        globeMovedRef.current = true;
      }
    } else if (globeMovedRef.current) {
      const t = tangentCamera(cam, world.width, world.height);
      userMovedRef.current = true;
      rootIdRef.current = projectId;
      applyView({ scale: t.zoom, aspect: 1, x: t.x, y: t.y });
    }
    setHoverTarget(null, null);
    scene.setMode(next);
    // applyView / setHoverTarget are stable enough; the switch is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globeOn, world]);

  // Viewport: follow the element; refit until the user moves the camera.
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      viewportRef.current = { width: Math.max(1, r.width), height: Math.max(1, r.height) };
      // Pixi's resizeTo hears only window resizes; Present (element fullscreen) and layout changes
      // resize the element alone.
      (pixiHostRef.current?.app as unknown as { resize?: () => void } | null)?.resize?.();
      const f = world ? fitView(world, viewportRef.current).scale : 1;
      sceneRef.current?.setViewport(r.width, r.height, f);
      if (!userMovedRef.current) fit(false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [world, fit]);

  useEffect(() => {
    if (world && !userMovedRef.current) fit(false);
  }, [world, fit]);

  // UI7 Present (D14): entering or leaving fullscreen frames the whole map again, even after a
  // pan - at the table the map should fill the screen. The ResizeObserver refits once the element
  // has its new size; the frame-late fit covers a resize that landed before this effect.
  const presentedRef = useRef(presenting);
  useEffect(() => {
    if (presentedRef.current === presenting) return;
    presentedRef.current = presenting;
    userMovedRef.current = false;
    const raf = requestAnimationFrame(() => fit(false));
    return () => cancelAnimationFrame(raf);
  }, [presenting, fit]);

  // ---- hit testing (screen px relative to the canvas)
  const markerSize = Math.max(26, su(PIN_MARKER_SCREEN_PX));
  const pinsFrontFirst = useMemo(() => visiblePins.slice().sort((a, b) => b.y - a.y || (a.id < b.id ? 1 : -1)), [visiblePins]);

  const hitTest = useCallback(
    (sx: number, sy: number): HoverTarget | null => {
      if (bgState !== 'ready' || viewStale) return null;
      const v = viewRef.current;
      const headDy = (markerSize * (23 - 9)) / 24;
      const headR = markerSize * 0.4;
      const pinAt = (px: number, py: number) => {
        if (Math.abs(px - sx) > markerSize || py - sy > markerSize * 1.3 || sy - py > 8) return false;
        const dh = Math.hypot(sx - px, sy - (py - headDy));
        const body = sy <= py && sy >= py - headDy && Math.abs(sx - px) <= headR * (1 - (sy - (py - headDy)) / headDy) + 2;
        return dh <= headR + 1 || body;
      };
      const globe = globeOnRef.current ? sceneRef.current?.globe : null;
      let w: { x: number; y: number } | null;
      if (globe) {
        // Plan/10 GLB8: pins at their projected tip (the far side is never hit), the rest through
        // the inverse projection.
        for (const p of globe.visiblePins()) if (pinAt(p.x, p.y)) return { kind: 'pin', id: p.id };
        for (const n of globe.namePlates()) if (sx >= n.x && sx <= n.x + n.w && sy >= n.y && sy <= n.y + n.h) return { kind: 'outline', id: n.id };
        w = globe.screenToWorld(sx, sy);
        if (!w) return null;
        const edgeTol = 8 / globe.localScale();
        for (const o of outlines) if (distToOutline(o.points, w.x, w.y) <= edgeTol) return { kind: 'outline', id: o.projectId };
      } else {
        // Plan 12 S9: the camera may be anisotropic (inside a globe's detail map).
        const vsx = v.scale * v.aspect;
        for (const p of pinsFrontFirst) if (pinAt(p.x * vsx + v.x, p.y * v.scale + v.y)) return { kind: 'pin', id: p.id };
        w = { x: (sx - v.x) / vsx, y: (sy - v.y) / v.scale };
        const edgeTol = 8 / v.scale;
        for (const o of outlines) {
          if (distToOutline(o.points, w.x, w.y) <= edgeTol) return { kind: 'outline', id: o.projectId };
          // The name plate above the top-left corner.
          const b = boundsOfPoints(o.points);
          const bx = b.minX * vsx + v.x;
          const by = b.minY * v.scale + v.y;
          if (sx >= bx && sx <= bx + 200 && sy >= by - su(22) && sy <= by) return { kind: 'outline', id: o.projectId };
        }
      }
      if (prefs.showTerritories) {
        for (const { region, outline } of regionOutlines) {
          if (!region.factionId && !region.name && !region.detailProjectId) continue;
          if (pointInPolygon(outline, w.x, w.y)) return { kind: 'territory', id: region.id };
        }
      }
      for (const o of outlines) if (pointInPolygon(o.points, w.x, w.y)) return { kind: 'outline', id: o.projectId };
      return null;
    },
    [bgState, viewStale, markerSize, pinsFrontFirst, outlines, prefs.showTerritories, regionOutlines],
  );
  const hitTestRef = useRef(hitTest);
  hitTestRef.current = hitTest;

  const setHoverTarget = useCallback((t: HoverTarget | null, at: { x: number; y: number } | null) => {
    setHover((prev) => (prev?.kind === t?.kind && prev?.id === t?.id ? prev : t));
    setCardPos(t ? at : null);
    const h: SceneHover = { pinId: t?.kind === 'pin' ? t.id : null, territoryId: t?.kind === 'territory' ? t.id : null, outlineId: t?.kind === 'outline' ? t.id : null };
    sceneRef.current?.setHover(h);
  }, []);

  // ---- open
  const openTarget = useCallback(
    (t: HoverTarget) => {
      if (!view) return;
      // Plan 12 S9: a detail map with a render is flown into; otherwise it opens.
      if (t.kind === 'outline') return flyToMapRef.current(t.id) ? undefined : onNavigate(entityHref(worldId, { type: 'project', id: t.id }, undefined)!);
      if (t.kind === 'pin') {
        const pin = view.pins.find((p) => p.id === t.id);
        if (!pin?.link) return;
        const r = resolver.get(pin.link);
        const href = entityHref(worldId, pin.link, r);
        if (!href) return;
        prepareOpen(worldId, r);
        onNavigate(href);
        return;
      }
      const region = view.regions.find((r) => r.id === t.id);
      if (!region) return;
      if (region.factionId) {
        const link: PinLink = { type: 'faction', id: region.factionId };
        const r = resolver.get(link);
        const href = entityHref(worldId, link, r);
        if (href) {
          prepareOpen(worldId, r);
          onNavigate(href);
        }
      } else if (region.detailProjectId && !flyToMapRef.current(region.detailProjectId)) onNavigate(entityHref(worldId, { type: 'project', id: region.detailProjectId }, undefined)!);
    },
    [view, worldId, resolver, onNavigate],
  );

  // ---- input: pointer pan + click, wheel zoom, keys
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let down: { x: number; y: number; vx: number; vy: number; id: number; lx: number; ly: number } | null = null;
    let moved = false;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 1) return;
      const p = local(e);
      cancelAnimationFrame(animRef.current);
      animTargetRef.current = null;
      down = { x: p.x, y: p.y, vx: viewRef.current.x, vy: viewRef.current.y, id: e.pointerId, lx: p.x, ly: p.y };
      moved = false;
      if (globeOnRef.current) sceneRef.current?.globe.camera.stop();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* a synthetic pointer (tests) has no capture; the pan still works inside the element */
      }
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      if (down && e.pointerId === down.id) {
        if (!moved && Math.hypot(p.x - down.x, p.y - down.y) < DRAG_SLOP) return;
        if (!moved) {
          moved = true;
          setDragging(true);
          setHoverTarget(null, null);
        }
        const gc = globeOnRef.current ? sceneRef.current?.globe.camera : null;
        if (gc) {
          // Plan/10 GLB8: the point under the pointer follows it; inertia on release.
          globeMovedRef.current = true;
          gc.dragBy(p.x - down.lx, p.y - down.ly, performance.now());
          down.lx = p.x;
          down.ly = p.y;
          sceneRef.current?.invalidate();
          return;
        }
        userMovedRef.current = true;
        // Incremental: a re-root mid-drag changes the camera's numbers, not the screen.
        applyView({ ...viewRef.current, x: viewRef.current.x + (p.x - down.lx), y: viewRef.current.y + (p.y - down.ly) });
        down.lx = p.x;
        down.ly = p.y;
        return;
      }
      const t = hitTestRef.current(p.x, p.y);
      // A pin's card hangs off the pin itself (not the cursor), so it never covers its label.
      setHoverTarget(t, t ? (t.kind === 'pin' ? (sceneRef.current?.pinScreenPoint(t.id) ?? p) : p) : null);
    };
    const onUp = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      const p = local(e);
      const wasDrag = moved;
      down = null;
      moved = false;
      setDragging(false);
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      if (wasDrag) {
        if (globeOnRef.current) {
          sceneRef.current?.globe.camera.release(performance.now());
          sceneRef.current?.invalidate();
        }
        return;
      }
      // Plan 12 S10: a page mode (place the party, plan a route) takes the click first.
      if (onMapClickRef.current) {
        const pt = mapPointAtRef.current(p.x, p.y);
        if (pt && onMapClickRef.current(pt)) return;
      }
      const t = hitTestRef.current(p.x, p.y);
      if (t) openTargetRef.current(t);
    };
    const onLeave = () => {
      if (!down) setHoverTarget(null, null);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(animRef.current);
      animTargetRef.current = null;
      userMovedRef.current = true;
      const p = local(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      const gc = globeOnRef.current ? sceneRef.current?.globe.camera : null;
      if (gc) {
        globeMovedRef.current = true;
        maybeHandOverRef.current(gc, gc.zoom * Math.pow(WHEEL_STEP, -dy));
        gc.zoomAt(p.x, p.y, Math.pow(WHEEL_STEP, -dy));
        sceneRef.current?.invalidate();
      } else zoomCameraRef.current(Math.pow(WHEEL_STEP, -dy), p);
      setHoverTarget(null, null);
    };
    const onDblClick = (e: MouseEvent) => {
      const p = local(e);
      if (onMapDoubleClickRef.current) {
        const pt = mapPointAtRef.current(p.x, p.y);
        if (pt && onMapDoubleClickRef.current(pt)) return;
      }
      const gc = globeOnRef.current ? sceneRef.current?.globe.camera : null;
      if (!gc) return;
      if (gc.centreOn(p.x, p.y)) {
        globeMovedRef.current = true;
        setHoverTarget(null, null);
        sceneRef.current?.invalidate();
      }
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('dblclick', onDblClick);
    return () => {
      el.removeEventListener('dblclick', onDblClick);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('wheel', onWheel);
    };
  }, [applyView, setHoverTarget]);
  const openTargetRef = useRef(openTarget);
  openTargetRef.current = openTarget;
  const limitsRef = useRef(limits);
  limitsRef.current = limits;
  const zoomCameraRef = useRef(zoomCamera);
  zoomCameraRef.current = zoomCamera;
  const maybeHandOverRef = useRef(maybeHandOverToFlat);
  maybeHandOverRef.current = maybeHandOverToFlat;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea')) return;
    const gc = globeOn ? globeCam() : null;
    if (gc && (e.key === '0' || e.key === 'Home')) {
      globeMovedRef.current = false;
      gc.home();
      kick();
      e.preventDefault();
      return;
    }
    if (gc && e.key.startsWith('Arrow')) {
      globeMovedRef.current = true;
      const k = 1 / gc.zoom;
      gc.easeTo(gc.lon + (e.key === 'ArrowLeft' ? -20 : e.key === 'ArrowRight' ? 20 : 0) * k, gc.lat + (e.key === 'ArrowUp' ? 12 : e.key === 'ArrowDown' ? -12 : 0) * k);
      kick();
      e.preventDefault();
      return;
    }
    if (e.key === '+' || e.key === '=') zoomBy(1.4);
    else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.4);
    else if (e.key === '0') {
      userMovedRef.current = false;
      fit(true);
    } else if (e.key.startsWith('Arrow')) {
      const t = animTargetRef.current ?? topView();
      const d = 120 / t.scale;
      userMovedRef.current = true;
      void animateTo({ ...t, cx: t.cx - (e.key === 'ArrowLeft' ? d : e.key === 'ArrowRight' ? -d : 0), cy: t.cy - (e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0) }, 180);
    } else return;
    e.preventDefault();
  };

  // ---- Plan 12 S9 (F14): search every map of the world and fly there through every level.
  const searchPlaces = useCallback((q: string) => searchAtlasPlaces(worldId, q, { player, limit: 20 }), [worldId, player]);

  /** After a flight lands on a pin of the root map: show its card. */
  const showPinWhenThere = useCallback(
    (id: string, mapId: string) => {
      let tries = 0;
      const look = () => {
        const sp = rootIdRef.current === mapId ? sceneRef.current?.pinScreenPoint(id) : null;
        if (sp) setHoverTarget({ kind: 'pin', id }, sp);
        else if (tries++ < 20) window.setTimeout(look, 100);
      };
      look();
    },
    [setHoverTarget],
  );

  /** Fly to frame a map of the stack (a ladder rung, a detail map's outline). False = not one we
   * can fly into (no crop, or no render): the caller opens it instead. */
  const flyToMap = useCallback(
    (id: string): boolean => {
      const nodes = nodesRef.current;
      if (!nodes.has(id) || (id !== projectId && !assetsRef.current.get(id))) return false;
      if (globeOnRef.current) return false;
      const end = frameNode(nodes, id, viewportRef.current);
      if (!end) return false;
      userMovedRef.current = true;
      setHoverTarget(null, null);
      void animateTo(end, 0, true);
      return true;
    },
    [projectId, animateTo, setHoverTarget],
  );
  const flyToMapRef = useRef(flyToMap);
  flyToMapRef.current = flyToMap;

  const flyToPlace = useCallback(
    async (hit: AtlasPlaceHit): Promise<boolean> => {
      const chain = hit.chain.map((c) => c.id);
      const from = chain.indexOf(projectId);
      const elsewhere = () => {
        const at = hit.kind !== 'map' && hit.x !== null && hit.y !== null ? `?at=${Math.round(hit.x)},${Math.round(hit.y)}` : '';
        onNavigate(atlasPath(worldId, hit.projectId, at));
        return false;
      };
      // On another top-level map (or above this one): open that map there.
      if (from < 0) return elsewhere();
      const vp = viewportRef.current;
      // The globe shows the page's map only: a place on it eases the globe, a deeper one hands
      // over to the flat map first.
      const gc = globeOnRef.current ? sceneRef.current?.globe.camera : null;
      if (gc && hit.projectId === projectId && hit.x !== null && hit.y !== null && world) {
        globeMovedRef.current = true;
        const ll = imageToLonLat(hit.x, hit.y, world.width, world.height);
        gc.easeTo(ll.lon, ll.lat, Math.max(gc.zoom, 2.5));
        sceneRef.current?.invalidate();
        if (hit.kind === 'pin') window.setTimeout(() => showPinWhenThere(hit.id, projectId), 700);
        return true;
      }
      if (gc) {
        setGlobe(false);
        await new Promise((r) => window.setTimeout(r, 60));
      }
      // Walk the chain down, loading each map's detail maps, so the target has a place in the tree.
      for (let k = from; k < chain.length - 1; k++) {
        await ensureChildren(chain[k]);
        if (!nodesRef.current.has(chain[k + 1])) return elsewhere();
      }
      const nodes = nodesRef.current;
      const n = nodes.get(hit.projectId);
      if (!n) return elsewhere();
      let end: FlyEnd | null;
      if (hit.kind === 'map' || hit.x === null || hit.y === null) end = frameNode(nodes, hit.projectId, vp);
      else {
        const a = toTop(nodes, hit.projectId);
        // 2.5x the target map's own fit, or closer if you're already closer.
        const want = fitView(n.world, vp).scale * 2.5;
        end = { cx: a.ax * hit.x + a.tx, cy: a.ay * hit.y + a.ty, scale: want / a.ay };
      }
      if (!end) return elsewhere();
      userMovedRef.current = true;
      setHoverTarget(null, null);
      await animateTo(end, 0, true);
      if (hit.kind === 'pin') showPinWhenThere(hit.id, hit.projectId);
      return true;
    },
    // setGlobe is stable per onGlobeChange
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, worldId, world, onNavigate, ensureChildren, animateTo, setHoverTarget, showPinWhenThere],
  );
  const flyToPlaceRef = useRef(flyToPlace);
  flyToPlaceRef.current = flyToPlace;
  const onPickPlace = useCallback((hit: AtlasPlaceHit) => void flyToPlaceRef.current(hit), []);
  const ladderRef = useRef<LadderRung[]>([]);
  ladderRef.current = ladder.rungs;
  const onPickRung = useCallback((id: string) => void flyToMapRef.current(id), []);

  // `?at=x,y` (a search hit on another map opened this one): fly there once the map is up.
  const initialAtDone = useRef(false);
  useEffect(() => {
    if (!initialAt || initialAtDone.current || bgState !== 'ready' || !world || !nodesRef.current.has(projectId)) return;
    initialAtDone.current = true;
    userMovedRef.current = true;
    const want = fitView(world, viewportRef.current).scale * 2.5;
    const t = window.setTimeout(() => void animateTo({ cx: initialAt.x, cy: initialAt.y, scale: want }, 0, true), 120);
    return () => window.clearTimeout(t);
  }, [initialAt, bgState, world, projectId, animateTo]);

  // ---- Plan 12 S9 (F18): the living atlas - moving water and cloud shadows, in Present only.
  const livingOn = useAtlasViewerStore((s) => s.livingAtlas);
  const setLivingOn = useAtlasViewerStore((s) => s.setLivingAtlas);
  const living = presenting && livingOn && !globeOn && bgState === 'ready';
  const waterUrl = living ? (view?.waterMaskUrl ?? null) : null;
  const [hostGen, setHostGen] = useState(0);
  hostGenSetter.current = setHostGen;
  useEffect(() => {
    const scene = sceneRef.current;
    if (!living || !scene || !rootWorld) return;
    const layer = new LivingAtlasLayer();
    layer.strength = 0;
    let start = 0;
    const overlay: SceneOverlay = {
      root: layer.root,
      place: (p, vp) => layer.place(p, vp),
      tick: (now) => {
        if (!start) start = now;
        layer.strength = Math.min(1, (now - start) / 900);
        layer.tick(now);
        return true;
      },
    };
    let cancelled = false;
    layer.setWater(null, rootWorld);
    if (waterUrl) {
      fetch(waterUrl)
        .then((r) => (r.ok ? r.blob() : null))
        .then((b) => (b ? createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) : null))
        .then((bmp) => {
          if (cancelled || !bmp) return;
          layer.setWater(bmp, rootWorld);
          scene.invalidate();
        })
        .catch(() => undefined);
    }
    scene.setOverlay(overlay);
    return () => {
      cancelled = true;
      scene.setOverlay(null);
      layer.destroy();
    };
  }, [living, waterUrl, rootWorld, hostGen]);

  // ---- hover card content
  const hoverCard = (() => {
    if (!hover || !view || !cardPos || dragging) return null;
    if (hover.kind === 'pin') {
      const pin = view.pins.find((p) => p.id === hover.id);
      if (!pin) return null;
      const layer = layerById.get(pin.layer);
      const st = pinGroupStyle(layer);
      const r = resolved(pin.link);
      const canOpen = !!pin.link && !!entityHref(worldId, pin.link, r);
      return (
        <PinPreviewCard
          link={pin.link}
          entity={r}
          group={{ name: layer?.name ?? '', colour: st.colour, glyph: pinGlyph(pin, layer), gmOnly: !player && !!layer?.gmOnly }}
          gmOnly={!player && !!pin.gmOnly}
          hint={canOpen ? 'Click to open' : undefined}
        />
      );
    }
    if (hover.kind === 'territory') {
      const region = view.regions.find((r) => r.id === hover.id);
      if (!region) return null;
      const f = region.factionId ? resolver.get({ type: 'faction', id: region.factionId }) : undefined;
      const colour = territoryColour(region, f);
      const title = f && !f.missing ? f.name : region.name ?? 'Territory';
      return (
        <ChipCard colour={colour} title={title ?? 'Territory'} subtitle={region.factionId ? (f?.missing ? 'Missing faction' : ['Faction', f?.subtitle].filter(Boolean).join(' · ')) : region.detailProjectId ? 'Detail map' : 'Territory'} hint={region.factionId || region.detailProjectId ? 'Click to open' : undefined} />
      );
    }
    const o = outlines.find((x) => x.projectId === hover.id);
    if (!o) return null;
    const r = resolver.get({ type: 'project', id: o.projectId });
    return <PinPreviewCard link={{ type: 'project', id: o.projectId }} entity={r} hint="Click to open" />;
  })();

  const vp = viewportRef.current;
  const cardW = su(300);
  // Pins: centred under the tip, or above the marker when the tip is low on screen. Territories
  // and outlines: beside the cursor.
  const cardPlace: { left: number; top?: number; bottom?: number } = (() => {
    if (!cardPos) return { left: 0, top: 0 };
    if (hover?.kind === 'pin') {
      const left = Math.max(8, Math.min(vp.width - cardW - 8, cardPos.x - cardW / 2));
      return cardPos.y + su(280) > vp.height ? { left, bottom: vp.height - (cardPos.y - markerSize * 1.35) } : { left, top: cardPos.y + 10 };
    }
    const left = cardPos.x + 18 + cardW > vp.width ? cardPos.x - 18 - cardW : cardPos.x + 18;
    return { left, top: Math.max(8, Math.min(cardPos.y - su(24), vp.height - su(120))) };
  })();

  return (
    <Box
      ref={wrapRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-testid="atlas-viewer"
      sx={(t) => ({
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: su(240),
        overflow: 'hidden',
        borderRadius: framed ? `${su(14)}px` : 0,
        outline: 'none',
        // The "desk" the map plate lies on.
        bgcolor: t.palette.atlas.desk,
        backgroundImage: deskBackground(t.palette.mode),
        border: framed ? `1px solid ${alpha(t.palette.mode === 'dark' ? '#000' : '#5a4a32', 0.25)}` : 'none',
        boxShadow: framed ? `0 ${su(8)}px ${su(28)}px ${alpha('#000', t.palette.mode === 'dark' ? 0.45 : 0.16)}` : 'none',
        '&:focus-visible': { borderColor: t.palette.primary.main },
      })}
    >
      <Box
        ref={hostRef}
        sx={{ position: 'absolute', inset: 0, cursor: dragging ? 'grabbing' : mapCursor ? mapCursor : hover && hover.kind !== 'territory' ? 'pointer' : hover ? 'pointer' : 'grab' }}
      />

      {/* Vignette: frames the map like a printed plate. */}
      <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', boxShadow: `inset 0 0 ${su(60)}px ${alpha('#000', 0.18)}`, borderRadius: 'inherit' }} />

      {/* States */}
      {!view && !loadError && <CenterNote><CircularProgress size={su(28)} /></CenterNote>}
      {loadError && (
        <CenterNote>
          <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(20), fontWeight: 700 }}>This map could not be opened</Typography>
          <Typography variant="body2" color="text.secondary">{loadError}</Typography>
        </CenterNote>
      )}
      {view && bgState === 'loading' && <CenterNote><CircularProgress size={su(28)} /></CenterNote>}
      {view && bgState === 'unpublished' && (
        <CenterNote testId="atlas-unpublished">
          <PublishIcon sx={{ fontSize: su(40), color: 'text.secondary', opacity: 0.7 }} />
          <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(22), fontWeight: 700 }}>{player ? 'Not published for players yet' : 'Not published yet'}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: su(380), textAlign: 'center' }}>
            Open “{view.name}” in the editor and Publish it. The Atlas shows the published render, with its pins and territories on top.
          </Typography>
          {editHref && (
            <Button variant="contained" size="small" onClick={() => onNavigate(editHref)} sx={{ mt: 1 }}>
              Open in the editor
            </Button>
          )}
        </CenterNote>
      )}

      {/* Header (the page's, UI7) + legend and search, one top-left column */}
      <Box
        sx={{
          position: 'absolute',
          top: su(12),
          left: su(12),
          bottom: su(12),
          maxWidth: `calc(100% - ${su(24)}px)`,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: `${su(10)}px`,
          pointerEvents: 'none',
          zIndex: 3,
        }}
      >
        {header && !presenting && <Box sx={{ pointerEvents: 'auto', maxWidth: '100%', flexShrink: 0 }}>{header}</Box>}
        {view && bgState === 'ready' && (
        <AtlasLegend
          stacked
          open={legendOpen}
          onOpenChange={setLegendOpen}
          groups={groups}
          player={player}
          onToggleGroup={(id) => toggleGroup(projectId, id)}
          showTerritories={prefs.showTerritories}
          territoryCount={view.regions.length}
          onToggleTerritories={() => setShowTerritories(projectId, !prefs.showTerritories)}
          searchSlot={<AtlasPlaceSearch search={searchPlaces} onPick={onPickPlace} />}
          unexplored={view.unexplored}
          hidden={summary?.hidden ?? null}
        />
        )}
      </Box>

      {/* Phase 8: "Previewing as players" / "Edited since last publish" (top centre) */}
      {!presenting && <AtlasStatusBanner view={view} player={player} worldId={worldId} hiddenText={hiddenText} />}

      {/* Toolbar (top-right) */}
      <Box sx={{ position: 'absolute', top: su(12), right: su(12), display: presenting ? 'none' : 'flex', gap: 0.75, alignItems: 'center', zIndex: 4 }}>
        {isGlobeMap && (
          <ToggleButtonGroup
            exclusive
            size="small"
            value={globeOn ? 'globe' : 'flat'}
            onChange={(_, v: 'flat' | 'globe' | null) => v && setGlobe(v === 'globe')}
            aria-label="Flat map or globe"
            data-testid="atlas-view-switch"
            sx={(t) => ({
              height: su(32),
              borderRadius: `${su(8)}px`,
              bgcolor: alpha(t.palette.background.paper, 0.92),
              backdropFilter: 'blur(6px)',
              border: 1,
              borderColor: 'divider',
              '& .MuiToggleButton-root': { px: 1.25, gap: 0.6, fontSize: su(12.5), textTransform: 'none', border: 0, borderRadius: `${su(8)}px` },
              '& .MuiToggleButton-root.Mui-selected': { bgcolor: t.palette.primary.main, color: t.palette.primary.contrastText, '&:hover': { bgcolor: t.palette.primary.dark } },
            })}
          >
            <ToggleButton value="flat" data-testid="atlas-view-flat">
              <MapIcon sx={{ fontSize: su(16) }} />
              Flat
            </ToggleButton>
            <ToggleButton value="globe" data-testid="atlas-view-globe">
              <PublicIcon sx={{ fontSize: su(16) }} />
              Globe
            </ToggleButton>
          </ToggleButtonGroup>
        )}
        {toolbar}
      </Box>

      {/* Globe options + hint (bottom-left) */}
      {globeOn && view && bgState === 'ready' && !presenting && (
        <Box sx={{ position: 'absolute', left: su(14), bottom: su(12), display: 'flex', alignItems: 'center', gap: 1, pointerEvents: 'none' }}>
          <Box
            data-testid="atlas-globe-options"
            onPointerDown={(e) => e.stopPropagation()}
            sx={{
              pointerEvents: 'auto',
              display: 'flex',
              gap: 0.5,
              p: 0.4,
              borderRadius: `${su(9)}px`,
              bgcolor: alpha('#0b0d14', 0.62),
              backdropFilter: 'blur(4px)',
              border: `1px solid ${alpha('#fff', 0.1)}`,
            }}
          >
            <GlobeOption
              testId="atlas-globe-graticule"
              on={globeGraticule}
              onToggle={() => setGlobeOptions({ graticule: !globeGraticule })}
              icon={<GridOnIcon sx={{ fontSize: su(15) }} />}
              label="Graticule 15°"
              tip="Lines of latitude and longitude every 15° (the equator brighter)"
            />
            <GlobeOption
              testId="atlas-globe-lighting"
              on={globeLighting}
              onToggle={() => setGlobeOptions({ lighting: !globeLighting })}
              icon={<WbSunnyIcon sx={{ fontSize: su(15) }} />}
              label="Lighting"
              tip="A soft day / night side - off, the whole map reads evenly"
            />
          </Box>
          <Typography
            data-testid="atlas-globe-hint"
            sx={{ px: 1.25, py: 0.5, borderRadius: `${su(8)}px`, fontSize: su(11.5), color: alpha('#f4ecdc', 0.82), bgcolor: alpha('#0b0d14', 0.55), backdropFilter: 'blur(4px)', border: `1px solid ${alpha('#fff', 0.08)}`, display: { xs: 'none', md: 'block' } }}
          >
            Drag to spin · wheel to zoom · double-click to centre
          </Typography>
        </Box>
      )}

      {/* Plan 12 S9: the zoom ladder - how deep you are; a rung flies there (right edge). */}
      {view && bgState === 'ready' && !globeOn && ladder.rungs.length > 1 && (
        <Box sx={{ position: 'absolute', right: su(12), top: '50%', transform: 'translateY(-50%)', zIndex: 3 }}>
          <AtlasZoomLadder rungs={ladder.rungs} fade={ladder.fade} onPick={onPickRung} />
        </Box>
      )}

      {/* Zoom (bottom-right) */}
      {view && bgState === 'ready' && (
        <Paper elevation={4} sx={{ position: 'absolute', right: su(12), bottom: su(12), display: 'flex', flexDirection: 'column', borderRadius: `${su(10)}px`, overflow: 'hidden', bgcolor: (t) => alpha(t.palette.background.paper, 0.92), backdropFilter: 'blur(6px)' }}>
          <Tooltip title="Zoom in (+)" placement="left">
            <IconButton size="small" onClick={() => zoomBy(1.4)} aria-label="Zoom in" sx={{ borderRadius: 0, width: su(36), height: su(36) }}>
              <AddIcon sx={{ fontSize: su(20) }} />
            </IconButton>
          </Tooltip>
          <Tooltip title="Zoom out (-)" placement="left">
            <IconButton size="small" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out" sx={{ borderRadius: 0, width: su(36), height: su(36) }}>
              <RemoveIcon sx={{ fontSize: su(20) }} />
            </IconButton>
          </Tooltip>
          {globeOn ? (
            <Tooltip title="Reset the globe (0)" placement="left">
              <IconButton
                size="small"
                onClick={() => {
                  globeMovedRef.current = false;
                  globeCam()?.home();
                  kick();
                }}
                aria-label="Reset the globe"
                data-testid="atlas-globe-home"
                sx={{ borderRadius: 0, width: su(36), height: su(36), borderTop: 1, borderColor: 'divider' }}
              >
                <HomeIcon sx={{ fontSize: su(18) }} />
              </IconButton>
            </Tooltip>
          ) : (
            <Tooltip title="Fit (0)" placement="left">
              <IconButton
                size="small"
                onClick={() => {
                  userMovedRef.current = false;
                  fit(true);
                }}
                aria-label="Fit map"
                data-testid="atlas-fit"
                sx={{ borderRadius: 0, width: su(36), height: su(36), borderTop: 1, borderColor: 'divider' }}
              >
                <FitScreenIcon sx={{ fontSize: su(18) }} />
              </IconButton>
            </Tooltip>
          )}
          {presenting && !globeOn && (
            <Tooltip title={livingOn ? 'Living atlas: on - moving water and cloud shadows' : 'Living atlas: moving water and cloud shadows'} placement="left">
              <IconButton
                size="small"
                onClick={() => setLivingOn(!livingOn)}
                aria-label="Living atlas"
                aria-pressed={livingOn}
                data-testid="atlas-living-toggle"
                sx={(t) => ({ borderRadius: 0, width: su(36), height: su(36), borderTop: 1, borderColor: 'divider', color: livingOn ? t.palette.primary.main : undefined })}
              >
                <WavesIcon sx={{ fontSize: su(18) }} />
              </IconButton>
            </Tooltip>
          )}
        </Paper>
      )}

      {/* Hover card */}
      {hoverCard && (
        <Box sx={{ position: 'absolute', ...cardPlace, zIndex: 5, pointerEvents: 'none', animation: 'atlasCardIn 140ms ease-out', '@keyframes atlasCardIn': { from: { opacity: 0, transform: 'translateY(4px)' }, to: { opacity: 1, transform: 'none' } } }}>
          {hoverCard}
        </Box>
      )}
    </Box>
  );
}

function GlobeOption({ on, onToggle, icon, label, tip, testId }: { on: boolean; onToggle: () => void; icon: ReactNode; label: string; tip: string; testId: string }) {
  return (
    <Tooltip title={tip}>
      <ButtonBase
        onClick={onToggle}
        aria-pressed={on}
        data-testid={testId}
        sx={(t) => ({
          height: su(28),
          px: 1,
          gap: 0.6,
          borderRadius: `${su(7)}px`,
          fontSize: su(12),
          fontWeight: 600,
          whiteSpace: 'nowrap',
          color: on ? t.palette.primary.contrastText : alpha('#f4ecdc', 0.86),
          bgcolor: on ? t.palette.primary.main : 'transparent',
          transition: 'background-color 120ms ease, color 120ms ease',
          '&:hover': { bgcolor: on ? t.palette.primary.dark : alpha('#fff', 0.1) },
          '&.Mui-focusVisible': { outline: `2px solid ${t.palette.primary.light}`, outlineOffset: 1 },
        })}
      >
        {icon}
        {label}
      </ButtonBase>
    </Tooltip>
  );
}

function CenterNote({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <Box data-testid={testId} sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, p: 3, pointerEvents: 'auto' }}>
      {children}
    </Box>
  );
}

function ChipCard({ colour, title, subtitle, hint }: { colour: string; title: string; subtitle: string; hint?: string }) {
  return (
    <Paper elevation={8} data-testid="territory-card" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 1.5, py: 1.1, borderRadius: `${su(10)}px`, border: 1, borderColor: 'divider', minWidth: su(180), maxWidth: su(300) }}>
      <Box sx={{ width: su(14), height: su(30), borderRadius: `${su(3)}px`, bgcolor: colour, flexShrink: 0, boxShadow: `inset 0 0 0 1px ${alpha('#000', 0.25)}` }} />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(16), fontWeight: 700, lineHeight: 1.2 }} noWrap data-testid="territory-card-title">
          {title}
        </Typography>
        <Typography sx={{ fontSize: su(11.5), color: 'text.secondary', textTransform: 'capitalize' }} noWrap>
          {subtitle}
          {hint ? ` · ${hint}` : ''}
        </Typography>
      </Box>
    </Paper>
  );
}
