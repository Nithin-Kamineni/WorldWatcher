import type { GridType } from '../types/map';
import { TOKEN_SQUARE_FILL } from '../types/token';

/**
 * Where a token dropped at (x, y) lands with "Snap tokens to grid" on (F1.2).
 *
 * Works in the same stage-local space the grid is ruled in (MapOverlayLayer's
 * buildSquareGridLines / buildHexCenters, both anchored at the origin), so a snapped token
 * sits on exactly the lines the DM sees.
 *
 * Square grids follow the 5e footprint: a token covering an odd number of squares (Medium 1,
 * Huge 3) centres in a square; an even one (Large 2, Gargantuan 4) centres on a grid
 * intersection so it covers whole squares. Anything under a square (Tiny) centres in one.
 * Hex grids snap to the nearest hex centre.
 */
export function snapTokenToGrid(
  x: number,
  y: number,
  tokenSize: number,
  gridSize: number,
  gridType: GridType,
): { x: number; y: number } {
  if (!(gridSize > 0)) return { x, y };
  if (gridType === 'hex') return nearestHexCentre(x, y, gridSize);

  const squares = Math.max(1, Math.round(tokenSize / (gridSize * TOKEN_SQUARE_FILL)));
  const offset = squares % 2 === 1 ? gridSize / 2 : 0;
  return {
    x: Math.round((x - offset) / gridSize) * gridSize + offset,
    y: Math.round((y - offset) / gridSize) * gridSize + offset,
  };
}

/** Same lattice as MapOverlayLayer.buildHexCenters: pointy-top hexes of radius gridSize/2,
 * rows 0.75 hex-heights apart, odd rows shifted half a hex right. */
function nearestHexCentre(x: number, y: number, gridSize: number): { x: number; y: number } {
  const radius = gridSize / 2;
  const hexWidth = Math.sqrt(3) * radius;
  const vertSpacing = 2 * radius * 0.75;
  const approxRow = Math.round(y / vertSpacing);
  let best = { x, y };
  let bestDist = Infinity;
  // The nearest centre is always in the nearest row or one of its neighbours.
  for (let row = approxRow - 1; row <= approxRow + 1; row++) {
    const cy = row * vertSpacing;
    const xOffset = Math.abs(row % 2) === 1 ? hexWidth / 2 : 0;
    const cx = Math.round((x - xOffset) / hexWidth) * hexWidth + xOffset;
    const dist = (cx - x) ** 2 + (cy - y) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = { x: cx, y: cy };
    }
  }
  return best;
}
