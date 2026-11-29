/** "Detect walls from render" - the browser half (Phase 7; core/battle/wallDetect.ts is the core
 * half). Renders the shown floor through `EditorScene.renderRegion` - scaled so the long edge is at
 * most RENDER_EDGE px (the server works at 1400 px anyway), WITHOUT the grid (its lines would trace
 * as walls) and without any editor UI - encodes it as PNG and POSTs it to `/api/wall-detect`.
 * Installed per scene by EditorScene, like the coast-field provider. */
import { detectWallsInImage } from '../../api/resources/wallDetect';
import type { Editor } from '../core/Editor';
import { setWallDetectProvider } from '../core/battle/wallDetect';
import type { EditorScene } from '../render/EditorScene';

const RENDER_EDGE = 2048;

async function toPng(pixels: Uint8Array, w: number, h: number): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas for the render.');
  const img = ctx.createImageData(w, h);
  img.data.set(pixels.subarray(0, w * h * 4));
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('Could not encode the render.');
  return new File([blob], 'render.png', { type: 'image/png' });
}

export function installWallDetect(editor: Editor, scene: EditorScene): () => void {
  setWallDetectProvider(editor, {
    async detect(req) {
      const { width, height } = editor.doc.canvas;
      const scale = Math.min(1, RENDER_EDGE / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const savedGrid = scene.exportGrid;
      scene.exportGrid = false;
      let pixels: Uint8Array;
      try {
        pixels = scene.renderRegion(0, 0, w, h, scale);
      } finally {
        scene.exportGrid = savedGrid;
      }
      const file = await toPng(pixels, w, h);
      const res = await detectWallsInImage(file, req.mode, req.sensitivity);
      // The server reports the size it read; map its px back through that.
      const s = res.image_width > 0 ? res.image_width / width : scale;
      return { polylines: res.polylines, scale: s };
    },
  });
  return () => setWallDetectProvider(editor, null);
}
