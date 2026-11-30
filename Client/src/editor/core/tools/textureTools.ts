/** Phase 3's multi-material texture brush and eraser (Plan/03 §5, Plan/06 §2): B / E while a
 * texture-paint layer is active (`brushForKey`). Options: size, hardness (soft..hard tip),
 * opacity, flow, spacing, jitter and the material - a SLOT index into the layer's material list
 * (paint/materials.ts), picked in the tool options or on the layer.
 *
 * A stroke is one Editor multi-store stroke (Editor.beginMultiStroke): raising one material
 * lowers the others in the same step, so it undoes as one. All randomness (jitter) is a hash of
 * the dab number, so the same samples give the same bytes. */
import type { Editor } from '../Editor';
import { getMaterial } from '../paint/materials';
import { SplatStroke, jitterOffset, type SplatDab } from '../paint/splatBrush';
import { materialsOf, texturePaintLayer } from '../paint/texturePaintActions';
import { newLayerMaterials } from '../paint/materials';
import { brushSpacing, customDab } from '../paint/customBrush';
import { brushDabs, dabShape, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import { brushPressure } from './pressure';
import type { PointerSample, Tool } from './types';

export const TEXTURE_BRUSH_ID = 'textureBrush';
export const TEXTURE_ERASER_ID = 'textureEraser';
export const TEXTURE_TOOL_ORDER = [TEXTURE_BRUSH_ID, TEXTURE_ERASER_ID];
export const isTextureTool = (id: string): boolean => id === TEXTURE_BRUSH_ID || id === TEXTURE_ERASER_ID;

const pressureOf = (s: PointerSample) => brushPressure(s);

function textureTool(id: string, erase: boolean): Tool {
  let sampler: DabSampler | null = null;
  let stroke: SplatStroke | null = null;
  let dabs = 0;
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    stroke = null;
    void editor.endStroke();
  };
  const dab = (editor: Editor, x: number, y: number, s: PointerSample): SplatDab => {
    const o = editor.toolOptions(id);
    const r = o.size / 2;
    const j = o.jitter ?? 0;
    const [jx, jy] = j > 0 ? jitterOffset(dabs) : [0, 0];
    dabs++;
    const cd = customDab(editor, x + jx * j * r, y + jy * j * r, r); // Phase 9 custom brush tip
    if (cd) return { x: cd.x, y: cd.y, radius: r, hardness: o.hardness, flow: (o.flow ?? 1) * pressureOf(s), tip: cd.tip, cos: cd.cos, sin: cd.sin };
    return { x: x + jx * j * r, y: y + jy * j * r, radius: r, hardness: o.hardness, flow: (o.flow ?? 1) * pressureOf(s) };
  };
  /** Every dab of one pointer sample goes down in ONE pass (SplatStroke.dabs, ED3a 2): same
   * bytes as dab-by-dab, each tile read and written once per move instead of once per dab. */
  const paint = (editor: Editor, pts: Iterable<{ x: number; y: number }>, s: PointerSample) => {
    if (!stroke) return;
    const list: SplatDab[] = [];
    const r = editor.toolOptions(id).size / 2;
    for (const p of pts) {
      const d = dab(editor, p.x, p.y, s);
      // Plan/10 §4.6: on the globe, the exact spherical cap (GLB-S3) plus a copy across the seam.
      for (const g of brushDabs(editor, d.x, d.y, r, 0)) list.push(g.stretch === 1 && g.shift === 0 && !g.sphere ? d : { ...d, x: g.x, y: g.y, ...dabShape(g) });
    }
    stroke.dabs(list);
  };
  return {
    id,
    label: erase ? 'Texture eraser' : 'Texture brush',
    hotkey: erase ? 'E' : 'B',
    group: 'paint',
    hint: erase ? 'Erase materials from the active texture layer' : 'Paint the picked material onto the active texture layer; materials blend softly',
    cursor: 'brush',
    layerKinds: ['texturePaint'],
    globe: true,
    options: {
      size: { min: 8, max: 2048, step: 8, default: 256 },
      hardness: { default: 0.3 },
      extra: [
        { key: 'opacity', label: 'Opacity', min: 0.05, max: 1, step: 0.05, default: 1, hint: 'The most one stroke can cover, however often it passes' },
        { key: 'flow', label: 'Flow', min: 0.02, max: 1, step: 0.02, default: 0.5, hint: 'How much each dab adds - low flow builds up gently' },
        { key: 'spacing', label: 'Spacing', min: 0.05, max: 1, step: 0.05, default: 0.2, hint: 'Gap between dabs, as a fraction of the radius' },
        { key: 'jitter', label: 'Jitter', min: 0, max: 1, step: 0.05, default: 0, hint: 'Scatter each dab by up to this fraction of the radius' },
      ],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      // AU6: a map with no texture layer gets one on the first stroke (its own "Add layer" step,
      // the same rule as the stamp, path and label tools) instead of refusing. The eraser never
      // creates one - there is nothing to erase.
      if (!erase && !texturePaintLayer(editor)) void editor.addLayer('texturePaint', 'Ground textures', { colour: '#8a7f6e', materials: newLayerMaterials(editor.doc.mode) });
      const layer = texturePaintLayer(editor);
      if (!layer) {
        editor.notify('Nothing to erase yet - paint with the texture brush (B) first.', 'info');
        return;
      }
      if (editor.activeLayerId !== layer.id) editor.setActiveLayer(layer.id);
      const materials = materialsOf(editor, layer);
      const o = editor.toolOptions(id);
      const slot = erase ? -1 : Math.min(materials.length - 1, Math.max(0, Math.round(o.material ?? 0)));
      const what = erase ? `Erase ${layer.name}` : `Paint ${getMaterial(materials[slot])?.name ?? 'material'} on ${layer.name}`;
      if (!editor.beginMultiStroke(layer.id, what)) return;
      stroke = new SplatStroke(editor, layer.id, materials.length, slot, o.opacity ?? 1);
      dabs = 0;
      sampler = strokeSamplerFor(editor, o.size / 2, brushSpacing(editor, Math.max(0.05, o.spacing ?? 0.2)));
      paint(editor, sampler.begin(s.x, s.y), s);
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      paint(editor, sampler.move(s.x, s.y), s);
    },
    onUp: (editor) => end(editor),
    onCancel: (editor) => end(editor),
  };
}

export function registerTextureTools(editor: Editor): void {
  editor.registerTool(textureTool(TEXTURE_BRUSH_ID, false));
  editor.registerTool(textureTool(TEXTURE_ERASER_ID, true));
}
