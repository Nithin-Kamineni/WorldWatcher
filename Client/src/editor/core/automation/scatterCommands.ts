/** Phase 4 scatter commands for the automation bridge. `scatter.stroke` runs the scatter brush's
 * own stroke (`beginScatterStroke`) over the given points, `scatter.fill` the area fill's
 * `scatterFill` - so the AI places exactly what the UI would, as one undo step each (inside a
 * batch: the batch's step). `scatter.preview` counts without changing anything; `scatter.status`
 * reports the GPU self-test. Pure: no React, no Pixi. */
import type { Editor } from '../Editor';
import { scatterBackendPref, scatterFill, scatterGpuStatus, type FillRequest } from '../scatter/applyScatter';
import type { ScatterRegion } from '../scatter/job';
import { normalizeLasso } from '../raster/polygon';
import { beginScatterStroke, CLIP_NAMES, SCATTER_EXTRA, SCATTER_TOOL_ID } from '../tools/scatterTool';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const vertex = S.obj({ x: S.num('World (image) px.'), y: S.num('World (image) px.') }, ['x', 'y']);

const optionProps = Object.fromEntries(SCATTER_EXTRA.map((x) => [x.key, S.num(`${x.label}${x.hint ? ` - ${x.hint}` : ''}. ${x.min}..${x.max}, default ${x.default}.`, { minimum: x.key === 'seed' ? 0 : x.key === 'spacing' ? 0.01 : x.min, maximum: x.key === 'seed' ? 4294967295 : x.max })]));

const common = {
  ...optionProps,
  assets: S.arr(S.str(), 'Asset ids to mix (from asset.search). Omitted = the stamp palette (asset.pick).', { maxItems: 64 }),
  layerId: S.str('The stamps layer. Omitted = the active stamps layer, else the first one.'),
  clip: S.oneOf(CLIP_NAMES, "Keep anchors on 'land', on 'water' or 'all' (default)."),
  avoid: S.int('Existing objects closer than the spacing block placement: 0 none, 1 this layer (default), 2 every stamps layer.', { minimum: 0, maximum: 2 }),
};

interface CommonArgs {
  assets?: string[];
  layerId?: string;
  clip?: (typeof CLIP_NAMES)[number];
  avoid?: number;
  [k: string]: unknown;
}

interface StrokeArgs extends CommonArgs {
  points: Array<{ x: number; y: number }>;
  size?: number;
  rate?: number;
  spray?: boolean;
  erase?: boolean;
}

interface FillArgs extends CommonArgs {
  region: 'polygon' | 'selection' | 'land' | 'water' | 'all' | 'connected';
  polygon?: Array<{ x: number; y: number }>;
  at?: { x: number; y: number };
  backend?: 'auto' | 'cpu' | 'gpu';
}

function numericOptions(a: CommonArgs): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of SCATTER_EXTRA) if (typeof a[x.key] === 'number') out[x.key] = a[x.key] as number;
  return out;
}

const FILL_ARGS = S.obj(
  {
    region: S.oneOf(['polygon', 'selection', 'land', 'water', 'all', 'connected'], "What to fill: a 'polygon' (world px), the lasso 'selection', all 'land', all 'water', the whole map ('all'), or the land/sea patch 'connected' to `at`."),
    polygon: S.arr(vertex, "region 'polygon': the outline, world px.", { minItems: 3, maxItems: 20000 }),
    at: vertex,
    backend: S.oneOf(['auto', 'cpu', 'gpu'], "Placement backend. 'auto' (default) = the GPU for big fills when its self-test passed; results are identical either way."),
    ...common,
  },
  ['region'],
);

function fillRequest(ed: Editor, a: FillArgs, preview: boolean): FillRequest {
  let region: ScatterRegion;
  let clip = a.clip;
  const whole: ScatterRegion = { kind: 'rect', x: 0, y: 0, w: ed.doc.canvas.width, h: ed.doc.canvas.height };
  if (a.region === 'polygon') {
    if (!a.polygon || a.polygon.length < 3) throw new AutomationError("region 'polygon' needs `polygon` with at least 3 points.");
    region = { kind: 'paths', paths: normalizeLasso(a.polygon) };
  } else if (a.region === 'selection') {
    if (!ed.selection.active) throw new AutomationError('Nothing is selected - lasso.select first.');
    region = { kind: 'paths', paths: ed.selection.paths };
  } else if (a.region === 'connected') {
    if (!a.at) throw new AutomationError("region 'connected' needs `at`.");
    region = { kind: 'connected', x: a.at.x, y: a.at.y };
  } else {
    region = whole;
    if (a.region === 'land' || a.region === 'water') clip = a.region;
  }
  const options = { ...numericOptions(a), ...(a.avoid !== undefined ? { avoid: Math.round(a.avoid) as 0 | 1 | 2 } : {}) };
  return { layerId: a.layerId, region, clip, options, assets: a.assets, backend: a.backend, preview };
}

