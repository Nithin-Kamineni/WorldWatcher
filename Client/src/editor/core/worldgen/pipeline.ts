/** Plan 12 S2 (NM3): the world engine, stage after stage. Pure - runs in a worker in the browser
 * (editor/workers/worldgen.worker.ts) and directly in node tests.
 *
 *   plates  - the cell mesh, the seeded plates / continents / hotspots, each cell's plate, crust
 *             and boundary uplift
 *   relief  - the height grid, the sea level that gives the exact land %, landmass stats, then
 *             rock types, volcanoes and ores
 *   climate - (S4) seasons, winds, currents, rain, ice, sea ice, tides (climate.ts) - its rain feeds water
 *   water   - (S3) drainage, erosion, lakes, rivers, falls, deltas, wetlands, karst (water.ts)
 *   biomes  - (S4) climate classes, biomes with soft edges, forests, soil (biomes.ts)
 *   raster  - (the caller) land + elevation tiles at the layers' mask size, `renderWorldTile`
 *
 * Every stage is a pure function of the spec, so "regenerate a stage" is "run the earlier stages
 * again (seconds, nothing written) and write only this one". */
import { buildMesh, meshDomain, type Mesh } from './mesh';
import { featureStage, type FeatureResult } from './features';
import { heightGrid, landStats, solveSeaLevel, tileInputsOf, type HeightGrid, type LandStats, type TileInputs } from './raster';
import { WORLDGEN_VERSION, type WorldStageId, type WorldgenRecord } from './record';
import { normalizeWorldSettings, type WorldProjection, type WorldSettings } from './settings';
import { buildModel, cellStage, HEIGHT_UNIT_M, type CellFields, type TectonicModel } from './tectonics';
import { waterStage, type WaterResult } from './water';
import { waterRecord } from './waterRecord';
import { climateStage, type ClimateResult } from './climate';
import { biomeStage, BIOME_MATERIALS, type BiomeResult } from './biomes';
import { climateFieldsOf, climateRecord, type ClimateFields } from './climateRecord';
import { faultFieldOf } from './magic/faults';

/** Cells of a full run and of the live previews. */
export const WORLD_CELLS = 200_000;
export const PREVIEW_CELLS = 24_000;

export interface WorldRunSpec {
  settings: WorldSettings;
  projection: WorldProjection;
  /** Canvas width / height (globe: 2). */
  aspect: number;
  cells: number;
  /** The height grid (the full run uses a quarter of the mask size). */
  gridW: number;
  gridH: number;
  /** Canvas px the features' image coordinates are on. */
  canvas: { width: number; height: number };
  /** S4: a live preview - skip record-only detail (tides, ice-age marks, volcanic soils, fertile spots). */
  lite?: boolean;
}

export interface WorldBuild {
  spec: WorldRunSpec;
  model: TectonicModel;
  mesh: Mesh;
  cells: CellFields;
  grid: HeightGrid;
  sea: number;
  stats: LandStats;
  features: FeatureResult;
  /** S3: the water stage; its `grid` (eroded) is what the elevation layer is drawn from. */
  water: WaterResult;
  /** S4: climate (on the relief grid) and biomes (after water). */
  climate: ClimateResult;
  biomes: BiomeResult;
  /** Height units above the sea of the highest point after erosion (elevation byte 255). */
  peak: number;
  timings: Array<{ id: WorldStageId; ms: number }>;
}

export type StageListener = (id: WorldStageId, phase: 'start' | 'done', ms: number) => void;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Run plates + relief (everything but the mask tiles). */
export function buildWorld(input: WorldRunSpec, onStage?: StageListener): WorldBuild {
  const spec = { ...input, settings: normalizeWorldSettings(input.settings) };
  const domain = meshDomain(spec.projection, spec.aspect);
  const timings: WorldBuild['timings'] = [];
  let t0 = now();
  onStage?.('plates', 'start', 0);
  const model = buildModel(spec.settings, domain);
  const mesh = buildMesh(domain, Math.max(500, Math.round(spec.cells)), spec.settings.seed);
  const cells = cellStage(model, mesh);
  let ms = now() - t0;
  timings.push({ id: 'plates', ms });
  onStage?.('plates', 'done', ms);
  t0 = now();
  onStage?.('relief', 'start', 0);
  const grid = heightGrid(model, mesh, cells, spec.gridW, spec.gridH);
  const sea = solveSeaLevel(grid, domain, spec.settings.landPct / 100);
  const stats = landStats(grid, domain, sea);
  const features = featureStage(model, mesh, cells, grid, sea, spec.canvas);
  ms = now() - t0;
  timings.push({ id: 'relief', ms });
  onStage?.('relief', 'done', ms);
  t0 = now();
  onStage?.('climate', 'start', 0);
  const lite = !!spec.lite;
  const climate = climateStage({ domain, grid, sea, settings: spec.settings, canvas: spec.canvas, lite });
  ms = now() - t0;
  timings.push({ id: 'climate', ms });
  onStage?.('climate', 'done', ms);
  t0 = now();
  onStage?.('water', 'start', 0);
  const water = waterStage({ domain, grid, sea, settings: spec.settings, canvas: spec.canvas, mesh, rock: features.rock, volcanoes: features.volcanoes, rain: climate.rain, evap: climate.evap });
  let peak = 0;
  for (let i = 0; i < water.grid.h.length; i++) if (water.grid.h[i] - sea > peak) peak = water.grid.h[i] - sea;
  ms = now() - t0;
  timings.push({ id: 'water', ms });
  onStage?.('water', 'done', ms);
  t0 = now();
  onStage?.('biomes', 'start', 0);
  const biomes = biomeStage({ domain, climate, water, canvas: spec.canvas, seed: spec.settings.seed, mesh, rock: features.rock, lite });
  ms = now() - t0;
  timings.push({ id: 'biomes', ms });
  onStage?.('biomes', 'done', ms);
  return { spec, model, mesh, cells, grid, sea, stats, features, water, climate, biomes, peak, timings };
}

