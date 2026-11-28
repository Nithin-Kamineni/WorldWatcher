import { useMemo, useRef } from 'react';
import type { DoorSegment, WallSegment } from '../types/fog';
import type { PlacedToken } from '../types/token';
import { stagePointToImage, type BackgroundFit } from '../utils/mapFit';
import { computeVisibilityPolygon, sightBlockingSegments, type VisibilitySegment } from '../utils/visibility';

/**
 * Line-of-sight polygons (image space) for every seeing token on a floor, for the player view
 * (FOG5). Same rules as MapPage's own memo - every token is a sight source at the default
 * range, an explicit `visionRadius` (including 0 = Blind) wins, closed doors block like walls -
 * and the same per-token cache, so a token that did not move reuses its polygon and the sweep
 * only reruns for the one that did. MapPage keeps its inline version because its turn-
 * perspective display reads that cache directly; this is the standalone equivalent.
 */
export function useVisionPolygons(
  tokens: PlacedToken[] | undefined,
  walls: WallSegment[] | undefined,
  doors: DoorSegment[] | undefined,
  fit: BackgroundFit | null,
  enabled: boolean,
  defaultRadius: number,
): number[][] {
  const cache = useRef<{
    walls: WallSegment[] | undefined;
    doors: DoorSegment[] | undefined;
    segments: VisibilitySegment[];
    byToken: Map<string, { key: string; polygon: number[] }>;
  }>({ walls: undefined, doors: undefined, segments: [], byToken: new Map() });

  return useMemo(() => {
    if (!fit || !enabled || !tokens) return [];
    const c = cache.current;
    if (c.walls !== walls || c.doors !== doors) {
      c.walls = walls;
      c.doors = doors;
      c.segments = sightBlockingSegments(walls ?? [], doors ?? []);
      c.byToken.clear();
    }
    const live = new Set<string>();
    const polygons: number[][] = [];
    for (const token of tokens) {
      const radius = token.visionRadius ?? defaultRadius;
      if (!(radius > 0)) continue;
      live.add(token.id);
      const key = `${token.x}:${token.y}:${radius}:${fit.scale}:${fit.x}:${fit.y}`;
      const cached = c.byToken.get(token.id);
      if (cached && cached.key === key) {
        if (cached.polygon.length >= 6) polygons.push(cached.polygon);
        continue;
      }
      const origin = stagePointToImage(token.x, token.y, fit);
      const polygon = computeVisibilityPolygon(origin.x, origin.y, radius / fit.scale, c.segments);
      c.byToken.set(token.id, { key, polygon });
      if (polygon.length >= 6) polygons.push(polygon);
    }
    for (const id of c.byToken.keys()) {
      if (!live.has(id)) c.byToken.delete(id);
    }
    return polygons;
  }, [tokens, walls, doors, fit, enabled, defaultRadius]);
}