export function registerScatterCommands(r: CommandRegistry): void {
  r.register<StrokeArgs>({
    name: 'scatter.stroke',
    description:
      "Scatter brush (T): drag through `points` placing the assets on a stamps layer, like Wonderdraft's tree / mountain brush - one undo step (\"Scatter 46 trees\"). Spray (default off, like Wonderdraft) scatters inside the brush circle each dab; spray off lays one symbol every spacing along the path. Deterministic: same points + options + seed = the same objects. Returns the count placed and the label.",
    args: S.obj(
      {
        points: S.arr(vertex, 'The drag path, world px (one point = a single dab).', { minItems: 1, maxItems: 20000 }),
        size: S.num('Brush diameter, world px. Default 256.', { minimum: 16, maximum: 2048 }),
        rate: S.num('Placement rate 0.1..4: how much of the circle each dab fills (1 ~ a quarter, 4 = all). Default 1.', { minimum: 0.1, maximum: 4 }),
        spray: S.bool('Scatter within the brush circle (default false, like Wonderdraft) or one symbol at a time along the path.'),
        erase: S.bool("Erase this layer's objects under the brush instead (the tool's Alt-drag)."),
        ...common,
      },
      ['points'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const v = { ...ed.toolOptions(SCATTER_TOOL_ID), ...numericOptions(a) };
      if (a.size !== undefined) v.size = a.size;
      if (a.rate !== undefined) v.rate = a.rate;
      if (a.spray !== undefined) v.spray = a.spray ? 1 : 0;
      if (a.clip !== undefined) v.clip = CLIP_NAMES.indexOf(a.clip);
      if (a.avoid !== undefined) v.avoid = Math.round(a.avoid);
      const [first, ...rest] = a.points;
      const h = beginScatterStroke(ed, v, { x: first.x, y: first.y, erase: a.erase, layerId: a.layerId, assets: a.assets });
      if (!h) throw new AutomationError(`scatter.stroke: ${ed.notice?.message ?? 'refused'}`);
      for (const p of rest) h.move(p.x, p.y);
      const res = await h.end();
      return { ...res, layerId: h.layerId };
    },
  });

  r.register<FillArgs>({
    name: 'scatter.fill',
    writes: ['symbols', 'layers'],
    description:
      'Area / density fill (Shift+T): fill a region with the assets at the given density and spacing - one undo step ("Scatter 1,204 trees"). Never two anchors closer than the spacing, nor closer to existing objects (`avoid`). Deterministic: same region + options + seed = the same objects (ids too), so filling twice adds nothing. Big fills run in a worker (GPU when it passes its self-test). Returns the count, the spacing in px, the backend and timings.',
    args: FILL_ARGS,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const res = await scatterFill(ed, fillRequest(ed, a, false));
      if (!res.layerId) throw new AutomationError('scatter.fill: no stamps layer - layer.add a "stamps" layer first.');
      if (!res.changed && (res.placed > 0 || res.label === '')) throw new AutomationError(`scatter.fill: ${ed.notice?.message ?? 'refused'}`);
      return { ...res, computeMs: Math.round(res.computeMs), ms: Math.round(res.ms), spacing: Math.round(res.spacing * 100) / 100 };
    },
  });

  r.register<FillArgs>({
    name: 'scatter.preview',
    writes: [],
    description: 'Count what scatter.fill would place with the same arguments, without changing the map (also reports the spacing in px and the backend).',
    args: FILL_ARGS,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const res = await scatterFill(ed, fillRequest(ed, a, true));
      return { placed: res.placed, spacing: Math.round(res.spacing * 100) / 100, candidates: res.candidates, eligible: res.eligible, backend: res.backend, computeMs: Math.round(res.computeMs) };
    },
  });

  r.register<Record<string, never>>({
    name: 'scatter.status',
    description: "The scatter placement backend: the preference (localStorage 'worldwatcher-scatter' = 'cpu' forces the CPU) and whether the GPU self-test passed in the scatter worker (null where there is no worker).",
    args: S.obj({}),
    needsEditor: false,
    run: async () => ({ preference: scatterBackendPref(), gpu: await scatterGpuStatus() }),
  });
}
