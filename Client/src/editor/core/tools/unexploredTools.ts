/** The Unexplored brushes (Plan/10 GLB1, atlas maps only):
 *
 *   Reveal F       - erases the blackout (the party explored it): a soft round dab.
 *   Hide   Shift+F - paints it back.
 *
 * Always the map-wide Unexplored mask (document/unexplored.ts), whatever layer is active; the
 * layer is added on first use. Round dab with softness through `stampDab` (no new dab code), one
 * undo step per stroke. Every other tool keeps working under the blackout - it only hides things
 * from players, nothing under it is lost.
 *
 * `registerUnexploredTools` also installs the layer guard (an undo of an older overlay-group edit
 * can't drop the layer while it hides something) and applies New Map's "Start with everything
 * unexplored" for a project that asked for it. */
import { ensureUnexploredLayer, findUnexploredLayer, installUnexploredGuard } from '../document/unexplored';
import type { Editor } from '../Editor';
import { applyPendingUnexplored } from '../unexplored/unexploredActions';
import { brushDabs, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import { brushPressure } from './pressure';
import type { PointerSample, Tool } from './types';

export const UNEXPLORED_REVEAL_TOOL_ID = 'unexploredReveal';
export const UNEXPLORED_HIDE_TOOL_ID = 'unexploredHide';
export const UNEXPLORED_TOOL_ORDER = [UNEXPLORED_REVEAL_TOOL_ID, UNEXPLORED_HIDE_TOOL_ID] as const;

export function isUnexploredTool(id: string | null | undefined): boolean {
  return id === UNEXPLORED_REVEAL_TOOL_ID || id === UNEXPLORED_HIDE_TOOL_ID;
}

/** Softness 0..1 (the options' slider) -> the dab's hardness. */
export const unexploredHardness = (softness: number) => Math.max(0, Math.min(0.95, 1 - softness));

function unexploredBrush(id: string, reveal: boolean): Tool {
  let sampler: DabSampler | null = null;
  const dab = (editor: Editor, x: number, y: number, s: PointerSample) => {
    const o = editor.toolOptions(id);
    // Plan/10 §4.6: on the globe, the latitude ellipse plus a copy across the seam.
    for (const g of brushDabs(editor, x, y, o.size / 2, 0)) {
      editor.strokeDab({ x: g.x, y: g.y, radius: o.size / 2, hardness: unexploredHardness(o.softness ?? 0.5), mode: reveal ? 'erase' : 'add', strength: Math.min(1, 0.35 + 0.65 * brushPressure(s)), ...(g.stretch !== 1 ? { stretchX: g.stretch } : {}) });
    }
  };
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    void editor.endStroke();
  };
  return {
    id,
    label: reveal ? 'Reveal (unexplored)' : 'Hide (unexplored)',
    hotkey: reveal ? 'F' : 'Shift+F',
    group: 'atlas',
    modes: ['atlas'],
    hint: reveal ? 'Reveal the map to players: erase the unexplored blackout' : 'Hide part of the map from players: paint the unexplored blackout',
    cursor: 'brush',
    layerKinds: ['unexplored'],
    globe: true,
    options: {
      size: { min: 8, max: 4096, step: 8, default: 192 },
      extra: [{ key: 'softness', label: 'Softness', min: 0, max: 1, step: 0.05, default: 0.5, hint: 'How soft the brush edge is (the drawn edge also has its own torn noise)' }],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      if (editor.doc.mode !== 'atlas') return;
      if (reveal && !findUnexploredLayer(editor.doc)) {
        editor.notify('Nothing on this map is unexplored yet - hide some of it first (Shift+F, or Map › Hide everything).', 'info');
        return;
      }
      void ensureUnexploredLayer(editor); // synchronous in effect
      const layer = findUnexploredLayer(editor.doc);
      if (!layer) return;
      if (editor.activeLayerId !== layer.id) editor.setActiveLayer(layer.id);
      if (!editor.beginStroke(layer.id, reveal ? 'Reveal' : 'Hide (unexplored)')) return;
      sampler = strokeSamplerFor(editor, editor.toolOptions(id).size / 2, 0.2);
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

const guards = new WeakMap<Editor, () => void>();

export function registerUnexploredTools(editor: Editor): void {
  editor.registerTool(unexploredBrush(UNEXPLORED_REVEAL_TOOL_ID, true));
  editor.registerTool(unexploredBrush(UNEXPLORED_HIDE_TOOL_ID, false));
  if (!guards.has(editor)) guards.set(editor, installUnexploredGuard(editor));
  // New Map's "Start with everything unexplored": once, on the first open.
  void applyPendingUnexplored(editor);
}
