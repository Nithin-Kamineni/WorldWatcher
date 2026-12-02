/** Phase 2 landmass wizard commands (Plan/03 §4): the same `applyLandmass` the wizard dialog
 * calls, so a generated map is one "Generate landmass" undo step either way (inside a batch it
 * joins the batch's step). Pure: no React, no Pixi. */
import { applyLandmass, landLayerId, type LandmassMode } from '../procgen/applyLandmass';
import { DETAIL_MAX, DETAIL_MIN, LANDMASS_DEFAULTS, LANDMASS_PATTERNS, landFraction, normalizeLandmassParams, previewSize, randomSeed, renderGrid, type LandmassParams, type LandmassPattern } from '../procgen/landmass';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

type LandmassArgs = Partial<Omit<LandmassParams, 'pattern'>> & { pattern?: LandmassPattern; mode?: LandmassMode };

const PARAMS = {
  pattern: S.oneOf(LANDMASS_PATTERNS, `Shape of the land. continent = one big mass + satellites, archipelago = many islands, pangaea = one mass with inland seas, island = one centred island, uniform = noise everywhere. Default ${LANDMASS_DEFAULTS.pattern}.`),
  roughness: S.num(`0..1: smooth round coasts .. ragged ones. Default ${LANDMASS_DEFAULTS.roughness}.`, { minimum: 0, maximum: 1 }),
  detail: S.int(`${DETAIL_MIN}..${DETAIL_MAX}: coastline detail (noise octaves). Default ${LANDMASS_DEFAULTS.detail}.`, { minimum: DETAIL_MIN, maximum: DETAIL_MAX }),
  waterLevel: S.num(`0..1: higher = more water, less land. Default ${LANDMASS_DEFAULTS.waterLevel}.`, { minimum: 0, maximum: 1 }),
  seed: S.int('0..4294967295. Same seed + params = the same map, on any machine. Omitted = a random seed (returned).', { minimum: 0, maximum: 4294967295 }),
  invert: S.bool('Swap land and water. Default false.'),
};

const pct = (f: number) => Math.round(f * 1000) / 10;

function paramsOf(a: LandmassArgs): LandmassParams {
  return normalizeLandmassParams({ ...LANDMASS_DEFAULTS, ...a, seed: a.seed ?? randomSeed() });
}

export function registerLandmassCommands(r: CommandRegistry): void {
  r.register<LandmassArgs>({
    name: 'landmass.generate',
    writes: ['land'],
    description:
      "Landmass wizard: generate land on the map's land layer from a seeded pattern, as one undo step (\"Generate landmass\"). mode 'replace' (default) replaces all land; 'add' unions it with the land already there. Returns the seed used, land %, land tile count and timings.",
    args: S.obj({ ...PARAMS, mode: S.oneOf(['replace', 'add'], "'replace' (default) or 'add' to existing land.") }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!landLayerId(ed)) throw new AutomationError('This map has no land layer (battlemaps have none).');
      const params = paramsOf(a);
      const out = await applyLandmass(ed, params, a.mode ?? 'replace');
      if (!out.applied && !out.cancelled && ed.notice?.severity === 'warning') throw new AutomationError(ed.notice.message);
      return {
        applied: out.applied,
        params: out.params,
        mode: out.mode,
        landPercent: pct(out.land),
        tiles: out.tiles,
        ms: Math.round(out.totalMs),
        generateMs: Math.round(out.generateMs),
      };
    },
  });

  r.register<LandmassArgs & { size?: number }>({
    name: 'landmass.preview',
    writes: [],
    description:
      "Estimate a landmass without changing the map: renders the pattern at preview size (the map's aspect) and returns its land %. Use it to pick a water level before landmass.generate. Same seed + params = the same map.",
    args: S.obj({ ...PARAMS, size: S.int('Preview long side in px (default 256).', { minimum: 32, maximum: 1024 }) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const params = paramsOf(a);
      const { width, height } = previewSize(ed.doc.canvas.width, ed.doc.canvas.height, a.size ?? 256);
      const t0 = performance.now();
      const r = renderGrid(params, width, height, ed.doc.canvas.projection === 'equirect' ? 'equirect' : 'flat');
      return { params, landPercent: pct(landFraction(r.sum, width, height)), width, height, ms: Math.round(performance.now() - t0) };
    },
  });
}
