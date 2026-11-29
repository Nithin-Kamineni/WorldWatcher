/** "Detect walls from render" (Phase 7, decision 4's second button): the core half.
 *
 * The render and the HTTP request are browser work (editor/io/wallDetect.ts renders the shown
 * floor through EditorScene.renderRegion and POSTs it to `/api/wall-detect`, the existing OpenCV
 * pipeline); this module only holds that provider per editor - installed by the scene, like the
 * coast-field provider - and turns its answer into `opencv` candidates (autoWalls.ts). Node tests
 * install a fake. */
import type { Editor } from '../Editor';
import { appendDetectedWalls } from './autoWalls';

export type WallDetectMode = 'painted' | 'lineart';

export interface WallDetectRequest {
  mode: WallDetectMode;
  /** 5..95 (the server's single dial). */
  sensitivity: number;
}

export interface WallDetectResult {
  /** Flat [x, y, ...] polylines in the RENDER's pixel space. */
  polylines: number[][];
  /** Render px per map image px (the render is downscaled for big maps). */
  scale: number;
}

export interface WallDetectProvider {
  detect(req: WallDetectRequest): Promise<WallDetectResult>;
}

const providers = new WeakMap<Editor, WallDetectProvider>();

export function setWallDetectProvider(editor: Editor, p: WallDetectProvider | null): void {
  if (p) providers.set(editor, p);
  else providers.delete(editor);
}

export function hasWallDetect(editor: Editor): boolean {
  return providers.has(editor);
}

/** Render the shown floor, detect, append candidates. Resolves the number added. Throws when no
 * renderer is attached or the server refuses (OpenCV missing). */
export async function detectWallsFromRender(editor: Editor, req: Partial<WallDetectRequest> = {}): Promise<number> {
  const p = providers.get(editor);
  if (!p) throw new Error('The map is not drawing yet - wait for the graphics to start.');
  const res = await p.detect({ mode: req.mode ?? 'painted', sensitivity: Math.round(Math.min(95, Math.max(5, req.sensitivity ?? 50))) });
  return appendDetectedWalls(editor, res.polylines, res.scale);
}
