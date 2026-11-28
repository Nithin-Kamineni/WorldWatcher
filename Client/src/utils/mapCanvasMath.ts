/** The pure maths of the play-map canvas, shared by the Konva and the Pixi renderer so the two
 * cannot disagree about where anything lands (Phase P, Plan/phaseP-parity.md C1-C10, D1-D2).
 *
 * Spaces (CLAUDE.md "Map coordinates"):
 *   - LOCAL / stored stage px  - tokens, shapes, grid (pinned by authoredStage)
 *   - VISUAL stage px          - local after the floor's rotate + flip about the pivot
 *   - SCREEN px                - visual after the stage transform (scale + position)
 *   - IMAGE px                 - walls and fog, through the background fit
 * `mapCanvasMath.test.ts` round-trips all of them with rotation, flip and authoredStage. */
import type { AoEShape, AoEShapeType } from '../types/shape';
import { CONE_ANGLE_DEGREES, DEFAULT_MARKER_WIDTH, THIN_LINE_WIDTH } from '../types/shape';
import type { MapToolMode } from '../types/tool';
import { toLocalVector, toVisualVector } from './floorTransform';
import type { BackgroundFit } from './mapFit';
import type { StagePoint } from './tokenDrag';

export const MIN_DRAFT_SIZE = 6;

export const AOE_TOOL_TO_SHAPE: Partial<Record<MapToolMode, AoEShapeType>> = {
  'aoe-circle': 'circle',
  'aoe-cone': 'cone',
  'aoe-square': 'square',
  'aoe-rectangle': 'rectangle',
  'aoe-line': 'line',
  'aoe-line-thin': 'thin-line',
};

export interface FloorTransform {
  pivot: StagePoint;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
}

/** VISUAL stage point -> LOCAL (stored), undoing the floor's rotate + flip about the pivot. */
export function toLocalPoint(visual: StagePoint, t: FloorTransform): StagePoint {
  const v = toLocalVector(visual.x - t.pivot.x, visual.y - t.pivot.y, t);
  return { x: t.pivot.x + v.x, y: t.pivot.y + v.y };
}

/** The inverse of toLocalPoint: a stored-space point as drawn on screen. */
export function toVisualPoint(local: StagePoint, t: FloorTransform): StagePoint {
  const v = toVisualVector(local.x - t.pivot.x, local.y - t.pivot.y, t);
  return { x: t.pivot.x + v.x, y: t.pivot.y + v.y };
}

/** Stage transform: screen = visual * scale + (x, y). */
export interface StageView {
  scale: number;
  x: number;
  y: number;
}

export const screenToVisual = (p: StagePoint, v: StageView): StagePoint => ({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale });
export const visualToScreen = (p: StagePoint, v: StageView): StagePoint => ({ x: p.x * v.scale + v.x, y: p.y * v.scale + v.y });

/** The pivot every rotate/flip turns about: the background image's centre (F1.1), or the
 * authored canvas centre until the image is known. */
export function floorPivot(fit: BackgroundFit | null, authoredW: number, authoredH: number): StagePoint {
  return fit ? { x: fit.x + (fit.imageWidth * fit.scale) / 2, y: fit.y + (fit.imageHeight * fit.scale) / 2 } : { x: authoredW / 2, y: authoredH / 2 };
}

/** Contain-fit the IMAGE's on-screen box (sides swapped at 90/270) into the viewport, centred on
 * the pivot (C4). Falls back to the authored canvas before the image has loaded. */
export function frameStage(
  viewport: { width: number; height: number },
  fit: BackgroundFit | null,
  authored: { width: number; height: number },
  rotation: number | undefined,
  pivot: StagePoint,
): StageView {
  const sideways = rotation === 90 || rotation === 270;
  const frameW = fit ? (sideways ? fit.imageHeight : fit.imageWidth) * fit.scale : authored.width;
  const frameH = fit ? (sideways ? fit.imageWidth : fit.imageHeight) * fit.scale : authored.height;
  const scale = Math.min(viewport.width / Math.max(1, frameW), viewport.height / Math.max(1, frameH));
  return { scale, x: viewport.width / 2 - pivot.x * scale, y: viewport.height / 2 - pivot.y * scale };
}

