import { useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { Stage } from 'react-konva';
import type Konva from 'konva';
import Box from '@mui/material/Box';
import useImage from 'use-image';
import { useResponsiveStageSize } from '../../hooks/useResponsiveStageSize';
import { useStagePanZoom } from '../../hooks/useStagePanZoom';
import { MapBackgroundLayer } from './MapBackgroundLayer';
import { MapObjectsLayer } from './MapObjectsLayer';
import { MapOverlayLayer } from './MapOverlayLayer';
import { MapFogLayer, type FogBrushStroke } from './MapFogLayer';
import { MapWallsLayer } from './MapWallsLayer';
import type { PlacedToken } from '../../types/token';
import type { AoEShape, AoEShapeType } from '../../types/shape';
import { CONE_ANGLE_DEGREES, DEFAULT_MARKER_WIDTH, THIN_LINE_WIDTH } from '../../types/shape';
import type { GridType } from '../../types/map';
import type { DoorSegment, FogState, WallSegment } from '../../types/fog';
import type { MapToolMode } from '../../types/tool';
import { computeBackgroundFit, gridBoundsFor, stagePointToImage, type BackgroundFit } from '../../utils/mapFit';
import { toLocalVector, toVisualVector } from '../../utils/floorTransform';
import { snapShapeSize, snapToIntersection } from '../../utils/aoeGeometry';
import {
  ENCOUNTER_ENTRY_DRAG_MIME,
  FAVORITE_CREATURE_DRAG_MIME,
  TOKEN_DRAG_MIME,
  clientPointToStagePoint,
  type StagePoint,
} from '../../utils/tokenDrag';

interface MapCanvasProps {
  stageRef: RefObject<Konva.Stage | null>;
  /** Filled with a getter for the stored-space point at the centre of the current view - the
   * tap-to-place path (checklist F6.3), since HTML5 drag-and-drop never fires from touch. */
  viewCenterRef?: MutableRefObject<(() => StagePoint | null) | null>;
  backgroundImageSrc: string;
  tokens: PlacedToken[];
  onTokenMove: (id: string, x: number, y: number) => void;
  onTokenContextMenu: (token: PlacedToken, clientX: number, clientY: number) => void;
  onTokenStatsRequest: (token: PlacedToken) => void;
  onTokenSelect: (token: PlacedToken, additive: boolean) => void;
  selectedTokenIds: string[];
  onClearSelection: () => void;
  gridEnabled: boolean;
  gridSize: number;
  gridColor: string;
  gridThickness: number;
  gridType: GridType;
  shapes: AoEShape[];
  activeTool: MapToolMode;
  shapeColor: string;
  markerWidth: number;
  onShapeComplete: (shape: AoEShape) => void;
  onEraseShape: (shapeId: string) => void;
  /** The template picked up with the Select tool, if any - see MapOverlayLayer's handles. */
  selectedShapeId?: string | null;
  onSelectShape?: (shapeId: string | null) => void;
  /** A template was moved or resized (one call per drag). */
  onShapeChange?: (shape: AoEShape) => void;
  /** Snap template drafts to the grid: origin on an intersection, size in whole squares. Alt
   * while drawing draws freely. */
  snapShapes?: boolean;
  onDropToken: (tokenDefId: string, point: StagePoint) => void;
  onDropEncounterCreature?: (entryId: string, point: StagePoint) => void;
  onDropFavoriteCreature?: (creatureId: string, point: StagePoint) => void;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
  /** Bump to re-frame the authored canvas in the current viewport, discarding whatever the
   * DM has panned/zoomed to. Reset View uses it. It no longer recomputes the background fit
   * - that is a pure function of the authored size now, so there is nothing to reset. */
  fitResetEpoch?: number;
  // --- fog of war ---
  fog: FogState;
  walls: WallSegment[];
  doors: DoorSegment[];
  /** Line-of-sight polygons, flat [x,y,...] in image space, one per seeing token. */
  visionPolygons: number[][];
  showWalls: boolean;
  playerPreview: boolean;
  fogBrushRadius: number;
  /** Fires once per completed brush stroke, with every point the pointer
   * visited in image space - see the painting note in handleMouseUp. */
  onFogPaint: (imagePoints: StagePoint[], radius: number, reveal: boolean) => void;
  onWallComplete: (imagePoints: number[]) => void;
  onEraseWall: (wallId: string) => void;
  /** A door segment finished with the door tool, [x1,y1,x2,y2] in image space (FOG6). */
  onDoorComplete: (imagePoints: number[]) => void;
  onToggleDoor: (doorId: string) => void;
  onEraseDoor: (doorId: string) => void;
  /** Reports the background fit upward; MapPage needs it to run line-of-sight and to
   * place auto-detected walls. */
  onFitChange: (fit: BackgroundFit | null) => void;
  /** The canvas size this floor's tokens/shapes were authored against - see
   * MapFloor.authoredStage. Undefined on a floor that predates it. */
  authoredStage?: { width: number; height: number; fitScale?: number };
  /** Fired once for a floor that has no authored size yet, with the size to adopt. */
  onAuthoredStageResolved: (size: { width: number; height: number }) => void;
  /** Right-click on the map itself (not on a token), in viewport px - opens the map menu. */
  onCanvasContextMenu: (clientX: number, clientY: number) => void;
  /**
   * The player view (FOG5): nothing is editable, draggable, droppable or zoomable, walls and
   * doors are never drawn, tokens lose their DM-only badges, and a floor with no authored size
   * is never migrated (that write belongs to the DM's page). Everything that decides WHERE
   * things land - the authored-size fit and the Stage transform - is shared unchanged, which
   * is the whole reason the player view reuses this component instead of drawing its own.
   */
  readOnly?: boolean;
}

const MIN_DRAFT_SIZE = 6;

// Stable fallbacks for the player view, which never selects or edits templates.
const noopSelectShape = () => {};
const noopShapeChange = () => {};

const AOE_TOOL_TO_SHAPE: Partial<Record<MapToolMode, AoEShapeType>> = {
  'aoe-circle': 'circle',
  'aoe-cone': 'cone',
  'aoe-square': 'square',
  'aoe-rectangle': 'rectangle',
  'aoe-line': 'line',
  'aoe-line-thin': 'thin-line',
};

function isDraftBigEnough(shape: AoEShape): boolean {
  switch (shape.type) {
    case 'circle':
    case 'cone':
      return shape.radius > MIN_DRAFT_SIZE;
    case 'square':
      return Math.abs(shape.width ?? 0) > MIN_DRAFT_SIZE || Math.abs(shape.height ?? 0) > MIN_DRAFT_SIZE;
    case 'rectangle':
      return Math.abs(shape.width ?? 0) > MIN_DRAFT_SIZE && Math.abs(shape.height ?? 0) > MIN_DRAFT_SIZE;
    case 'line':
    case 'thin-line': {
      const pts = shape.points ?? [];
      const ex = pts[2] ?? 0;
      const ey = pts[3] ?? 0;
      return Math.hypot(ex, ey) > MIN_DRAFT_SIZE;
    }
    case 'freehand':
      return (shape.points?.length ?? 0) >= 4;
    default:
      return false;
  }
}

interface FloorTransform {
  pivot: StagePoint;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
}

/**
 * Converts a point in VISUAL (screen/rendered) stage space into LOCAL
 * (stored) space, undoing the same rotate+flip transform the render-time
 * Konva Group applies around `pivot`. Self-consistent with `toLocalVector`.
 */
function toLocalPoint(visual: StagePoint, t: FloorTransform): StagePoint {
  const v = toLocalVector(visual.x - t.pivot.x, visual.y - t.pivot.y, t);
  return { x: t.pivot.x + v.x, y: t.pivot.y + v.y };
}

/** The inverse of toLocalPoint: a stored-space point as drawn on screen. */
function toVisualPoint(local: StagePoint, t: FloorTransform): StagePoint {
  const v = toVisualVector(local.x - t.pivot.x, local.y - t.pivot.y, t);
  return { x: t.pivot.x + v.x, y: t.pivot.y + v.y };
}

/** Converts a freshly-drafted (visual-space) shape into local/stored space. */
function toStoredShape(shape: AoEShape, t: FloorTransform): AoEShape {
  const { x, y } = toLocalPoint({ x: shape.x, y: shape.y }, t);
  const result: AoEShape = { ...shape, x, y };

  if (shape.width !== undefined || shape.height !== undefined) {
    const v = toLocalVector(shape.width ?? 0, shape.height ?? 0, t);
    result.width = v.x;
    result.height = v.y;
  }

  if (shape.points) {
    const pts: number[] = [];
    for (let i = 0; i < shape.points.length; i += 2) {
      const v = toLocalVector(shape.points[i], shape.points[i + 1], t);
      pts.push(v.x, v.y);
    }
    result.points = pts;
  }

  if (shape.type === 'cone') {
    const angleRad = ((shape.rotation + CONE_ANGLE_DEGREES / 2) * Math.PI) / 180;
    const dir = toLocalVector(Math.cos(angleRad), Math.sin(angleRad), t);
    const newAngleDeg = (Math.atan2(dir.y, dir.x) * 180) / Math.PI;
    result.rotation = newAngleDeg - CONE_ANGLE_DEGREES / 2;
  }

  return result;
}

export function MapCanvas({
  stageRef,
  viewCenterRef,
  backgroundImageSrc,
  tokens,
  onTokenMove,
  onTokenContextMenu,
  onTokenStatsRequest,
  onTokenSelect,
  selectedTokenIds,
  onClearSelection,
  gridEnabled,
  gridSize,
  gridColor,
  gridThickness,
  gridType,
  shapes,
  activeTool,
  shapeColor,
  markerWidth,
  onShapeComplete,
  onEraseShape,
  selectedShapeId = null,
  onSelectShape,
  onShapeChange,
  snapShapes = false,
  onDropToken,
  onDropEncounterCreature,
  onDropFavoriteCreature,
  flippedHorizontal,
  flippedVertical,
  rotation,
  fitResetEpoch = 0,
  fog,
  walls,
  doors,
  visionPolygons,
  showWalls,
  playerPreview,
  fogBrushRadius,
  onFogPaint,
  onWallComplete,
  onEraseWall,
  onDoorComplete,
  onToggleDoor,
  onEraseDoor,
  onFitChange,
  authoredStage,
  onAuthoredStageResolved,
  onCanvasContextMenu,
  readOnly = false,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { width, height } = useResponsiveStageSize(containerRef);
  const { onWheel, onTouchMove, onTouchEnd } = useStagePanZoom();
  const [image] = useImage(backgroundImageSrc);

  const isRulerTool = activeTool === 'ruler';
  const isMarkerTool = activeTool === 'marker';
  const isAoEDrawTool = activeTool in AOE_TOOL_TO_SHAPE;
  const isDrawingTool = isAoEDrawTool || isMarkerTool;
  const isFogBrush = activeTool === 'fog-reveal' || activeTool === 'fog-hide';
  const isWallDraw = activeTool === 'wall-draw';
  const isDoorDraw = activeTool === 'door-draw';
  /** Wall and door drafting share one drag: press, drag, release a straight segment. */
  const isSegmentDraw = isWallDraw || isDoorDraw;

  const draftStart = useRef<StagePoint | null>(null);
  /** Whether the current template draft snaps - decided at pointer-down (Alt = free). */
  const draftSnaps = useRef(false);
  /** MP20: set when a pointer-up commits a template, so the Stage click that the same release
   * produces does not deselect the template the commit just selected. Cleared on every
   * pointer-down, so a release that produced no click cannot swallow a later one. */
  const swallowNextStageClick = useRef(false);
  const [draftShape, setDraftShape] = useState<AoEShape | null>(null);

  const rulerStart = useRef<StagePoint | null>(null);
  const [rulerLine, setRulerLine] = useState<{ start: StagePoint; end: StagePoint } | null>(null);

  const fogStroke = useRef<StagePoint[] | null>(null);
  const [fogPreview, setFogPreview] = useState<FogBrushStroke | null>(null);
  const wallStart = useRef<StagePoint | null>(null);
  const [draftWall, setDraftWall] = useState<number[] | null>(null);

  // EVERYTHING below is laid out against the AUTHORED canvas size, never the live one.
  //
  // Tokens, shapes and the grid are stored in raw stage pixels. If the background's fit were
  // computed from the live canvas, opening the map at any other window size would re-fit the
  // background while the tokens kept their old numbers - which is exactly the bug where a
  // token reappears somewhere else. Pinning the authored size makes the fit a pure function
  // of stored data, so a token's coordinates mean the same thing forever, and adapting to
  // the window that is actually open becomes one transform on the Stage (below) that moves
  // the background and the tokens together.
  const authoredW = authoredStage?.width ?? (width > 0 ? width : 0);
  const authoredH = authoredStage?.height ?? (height > 0 ? height : 0);
  const hasAuthored = authoredW > 0 && authoredH > 0;

  // A floor with no authored size yet is being opened for the first time since this became
  // viewport-independent: adopt the current canvas, which pins every existing token exactly
  // where it renders right now, and persist it so it never shifts again.
  useEffect(() => {
    if (!readOnly && !authoredStage && authoredW > 0 && authoredH > 0) {
      onAuthoredStageResolved({ width: authoredW, height: authoredH });
    }
  }, [readOnly, authoredStage, authoredW, authoredH, onAuthoredStageResolved]);

  // Memoised because it is a prop on EVERY layer. As a fresh object literal it changed
  // identity on each render, so react-konva re-applied it to all five Groups and Konva
  // marked all five layers dirty - including a full redraw of the scaled background bitmap -
  // every time anything on the page changed, e.g. a token moving.
  // Independent of rotation (F1.8 - see computeBackgroundFit): turning the floor is the
  // Group's rotation, never a rescale of the image under the tokens.
  const pinnedFitScale = authoredStage?.fitScale;
  const fit = useMemo(
    () => (image && hasAuthored ? computeBackgroundFit(authoredW, authoredH, image.width, image.height, pinnedFitScale) : null),
    [image, hasAuthored, authoredW, authoredH, pinnedFitScale],
  );

  // Flip and rotate pivot about the BACKGROUND IMAGE's centre (F1.1), read off the fit, so
  // the map turns about the middle of the map rather than the middle of the canvas. Today
  // the two coincide - computeBackgroundFit centres the contain-fit on the authored canvas -
  // which is exactly why this cannot move a token: for every stored floor the pivot is
  // numerically the same point it always was. Deriving it from the fit just stops that
  // being a coincidence that a future fit change (an anchored or offset background) would
  // silently break. Falls back to the canvas centre until the image has loaded.
  // Depends on the centre's NUMBERS, not on the fit object, so it keeps its identity.
  const pivotX = fit ? fit.x + (fit.imageWidth * fit.scale) / 2 : authoredW / 2;
  const pivotY = fit ? fit.y + (fit.imageHeight * fit.scale) / 2 : authoredH / 2;
  const flipPivot = useMemo(() => ({ x: pivotX, y: pivotY }), [pivotX, pivotY]);
  const transform: FloorTransform = { pivot: flipPivot, flippedHorizontal, flippedVertical, rotation };
  if (viewCenterRef) {
    // Same visual-stage maths as getStagePoint, for the middle of the stage instead of the pointer.
    viewCenterRef.current = () => {
      const stage = stageRef.current;
      if (!stage) return null;
      const scale = stage.scaleX() || 1;
      return toLocalPoint({ x: (stage.width() / 2 - stage.x()) / scale, y: (stage.height() / 2 - stage.y()) / scale }, transform);
    };
  }

  // Memoised for the same reason as flipPivot: it feeds the grid's line memo.
  const gridBounds = useMemo(() => gridBoundsFor(authoredW, authoredH, rotation, fit), [authoredW, authoredH, rotation, fit]);

  useEffect(() => {
    onFitChange(fit);
  }, [fit, onFitChange]);

  // Contain-fit the MAP IMAGE into whatever the window actually gives us. This is a Stage
  // transform, so it scales background, tokens, grid and fog as one - nothing moves relative
  // to anything else. Reapplied when the container resizes, the image loads, or Reset View
  // bumps the epoch, which does mean a resize re-frames the map; that is the same thing every
  // map viewer does, and the alternative is content drifting out of view.
  //
  // It frames the image, not the authored canvas. The image is itself contain-fitted into the
  // authored canvas, so fitting the canvas letterboxed it twice whenever the window's shape
  // differed from the one the floor was authored at - the map sat centred with gaps on all
  // four sides. The image's contain-fit is centred on the canvas, so its on-screen box is
  // centred on flipPivot, with width and height swapped at 90/270.
  const imageFrameW = fit ? (rotation === 90 || rotation === 270 ? fit.imageHeight : fit.imageWidth) * fit.scale : 0;
  const imageFrameH = fit ? (rotation === 90 || rotation === 270 ? fit.imageWidth : fit.imageHeight) * fit.scale : 0;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !hasAuthored || width <= 0 || height <= 0) return;
    const frameW = imageFrameW > 0 ? imageFrameW : authoredW;
    const frameH = imageFrameH > 0 ? imageFrameH : authoredH;
    const scale = Math.min(width / frameW, height / frameH);
    stage.scale({ x: scale, y: scale });
    // Centre the image's on-screen box, which is centred on the pivot (flip/rotate map it
    // onto itself about that point).
    stage.position({ x: width / 2 - pivotX * scale, y: height / 2 - pivotY * scale });
    stage.batchDraw();
  }, [stageRef, hasAuthored, authoredW, authoredH, imageFrameW, imageFrameH, width, height, fitResetEpoch, pivotX, pivotY]);

  const getStagePoint = (): StagePoint | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    const pointer = stage.getPointerPosition();
    if (!pointer) return null;
    const scale = stage.scaleX() || 1;
    return { x: (pointer.x - stage.x()) / scale, y: (pointer.y - stage.y()) / scale };
  };

  /** Visual stage point -> image-pixel space, the space walls and fog live in. */
  const getImagePoint = (): StagePoint | null => {
    if (!fit) return null;
    const visual = getStagePoint();
    if (!visual) return null;
    const local = toLocalPoint(visual, transform);
    return stagePointToImage(local.x, local.y, fit);
  };

  // The drawing tools listen to POINTER events (FOG7), not mouse ones. Konva emits pointer
  // events for mouse, pen and touch alike, whereas it never turns a touch into a mousedown -
  // so on the old onMouseDown wiring a finger could tap and drag tokens but not paint fog,
  // draw a wall, an AoE, a marker or a ruler. Only the PRIMARY pointer draws: a second
  // finger arriving means a pinch-zoom (useStagePanZoom, still on touch events), so it
  // abandons whatever the first finger had started rather than committing half a stroke.
  const cancelDraft = () => {
    fogStroke.current = null;
    setFogPreview(null);
    wallStart.current = null;
    setDraftWall(null);
    rulerStart.current = null;
    setRulerLine(null);
    draftStart.current = null;
    setDraftShape(null);
  };

  const handlePointerDown = (e: Konva.KonvaEventObject<PointerEvent>) => {
    swallowNextStageClick.current = false;
    if (!e.evt.isPrimary) {
      cancelDraft();
      return;
    }
    draftSnaps.current = snapShapes && gridSize > 0 && !e.evt.altKey;
    handleMouseDown();
  };

  const handlePointerMove = (e: Konva.KonvaEventObject<PointerEvent>) => {
    if (e.evt.isPrimary) handleMouseMove();
  };

  const handlePointerUp = (e: Konva.KonvaEventObject<PointerEvent>) => {
    if (e.evt.isPrimary) handleMouseUp();
  };

  const handleMouseDown = () => {
    if (isFogBrush) {
      const point = getImagePoint();
      if (!point) return;
      fogStroke.current = [point];
      setFogPreview({ points: [point], radius: fogBrushRadius, reveal: activeTool === 'fog-reveal' });
      return;
    }

    if (isSegmentDraw) {
      const point = getImagePoint();
      if (!point) return;
      wallStart.current = point;
      setDraftWall([point.x, point.y, point.x, point.y]);
      return;
    }

    const point = getStagePoint();
    if (!point) return;

    if (isRulerTool) {
      rulerStart.current = point;
      setRulerLine({ start: point, end: point });
      return;
    }

    if (!isDrawingTool) return;
    draftStart.current = point;

    if (isMarkerTool) {
      setDraftShape({
        id: 'draft',
        type: 'freehand',
        x: point.x,
        y: point.y,
        radius: 0,
        rotation: 0,
        color: shapeColor,
        points: [0, 0],
        strokeWidth: markerWidth,
      });
      return;
    }

    const type = AOE_TOOL_TO_SHAPE[activeTool];
    if (!type) return;
    // 5e templates start on a grid intersection. Snapped in LOCAL space, where the grid is
    // ruled, then mapped back to the visual space the draft is drawn in.
    const origin = draftSnaps.current ? toVisualPoint(snapToIntersection(toLocalPoint(point, transform), gridSize), transform) : point;
    draftStart.current = origin;
    setDraftShape({
      id: 'draft',
      type,
      x: origin.x,
      y: origin.y,
      radius: 0,
      rotation: 0,
      color: shapeColor,
      width: 0,
      height: 0,
      strokeWidth: type === 'thin-line' ? THIN_LINE_WIDTH : type === 'line' ? DEFAULT_MARKER_WIDTH : undefined,
      points: type === 'line' || type === 'thin-line' ? [0, 0] : undefined,
    });
  };

  const handleMouseMove = () => {
    if (isFogBrush) {
      if (!fogStroke.current) return;
      const point = getImagePoint();
      if (!point) return;
      fogStroke.current.push(point);
      setFogPreview({
        points: [...fogStroke.current],
        radius: fogBrushRadius,
        reveal: activeTool === 'fog-reveal',
      });
      return;
    }

    if (isSegmentDraw) {
      if (!wallStart.current) return;
      const point = getImagePoint();
      if (!point) return;
      setDraftWall([wallStart.current.x, wallStart.current.y, point.x, point.y]);
      return;
    }

    if (isRulerTool) {
      if (!rulerStart.current) return;
      const point = getStagePoint();
      if (!point) return;
      setRulerLine({ start: rulerStart.current, end: point });
      return;
    }

    if (!draftStart.current) return;
    const point = getStagePoint();
    if (!point) return;
    const dx = point.x - draftStart.current.x;
    const dy = point.y - draftStart.current.y;

    const snapDraft = draftSnaps.current;
    setDraftShape((prev) => {
      if (!prev) return prev;
      const next = nextDraft(prev);
      return snapDraft && next && next.type !== 'freehand' ? snapShapeSize(next, gridSize) : next;
    });

    function nextDraft(prev: AoEShape): AoEShape {
      switch (prev.type) {
        case 'freehand':
          return { ...prev, points: [...(prev.points ?? []), dx, dy] };
        case 'circle':
          return { ...prev, radius: Math.hypot(dx, dy) };
        case 'cone': {
          const radius = Math.hypot(dx, dy);
          const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
          return { ...prev, radius, rotation: angleDeg - CONE_ANGLE_DEGREES / 2 };
        }
        case 'square': {
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          return { ...prev, width: side * Math.sign(dx || 1), height: side * Math.sign(dy || 1) };
        }
        case 'rectangle':
          return { ...prev, width: dx, height: dy };
        case 'line':
        case 'thin-line':
          return { ...prev, points: [0, 0, dx, dy] };
        default:
          return prev;
      }
    }
  };

  const handleMouseUp = () => {
    // A brush stroke is applied to the stored mask ONCE, on release, rather than per
    // pointer-move: every floor mutation round-trips a PATCH through mapSync, and a single
    // drag across the map is easily 200 moves. The live feedback during the drag comes from
    // fogPreview, which the fog layer paints on top of the committed mask.
    if (isFogBrush) {
      const stroke = fogStroke.current;
      fogStroke.current = null;
      setFogPreview(null);
      if (stroke && stroke.length > 0) {
        onFogPaint(stroke, fogBrushRadius, activeTool === 'fog-reveal');
      }
      return;
    }

    if (isSegmentDraw) {
      const start = wallStart.current;
      wallStart.current = null;
      const draft = draftWall;
      setDraftWall(null);
      if (start && draft && Math.hypot(draft[2] - draft[0], draft[3] - draft[1]) > MIN_DRAFT_SIZE) {
        if (isDoorDraw) onDoorComplete(draft);
        else onWallComplete(draft);
      }
      return;
    }

    if (isRulerTool) {
      rulerStart.current = null;
      setRulerLine(null);
      return;
    }
    if (draftStart.current && draftShape && isDraftBigEnough(draftShape)) {
      const stored = toStoredShape(draftShape, transform);
      onShapeComplete({ ...stored, id: crypto.randomUUID() });
      swallowNextStageClick.current = true;
    }
    draftStart.current = null;
    setDraftShape(null);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const stage = stageRef.current;
    if (!containerRef.current || !stage) return;

    const entryId = e.dataTransfer.getData(ENCOUNTER_ENTRY_DRAG_MIME);
    if (entryId && onDropEncounterCreature) {
      const raw = clientPointToStagePoint(e.clientX, e.clientY, containerRef.current, stage);
      onDropEncounterCreature(entryId, toLocalPoint(raw, transform));
      return;
    }

    const favoriteCreatureId = e.dataTransfer.getData(FAVORITE_CREATURE_DRAG_MIME);
    if (favoriteCreatureId && onDropFavoriteCreature) {
      const raw = clientPointToStagePoint(e.clientX, e.clientY, containerRef.current, stage);
      onDropFavoriteCreature(favoriteCreatureId, toLocalPoint(raw, transform));
      return;
    }

    const tokenId = e.dataTransfer.getData(TOKEN_DRAG_MIME);
    if (!tokenId) return;
    const raw = clientPointToStagePoint(e.clientX, e.clientY, containerRef.current, stage);
    onDropToken(tokenId, toLocalPoint(raw, transform));
  };

  const handleTokenContextMenu = (token: PlacedToken, clientX: number, clientY: number) => {
    onTokenContextMenu(token, clientX, clientY);
  };

  // Clicking empty canvas (the stage itself, not a token/shape) clears the multi-select -
  // only fires when the event target IS the stage, so token clicks (handled in
  // MapObjectsLayer) never bubble into clearing the selection they just set.
  // A drag that started on empty canvas ends in a Stage click too; that one belongs to the
  // draw, not to "click empty canvas", and must not drop the template it just selected (MP20).
  const handleStageClick = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (swallowNextStageClick.current) {
      swallowNextStageClick.current = false;
      return;
    }
    if (e.target === e.target.getStage()) {
      onClearSelection();
      onSelectShape?.(null);
    }
  };

  // The browser's menu never opens over the map. A token's own right-click handler (Konva,
  // on the canvas element inside this box) runs first and calls preventDefault, which is how
  // this tells "right-clicked a token" (sidebar row) from "right-clicked the map" (map menu).
  const handleContainerContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const handledByToken = e.defaultPrevented;
    e.preventDefault();
    if (handledByToken) return;
    onCanvasContextMenu(e.clientX, e.clientY);
  };

  const cursor = readOnly || activeTool === 'select' ? 'default' : 'crosshair';

  return (
    <Box
      ref={containerRef}
      onDragOver={readOnly ? undefined : handleDragOver}
      onDrop={readOnly ? undefined : handleDrop}
      onContextMenu={readOnly ? (e) => e.preventDefault() : handleContainerContextMenu}
      sx={{
        flexGrow: 1,
        width: '100%',
        minHeight: 0,
        bgcolor: readOnly ? 'transparent' : 'background.paper',
        borderRadius: readOnly ? 0 : 2,
        overflow: 'hidden',
        touchAction: 'none',
        cursor,
      }}
    >
      <Stage
        ref={stageRef}
        // Never 0 (MP21): the box measures 0x0 before its first ResizeObserver callback and
        // whenever a Play pane collapses, and Konva sizes its shared buffer canvas from these.
        // A buffered shape (fill + stroke + opacity) then drawImage()s a 0-size canvas, which
        // throws InvalidStateError mid-draw.
        width={Math.max(1, width)}
        height={Math.max(1, height)}
        draggable={!readOnly && activeTool === 'select'}
        listening={!readOnly}
        onWheel={readOnly ? undefined : onWheel}
        onTouchMove={readOnly ? undefined : onTouchMove}
        onTouchEnd={readOnly ? undefined : onTouchEnd}
        onPointerDown={readOnly ? undefined : handlePointerDown}
        onPointerMove={readOnly ? undefined : handlePointerMove}
        onPointerUp={readOnly ? undefined : handlePointerUp}
        onPointerLeave={readOnly ? undefined : handlePointerUp}
        onPointerCancel={readOnly ? undefined : cancelDraft}
        onClick={readOnly ? undefined : handleStageClick}
        onTap={readOnly ? undefined : handleStageClick}
      >
        <MapBackgroundLayer
          src={backgroundImageSrc}
          fit={fit}
          flipPivot={flipPivot}
          flippedHorizontal={flippedHorizontal}
          flippedVertical={flippedVertical}
          rotation={rotation}
        />
        <MapObjectsLayer
          tokens={tokens}
          onTokenMove={onTokenMove}
          onTokenContextMenu={handleTokenContextMenu}
          onTokenStatsRequest={onTokenStatsRequest}
          onTokenSelect={onTokenSelect}
          selectedTokenIds={selectedTokenIds}
          flipPivot={flipPivot}
          flippedHorizontal={flippedHorizontal}
          flippedVertical={flippedVertical}
          rotation={rotation}
          readOnly={readOnly}
        />
        {/* The grid is laid out against the AUTHORED canvas, not the live one: it is content,
            and has to line up with the tokens standing on it whatever the window size. Its
            extent also covers the rotated image - see gridBoundsFor. */}
        <MapOverlayLayer
          gridBounds={gridBounds}
          gridEnabled={gridEnabled}
          gridSize={gridSize}
          gridColor={gridColor}
          gridThickness={gridThickness}
          gridType={gridType}
          shapes={shapes}
          draftShape={draftShape}
          eraserActive={activeTool === 'eraser'}
          onEraseShape={onEraseShape}
          rulerLine={rulerLine}
          shapesSelectable={!readOnly && activeTool === 'select' && !!onShapeChange}
          selectedShapeId={selectedShapeId}
          onSelectShape={onSelectShape ?? noopSelectShape}
          onShapeChange={onShapeChange ?? noopShapeChange}
          snapShapes={snapShapes}
          flipPivot={flipPivot}
          flippedHorizontal={flippedHorizontal}
          flippedVertical={flippedVertical}
          rotation={rotation}
        />
        {/* Fog sits above the grid and the tokens so that "preview as players see it" is
            honest. In the DM's own view the whole layer is translucent, so tokens and
            terrain stay readable underneath it. */}
        {fit && (
          <MapFogLayer
            fog={fog}
            fit={fit}
            visionPolygons={visionPolygons}
            brushPreview={fogPreview}
            playerPreview={playerPreview}
            flipPivot={flipPivot}
            flippedHorizontal={flippedHorizontal}
            flippedVertical={flippedVertical}
            rotation={rotation}
          />
        )}
        {fit && !readOnly && (
          <MapWallsLayer
            walls={walls}
            doors={doors}
            fit={fit}
            visible={showWalls}
            interactive={activeTool === 'wall-erase'}
            onEraseWall={onEraseWall}
            onEraseDoor={onEraseDoor}
            doorsToggleable={isDoorDraw || (activeTool === 'select' && showWalls)}
            onToggleDoor={onToggleDoor}
            draftWall={isDoorDraw ? null : draftWall}
            draftDoor={isDoorDraw ? draftWall : null}
            flipPivot={flipPivot}
            flippedHorizontal={flippedHorizontal}
            flippedVertical={flippedVertical}
            rotation={rotation}
          />
        )}
      </Stage>
    </Box>
  );
}
