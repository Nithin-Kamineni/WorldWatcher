/** Scatter brush, T (Plan/03 §6, Plan/06 §2; Wonderdraft's tree / mountain brush, Plan/01 §8).
 *
 * Drag to scatter the stamp palette's assets on the active stamps layer: ONE object stroke = one
 * undo step ("Scatter 46 trees"). Spray on: every dab places points inside the brush circle
 * (scatter/placement.ts - deterministic, never closer than the spacing to each other or to
 * objects already there). Spray off (Wonderdraft's default): one symbol at the pointer every
 * spacing / rate world px. Alt-drag erases objects of this layer under the brush instead.
 *
 * Options (numbers, Wonderdraft names where they exist): size, placement rate, placement density,
 * spacing (x footprint), symbol scale, scale / rotation jitter, flip chance, spray (0/1), clip
 * (0 anywhere, 1 land, 2 water), avoid (0 none, 1 this layer, 2 all stamps layers), seed.
 *
 * Per pointer sample this does a few hundred integer hashes and one rbush query - no React
 * (the stroke's count reaches the panel on pointer-up). */
import { DEFAULT_STAMPS_LAYER_NAME } from '../objects/stampsLayer';
import type { Editor } from '../Editor';
import { scatterAssets, scatterDab, scatterLayerId, scatterNoun, scatterSingle, scatterSpacingPx, SCATTER_OPTION_DEFAULTS, type ScatterOptions } from '../scatter/applyScatter';
import { SPACING_FACTOR_DEFAULT } from '../scatter/placement';
import { brushDabs, strokeSamplerFor } from '../globe/globeBrush';
import { capHalfWidthMask, sphereDistance } from '../../../engine/sphereCap';
import type { ExtraOptionSpec, PointerSample, Tool, ToolOptionValues } from './types';

export const SCATTER_TOOL_ID = 'scatter';
export const AREA_FILL_TOOL_ID = 'areaFill';

/** Sliders shared by the scatter brush and area fill. */
export const SCATTER_EXTRA: ExtraOptionSpec[] = [
  { key: 'density', label: 'Placement density', min: 0.05, max: 1, step: 0.05, default: SCATTER_OPTION_DEFAULTS.density, hint: 'Fraction of the packed set kept (1 = as tight as the spacing allows)' },
  { key: 'spacing', label: 'Spacing', min: 0.1, max: 3, step: 0.05, default: SPACING_FACTOR_DEFAULT, hint: 'Closest two symbols may stand, x their width (0.5 = crowns overlap by half, like Wonderdraft)' },
  { key: 'scale', label: 'Symbol scale', min: 0.1, max: 4, step: 0.05, default: SCATTER_OPTION_DEFAULTS.scale },
  { key: 'scaleJitter', label: 'Scale jitter', min: 0, max: 0.9, step: 0.05, default: SCATTER_OPTION_DEFAULTS.scaleJitter, hint: 'Each symbol is up to this much bigger or smaller' },
  { key: 'rotJitter', label: 'Rotation jitter', min: 0, max: 180, step: 1, default: SCATTER_OPTION_DEFAULTS.rotJitter, hint: 'Degrees either way (0 keeps trees upright)' },
  { key: 'flipChance', label: 'Flip chance', min: 0, max: 1, step: 0.05, default: SCATTER_OPTION_DEFAULTS.flipChance, hint: 'Chance a symbol is mirrored' },
  { key: 'seed', label: 'Seed', min: 1, max: 9999, step: 1, default: SCATTER_OPTION_DEFAULTS.seed, hint: 'Same seed + same area = the same symbols, so scattering twice over a spot adds nothing' },
];

/** Switch-like options (0/1/2) - not sliders, seeded by the register functions. */
export const SCATTER_SWITCHES = { spray: 0, clip: 0, avoid: 1 } as const;

export const CLIP_NAMES = ['all', 'land', 'water'] as const;

