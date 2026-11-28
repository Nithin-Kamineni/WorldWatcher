import { lazy, Suspense } from 'react';
import type { MapCanvasProps } from './mapCanvasTypes';

export type { MapCanvasProps, MapStageHandle } from './mapCanvasTypes';

/** Code-split: the Pixi engine downloads with the first map, not with the app shell. */
const PixiMapCanvas = lazy(() => import('./PixiMapCanvas').then((m) => ({ default: m.PixiMapCanvas })));

declare global {
  interface Window {
    /** Renders of the play map canvas - the perf harness counts React work per token move. */
    __wwMapCanvasRenders?: number;
  }
}

/** The play map canvas (MapPage, the Play Map pane, the player view), rendered by PixiJS
 * (`PixiMapCanvas`, scene in `map/render/`). Konva was retired after Phase P
 * (Plan/phaseP-parity.md). */
export function MapCanvas(props: MapCanvasProps) {
  if (typeof window !== 'undefined') window.__wwMapCanvasRenders = (window.__wwMapCanvasRenders ?? 0) + 1;
  return (
    <Suspense fallback={null}>
      <PixiMapCanvas {...props} />
    </Suspense>
  );
}
