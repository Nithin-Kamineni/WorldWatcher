import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { assetIdFromFileUrl } from '../../api/client';
import { getAssetPyramid, requestAssetPyramid } from '../../api/resources/assets';
import { useResponsiveStageSize } from '../../hooks/useResponsiveStageSize';
import { PixiHost } from '../../engine/PixiHost';
import { PlayMapView, type PlayMapState } from '../../map/render/PlayMapView';
import type { BackgroundSource } from '../../map/render/background';
import { HANDLE_RADIUS, WALL_HIT_WIDTH } from '../../map/render/overlay';
import { useEffectiveHardware, useEditorUiStore } from '../../store/useEditorUiStore';
import type { AoEShape } from '../../types/shape';
import { DEFAULT_MARKER_WIDTH, THIN_LINE_WIDTH } from '../../types/shape';
import type { PlacedToken } from '../../types/token';
import { isPointInShape, isTargetableShape, resizeHandlePoint, resizeShapeTo, snapShapeSize, snapToIntersection } from '../../utils/aoeGeometry';
import {
  AOE_TOOL_TO_SHAPE,
  MIN_DRAFT_SIZE,
  WHEEL_SCALE_BY,
  distanceToPolyline,
  extendDraft,
  floorPivot,
  frameStage,
  hitPolyline,
  hitToken,
  isDraftBigEnough,
  screenToVisual,
  startDraft,
  startMarker,
  toLocalPoint,
  toStoredShape,
  toVisualPoint,
  zoomStageAt,
  type FloorTransform,
  type StageView,
} from '../../utils/mapCanvasMath';
import { computeBackgroundFit, gridBoundsFor, stagePointToImage, type BackgroundFit } from '../../utils/mapFit';
import { ENCOUNTER_ENTRY_DRAG_MIME, FAVORITE_CREATURE_DRAG_MIME, TOKEN_DRAG_MIME, clientPointToStagePoint, type StagePoint } from '../../utils/tokenDrag';
import { HardwareConsentDialog } from '../editor/HardwareConsentDialog';
import type { MapCanvasProps, MapStageHandle } from './mapCanvasTypes';

declare global {
  interface Window {
    /** Dev/e2e handle on the Pixi play map (perf harness, flows). */
    __wwPlayMap?: { view: PlayMapView; host: PixiHost };
  }
}

/** Pixels a press may wander before it counts as a drag (the old Konva canvas's click vs drag). */
const DRAG_SLOP = 3;
const DOUBLE_CLICK_MS = 400;

/** Background: the asset's pyramid when it has one, else the decoded image (and ask the
 * backend to build a pyramid for next time). Decoding is off the main thread. */
function useBackground(src: string): { source: BackgroundSource | null; width: number; height: number } {
  const [state, setState] = useState<{ src: string; source: BackgroundSource | null; width: number; height: number }>({ src: '', source: null, width: 0, height: 0 });
  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    (async () => {
      const assetId = assetIdFromFileUrl(src);
      const meta = assetId ? await getAssetPyramid(assetId).catch(() => null) : null;
      if (cancelled) return;
      if (assetId && meta) {
        setState({ src, source: { kind: 'pyramid', assetId, width: meta.width, height: meta.height, levels: meta.levels, tileSize: meta.tile_size }, width: meta.width, height: meta.height });
        return;
      }
      if (assetId) void requestAssetPyramid(assetId);
      // no-cache: a plain <img> load elsewhere may have cached this URL without CORS headers.
      const blob = await (await fetch(src, { cache: 'no-cache' })).blob();
      let bmp: ImageBitmap = await createImageBitmap(blob);
      const natW = bmp.width;
      const natH = bmp.height;
      const MAX = 8192;
      if (Math.max(natW, natH) > MAX) {
        const k = MAX / Math.max(natW, natH);
        const smaller = await createImageBitmap(bmp, { resizeWidth: Math.round(natW * k), resizeHeight: Math.round(natH * k), resizeQuality: 'high' });
        bmp.close();
        bmp = smaller;
      }
      if (cancelled) return bmp.close();
      setState({ src, source: { kind: 'image', bitmap: bmp, width: natW, height: natH }, width: natW, height: natH });
    })().catch(() => {
      if (!cancelled) setState({ src, source: null, width: 0, height: 0 });
    });
    return () => {
      cancelled = true;
    };
  }, [src]);
  return state.src === src ? state : { source: null, width: 0, height: 0 };
}