export function scatterOptionsFrom(v: ToolOptionValues): ScatterOptions {
  const n = (k: string, d: number) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? v[k] : d);
  return {
    seed: Math.max(0, Math.round(n('seed', SCATTER_OPTION_DEFAULTS.seed))) >>> 0,
    spacing: n('spacing', SPACING_FACTOR_DEFAULT),
    density: n('density', SCATTER_OPTION_DEFAULTS.density),
    scale: n('scale', SCATTER_OPTION_DEFAULTS.scale),
    scaleJitter: n('scaleJitter', SCATTER_OPTION_DEFAULTS.scaleJitter),
    rotJitter: n('rotJitter', SCATTER_OPTION_DEFAULTS.rotJitter),
    flipChance: n('flipChance', SCATTER_OPTION_DEFAULTS.flipChance),
    clip: CLIP_NAMES[Math.round(n('clip', 0))] ?? 'all',
    avoid: (Math.round(n('avoid', 1)) as 0 | 1 | 2) ?? 1,
  };
}

/** Roughly how many symbols one full brush circle holds at these options (the panel's density
 * readout, U2): the greedy set packs ~0.6 / spacing^2, times density. */
export function scatterCapacity(editor: Editor, radius: number, o: ScatterOptions, assets: readonly string[]): number {
  const s = scatterSpacingPx(editor, assets, o);
  return Math.max(0, Math.round(((0.6 * Math.PI * radius * radius) / (s * s)) * o.density));
}

/** Most new symbols one dab may add: rate 1 lays about a quarter of the circle per dab, so a drag
 * thickens the forest like Wonderdraft's; rate 4 fills it at once. */
export function dabLimit(capacity: number, rate: number): number {
  return Math.max(1, Math.round(capacity * 0.25 * rate));
}

function seedSwitches(editor: Editor, id: string): void {
  const o = editor.toolOptions(id);
  const fill: Partial<ToolOptionValues> = {};
  for (const [k, d] of Object.entries(SCATTER_SWITCHES)) if (o[k] === undefined) fill[k] = d;
  if (Object.keys(fill).length) editor.setToolOptions(id, fill);
}

/** One scatter drag in progress: `dab` per sampled point, `end` seals it as one undo step. The
 * tool and `scatter.stroke` (automation) both run this, so they place identical objects. */
export interface ScatterStrokeHandle {
  readonly layerId: string;
  /** Feed a pointer position (world px); spaced dabs follow. */
  move(x: number, y: number): void;
  end(): Promise<{ placed: number; removed: number; label: string }>;
}

