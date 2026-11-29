import { apiUpload } from '../client';
import type { ApiWallDetectResult } from '../types';

/** POST /wall-detect (Phase 7): OpenCV wall detection on an uploaded image - the map editor's
 * "Detect walls from render" sends a render of the shown floor. Polylines come back in the
 * uploaded image's pixel space. Server/app/api/routers/wall_detect.py. */
export const detectWallsInImage = (image: File, mode: 'painted' | 'lineart', sensitivity: number) =>
  apiUpload<ApiWallDetectResult>('/wall-detect', image, { mode, sensitivity });