type Gesture =
  | { kind: 'none' }
  | { kind: 'pan'; lastX: number; lastY: number; moved: boolean }
  | { kind: 'token'; token: PlacedToken; startLocal: StagePoint; dragging: boolean }
  | { kind: 'shapeMove'; shape: AoEShape; startLocal: StagePoint; moved: boolean }
  | { kind: 'shapeResize'; shape: AoEShape }
  | { kind: 'click'; target: { type: 'shape' | 'wall' | 'door'; id: string } }
  | { kind: 'fog'; points: StagePoint[] }
  | { kind: 'segment'; start: StagePoint; end: StagePoint; door: boolean }
  | { kind: 'ruler'; start: StagePoint; end: StagePoint }
  | { kind: 'draft'; start: StagePoint; shape: AoEShape; snaps: boolean };

/** The play map on Pixi (Phase P). The only play-map canvas since Konva was retired - MapPage, the Play Map
 * pane and the player view don't change. See Plan/phaseP-parity.md for what it must match. */
export function PixiMapCanvas(props: MapCanvasProps) {
  const {
    stageRef,
    viewCenterRef,
    backgroundImageSrc,
    tokens,
    selectedTokenIds,
    gridEnabled,
    gridSize,
    gridColor,
    gridThickness,
    gridType,
    shapes,
    activeTool,
    selectedShapeId = null,
    onShapeChange,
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
    onFitChange,
    authoredStage,
    onAuthoredStageResolved,
    readOnly = false,
    lighting,
    lightingEnabled = true,
  } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const { width, height } = useResponsiveStageSize(containerRef);
  const hw = useEffectiveHardware();
  const consent = useEditorUiStore((s) => s.rememberedConsent ?? s.sessionConsent);
  const bg = useBackground(backgroundImageSrc);
  const viewRef = useRef<PlayMapView | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  // ---- the coordinate contract (CLAUDE.md "Map coordinates"; utils/mapCanvasMath)
  const authoredW = authoredStage?.width ?? (width > 0 ? width : 0);
  const authoredH = authoredStage?.height ?? (height > 0 ? height : 0);
  const hasAuthored = authoredW > 0 && authoredH > 0;
  useEffect(() => {
    if (!readOnly && !authoredStage && authoredW > 0 && authoredH > 0) onAuthoredStageResolved({ width: authoredW, height: authoredH });
  }, [readOnly, authoredStage, authoredW, authoredH, onAuthoredStageResolved]);
  const pinnedFitScale = authoredStage?.fitScale;
  const fit = useMemo<BackgroundFit | null>(
    () => (bg.width > 0 && hasAuthored ? computeBackgroundFit(authoredW, authoredH, bg.width, bg.height, pinnedFitScale) : null),
    [bg.width, bg.height, hasAuthored, authoredW, authoredH, pinnedFitScale],
  );
  useEffect(() => {
    onFitChange(fit);
  }, [fit, onFitChange]);
  const pv = floorPivot(fit, authoredW, authoredH);
  const pivot = useMemo(() => ({ x: pv.x, y: pv.y }), [pv.x, pv.y]);
  const transform = useMemo<FloorTransform>(() => ({ pivot, flippedHorizontal, flippedVertical, rotation }), [pivot, flippedHorizontal, flippedVertical, rotation]);
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const gridBounds = useMemo(() => gridBoundsFor(authoredW, authoredH, rotation, fit), [authoredW, authoredH, rotation, fit]);
  const grid = useMemo(() => ({ bounds: gridBounds, enabled: gridEnabled, size: gridSize, color: gridColor, thickness: gridThickness, type: gridType }), [gridBounds, gridEnabled, gridSize, gridColor, gridThickness, gridType]);

  // ---- stage view (what used to be the Konva Stage transform) + the stageRef adapter callers use
  const stageView = useRef<StageView>({ scale: 1, x: 0, y: 0 });
  const viewportRef = useRef({ width: 1, height: 1 });
  viewportRef.current = { width: Math.max(1, width), height: Math.max(1, height) };
  const setStageView = (v: StageView) => {
    stageView.current = v;
    viewRef.current?.setView(v);
  };
  useLayoutEffect(() => {
    const adapter = {
      scaleX: () => stageView.current.scale,
      x: () => stageView.current.x,
      y: () => stageView.current.y,
      width: () => viewportRef.current.width,
      height: () => viewportRef.current.height,
      scale: (s: { x: number; y: number }) => setStageView({ ...stageView.current, scale: s.x }),
      position: (p: { x: number; y: number }) => setStageView({ ...stageView.current, x: p.x, y: p.y }),
      batchDraw: () => viewRef.current?.invalidate(),
    };
    const target = stageRef as { current: unknown };
    target.current = adapter satisfies MapStageHandle;
    return () => {
      target.current = null;
    };
  }, [stageRef]);
  if (viewCenterRef) {
    viewCenterRef.current = () => {
      const v = stageView.current;
      return toLocalPoint(screenToVisual({ x: viewportRef.current.width / 2, y: viewportRef.current.height / 2 }, v), transformRef.current);
    };
  }

  // Frame the image in the viewport (C4): resize, image load, Reset View.
  useEffect(() => {
    if (!hasAuthored || width <= 0 || height <= 0) return;
    setStageView(frameStage({ width, height }, fit, { width: authoredW, height: authoredH }, rotation, pivot));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAuthored, authoredW, authoredH, width, height, fitResetEpoch, pivot.x, pivot.y, fit?.imageWidth, fit?.imageHeight, fit?.scale, rotation]);

  // ---- push drawn state into the view (it diffs by identity)
  useLayoutEffect(() => {
    viewRef.current?.setViewport(width, height);
  }, [width, height]);
  const state: PlayMapState = {
    background: bg.source,
    fit,
    transform,
    grid,
    tokens,
    selectedTokenIds,
    shapes,
    shapesSelectable: !readOnly && activeTool === 'select' && !!onShapeChange,
    selectedShapeId,
    fog,
    visionPolygons,
    playerPreview: readOnly || playerPreview,
    walls,
    doors,
    showWalls: !readOnly && showWalls,
    readOnly,
    lighting,
    lightingEnabled,
  };
  const stateRef = useRef(state);
  stateRef.current = state;
  useLayoutEffect(() => {
    viewRef.current?.setState(stateRef.current);
  });

  // ---- Pixi host lifecycle
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const view = new PlayMapView(hw.profile.gpuCacheBytes);
    viewRef.current = view;
    let detach: (() => void) | null = null;
    const host = new PixiHost(el, {
      preference: hw.renderer,
      appOptions: { autoStart: false, backgroundAlpha: 0, background: '#000000' },
      build: (app) => {
        view.build(app);
        view.setViewport(viewportRef.current.width, viewportRef.current.height);
        view.setView(stageView.current);
        view.setState(stateRef.current);
        app.canvas.setAttribute('data-testid', 'play-map-canvas');
        detach?.();
        detach = readOnly ? null : attachInput(app.canvas);
      },
      teardown: () => {
        detach?.();
        detach = null;
        view.teardown();
      },
      onLost: (r) => view.governor.contextLost(r),
      onRebuilt: () => view.governor.rebuilt(),
    });
    window.__wwPlayMap = { view, host };
    void host.start();
    return () => {
      detach?.();
      host.destroy();
      view.dispose();
      viewRef.current = null;
      if (window.__wwPlayMap?.view === view) delete window.__wwPlayMap;
    };
    // The renderer and readOnly pick a different setup; everything else flows through props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hw.renderer, readOnly]);

  // ---- input: DOM -> gestures, all in refs; React hears only the committed results
  function attachInput(canvas: HTMLCanvasElement): () => void {
    let gesture: Gesture = { kind: 'none' };
    let down: { x: number; y: number } | null = null;
    let swallowClick = false;
    let lastTokenClick: { id: string; at: number } | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; center: StagePoint } | null = null;

    const local = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const visualAt = (screen: StagePoint) => screenToVisual(screen, stageView.current);
    const localAt = (screen: StagePoint) => toLocalPoint(visualAt(screen), transformRef.current);
    const imageAt = (screen: StagePoint) => {
      const fit = fitRef.current;
      if (!fit) return null;
      const l = localAt(screen);
      return stagePointToImage(l.x, l.y, fit);
    };
    const v = () => viewRef.current;

    const cancel = () => {
      if (gesture.kind === 'token') v()?.endTokenDrag(gesture.token.id);
      if (gesture.kind === 'fog') v()?.setFogBrush(null);
      if (gesture.kind === 'segment') v()?.setWallDraft(null, false);
      if (gesture.kind === 'draft' || gesture.kind === 'ruler') v()?.setDraft(null, null);
      if (gesture.kind === 'shapeMove' || gesture.kind === 'shapeResize') v()?.setShapePreview(null);
      gesture = { kind: 'none' };
    };

    const hitShape = (p: StagePoint, list: readonly AoEShape[]): AoEShape | null => {
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        if (s.type === 'line' || s.type === 'thin-line' || s.type === 'freehand') {
          const w = s.strokeWidth ?? (s.type === 'thin-line' ? THIN_LINE_WIDTH : DEFAULT_MARKER_WIDTH);
          const pts = (s.points ?? []).map((n, j) => n + (j % 2 === 0 ? s.x : s.y));
          if (distanceToPolyline(p, pts) <= Math.max(20, w) / 2) return s;
        } else if (isPointInShape(s, p.x, p.y)) return s;
      }
      return null;
    };
    /** Wall/door hit in image px; the 14 px stage hit width converted through the fit. Only
     * drawn walls can be hit, as the Konva canvas did. */
    const hitWallOrDoor = (screen: StagePoint) => {
      const p = propsRef.current;
      const fit = fitRef.current;
      const img = imageAt(screen);
      if (!fit || !img || !p.showWalls) return null;
      const tol = WALL_HIT_WIDTH / 2 / fit.scale;
      const door = hitPolyline(p.doors, img, tol);
      if (door) return { type: 'door' as const, id: door.id };
      const wall = hitPolyline(p.walls, img, tol);
      return wall ? { type: 'wall' as const, id: wall.id } : null;
    };

    const onDown = (e: PointerEvent) => {
      const p = propsRef.current;
      swallowClick = false;
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 2) {
        // A second finger: pinch-zoom, and whatever the first one started is abandoned (FOG7).
        cancel();
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(b.x - a.x, b.y - a.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
        return;
      }
      if (!e.isPrimary || e.button === 2) return;
      canvas.setPointerCapture(e.pointerId);
      const screen = local(e);
      down = screen;
      const lp = localAt(screen);
      const tool = p.activeTool;
      const drawing = tool in AOE_TOOL_TO_SHAPE || tool === 'marker' || tool === 'ruler' || tool === 'fog-reveal' || tool === 'fog-hide' || tool === 'wall-draw';
      const doorsToggleable = tool === 'door-draw' || (tool === 'select' && p.showWalls);

      if (doorsToggleable || tool === 'wall-erase') {
        const hit = hitWallOrDoor(screen);
        if (hit && (tool === 'wall-erase' || hit.type === 'door')) {
          gesture = { kind: 'click', target: hit };
          return;
        }
      }
      if (tool === 'select' && p.onShapeChange) {
        const sel = p.shapes.find((s) => s.id === p.selectedShapeId);
        if (sel && isTargetableShape(sel)) {
          const h = resizeHandlePoint(sel);
          if (Math.hypot(lp.x - h.x, lp.y - h.y) <= HANDLE_RADIUS * 0.8 + 2) {
            gesture = { kind: 'shapeResize', shape: sel };
            return;
          }
        }
        for (let i = p.shapes.length - 1; i >= 0; i--) {
          const s = p.shapes[i];
          if (isTargetableShape(s) && Math.hypot(lp.x - s.x, lp.y - s.y) <= HANDLE_RADIUS + 2) {
            gesture = { kind: 'shapeMove', shape: s, startLocal: lp, moved: false };
            return;
          }
        }
      }
      if (tool === 'eraser') {
        const s = hitShape(lp, p.shapes);
        if (s) {
          gesture = { kind: 'click', target: { type: 'shape', id: s.id } };
          return;
        }
      }
      if (drawing) {
        // Tokens under a drawing tool: the press starts the draw; a press-and-release without
        // moving still selects the token on up (below).
        if (tool === 'fog-reveal' || tool === 'fog-hide') {
          const img = imageAt(screen);
          if (!img) return;
          gesture = { kind: 'fog', points: [img] };
          v()?.setFogBrush({ points: [img], radius: p.fogBrushRadius, reveal: tool === 'fog-reveal' });
          return;
        }
        if (tool === 'wall-draw') {
          const img = imageAt(screen);
          if (!img) return;
          gesture = { kind: 'segment', start: img, end: img, door: false };
          return;
        }
        const vp = visualAt(screen);
        if (tool === 'ruler') {
          gesture = { kind: 'ruler', start: vp, end: vp };
          return;
        }
        if (tool === 'marker') {
          gesture = { kind: 'draft', start: vp, shape: startMarker(vp, p.shapeColor, p.markerWidth), snaps: false };
          v()?.setDraft(gesture.shape, null);
          return;
        }
        const type = AOE_TOOL_TO_SHAPE[tool]!;
        const snaps = !!p.snapShapes && p.gridSize > 0 && !e.altKey;
        const origin = snaps ? toVisualPoint(snapToIntersection(toLocalPoint(vp, transformRef.current), p.gridSize), transformRef.current) : vp;
        gesture = { kind: 'draft', start: origin, shape: startDraft(type, origin, p.shapeColor), snaps };
        v()?.setDraft(gesture.shape, null);
        return;
      }
      if (tool === 'door-draw') {
        const img = imageAt(screen);
        if (!img) return;
        gesture = { kind: 'segment', start: img, end: img, door: true };
        return;
      }
      const token = hitToken(p.tokens, lp);
      if (token) {
        gesture = { kind: 'token', token, startLocal: lp, dragging: false };
        return;
      }
      gesture = tool === 'select' ? { kind: 'pan', lastX: screen.x, lastY: screen.y, moved: false } : { kind: 'none' };
    };

    const onMove = (e: PointerEvent) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, local(e));
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        let next = zoomStageAt(stageView.current, pinch.center, stageView.current.scale * (dist / Math.max(1, pinch.dist)));
        next = { ...next, x: next.x + center.x - pinch.center.x, y: next.y + center.y - pinch.center.y };
        pinch = { dist, center };
        setStageView(next);
        return;
      }
      if (!e.isPrimary) return;
      const p = propsRef.current;
      const screen = local(e);
      const far = down ? Math.hypot(screen.x - down.x, screen.y - down.y) > DRAG_SLOP : false;
      switch (gesture.kind) {
        case 'pan': {
          setStageView({ ...stageView.current, x: stageView.current.x + screen.x - gesture.lastX, y: stageView.current.y + screen.y - gesture.lastY });
          gesture.lastX = screen.x;
          gesture.lastY = screen.y;
          if (far) gesture.moved = true;
          return;
        }
        case 'token': {
          if (!gesture.dragging && !far) return;
          gesture.dragging = true;
          const lp = localAt(screen);
          v()?.dragToken(gesture.token.id, gesture.token.x + lp.x - gesture.startLocal.x, gesture.token.y + lp.y - gesture.startLocal.y);
          return;
        }
        case 'shapeMove': {
          if (!gesture.moved && !far) return;
          gesture.moved = true;
          const lp = localAt(screen);
          v()?.setShapePreview({ ...gesture.shape, x: gesture.shape.x + lp.x - gesture.startLocal.x, y: gesture.shape.y + lp.y - gesture.startLocal.y });
          return;
        }
        case 'shapeResize':
          v()?.setShapePreview(resizeShapeTo(gesture.shape, localAt(screen), p.gridSize, !!p.snapShapes));
          return;
        case 'fog': {
          const img = imageAt(screen);
          if (!img) return;
          gesture.points.push(img);
          v()?.setFogBrush({ points: gesture.points, radius: p.fogBrushRadius, reveal: p.activeTool === 'fog-reveal' });
          return;
        }
        case 'segment': {
          const img = imageAt(screen);
          if (!img) return;
          gesture.end = img;
          v()?.setWallDraft([gesture.start.x, gesture.start.y, img.x, img.y], gesture.door);
          return;
        }
        case 'ruler':
          gesture.end = visualAt(screen);
          v()?.setDraft(null, { start: gesture.start, end: gesture.end });
          return;
        case 'draft': {
          const vp = visualAt(screen);
          const next = extendDraft(gesture.shape, vp.x - gesture.start.x, vp.y - gesture.start.y);
          // extendDraft builds from the START every time except freehand, which appends.
          gesture.shape = gesture.snaps && next.type !== 'freehand' ? snapShapeSize(next, p.gridSize) : next;
          v()?.setDraft(gesture.shape, null);
          return;
        }
        default: {
          if (p.activeTool === 'select' && p.onShapeChange) {
            const lp = localAt(screen);
            const overHandle = p.shapes.some((s) => isTargetableShape(s) && Math.hypot(lp.x - s.x, lp.y - s.y) <= HANDLE_RADIUS);
            canvas.style.cursor = overHandle ? 'move' : '';
          }
        }
      }
    };

    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pinch) {
        if (pointers.size < 2) pinch = null;
        return;
      }
      if (!e.isPrimary) return;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      const p = propsRef.current;
      const screen = local(e);
      const moved = down ? Math.hypot(screen.x - down.x, screen.y - down.y) > DRAG_SLOP : false;
      const g = gesture;
      gesture = { kind: 'none' };
      const clickToken = () => {
        const t = hitToken(p.tokens, localAt(screen));
        if (!t) return false;
        const now = performance.now();
        if (lastTokenClick && lastTokenClick.id === t.id && now - lastTokenClick.at < DOUBLE_CLICK_MS) {
          lastTokenClick = null;
          p.onTokenStatsRequest(t);
        } else {
          lastTokenClick = { id: t.id, at: now };
          p.onTokenSelect(t, e.ctrlKey || e.metaKey);
        }
        return true;
      };
      const stageClick = () => {
        if (swallowClick) {
          swallowClick = false;
          return;
        }
        p.onClearSelection();
        p.onSelectShape?.(null);
      };
      switch (g.kind) {
        case 'token': {
          if (g.dragging) {
            const lp = localAt(screen);
            p.onTokenMove(g.token.id, g.token.x + lp.x - g.startLocal.x, g.token.y + lp.y - g.startLocal.y);
            // Back to the props position: the page may snap it, and the next props move it (T6).
            v()?.endTokenDrag(g.token.id);
          } else clickToken();
          return;
        }
        case 'pan':
          if (!g.moved && !clickToken()) stageClick();
          return;
        case 'shapeMove': {
          v()?.setShapePreview(null);
          if (!g.moved) {
            p.onSelectShape?.(g.shape.id);
            return;
          }
          const lp = localAt(screen);
          const at = { x: g.shape.x + lp.x - g.startLocal.x, y: g.shape.y + lp.y - g.startLocal.y };
          p.onSelectShape?.(g.shape.id);
          p.onShapeChange?.({ ...g.shape, ...(p.snapShapes ? snapToIntersection(at, p.gridSize) : at) });
          return;
        }
        case 'shapeResize': {
          v()?.setShapePreview(null);
          p.onShapeChange?.(resizeShapeTo(g.shape, localAt(screen), p.gridSize, !!p.snapShapes));
          return;
        }
        case 'click': {
          if (moved) return;
          if (g.target.type === 'shape') p.onEraseShape(g.target.id);
          else if (g.target.type === 'wall') p.onEraseWall(g.target.id);
          else if (p.activeTool === 'wall-erase') p.onEraseDoor(g.target.id);
          else p.onToggleDoor(g.target.id);
          return;
        }
        case 'fog': {
          v()?.setFogBrush(null);
          // ONE paint per stroke, on release (every floor write is a PATCH).
          if (g.points.length) p.onFogPaint(g.points, p.fogBrushRadius, p.activeTool === 'fog-reveal');
          if (!moved && !clickToken()) stageClick();
          return;
        }
        case 'segment': {
          v()?.setWallDraft(null, false);
          const len = Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y);
          if (len > MIN_DRAFT_SIZE) {
            const pts = [g.start.x, g.start.y, g.end.x, g.end.y];
            if (g.door) p.onDoorComplete(pts);
            else p.onWallComplete(pts);
          } else if (!clickToken()) stageClick();
          return;
        }
        case 'ruler':
          v()?.setDraft(null, null);
          if (!moved && !clickToken()) stageClick();
          return;
        case 'draft': {
          v()?.setDraft(null, null);
          if (isDraftBigEnough(g.shape)) {
            p.onShapeComplete({ ...toStoredShape(g.shape, transformRef.current), id: crypto.randomUUID() });
            // The release that ends a draw is not "click empty canvas" (MP20).
            swallowClick = true;
            return;
          }
          if (!clickToken()) stageClick();
          return;
        }
        default:
          if (!moved && !clickToken()) stageClick();
      }
    };

    const onCancel = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      pinch = null;
      cancel();
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = stageView.current.scale;
      setStageView(zoomStageAt(stageView.current, local(e), e.deltaY > 0 ? s / WHEEL_SCALE_BY : s * WHEEL_SCALE_BY));
    };

    // A token's right-click opens its menu and marks the event handled, so the container's
    // handler does not also open the map menu (T8, P2).
    const onContext = (e: MouseEvent) => {
      const p = propsRef.current;
      const t = hitToken(p.tokens, localAt(local(e)));
      if (!t) return;
      e.preventDefault();
      p.onTokenContextMenu(t, e.clientX, e.clientY);
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContext);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
    };
  }

  // ---- page integration (P1-P5), same as the retired Konva canvas
  const stageLike = { x: () => stageView.current.x, y: () => stageView.current.y, scaleX: () => stageView.current.scale };
  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const point = toLocalPoint(clientPointToStagePoint(e.clientX, e.clientY, el, stageLike), transform);
    const entryId = e.dataTransfer.getData(ENCOUNTER_ENTRY_DRAG_MIME);
    if (entryId && props.onDropEncounterCreature) return props.onDropEncounterCreature(entryId, point);
    const fav = e.dataTransfer.getData(FAVORITE_CREATURE_DRAG_MIME);
    if (fav && props.onDropFavoriteCreature) return props.onDropFavoriteCreature(fav, point);
    const tokenId = e.dataTransfer.getData(TOKEN_DRAG_MIME);
    if (tokenId) props.onDropToken(tokenId, point);
  };
  const handleContainerContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const handledByToken = e.defaultPrevented;
    e.preventDefault();
    if (!handledByToken) props.onCanvasContextMenu(e.clientX, e.clientY);
  };

  return (
    <Box
      ref={containerRef}
      data-renderer="pixi"
      onDragOver={readOnly ? undefined : (e) => (e.preventDefault(), (e.dataTransfer.dropEffect = 'copy'))}
      onDrop={readOnly ? undefined : handleDrop}
      onContextMenu={readOnly ? (e) => e.preventDefault() : handleContainerContextMenu}
      sx={{
        position: 'relative',
        flexGrow: 1,
        width: '100%',
        minHeight: 0,
        bgcolor: readOnly ? 'transparent' : 'background.paper',
        borderRadius: readOnly ? 0 : 2,
        overflow: 'hidden',
        touchAction: 'none',
        cursor: readOnly || activeTool === 'select' ? 'default' : 'crosshair',
        '& canvas': { position: 'absolute', inset: 0 },
      }}
    >
      {!readOnly && consent === null && <HardwareConsentDialog open />}
    </Box>
  );
}
