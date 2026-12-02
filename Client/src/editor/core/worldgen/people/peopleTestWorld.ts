/** Plan 12 S6/S7 test world: the deterministic 256 x 128 synth() shared by people.test.ts and
 * society.test.ts (moved here unchanged so both use the same golden input). Not a test file. */
import { BIOME_IDS } from '../biomes';
import { hash } from './grid';
import { addRiverCourses, peopleInputFromSamplers } from './peopleInput';
import type { PeopleInput } from './types';

const B = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);

function vnoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const r = (a: number, b: number): number => hash(a, b, seed) / 4294967296;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = r(xi, yi) + (r(xi + 1, yi) - r(xi, yi)) * sx;
  const b = r(xi, yi + 1) + (r(xi + 1, yi + 1) - r(xi, yi + 1)) * sx;
  return a + (b - a) * sy;
}

/** A deterministic 256 x 128 world: two continents (one across the seam on globes), a ridge, a river,
 * a lake, a desert, forests and a deposit. */
export function synth(opts: { sphere?: boolean; kmPerPx?: number | null; canvasW?: number } = {}): PeopleInput {
  const w = 256;
  const h = 128;
  const canvasW = opts.canvasW ?? 2048;
  const canvas = { width: canvasW, height: canvasW / 2 };
  const sx = canvasW / w;
  const conts = opts.sphere
    ? [
        { x: 8, y: 64, rx: 44, ry: 38 },
        { x: 140, y: 58, rx: 46, ry: 44 },
      ]
    : [
        { x: 72, y: 64, rx: 52, ry: 42 },
        { x: 186, y: 60, rx: 46, ry: 46 },
      ];
  const shape = (gx: number, gy: number): number => {
    let best = -1;
    for (const c of conts) {
      let dx = gx - c.x;
      if (opts.sphere) {
        if (dx > w / 2) dx -= w;
        else if (dx < -w / 2) dx += w;
      }
      const d = Math.sqrt((dx / c.rx) ** 2 + ((gy - c.y) / c.ry) ** 2);
      best = Math.max(best, 1 - d + (vnoise(gx / 9, gy / 9, 5) - 0.5) * 0.5);
    }
    return best;
  };
  const land = (x: number, y: number): 0 | 1 | 2 => {
    const gx = x / sx;
    const gy = y / sx;
    const v = shape(gx, gy);
    if (v <= 0) return 0;
    const lx = conts[1].x + 6;
    if ((gx - lx) ** 2 + (gy - conts[1].y) ** 2 < 10) return 2;
    return 1;
  };
  const elevM = (x: number, y: number): number => {
    const gx = x / sx;
    const gy = y / sx;
    const v = shape(gx, gy);
    // a ridge across the first continent, a pass in its middle
    const c = conts[0];
    const d = Math.abs(gx - c.x - (gy - c.y) * 0.3);
    const pass = Math.abs(gy - c.y) < 4 ? 0.55 : 1;
    const ridge = Math.max(0, 1 - d / 5) * 2600 * pass;
    return 40 + v * 900 + ridge + vnoise(gx / 4, gy / 4, 9) * 200;
  };
  const inp = peopleInputFromSamplers({ canvas, projection: opts.sphere ? 'sphere' : 'flat', kmPerPx: opts.kmPerPx === undefined ? 1 : opts.kmPerPx, land, elevM }, 256);
  // forests, a desert on the second continent's east, soil
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (inp.land[i] !== 1) continue;
      const f = vnoise(x / 12, y / 12, 21);
      inp.forest[i] = f > 0.55 ? 220 : f > 0.4 ? 130 : 20;
      if (!opts.sphere && x > 210) {
        inp.biome[i] = B('desert');
        inp.forest[i] = 0;
      } else if (inp.biome[i] !== B('alpine')) inp.biome[i] = f > 0.55 ? B('temperate-forest') : B('grassland');
      inp.soil[i] = 90 + Math.floor(vnoise(x / 6, y / 6, 33) * 120);
      inp.tMean[i] = 12;
      inp.rain[i] = 80;
    }
  const c0 = conts[0];
  addRiverCourses(inp, [
    { points: [(c0.x - 25) * sx, (c0.y - 20) * sx, (c0.x - 30) * sx, (c0.y + 5) * sx, (c0.x - 40) * sx, (c0.y + 30) * sx, (c0.x - 48) * sx, (c0.y + 45) * sx], width: 24 },
    { points: [(c0.x - 10) * sx, (c0.y + 25) * sx, (c0.x - 30) * sx, (c0.y + 7) * sx], width: 10 },
  ]);
  inp.deposits = [{ x: (conts[1].x - 10) * sx, y: (conts[1].y + 10) * sx, ore: 'silver', richness: 0.8 }];
  inp.volcanoes = [{ x: (conts[1].x + 15) * sx, y: (conts[1].y - 20) * sx, active: true }];
  return inp;
}
