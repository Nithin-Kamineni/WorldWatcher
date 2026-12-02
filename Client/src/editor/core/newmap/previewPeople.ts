/** Plan 12 S6: the New map preview's "Kingdoms" tab for engine kinds (World, Continent) - the REAL
 * people engine (worldgen/people/) run on the preview's own world, instead of S1's flood-fill
 * stand-in. Only the kingdoms stage matters here, so roads, sea lanes, strongholds, landmarks,
 * labels and provinces are off; the result's rings are rasterised back onto the preview grid and the
 * capitals become dots. Pure (no DOM); `previewPeople.test.ts` times it on a preview-sized world. */
import { BIOME_IDS } from '../worldgen/biomes';
import { windAt } from '../worldgen/climate';
import type { WorldPreview } from '../worldgen/preview';
import { buildPeople } from '../worldgen/people/build';
import { addRiverCourses } from '../worldgen/people/peopleInput';
import type { PeopleInput } from '../worldgen/people/types';

/** What the New map's People group sets (null kingdoms = automatic). */
export interface PreviewPeopleSettings {
  seed: number;
  kingdoms: number | null;
  settlements: number;
  cultures: number;
}

export interface PreviewKingdoms {
  /** Kingdom index per preview px (-1 = sea or unclaimed). */
  owner: Int16Array;
  /** Per kingdom: name and '#rrggbb'. */
  kingdoms: Array<{ name: string; colour: string }>;
  /** Capitals in preview px. */
  capitals: Array<{ x: number; y: number }>;
  ms: number;
}

type PreviewWorld = Pick<WorldPreview, 'width' | 'height' | 'heights' | 'peak' | 'highestM' | 'lakes' | 'rivers' | 'biome' | 'tempC' | 'rainMm'>;

const FOREST_BIOMES = new Set<number>(['taiga', 'temperate-forest', 'rainforest', 'swamp', 'mangrove'].map((id) => BIOME_IDS.indexOf(id as (typeof BIOME_IDS)[number])));

/** The people engine's input grid straight from a world preview (grid = the preview's own px). */
export function peopleInputFromPreview(
  wp: PreviewWorld,
  mask: Uint8Array,
  opts: { canvasW: number; projection: 'equirect' | 'flat'; latitudes: [number, number]; kmPerPx: number | null },
): PeopleInput {
  const w = wp.width;
  const h = wp.height;
  const n = w * h;
  const canvas = { width: opts.canvasW, height: Math.max(1, Math.round((opts.canvasW * h) / w)) };
  const sphere = opts.projection === 'equirect';
  const mPerUnit = wp.peak > 1e-6 ? wp.highestM / wp.peak : 0;
  const inp: PeopleInput = {
    w,
    h,
    canvas,
    projection: sphere ? 'sphere' : 'flat',
    wrapX: sphere,
    kmPerPx: opts.kmPerPx && opts.kmPerPx > 0 ? opts.kmPerPx : sphere ? 40075 / canvas.width : null,
    lat: new Float32Array(h),
    land: new Uint8Array(n),
    elevM: new Int16Array(n),
    river: new Uint8Array(n),
    biome: new Uint8Array(n).fill(255),
    soil: new Uint8Array(n).fill(128),
    tMean: new Int8Array(n),
    rain: new Uint16Array(n),
    forest: new Uint8Array(n),
    windU: new Float32Array(h),
    windV: new Float32Array(h),
    deposits: [],
    volcanoes: [],
    area: null,
    fromWorld: true,
  };
  const [north, south] = opts.latitudes;
  for (let y = 0; y < h; y++) {
    const lat = north + ((south - north) * (y + 0.5)) / h;
    inp.lat[y] = lat;
    const wd = windAt(lat);
    inp.windU[y] = wd.u;
    inp.windV[y] = wd.v;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] < 128) continue;
      if (wp.lakes[i]) {
        inp.land[i] = 2;
        continue;
      }
      inp.land[i] = 1;
      inp.elevM[i] = Math.max(0, Math.min(32767, Math.round(Math.max(0, wp.heights[i]) * mPerUnit)));
      const b = wp.biome[i];
      inp.biome[i] = b;
      inp.tMean[i] = wp.tempC[i];
      inp.rain[i] = Math.round(wp.rainMm[i] / 12);
      inp.forest[i] = FOREST_BIOMES.has(b) ? 170 : 30;
    }
  }
  const sx = canvas.width / w;
  const sy = canvas.height / h;
  if (wp.rivers.length) addRiverCourses(inp, wp.rivers.map((r) => ({ points: r.points.map((v, k) => (k % 2 ? v * sy : v * sx)), width: r.width * sx })));
  return inp;
}

/** Even-odd scanline fill of one ring (preview px) into `owner`, land px only. */
function fillRing(owner: Int16Array, mask: Uint8Array, w: number, h: number, ring: readonly number[], k: number, wrap: boolean): void {
  const n = ring.length >> 1;
  if (n < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const y = ring[2 * i + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const xs: number[] = [];
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(h - 1, Math.ceil(maxY)); y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = ring[2 * i + 1];
      const yj = ring[2 * j + 1];
      if (yi > cy !== yj > cy) xs.push(ring[2 * i] + ((cy - yi) * (ring[2 * j] - ring[2 * i])) / (yj - yi));
    }
    xs.sort((a, b) => a - b);
    for (let p = 0; p + 1 < xs.length; p += 2) {
      const x0 = Math.ceil(xs[p] - 0.5);
      const x1 = Math.floor(xs[p + 1] - 0.5);
      for (let x = x0; x <= x1; x++) {
        let gx = x;
        if (gx < 0 || gx >= w) {
          if (!wrap) continue;
          gx = ((gx % w) + w) % w;
        }
        const i = y * w + gx;
        if (mask[i] >= 128) owner[i] = k;
      }
    }
  }
}

/** Run the people engine (kingdoms only) on a preview world and rasterise the kingdoms. */
export function previewKingdoms(
  wp: PreviewWorld,
  mask: Uint8Array,
  opts: { canvasW: number; projection: 'equirect' | 'flat'; latitudes: [number, number]; kmPerPx: number | null },
  people: PreviewPeopleSettings,
): PreviewKingdoms {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const input = peopleInputFromPreview(wp, mask, opts);
  const res = buildPeople(input, {
    seed: people.seed,
    kingdoms: people.kingdoms,
    settlements: people.settlements,
    cultures: people.cultures,
    provinces: 0,
    roads: false,
    seaLanes: false,
    strongholds: false,
    landmarks: 0,
    labels: false,
    factions: false,
  });
  const w = wp.width;
  const h = wp.height;
  const kx = w / input.canvas.width;
  const ky = h / input.canvas.height;
  const owner = new Int16Array(w * h).fill(-1);
  res.kingdoms.forEach((k, idx) => {
    for (const ring of k.rings) fillRing(owner, mask, w, h, ring.map((v, j) => (j % 2 ? v * ky : v * kx)), idx, input.wrapX);
  });
  const capitals = res.settlements.filter((s) => s.tier === 'capital').map((s) => ({ x: s.x * kx, y: s.y * ky }));
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { owner, kingdoms: res.kingdoms.map((k) => ({ name: k.name, colour: k.colour })), capitals, ms: t1 - t0 };
}
