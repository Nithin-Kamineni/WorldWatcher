/** Phase 3's freshwater tools (Plan/03 §4, Wonderdraft's water tools):
 *
 *   Freshwater brush W / Freshwater eraser Shift+W - always the map-wide freshwater mask
 *     (document/freshwater.ts), whatever layer is active, with the land brush's seeded ragged-edge
 *     "roughness". Painting over the sea changes nothing visible (the shader masks freshwater to
 *     land), so a river can run straight into the sea.
 *   Lake K - click to place a procedural lake (procgen/lake.ts: size, roughness, detail, seed).
 *     The shoreline it will draw follows the cursor as a live preview; each placement advances
 *     the seed, so the next click makes a different lake. One undo step per lake.
 *
 * All noise is seeded and in world space, so the same samples give the same bytes. */
import { ensureFreshwaterLayer, findFreshwaterLayer } from '../document/freshwater';
import type { Editor } from '../Editor';
import { addLake } from '../procgen/applyLake';
import { landLayerId } from '../procgen/applyLandmass';
import { LAKE_DEFAULTS, LAKE_SIZE_MAX, LAKE_SIZE_MIN, nextLakeSeed, type LakeParams } from '../procgen/lake';
import { terrainNoise } from '../raster/noise';
import { brushDabs, dabShape, dabStretch, globeBrushActive, seamNoise, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import { brushPressure } from './pressure';
import type { PointerSample, Tool } from './types';

export const FRESHWATER_TOOL_ORDER = ['freshwaterBrush', 'freshwaterEraser', 'lake'] as const;

/** Its own seed, so freshwater edges don't wobble in step with the land brush's. */
const FRESHWATER_NOISE_SEED = 0xf7e5;

const pressureOf = (s: PointerSample) => brushPressure(s);

function freshwaterBrush(id: 'freshwaterBrush' | 'freshwaterEraser', mode: 'add' | 'erase'): Tool {
  const noise = terrainNoise(FRESHWATER_NOISE_SEED, 48);
  let sampler: DabSampler | null = null;
  /** Did this stroke reach any land? Freshwater only draws on land, so a stroke over the sea (or
   * on a map with no land yet) changes nothing on screen - say so instead of failing silently. */
  let touchedLand = false;
  const dab = (editor: Editor, x: number, y: number, s: PointerSample) => {
    const o = editor.toolOptions(id);
    if (mode === 'add' && !touchedLand) touchedLand = landUnder(editor, x, y, o.size / 2);
    // Plan/10 §4.6: on the globe, the latitude ellipse plus a copy across the seam.
    for (const g of brushDabs(editor, x, y, o.size / 2)) {
      editor.strokeDab({ x: g.x, y: g.y, radius: o.size / 2, hardness: o.hardness, mode, strength: o.strength * pressureOf(s), roughness: o.roughness ?? 0, noise: seamNoise(noise, g.shift), ...dabShape(g) });
    }
  };
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    void editor.endStroke();
    if (mode === 'add' && !touchedLand) {
      editor.notify(
        landLayerId(editor)
          ? 'Freshwater only shows on land - that stroke was over the sea. Paint lakes and rivers onto land.'
          : 'This map has no land layer, so freshwater has nothing to show on.',
        'info',
      );
    }
  };
  return {
    id,
    label: mode === 'add' ? 'Freshwater brush' : 'Freshwater eraser',
    hotkey: mode === 'add' ? 'W' : 'Shift+W',
    // Phase 7: on a battlemap W / Shift+W are the wall tools; freshwater stays on the rail there.
    hotkeyByMode: { battlemap: '' },
    group: 'land',
    hint: mode === 'add' ? 'Paint lakes and rivers onto the land (always the freshwater mask)' : 'Erase lakes and rivers back to land',
    cursor: 'brush',
    layerKinds: ['freshwater'],
    globe: true,
    options: {
      size: { min: 4, max: 1024, step: 4, default: 64 },
      hardness: { default: 0.6 },
      strength: { default: 1 },
      extra: [{ key: 'roughness', label: 'Roughness', min: 0, max: 1, step: 0.05, default: 0.3, hint: 'Ragged, noisy banks' }],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      // Older maps get the layer on first use (writeDoc, synchronous in effect).
      void ensureFreshwaterLayer(editor);
      const layer = findFreshwaterLayer(editor.doc);
      if (!layer) return;
      if (editor.activeLayerId !== layer.id) editor.setActiveLayer(layer.id);
      if (!editor.beginStroke(layer.id, mode === 'add' ? 'Paint freshwater' : 'Erase freshwater')) return;
      touchedLand = false;
      sampler = strokeSamplerFor(editor, editor.toolOptions(id).size / 2, 0.25);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, s);
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, s);
    },
    onUp: end,
    onCancel: end,
  };
}

