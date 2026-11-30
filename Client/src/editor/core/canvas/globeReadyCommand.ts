/** "Make globe-ready" (Plan/10 GLB3), the editor half: pad an atlas map to 2:1 with the Phase 9
 * canvas resize and set `canvas.projection = 'equirect'`, as ONE undo step. Optionally the
 * padding is marked Unexplored (the Unexplored layer's 1:4 R8 mask, 255 = hidden) in the same
 * step. The padding itself is ocean: an atlas canvas with no land is sea, and the resize pads
 * every raster with zeros.
 *
 * The resize goes through `resize` - in the browser docOps.resizeCanvas (saves and takes the
 * automatic snapshot first, saves after), in node tests applyResize directly. A map that is
 * already 2:1 only flips the field (one small undo step, no snapshot: nothing is moved).
 *
 * Pure TS (no DOM, no Pixi): unit-tested in node with the real Editor. */
import type { Editor } from '../Editor';
import { UNEXPLORED_LAYER_ID, ensureUnexploredLayer } from '../document/unexplored';
import type { Anchor } from './resize';
import { applyResize, type ResizeExtras, type ResizeOutcome } from './resizeCommand';
import { paddingMaskRects, planGlobeReady, type GlobePosition, type GlobeReadyPlan } from './globeReady';

export const GLOBE_READY_LABEL = 'Make globe-ready';

export interface GlobeReadyOptions {
  /** Where the old map sits in the added space (default centre). */
  position?: Anchor | Partial<GlobePosition> | null;
  /** Mark the padding Unexplored (default true). */
  markUnexplored?: boolean;
}

export interface GlobeReadyOutcome {
  width: number;
  height: number;
  /** 'padded' = resized; 'flipped' = was 2:1, only the projection changed; 'unchanged' = already a globe map. */
  action: 'padded' | 'flipped' | 'unchanged';
  /** Image px rects that are new (padding). */
  padding: GlobeReadyPlan['padding'];
  /** Mask px marked Unexplored. */
  markedPx: number;
  resize: ResizeOutcome | null;
}

export type ResizeRunner = (editor: Editor, plan: NonNullable<GlobeReadyPlan['plan']>, label: string, extras: ResizeExtras) => Promise<ResizeOutcome>;

export async function applyGlobeReady(editor: Editor, opts: GlobeReadyOptions = {}, resize: ResizeRunner = applyResize): Promise<GlobeReadyOutcome> {
  const doc = editor.doc;
  if (doc.mode !== 'atlas') throw new Error('Only atlas maps can become globe maps (battlemaps stay flat).');
  const gp = planGlobeReady(doc.canvas, opts.position);
  const out: GlobeReadyOutcome = { width: gp.to.width, height: gp.to.height, action: 'unchanged', padding: gp.padding, markedPx: 0, resize: null };
  if (gp.tooBig) throw new Error(`A 2:1 globe of this map would be ${gp.to.width} x ${gp.to.height} px, over the ${16384} px limit. Crop or scale the map first.`);
  if (gp.already) {
    if (doc.canvas.projection === 'equirect') return out;
    await editor.patch(GLOBE_READY_LABEL, [{ path: ['canvas', 'projection'], value: 'equirect' }]);
    out.action = 'flipped';
    return out;
  }
  const mark = opts.markUnexplored !== false;
  // Before the resize, so the layer's store exists and is resized (any old blackout moves with the map).
  if (mark) await ensureUnexploredLayer(editor);
  out.resize = await resize(editor, gp.plan!, GLOBE_READY_LABEL, {
    canvas: { projection: 'equirect' },
    inGroup: mark
      ? async (ed) => {
          const store = ed.raster.get(UNEXPLORED_LAYER_ID);
          if (!store) return;
          const rects = paddingMaskRects(gp, store.scale);
          await ed.editRasterUnchecked(UNEXPLORED_LAYER_ID, GLOBE_READY_LABEL, (s) => {
            for (const r of rects) {
              if (r.width <= 0 || r.height <= 0) continue;
              s.writeRegion(r.x, r.y, r.width, r.height, new Uint8Array(r.width * r.height).fill(255), 'set');
              out.markedPx += r.width * r.height;
            }
          });
        }
      : undefined,
  });
  out.action = 'padded';
  return out;
}