export function beginScatterStroke(editor: Editor, v: ToolOptionValues, opts: { x: number; y: number; erase?: boolean; layerId?: string; assets?: readonly string[] }): ScatterStrokeHandle | null {
  // AU6: scattering onto a map with no stamps layer adds "Symbols" first (objects/stampsLayer.ts's
  // rule for tools that ADD objects) - but only once stamps are picked, so a refused stroke never
  // leaves an empty layer behind.
  if (!opts.erase && !opts.layerId && !scatterLayerId(editor) && scatterAssets(editor, opts.assets).length) void editor.addLayer('stamps', DEFAULT_STAMPS_LAYER_NAME);
  const layerId = scatterLayerId(editor, opts.layerId);
  if (!layerId) {
    editor.notify(opts.layerId ? `"${opts.layerId}" is not a stamps layer.` : 'Add a stamps layer (Objects group) to scatter on.', 'warning');
    return null;
  }
  const erase = !!opts.erase;
  const assets = scatterAssets(editor, opts.assets);
  if (!erase && !assets.length) {
    editor.notify('Pick one or more stamps in the asset browser (A) first.', 'warning');
    return null;
  }
  const noun = scatterNoun(editor, assets);
  if (!editor.beginObjectStroke(layerId, erase ? 'Erase objects' : `Scatter ${noun}`)) return null;
  const o = scatterOptionsFrom(v);
  const r = Math.max(1, v.size / 2);
  const spray = (v.spray ?? 0) >= 0.5;
  const rate = Math.max(0.1, v.rate ?? 1);
  const limit = dabLimit(scatterCapacity(editor, r, o, assets), rate);
  // Spray: a dab every quarter brush radius; single: one symbol every spacing / rate.
  const step = spray || erase ? 0.25 : scatterSpacingPx(editor, assets, o) / rate / r;
  // Plan/10 §4.6: on the globe, spacing on the sphere, the dab's circle is the latitude ellipse and
  // a dab crossing the seam scatters on both edges (one object stroke = one undo step).
  const sampler = strokeSamplerFor(editor, r, step);
  let placed = 0;
  let removed = 0;
  let open = true;
  const dab = (x: number, y: number) => {
    if (!open || !editor.objectStroking) return;
    if (erase) {
      const ids = new Set<string>();
      for (const g of brushDabs(editor, x, y, r, 0)) {
        if (g.sphere) {
          // GLB-S3: the exact spherical cap (its x reach can be up to W / 2 over a pole).
          const { width, height } = editor.doc.canvas;
          for (const q of editor.objectIndex.withinRadius(g.x, g.y, Math.hypot(capHalfWidthMask(g.y, r, width, height), r), layerId)) {
            if (sphereDistance(g.x, g.y, q.x, q.y, width, height) <= r) ids.add(q.id);
          }
          continue;
        }
        for (const q of editor.objectIndex.withinRadius(g.x, g.y, r * g.stretch, layerId)) {
          const dx = (q.x - g.x) / g.stretch;
          if (dx * dx + (q.y - g.y) ** 2 <= r * r) ids.add(q.id);
        }
      }
      if (ids.size) {
        editor.objectStrokeAdd({ put: [], remove: [...ids] });
        removed += ids.size;
      }
    } else if (spray) {
      // A globe dab (GLB-S3) is one spherical cap; the job wraps the seam itself, so its copies add nothing.
      const put = brushDabs(editor, x, y, r, 0)
        .filter((g) => !g.sphere || g.shift === 0)
        .flatMap((g) => scatterDab(editor, layerId, g.x, g.y, r, o, assets, limit, g.stretch, !!g.sphere));
      if (put.length) {
        editor.objectStrokeAdd({ put, remove: [] });
        placed += put.length;
      }
    } else {
      const one = scatterSingle(editor, layerId, x, y, o, assets);
      if (one) {
        editor.objectStrokeAdd({ put: [one], remove: [] });
        placed++;
      }
    }
  };
  for (const p of sampler.begin(opts.x, opts.y)) dab(p.x, p.y);
  return {
    layerId,
    move(x, y) {
      for (const p of sampler.move(x, y)) dab(p.x, p.y);
    },
    async end() {
      open = false;
      const label = erase ? `Erase ${removed.toLocaleString('en-US')} objects` : `Scatter ${placed.toLocaleString('en-US')} ${noun}`;
      await editor.endObjectStroke(label);
      return { placed, removed, label };
    },
  };
}

export function scatterTool(): Tool {
  let stroke: ScatterStrokeHandle | null = null;
  const finish = () => {
    const s = stroke;
    stroke = null;
    if (s) void s.end();
  };
  return {
    id: SCATTER_TOOL_ID,
    label: 'Scatter brush',
    hotkey: 'T',
    group: 'objects',
    hint: "Drag to scatter the picked stamps (trees, mountains...). Alt-drag erases this layer's objects under the brush.",
    cursor: 'brush',
    layerKinds: ['stamps'],
    globe: true,
    options: {
      size: { min: 16, max: 2048, step: 8, default: 256 },
      extra: [{ key: 'rate', label: 'Placement rate', min: 0.1, max: 4, step: 0.1, default: 1, hint: 'How fast the brush fills while you drag (4 = the whole circle at once)' }, ...SCATTER_EXTRA],
    },
    onDown(editor, s: PointerSample) {
      if (s.button !== 0) return;
      finish();
      stroke = beginScatterStroke(editor, editor.toolOptions(SCATTER_TOOL_ID), { x: s.x, y: s.y, erase: s.alt });
    },
    onMove(_editor, s) {
      stroke?.move(s.x, s.y);
    },
    onUp: finish,
    onCancel: finish,
    // ED4a 4: leaving with no button down - a stroke whose pointer-up was lost (released outside
    // the window) is sealed here instead of resuming on re-entry. The brush cursor itself is
    // CanvasInput's and goes on leave.
    onLeave: finish,
  };
}

export function registerScatterTool(editor: Editor): void {
  editor.registerTool(scatterTool());
  seedSwitches(editor, SCATTER_TOOL_ID);
}

export { seedSwitches as seedScatterSwitches };
