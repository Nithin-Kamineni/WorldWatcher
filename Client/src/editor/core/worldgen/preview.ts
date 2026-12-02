/** Plan 12 S2: the world engine at preview size (New map screen, Ctrl+G wizard). The same
 * pipeline as a full run with fewer cells - plates, continents and coasts are continuous fields,
 * so the preview and the 8K map agree. Pure. */
import { meshDomain, pixelPoint } from './mesh';
import { PREVIEW_CELLS, type WorldBuild, type WorldRunSpec } from './pipeline';
import type { WorldProjection, WorldSettings } from './settings';
import { HEIGHT_UNIT_M, plateAt } from './tectonics';
import { BIOME_IDS, BIOMES } from './biomes';
import type { EngineClimate } from '../newmap/preview';

export interface WorldPreview {
  width: number;
  height: number;
  /** Height above the sea per px (height units; < 0 = sea). */
  heights: Float32Array;
  /** Height units of the highest point above the sea. */
  peak: number;
  /** Plate id per px. */
  plates: Uint8Array;
  /** Area-weighted land share 0..1. */
  land: number;
  /** Major landmasses as shares of the surface, largest first. */
  masses: number[];
  islands: number;
  highestM: number;
  /** Volcanoes in preview px. */
  volcanoes: Array<{ x: number; y: number; activity: string }>;
  /** S3: river courses in preview px (flat [x0, y0, x1, y1, ...], source first) with their width in
   * preview px, and lakes as a 0/1 mask per px. */
  rivers: Array<{ points: number[]; width: number }>;
  lakes: Uint8Array;
  /** S4: the climate and biome stages at preview size - what Generate paints. `biome` = BIOME_IDS
   * index per px (255 = sea or lake); `tempC` = annual mean °C (rounded); `rainMm` = annual rain,
   * mm (land; 0 on the sea). */
  biome: Uint8Array;
  tempC: Int8Array;
  rainMm: Uint16Array;
  ms: number;
}

/** S4: the biomes in BIOME_IDS order (index = `WorldPreview.biome`), for the preview legends. */
export const BIOME_LEGEND: ReadonlyArray<{ id: string; name: string; colour: string }> = BIOME_IDS.map((id) => ({ id, name: BIOMES[id].name, colour: BIOMES[id].colour }));
const BIOME_PALETTE: readonly string[] = BIOME_LEGEND.map((b) => b.colour);

/** S4: what the New map / Ctrl+G Biomes and Climate views draw from an engine preview. */
export function previewClimate(p: Pick<WorldPreview, 'biome' | 'tempC' | 'rainMm'>): EngineClimate {
  return { biome: p.biome, tempC: p.tempC, rainMm: p.rainMm, palette: BIOME_PALETTE };
}

/** The buffers a worker transfers with a preview. */
export function previewTransfer(p: WorldPreview): ArrayBuffer[] {
  return [p.heights.buffer, p.plates.buffer, p.lakes.buffer, p.biome.buffer, p.tempC.buffer, p.rainMm.buffer] as ArrayBuffer[];
}

export function previewSpec(settings: WorldSettings, projection: WorldProjection, aspect: number, width: number, height: number): WorldRunSpec {
  return { settings, projection, aspect: projection === 'sphere' ? 2 : aspect, cells: PREVIEW_CELLS, gridW: width, gridH: height, canvas: { width, height }, lite: true };
}

export function previewFromBuild(b: WorldBuild, ms: number): WorldPreview {
  const { width, height } = b.grid;
  const heights = new Float32Array(width * height);
  // the ERODED heights (what a full run writes)
  for (let i = 0; i < heights.length; i++) heights[i] = b.water.grid.h[i] - b.sea;
  const lakes = new Uint8Array(width * height);
  for (let i = 0; i < lakes.length; i++) if (b.water.lakeField[i] > 0) lakes[i] = 1;
  const sx = width / b.spec.canvas.width;
  const sy = height / b.spec.canvas.height;
  const rivers = b.water.rivers.map((r) => ({ points: r.points.map((v, k) => Math.round(v * (k % 2 ? sy : sx) * 10) / 10), width: Math.max(0.6, r.width * sx) }));
  const plates = new Uint8Array(width * height);
  const p = new Float64Array(3);
  const domain = meshDomain(b.spec.projection, b.spec.aspect);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      pixelPoint(domain, width, height, x, y, p);
      plates[y * width + x] = plateAt(b.model, p[0], p[1], p[2]);
    }
  // S4: climate + biomes (their grids are the relief grid; nearest resample in case one differs).
  const n = width * height;
  const biome = new Uint8Array(n).fill(255);
  const tempC = new Int8Array(n);
  const rainMm = new Uint16Array(n);
  const cl = b.climate;
  const bi = b.biomes;
  for (let y = 0; y < height; y++) {
    const cy = Math.min(cl.h - 1, ((y * cl.h) / height) | 0);
    const by = Math.min(bi.h - 1, ((y * bi.h) / height) | 0);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const c = cy * cl.w + Math.min(cl.w - 1, ((x * cl.w) / width) | 0);
      const t = (cl.tJan[c] + cl.tJul[c]) * 0.5;
      tempC[i] = t < -127 ? -127 : t > 127 ? 127 : Math.round(t);
      if (cl.land[c]) {
        const r = (cl.pJan[c] + cl.pJul[c]) * 6; // the mean of two months, x 12
        rainMm[i] = r < 0 ? 0 : r > 65535 ? 65535 : Math.round(r);
      }
      biome[i] = bi.biome[by * bi.w + Math.min(bi.w - 1, ((x * bi.w) / width) | 0)];
    }
  }
  return {
    width,
    height,
    heights,
    peak: b.peak,
    plates,
    land: b.stats.land,
    masses: b.stats.masses,
    islands: b.stats.islands,
    highestM: Math.round((b.peak * HEIGHT_UNIT_M) / 10) * 10,
    volcanoes: b.features.volcanoes.filter((v) => v.kind !== 'atoll').map((v) => ({ x: v.x, y: v.y, activity: v.activity })),
    rivers,
    lakes,
    biome,
    tempC,
    rainMm,
    ms,
  };
}