/** Wheel zoom about a screen point, the Konva page's ×1.05 per notch clamped to 0.2-5 (N1). */
export const WHEEL_SCALE_BY = 1.05;
export const MIN_STAGE_SCALE = 0.2;
export const MAX_STAGE_SCALE = 5;
export function zoomStageAt(v: StageView, screen: StagePoint, newScale: number): StageView {
  const scale = Math.min(MAX_STAGE_SCALE, Math.max(MIN_STAGE_SCALE, newScale));
  const to = screenToVisual(screen, v);
  return { scale, x: screen.x - to.x * scale, y: screen.y - to.y * scale };
}

// ------------------------------------------------------------------------------ drafts

export function isDraftBigEnough(shape: AoEShape): boolean {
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
      return Math.hypot(pts[2] ?? 0, pts[3] ?? 0) > MIN_DRAFT_SIZE;
    }
    case 'freehand':
      return (shape.points?.length ?? 0) >= 4;
    default:
      return false;
  }
}

/** A brand-new template draft at `origin` (visual space). */
export function startDraft(type: AoEShapeType, origin: StagePoint, color: string): AoEShape {
  return {
    id: 'draft',
    type,
    x: origin.x,
    y: origin.y,
    radius: 0,
    rotation: 0,
    color,
    width: 0,
    height: 0,
    strokeWidth: type === 'thin-line' ? THIN_LINE_WIDTH : type === 'line' ? DEFAULT_MARKER_WIDTH : undefined,
    points: type === 'line' || type === 'thin-line' ? [0, 0] : undefined,
  };
}

export function startMarker(origin: StagePoint, color: string, width: number): AoEShape {
  return { id: 'draft', type: 'freehand', x: origin.x, y: origin.y, radius: 0, rotation: 0, color, points: [0, 0], strokeWidth: width };
}

/** The draft after the pointer moved (dx, dy) from its start. */
export function extendDraft(prev: AoEShape, dx: number, dy: number): AoEShape {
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

/** A freshly drafted (visual-space) shape in local/stored space. */
export function toStoredShape(shape: AoEShape, t: FloorTransform): AoEShape {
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
    result.rotation = (Math.atan2(dir.y, dir.x) * 180) / Math.PI - CONE_ANGLE_DEGREES / 2;
  }
  return result;
}

// ------------------------------------------------------------------------------ hit testing

/** Distance from p to segment ab. */
export function distanceToSegment(p: StagePoint, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / len2)) : 0;
  return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
}

/** Distance from p to a flat [x,y,...] polyline. */
export function distanceToPolyline(p: StagePoint, points: number[]): number {
  let best = Infinity;
  for (let i = 0; i + 3 < points.length; i += 2) best = Math.min(best, distanceToSegment(p, points[i], points[i + 1], points[i + 2], points[i + 3]));
  return best;
}

/** The topmost token under a LOCAL point (last drawn wins, like Konva's hit graph). */
export function hitToken<T extends { x: number; y: number; size: number }>(tokens: readonly T[], p: StagePoint): T | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (Math.hypot(p.x - t.x, p.y - t.y) <= t.size / 2) return t;
  }
  return null;
}

/** The nearest polyline within `tolerance` of p (same space as the points), or null. */
export function hitPolyline<T extends { points: number[] }>(items: readonly T[], p: StagePoint, tolerance: number): T | null {
  let best: T | null = null;
  let bestD = tolerance;
  for (let i = items.length - 1; i >= 0; i--) {
    const d = distanceToPolyline(p, items[i].points);
    if (d <= bestD) {
      best = items[i];
      bestD = d;
    }
  }
  return best;
}