/** The grid a full run uses for a mask of `maskW` x `maskH`: a quarter of it, 64..2048 wide. */
export function fullGridSize(maskW: number, maskH: number): { width: number; height: number } {
  const w = Math.max(64, Math.min(2048, Math.round(maskW / 4)));
  return { width: w, height: Math.max(32, Math.round((w * maskH) / maskW)) };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** What goes into `doc.worldgen` (units: km per canvas px, when the map has real distances). */
export function worldRecord(b: WorldBuild, opts: { kmPerPx?: number | null; landShare?: number; rasterMs?: number; at?: string } = {}): WorldgenRecord {
  const { spec, stats, mesh, cells, model } = b;
  const counts = new Float64Array(model.plates.length);
  const cont = new Float64Array(model.plates.length);
  for (let i = 0; i < mesh.n; i++) {
    counts[cells.plate[i]]++;
    if (cells.sd[i] > 0) cont[cells.plate[i]]++;
  }
  let surfaceKm2: number | null = null;
  if (opts.kmPerPx && opts.kmPerPx > 0) {
    if (spec.projection === 'sphere') {
      const r = (spec.canvas.width * opts.kmPerPx) / (2 * Math.PI);
      surfaceKm2 = 4 * Math.PI * r * r;
    } else {
      surfaceKm2 = spec.canvas.width * spec.canvas.height * opts.kmPerPx * opts.kmPerPx;
    }
  }
  const land = opts.landShare ?? stats.land;
  return {
    version: WORLDGEN_VERSION,
    settings: spec.settings,
    projection: spec.projection,
    cells: mesh.n,
    canvas: { ...spec.canvas },
    summary: {
      landPct: round1(land * 100),
      continents: stats.masses.length,
      massesPct: stats.masses.map((m) => round1(m * 100)),
      islands: stats.islands,
      highestM: Math.round((b.peak * HEIGHT_UNIT_M) / 10) * 10,
      ...(surfaceKm2 && stats.masses.length ? { largestKm2: Math.round((stats.masses[0] * surfaceKm2) / 1000) * 1000 } : {}),
    },
    elevationPeakM: Math.round(b.peak * HEIGHT_UNIT_M),
    plates: model.plates.map((p, i) => ({ id: p.id, kind: cont[i] > counts[i] / 2 ? 'continental' : 'oceanic', areaPct: round1((counts[i] / mesh.n) * 100), speed: Math.round(p.speed * 100) / 100 })),
    volcanoes: b.features.volcanoes,
    deposits: b.features.deposits,
    rocks: b.features.rockShare,
    water: waterRecord(b.water, opts.kmPerPx ?? null),
    climate: climateRecord(b.climate, b.biomes, spec.settings.tilt),
    stages: [...b.timings.map((t) => ({ id: t.id, ms: Math.round(t.ms) })), ...(opts.rasterMs != null ? [{ id: 'raster' as const, ms: Math.round(opts.rasterMs) }] : [])],
    generatedAt: opts.at ?? new Date().toISOString(),
  };
}

/** FNV-1a over the bytes of a typed array (golden hashes). */
export function hashBytes(data: ArrayLike<number>, h = 0x811c9dc5): number {
  for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data[i], 0x01000193);
  return h >>> 0;
}

/** Golden fingerprint of a build's per-cell stage and grid (quantised, so it pins the model, not
 * the last float bit). */
export function buildFingerprint(b: WorldBuild): string {
  let h = 0x811c9dc5;
  h = hashBytes(new Uint8Array(b.cells.plate.buffer.slice(0)), h);
  const q = new Int32Array(b.grid.h.length);
  for (let i = 0; i < q.length; i++) q[i] = Math.round(b.grid.h[i] * 1000);
  h = hashBytes(new Uint8Array(q.buffer), h);
  return h.toString(16).padStart(8, '0');
}

/** The tile inputs of a build: the ERODED heights, the lakes, the peak after erosion. */
export function buildTileInputs(b: WorldBuild): TileInputs {
  return {
    ...tileInputsOf(b.model.domain, b.water.grid, b.sea, b.peak, b.spec.settings),
    lakes: { width: b.water.grid.width, height: b.water.grid.height, d: b.water.lakeField },
    ...(b.spec.settings.paintBiomes ? { paint: { width: b.biomes.w, height: b.biomes.h, planes: BIOME_MATERIALS.length, w: b.biomes.paint } } : {}),
  };
}

/** S4: the compact climate fields of a build (data maps, seasons view, probe). */
export function buildClimateFields(b: WorldBuild): ClimateFields {
  const f = climateFieldsOf(b.climate, b.biomes, b.water.lakeField, b.spec.projection, b.spec.canvas, b.spec.settings.tilt);
  // Plan 12 S8: the faults the Magic stage lays ley lines along, at the fields' own size.
  return { ...f, ...faultFieldOf(b, f.w, f.h) };
}
