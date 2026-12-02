/** Plan 12 S2: the world engine at preview size (New map screen, Ctrl+G wizard). The same
 * pipeline as a full run with fewer cells - plates, continents and coasts are continuous fields,
 * so the preview and the 8K map agree. Pure. */
import { meshDomain, pixelPoint } from './mesh';
import { PREVIEW_CELLS, type WorldBuild, type WorldRunSpec } from './pipeline';
import type { WorldProjection, WorldSettings } from './settings';
import { HEIGHT_UNIT_M, plateAt } from './tectonics';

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
  ms: number;
}

export function previewSpec(settings: WorldSettings, projection: WorldProjection, aspect: number, width: number, height: number): WorldRunSpec {
  return { settings, projection, aspect: projection === 'sphere' ? 2 : aspect, cells: PREVIEW_CELLS, gridW: width, gridH: height, canvas: { width, height } };
}

export function previewFromBuild(b: WorldBuild, ms: number): WorldPreview {
  const { width, height } = b.grid;
  const heights = new Float32Array(width * height);
  for (let i = 0; i < heights.length; i++) heights[i] = b.grid.h[i] - b.sea;
  const plates = new Uint8Array(width * height);
  const p = new Float64Array(3);
  const domain = meshDomain(b.spec.projection, b.spec.aspect);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      pixelPoint(domain, width, height, x, y, p);
      plates[y * width + x] = plateAt(b.model, p[0], p[1], p[2]);
    }
  return {
    width,
    height,
    heights,
    peak: b.stats.peak,
    plates,
    land: b.stats.land,
    masses: b.stats.masses,
    islands: b.stats.islands,
    highestM: Math.round((b.stats.peak * HEIGHT_UNIT_M) / 10) * 10,
    volcanoes: b.features.volcanoes.filter((v) => v.kind !== 'atoll').map((v) => ({ x: v.x, y: v.y, activity: v.activity })),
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