/** R8 land (anti-aliased coast) and R8 elevation (0 at the sea, 255 at the peak) from a preview. */
export function previewMasks(wp: WorldPreview, wrap: boolean): { mask: Uint8Array; elev: Uint8Array } {
  const { width: w, height: h, heights } = wp;
  const mask = new Uint8Array(w * h);
  const elev = new Uint8Array(w * h);
  const k = 255 / (wp.peak > 1e-6 ? wp.peak : 1);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : y;
    const yp = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : wrap ? w - 1 : x;
      const xp = x < w - 1 ? x + 1 : wrap ? 0 : x;
      const i = y * w + x;
      const dx = (heights[y * w + xp] - heights[y * w + xm]) * 0.5;
      const dy = (heights[yp * w + x] - heights[ym * w + x]) * 0.5;
      let g = Math.sqrt(dx * dx + dy * dy) * 1.5;
      if (g < 1e-6) g = 1e-6;
      let a = 0.5 + heights[i] / g;
      a = a < 0 ? 0 : a > 1 ? 1 : a;
      mask[i] = (a * 255 + 0.5) | 0;
      if (heights[i] > 0) elev[i] = Math.min(255, Math.max(1, Math.round(heights[i] * k)));
    }
  }
  return { mask, elev };
}

/** Plate colours for the Plates view. */
export const PLATE_COLOURS = [
  '#c98b6b',
  '#7fa7c9',
  '#9cc07e',
  '#d6b25e',
  '#a68cc4',
  '#6fb7ad',
  '#d18592',
  '#a9a66c',
  '#8796d6',
  '#c79a5c',
  '#6f9f84',
  '#c4a2c6',
  '#b97a5a',
  '#5f8fb5',
  '#86ad6a',
  '#c9a046',
  '#9278b3',
  '#5aa497',
  '#bf7383',
  '#97935b',
  '#7684c4',
  '#b5874a',
  '#5e8c72',
  '#b18fb3',
];

/** S3: freshwater on a preview image - lakes filled, rivers drawn ~1 px (wider for big ones), in
 * place on an RGBA buffer of the preview's size (before any globe projection, so flat and globe
 * both show it). Only land pixels are touched. */
export function stampPreviewWater(rgba: Uint8ClampedArray, wp: Pick<WorldPreview, 'width' | 'height' | 'rivers' | 'lakes' | 'heights'>, wrap: boolean, colour: [number, number, number] = [74, 128, 176]): void {
  const { width: w, height: h } = wp;
  const put = (x: number, y: number, a: number) => {
    let xi = Math.floor(x);
    const yi = Math.floor(y);
    if (yi < 0 || yi >= h) return;
    if (xi < 0 || xi >= w) {
      if (!wrap) return;
      xi = ((xi % w) + w) % w;
    }
    const i = yi * w + xi;
    if (wp.heights[i] <= 0) return;
    const o = i * 4;
    rgba[o] += (colour[0] - rgba[o]) * a;
    rgba[o + 1] += (colour[1] - rgba[o + 1]) * a;
    rgba[o + 2] += (colour[2] - rgba[o + 2]) * a;
  };
  for (let i = 0; i < wp.lakes.length; i++) if (wp.lakes[i]) put(i % w, (i / w) | 0, 0.95);
  for (const r of wp.rivers) {
    const a = Math.min(1, 0.45 + r.width * 0.35);
    const p = r.points;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const x0 = p[k];
      const y0 = p[k + 1];
      let x1 = p[k + 2];
      const y1 = p[k + 3];
      if (wrap && Math.abs(x1 - x0) > w / 2) x1 += x1 < x0 ? w : -w;
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 1.5));
      for (let s = 0; s <= n; s++) put(x0 + ((x1 - x0) * s) / n, y0 + ((y1 - y0) * s) / n, a);
    }
  }
}