/** Any land under a dab: its centre and four points at 70% of its radius (cheap; once a stroke has
 * found land it stops asking). */
function landUnder(editor: Editor, x: number, y: number, r: number): boolean {
  const id = landLayerId(editor);
  if (!id) return false;
  const land = editor.rasterFor(id);
  const k = r * 0.7;
  for (const [dx, dy] of [[0, 0], [k, 0], [-k, 0], [0, k], [0, -k]]) if (land.sample(x + dx, y + dy) >= 128) return true;
  return false;
}

// ------------------------------------------------------------------------------ lake

/** The lake tool's live preview: where the pointer is hovering (world px). UI state only (never
 * journaled). The scene's FreshwaterRenderer draws the shoreline `lakeOutline(lakeParamsAt(...))`
 * for it, recomputed only when the point or the tool options change. Keyed by editor. */
export interface LakePreview {
  point: { x: number; y: number } | null;
  version: number;
}
const previews = new WeakMap<object, LakePreview>();

export function getLakePreview(editor: object): LakePreview {
  let p = previews.get(editor);
  if (!p) previews.set(editor, (p = { point: null, version: 0 }));
  return p;
}

/** The lake the tool would place at a point with its current options. On the globe (Plan/10
 * GLB-S3) it is stretched east-west by its latitude (`dabStretch` of its widest reach, so it never
 * spans more than half the map) - round on the sphere; the preview outline follows. */
export function lakeParamsAt(editor: Editor, x: number, y: number): LakeParams {
  const o = editor.toolOptions('lake');
  const p: LakeParams = { x, y, size: o.size, roughness: o.roughness ?? LAKE_DEFAULTS.roughness, detail: o.detail ?? LAKE_DEFAULTS.detail, seed: o.seed ?? 1 };
  if (globeBrushActive(editor)) {
    const { width, height } = editor.doc.canvas;
    const reach = (p.size / 2) * (1 + 0.5 * p.roughness);
    const sx = dabStretch(y, reach, width, height);
    if (sx > 1) p.stretchX = sx;
  }
  return p;
}

function lakeTool(): Tool {
  const setPoint = (editor: Editor, point: { x: number; y: number } | null) => {
    const st = getLakePreview(editor);
    if (!point && !st.point) return;
    st.point = point;
    st.version++;
  };
  return {
    id: 'lake',
    label: 'Lake',
    hotkey: 'K',
    group: 'land',
    hint: 'Click to place a lake; each click makes a new shape (size, roughness, detail)',
    cursor: 'crosshair',
    layerKinds: ['freshwater'],
    modes: ['atlas'],
    globe: true, // Plan/10 GLB-S3: stretched by latitude on the globe, copied across the seam
    options: {
      size: { min: LAKE_SIZE_MIN, max: LAKE_SIZE_MAX, step: 16, default: LAKE_DEFAULTS.size },
      extra: [
        { key: 'roughness', label: 'Roughness', min: 0, max: 1, step: 0.05, default: LAKE_DEFAULTS.roughness, hint: 'How far the shore wanders from a circle' },
        { key: 'detail', label: 'Detail', min: 0, max: 1, step: 0.05, default: LAKE_DEFAULTS.detail, hint: 'Small wiggles along the shore' },
        { key: 'seed', label: 'Shape', min: 0, max: 9999, step: 1, default: 1, hint: 'Which lake: advances after every placement' },
      ],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const p = lakeParamsAt(editor, s.x, s.y);
      const onLand = landUnder(editor, p.x, p.y, p.size / 2);
      void addLake(editor, p).then((placed) => {
        if (placed) editor.setToolOptions('lake', { seed: nextLakeSeed(p.seed) });
        if (!onLand) editor.notify('Lakes only show on land - place this one on a landmass.', 'info');
      });
    },
    onHover(editor, s) {
      setPoint(editor, { x: s.x, y: s.y });
    },
    // Off the canvas, no outline (it used to stick at the edge the pointer left by, ED3a 8).
    onLeave(editor) {
      setPoint(editor, null);
    },
    onCancel(editor) {
      setPoint(editor, null);
    },
  };
}

export function registerFreshwaterTools(editor: Editor): void {
  editor.registerTool(freshwaterBrush('freshwaterBrush', 'add'));
  editor.registerTool(freshwaterBrush('freshwaterEraser', 'erase'));
  editor.registerTool(lakeTool());
}
