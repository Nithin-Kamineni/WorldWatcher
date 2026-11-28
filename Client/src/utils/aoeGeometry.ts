import type { AoEShape, AoEShapeType } from '../types/shape';
import { CONE_ANGLE_DEGREES, DEFAULT_MARKER_WIDTH, THIN_LINE_WIDTH } from '../types/shape';
import type { StagePoint } from './tokenDrag';

/* Geometry for treating a drawn AoE as a targeting tool: which tokens it covers, how big it is
   in feet, and how a draft snaps to the grid. Shapes and tokens are both stored in the floor's
   LOCAL stage space (they render in the same rotated/flipped Group), so no conversion is needed
   between them. */

/** Shapes that describe an area a spell fills. Lines count (Lightning Bolt); the thin line and
 * the freehand marker are annotations, not areas. */
export const TARGETABLE_SHAPE_TYPES: AoEShapeType[] = ['circle', 'cone', 'square', 'rectangle', 'line'];

export function isTargetableShape(shape: AoEShape): boolean {
  return TARGETABLE_SHAPE_TYPES.includes(shape.type);
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Whether the point (x, y) lies inside `shape`, widened by `margin` px on every side. The
 * margin is how a token counts as "in" a template it only partly overlaps: callers pass about
 * half the token's radius, so a token whose body is mostly inside is hit and one the template
 * merely grazes is not.
 */
export function isPointInShape(shape: AoEShape, x: number, y: number, margin = 0): boolean {
  switch (shape.type) {
    case 'circle':
      return Math.hypot(x - shape.x, y - shape.y) <= shape.radius + margin;
    case 'cone': {
      const dist = Math.hypot(x - shape.x, y - shape.y);
      if (dist > shape.radius + margin) return false;
      if (dist <= margin) return true;
      // Konva's Wedge starts at `rotation` and sweeps clockwise (y down) by the cone angle.
      const angle = (Math.atan2(y - shape.y, x - shape.x) * 180) / Math.PI;
      const rel = (((angle - shape.rotation) % 360) + 360) % 360;
      if (rel <= CONE_ANGLE_DEGREES) return true;
      if (margin <= 0) return false;
      // Just outside an edge: within `margin` of either edge ray counts.
      const edge = (deg: number) => {
        const rad = (deg * Math.PI) / 180;
        return distanceToSegment(x, y, shape.x, shape.y, shape.x + Math.cos(rad) * shape.radius, shape.y + Math.sin(rad) * shape.radius);
      };
      return Math.min(edge(shape.rotation), edge(shape.rotation + CONE_ANGLE_DEGREES)) <= margin;
    }
    case 'square':
    case 'rectangle': {
      const w = shape.width ?? 0;
      const h = shape.height ?? 0;
      const minX = Math.min(shape.x, shape.x + w) - margin;
      const maxX = Math.max(shape.x, shape.x + w) + margin;
      const minY = Math.min(shape.y, shape.y + h) - margin;
      const maxY = Math.max(shape.y, shape.y + h) + margin;
      return x >= minX && x <= maxX && y >= minY && y <= maxY;
    }
    case 'line':
    case 'thin-line': {
      const pts = shape.points ?? [];
      const half = (shape.strokeWidth ?? (shape.type === 'thin-line' ? THIN_LINE_WIDTH : DEFAULT_MARKER_WIDTH)) / 2;
      return (
        distanceToSegment(x, y, shape.x + (pts[0] ?? 0), shape.y + (pts[1] ?? 0), shape.x + (pts[2] ?? 0), shape.y + (pts[3] ?? 0)) <=
        half + margin
      );
    }
    default:
      return false;
  }
}

/** Ids of the tokens an area covers - a token is in when its centre is within the area widened
 * by half its own radius (see isPointInShape). */
export function tokensInsideShape<T extends { id: string; x: number; y: number; size: number }>(shape: AoEShape, tokens: T[]): T[] {
  if (!isTargetableShape(shape)) return [];
  return tokens.filter((t) => isPointInShape(shape, t.x, t.y, t.size / 4));
}

/** The size the DM thinks in: radius / side / length, in feet at 5 ft per grid square. */
export function shapeSizeFeet(shape: AoEShape, gridSize: number): string {
  if (!(gridSize > 0)) return '';
  const ft = (px: number) => Math.round((Math.abs(px) / gridSize) * 5);
  switch (shape.type) {
    case 'circle':
      return `${ft(shape.radius)} ft radius`;
    case 'cone':
      return `${ft(shape.radius)} ft cone`;
    case 'square':
      return `${ft(Math.max(Math.abs(shape.width ?? 0), Math.abs(shape.height ?? 0)))} ft cube`;
    case 'rectangle':
      return `${ft(shape.width ?? 0)} × ${ft(shape.height ?? 0)} ft`;
    case 'line':
    case 'thin-line': {
      const pts = shape.points ?? [];
      return `${ft(Math.hypot(pts[2] ?? 0, pts[3] ?? 0))} ft line`;
    }
    default:
      return '';
  }
}

/** Rounds a length to whole grid squares (5 ft steps), never below one square. */
export function snapLength(px: number, gridSize: number): number {
  if (!(gridSize > 0)) return px;
  const sign = px < 0 ? -1 : 1;
  return sign * Math.max(1, Math.round(Math.abs(px) / gridSize)) * gridSize;
}

/** The grid intersection nearest a point - where 5e templates originate. */
export function snapToIntersection(p: StagePoint, gridSize: number): StagePoint {
  if (!(gridSize > 0)) return p;
  return { x: Math.round(p.x / gridSize) * gridSize, y: Math.round(p.y / gridSize) * gridSize };
}

/**
 * Snaps a draft's SIZE to whole squares: radius for circles and cones, side for squares, width
 * and height for rectangles, length (keeping its direction) for lines. Lengths are invariant
 * under the floor's rotate/flip, so this is safe on a visual-space draft; the origin is snapped
 * separately, in local space, by the caller.
 */
export function snapShapeSize(shape: AoEShape, gridSize: number): AoEShape {
  if (!(gridSize > 0)) return shape;
  switch (shape.type) {
    case 'circle':
    case 'cone':
      return { ...shape, radius: snapLength(shape.radius, gridSize) };
    case 'square': {
      const side = snapLength(Math.max(Math.abs(shape.width ?? 0), Math.abs(shape.height ?? 0)), gridSize);
      return { ...shape, width: side * Math.sign(shape.width || 1), height: side * Math.sign(shape.height || 1) };
    }
    case 'rectangle':
      return { ...shape, width: snapLength(shape.width ?? 0, gridSize), height: snapLength(shape.height ?? 0, gridSize) };
    case 'line':
    case 'thin-line': {
      const pts = shape.points ?? [0, 0, 0, 0];
      const len = Math.hypot(pts[2] ?? 0, pts[3] ?? 0);
      if (len === 0) return shape;
      const k = snapLength(len, gridSize) / len;
      return { ...shape, points: [0, 0, (pts[2] ?? 0) * k, (pts[3] ?? 0) * k] };
    }
    default:
      return shape;
  }
}

/** Where a selected shape's resize handle sits, in its local space: the edge of a circle, the
 * tip of a cone's centre line, the far corner of a square/rectangle, the end of a line. */
export function resizeHandlePoint(shape: AoEShape): StagePoint {
  switch (shape.type) {
    case 'circle':
      return { x: shape.x + shape.radius, y: shape.y };
    case 'cone': {
      const rad = ((shape.rotation + CONE_ANGLE_DEGREES / 2) * Math.PI) / 180;
      return { x: shape.x + Math.cos(rad) * shape.radius, y: shape.y + Math.sin(rad) * shape.radius };
    }
    case 'square':
    case 'rectangle':
      return { x: shape.x + (shape.width ?? 0), y: shape.y + (shape.height ?? 0) };
    default: {
      const pts = shape.points ?? [];
      return { x: shape.x + (pts[2] ?? 0), y: shape.y + (pts[3] ?? 0) };
    }
  }
}

/** The shape after its resize handle is dragged to `p` (local space). A cone also turns to
 * face the handle, so the one handle both lengthens and aims it. */
export function resizeShapeTo(shape: AoEShape, p: StagePoint, gridSize: number, snap: boolean): AoEShape {
  const dx = p.x - shape.x;
  const dy = p.y - shape.y;
  let next: AoEShape;
  switch (shape.type) {
    case 'circle':
      next = { ...shape, radius: Math.hypot(dx, dy) };
      break;
    case 'cone':
      next = { ...shape, radius: Math.hypot(dx, dy), rotation: (Math.atan2(dy, dx) * 180) / Math.PI - CONE_ANGLE_DEGREES / 2 };
      break;
    case 'square': {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      next = { ...shape, width: side * Math.sign(dx || 1), height: side * Math.sign(dy || 1) };
      break;
    }
    case 'rectangle':
      next = { ...shape, width: dx, height: dy };
      break;
    default:
      next = { ...shape, points: [0, 0, dx, dy] };
  }
  return snap ? snapShapeSize(next, gridSize) : next;
}
